//! 媒体流处理器：Range 直通、FFmpeg 零拷贝 fMP4 转封装、硬解转码兜底与静态资源。

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::TcpStream;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};

use super::MediaRegistry;
use super::http::{CORS_HEADERS, decode_uri_component, write_simple_response};

const STREAM_CHUNK_BYTES: usize = 256 * 1024;
const DIRECT_MAX_CHUNK_BYTES: u64 = 4 * 1024 * 1024;

fn content_type_for_media(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "m4a" | "aac" => "audio/mp4",
        _ => "application/octet-stream",
    }
}

fn content_type_for_font(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "ttc" => "font/collection",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

fn parse_range(header: &str, total: u64) -> Option<(u64, u64)> {
    let spec = header.strip_prefix("bytes=")?.trim();
    let (start_s, end_s) = spec.split_once('-')?;
    if start_s.is_empty() {
        let suffix = end_s.parse::<u64>().ok()?;
        let start = total.saturating_sub(suffix);
        return Some((start, total.saturating_sub(1)));
    }
    let start = start_s.parse::<u64>().ok()?;
    if start >= total {
        return None;
    }
    let end = if end_s.is_empty() {
        (start + DIRECT_MAX_CHUNK_BYTES - 1).min(total.saturating_sub(1))
    } else {
        end_s.parse::<u64>().ok()?.min(total.saturating_sub(1))
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

/// 路径 1：原文件 206 Range 直通（零 FFmpeg 进程）。
pub(crate) fn serve_direct(
    sock: &mut TcpStream,
    registry: &Arc<Mutex<MediaRegistry>>,
    file_key: &str,
    range_header: Option<&str>,
    is_head: bool,
) {
    let path = {
        let Ok(reg) = registry.lock() else {
            return;
        };
        let Some(entry) = reg.files.get(file_key) else {
            write_simple_response(sock, "404 Not Found", "text/plain", b"file not registered");
            return;
        };
        entry.path.clone()
    };

    let mut file = match File::open(&path) {
        Ok(f) => f,
        Err(_) => {
            write_simple_response(sock, "404 Not Found", "text/plain", b"file open failed");
            return;
        }
    };
    let total = match file.metadata() {
        Ok(m) => m.len(),
        Err(_) => return,
    };
    let mime = content_type_for_media(&path);

    let (status, start, end) = match range_header.and_then(|h| parse_range(h, total)) {
        Some((s, e)) => ("206 Partial Content", s, e),
        None => ("200 OK", 0, total.saturating_sub(1)),
    };
    let content_len = if total == 0 { 0 } else { end - start + 1 };

    let mut header = format!(
        "HTTP/1.1 {status}\r\n{CORS_HEADERS}Content-Type: {mime}\r\nAccept-Ranges: bytes\r\nContent-Length: {content_len}\r\n"
    );
    if status.starts_with("206") {
        header.push_str(&format!("Content-Range: bytes {start}-{end}/{total}\r\n"));
    }
    header.push_str("Connection: close\r\n\r\n");
    if sock.write_all(header.as_bytes()).is_err() || is_head || total == 0 {
        return;
    }

    if file.seek(SeekFrom::Start(start)).is_err() {
        return;
    }
    let mut remaining = content_len;
    let mut buf = vec![0u8; STREAM_CHUNK_BYTES];
    while remaining > 0 {
        let to_read = (remaining as usize).min(buf.len());
        match file.read(&mut buf[..to_read]) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if sock.write_all(&buf[..n]).is_err() {
                    break;
                }
                remaining -= n as u64;
            }
        }
    }
    let _ = sock.flush();
}

/// 路径 2 & 3：FFmpeg 零拷贝 fMP4 转封装流，或硬解兜底转码流。
pub(crate) fn serve_remux(
    sock: &mut TcpStream,
    registry: &Arc<Mutex<MediaRegistry>>,
    file_key: &str,
    query: &HashMap<String, String>,
    ffmpeg_bin: Option<&Path>,
) {
    let Some(ffmpeg) = ffmpeg_bin else {
        write_simple_response(
            sock,
            "500 Internal Server Error",
            "text/plain",
            b"ffmpeg missing",
        );
        return;
    };

    let client_id = query.get("client").cloned().unwrap_or_default();
    let audio_idx: usize = query.get("audio").and_then(|s| s.parse().ok()).unwrap_or(0);
    let start_sec: f64 = query
        .get("start")
        .and_then(|s| s.parse().ok())
        .filter(|v: &f64| v.is_finite() && *v >= 0.0)
        .unwrap_or(0.0);
    let mode = query.get("mode").map(|s| s.as_str()).unwrap_or("copy");
    let aoffset_sec: f64 = query
        .get("aoffset")
        .and_then(|s| s.parse().ok())
        .filter(|v: &f64| v.is_finite())
        .map(|v| v.clamp(-2.0, 0.0))
        .unwrap_or(0.0);

    let entry = {
        let Ok(mut reg) = registry.lock() else {
            return;
        };
        if !client_id.is_empty() {
            reg.kill_client(&client_id);
        }
        let Some(f) = reg.files.get(file_key) else {
            write_simple_response(sock, "404 Not Found", "text/plain", b"file not registered");
            return;
        };
        f.clone()
    };
    let has_audio_offset = aoffset_sec < -0.001 && !entry.audio_codecs.is_empty();

    let mut cmd = hp_media::hidden_command(ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error"]);

    if mode == "transcode" {
        let hw = hp_media::detect_best_hwaccel(ffmpeg);
        if hw != "none" {
            cmd.args(["-hwaccel", hw]);
        }
    }

    if start_sec > 0.0 {
        cmd.args(["-ss", &format!("{start_sec:.3}")]);
    }
    cmd.arg("-i").arg(&entry.path);
    if has_audio_offset {
        cmd.args(["-itsoffset", &format!("{aoffset_sec:.3}")]);
        if start_sec > 0.0 {
            cmd.args(["-ss", &format!("{start_sec:.3}")]);
        }
        cmd.arg("-i").arg(&entry.path);
    }
    cmd.args(["-map", "0:v:0"]);

    if !entry.audio_codecs.is_empty() {
        let clamped_audio = audio_idx.min(entry.audio_codecs.len() - 1);
        let audio_input = if has_audio_offset { 1 } else { 0 };
        cmd.args(["-map", &format!("{audio_input}:a:{clamped_audio}")]);
    }

    if mode == "transcode" {
        cmd.args([
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
        ]);
    } else {
        cmd.args(["-c:v", "copy"]);
        let vc = entry.video_codec.to_ascii_lowercase();
        if vc == "hevc" || vc == "h265" {
            cmd.args(["-tag:v", "hvc1"]);
        }
    }

    // 音频兼容策略：AAC 原样零拷贝，其余格式（FLAC/E-AC-3/DTS/TrueHD/多声道 Opus）
    // 统一转为 AAC 256k 立体声，保证 WebView2 + Web Audio API 稳定出声。
    if !entry.audio_codecs.is_empty() {
        let clamped_audio = audio_idx.min(entry.audio_codecs.len() - 1);
        let ac = entry.audio_codecs[clamped_audio].to_ascii_lowercase();
        if ac == "aac" && !has_audio_offset {
            cmd.args(["-c:a", "copy"]);
        } else {
            cmd.args(["-c:a", "aac", "-ac", "2", "-b:a", "256k"]);
        }
    }

    cmd.args([
        "-sn",
        "-dn",
        "-avoid_negative_ts",
        "make_zero",
        "-movflags",
        "frag_keyframe+empty_moov+default_base_moof",
        "-f",
        "mp4",
        "pipe:1",
    ]);

    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(_) => {
            write_simple_response(
                sock,
                "500 Internal Server Error",
                "text/plain",
                b"spawn failed",
            );
            return;
        }
    };
    let Some(mut stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return;
    };

    let child_id = if !client_id.is_empty()
        && let Ok(mut reg) = registry.lock()
    {
        Some(reg.insert_client_child(client_id.clone(), child))
    } else {
        // 无 client_id 时直接持有子进程句柄，函数结束时回收
        let header = format!(
            "HTTP/1.1 200 OK\r\n{CORS_HEADERS}Content-Type: video/mp4\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        );
        if sock.write_all(header.as_bytes()).is_ok() {
            let mut buf = vec![0u8; STREAM_CHUNK_BYTES];
            while let Ok(n) = stdout.read(&mut buf) {
                if n == 0 || sock.write_all(&buf[..n]).is_err() {
                    break;
                }
            }
            let _ = sock.flush();
        }
        let _ = child.kill();
        let _ = child.wait();
        return;
    };

    let header = format!(
        "HTTP/1.1 200 OK\r\n{CORS_HEADERS}Content-Type: video/mp4\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
    );
    if sock.write_all(header.as_bytes()).is_ok() {
        let mut buf = vec![0u8; STREAM_CHUNK_BYTES];
        loop {
            match stdout.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if sock.write_all(&buf[..n]).is_err() {
                        break;
                    }
                }
            }
        }
        let _ = sock.flush();
    }

    if let Some(id) = child_id
        && let Ok(mut reg) = registry.lock()
    {
        reg.kill_client_if_id(&client_id, id);
    }
}

pub(crate) fn serve_font(
    sock: &mut TcpStream,
    registry: &Arc<Mutex<MediaRegistry>>,
    font_rest: &str,
) {
    let Some((cache_key, raw_name)) = font_rest.split_once('/') else {
        write_simple_response(sock, "404 Not Found", "text/plain", b"bad font path");
        return;
    };
    let filename = decode_uri_component(raw_name);
    let map_key = format!("{cache_key}/{filename}");
    let path = {
        let Ok(reg) = registry.lock() else {
            return;
        };
        let Some(p) = reg.fonts.get(&map_key) else {
            write_simple_response(sock, "404 Not Found", "text/plain", b"font not found");
            return;
        };
        p.clone()
    };
    match std::fs::read(&path) {
        Ok(bytes) => write_simple_response(sock, "200 OK", content_type_for_font(&path), &bytes),
        Err(_) => write_simple_response(sock, "404 Not Found", "text/plain", b"font read error"),
    }
}

pub(crate) fn serve_subtitle(
    sock: &mut TcpStream,
    registry: &Arc<Mutex<MediaRegistry>>,
    sub_key: &str,
) {
    let path = {
        let Ok(reg) = registry.lock() else {
            return;
        };
        let Some(p) = reg.subtitles.get(sub_key) else {
            write_simple_response(sock, "404 Not Found", "text/plain", b"subtitle not found");
            return;
        };
        p.clone()
    };
    let mime = if path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("ass") || e.eq_ignore_ascii_case("ssa"))
    {
        "text/plain; charset=utf-8"
    } else {
        "text/vtt; charset=utf-8"
    };
    match std::fs::read(&path) {
        Ok(bytes) => write_simple_response(sock, "200 OK", mime, &bytes),
        Err(_) => write_simple_response(sock, "404 Not Found", "text/plain", b"subtitle missing"),
    }
}

pub(crate) fn serve_pgs_png(
    sock: &mut TcpStream,
    registry: &Arc<Mutex<MediaRegistry>>,
    pgs_rest: &str,
) {
    let trimmed = pgs_rest.strip_suffix(".png").unwrap_or(pgs_rest);
    let (cached, indexed) = {
        let Ok(reg) = registry.lock() else {
            return;
        };
        if let Some(png) = reg.pgs_frames.get(trimmed) {
            (Some(png.clone()), None)
        } else if let Some((cache_key, id_str)) = trimmed.rsplit_once('/')
            && let Ok(id) = id_str.parse::<u32>()
        {
            let frame = reg
                .pgs_tracks
                .get(cache_key)
                .and_then(|t| t.get(&id).cloned());
            (None, frame)
        } else {
            (None, None)
        }
    };

    if let Some(png) = cached {
        write_simple_response(sock, "200 OK", "image/png", &png);
        return;
    }
    if let Some(frame) = indexed {
        match hp_media::render_pgs_indexed_png(&frame) {
            Ok(png) => {
                if let Ok(mut reg) = registry.lock() {
                    reg.insert_pgs_frame(trimmed.to_string(), png.clone());
                }
                write_simple_response(sock, "200 OK", "image/png", &png);
            }
            Err(_) => {
                write_simple_response(
                    sock,
                    "500 Internal Server Error",
                    "text/plain",
                    b"pgs render failed",
                );
            }
        }
        return;
    }
    write_simple_response(sock, "404 Not Found", "text/plain", b"pgs frame missing");
}
