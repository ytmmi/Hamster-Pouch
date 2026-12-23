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
    let deint = query.get("deint").map(|s| s.as_str()).unwrap_or("0");
    let hwdec_pref = query.get("hwdec").map(|s| s.as_str()).unwrap_or("auto");
    let aoffset_sec: f64 = query
        .get("aoffset")
        .and_then(|s| s.parse().ok())
        .filter(|v: &f64| v.is_finite())
        .map(|v| v.clamp(-2.0, 0.0))
        .unwrap_or(0.0);

    let (entry, ffprobe_bin) = {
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
        (f.clone(), reg.ffprobe_bin.clone())
    };
    let has_audio_offset = aoffset_sec < -0.001 && !entry.audio_codecs.is_empty();
    let wants_deint = matches!(deint, "1" | "bob") || (deint == "auto" && entry.is_interlaced);
    let effective_mode = if wants_deint { "transcode" } else { mode };

    // copy 模式下探测实际吸附的前一个关键帧 PTS，回传给响应头校准字幕与时间轴
    let actual_start_sec = if effective_mode == "copy" && start_sec > 0.0 {
        ffprobe_bin
            .as_deref()
            .and_then(|fp| {
                hp_media::probe_keyframe_pts_sec(
                    &entry.path,
                    start_sec,
                    fp,
                    std::time::Duration::from_secs(2),
                )
            })
            .unwrap_or(start_sec)
    } else {
        start_sec
    };

    let build_cmd = |use_encoder: &str| {
        let mut cmd = hp_media::hidden_command(ffmpeg);
        cmd.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-fflags",
            "+genpts+discardcorrupt",
        ]);

        if effective_mode == "transcode" && hwdec_pref != "sw" {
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

        if effective_mode == "transcode" {
            if deint == "bob" {
                cmd.args(["-vf", "bwdif=mode=send_field:parity=auto:deint=all"]);
            } else if wants_deint {
                cmd.args(["-vf", "bwdif=mode=send_frame:parity=auto:deint=all"]);
            }
            match use_encoder {
                "h264_nvenc" => {
                    cmd.args(["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "20"]);
                }
                "h264_qsv" => {
                    cmd.args([
                        "-c:v",
                        "h264_qsv",
                        "-preset",
                        "veryfast",
                        "-global_quality",
                        "20",
                    ]);
                }
                "h264_amf" => {
                    cmd.args([
                        "-c:v", "h264_amf", "-quality", "balanced", "-qp_i", "20", "-qp_p", "20",
                    ]);
                }
                _ => {
                    cmd.args(["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"]);
                }
            }
            cmd.args(["-pix_fmt", "yuv420p"]);
        } else {
            cmd.args(["-c:v", "copy"]);
            let vc = entry.video_codec.to_ascii_lowercase();
            if vc == "hevc" || vc == "h265" {
                cmd.args(["-tag:v", "hvc1"]);
            }
        }

        // 音频兼容策略：AAC 原样零拷贝，其余格式统一转 AAC 256k 立体声；
        // 重采样使用内置 libsoxr 24-bit 精度，5.1/7.1 下混保护中置人声。
        if !entry.audio_codecs.is_empty() {
            let clamped_audio = audio_idx.min(entry.audio_codecs.len() - 1);
            let ac = entry.audio_codecs[clamped_audio].to_ascii_lowercase();
            let channels = entry
                .audio_channels
                .get(clamped_audio)
                .copied()
                .unwrap_or(2);
            if ac == "aac" && !has_audio_offset {
                cmd.args(["-c:a", "copy"]);
            } else {
                let af = if channels >= 6 {
                    "aresample=resampler=soxr:precision=24:center_mix_level=0.707:surround_mix_level=0.5"
                } else {
                    "aresample=resampler=soxr:precision=24"
                };
                cmd.args(["-af", af, "-c:a", "aac", "-ac", "2", "-b:a", "256k"]);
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
        cmd
    };

    let primary_enc = if effective_mode == "transcode" {
        hp_media::detect_best_hw_encoder(ffmpeg)
    } else {
        "copy"
    };

    let mut child = match build_cmd(primary_enc).spawn() {
        Ok(c) => c,
        Err(_) if effective_mode == "transcode" && primary_enc != "libx264" => {
            match build_cmd("libx264").spawn() {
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
            }
        }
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

    let header = format!(
        "HTTP/1.1 200 OK\r\n{CORS_HEADERS}Content-Type: video/mp4\r\nCache-Control: no-store\r\nX-HP-Actual-Start: {actual_start_sec:.3}\r\nConnection: close\r\n\r\n"
    );

    let child_id = if !client_id.is_empty()
        && let Ok(mut reg) = registry.lock()
    {
        Some(reg.insert_client_child(client_id.clone(), child))
    } else {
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

/// 轻量化关键帧 PTS 查询端点：返回 `requested` 之前最近的关键帧真实时间戳（秒）。
pub(crate) fn serve_keyframe(
    sock: &mut TcpStream,
    registry: &Arc<Mutex<MediaRegistry>>,
    file_key: &str,
    query: &HashMap<String, String>,
) {
    let target_sec: f64 = query
        .get("t")
        .and_then(|s| s.parse().ok())
        .filter(|v: &f64| v.is_finite() && *v >= 0.0)
        .unwrap_or(0.0);
    let (path, ffprobe_bin) = {
        let Ok(reg) = registry.lock() else {
            return;
        };
        let Some(f) = reg.files.get(file_key) else {
            write_simple_response(sock, "404 Not Found", "text/plain", b"file not registered");
            return;
        };
        (f.path.clone(), reg.ffprobe_bin.clone())
    };
    let actual = if target_sec <= 0.0 {
        0.0
    } else {
        ffprobe_bin
            .as_deref()
            .and_then(|fp| {
                hp_media::probe_keyframe_pts_sec(
                    &path,
                    target_sec,
                    fp,
                    std::time::Duration::from_secs(2),
                )
            })
            .unwrap_or(target_sec)
    };
    let body = format!(r#"{{"requested":{target_sec:.3},"actual":{actual:.3}}}"#);
    write_simple_response(sock, "200 OK", "application/json", body.as_bytes());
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
