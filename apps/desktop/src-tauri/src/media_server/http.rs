//! 轻量 HTTP/1.1 服务循环与响应工具（纯 `std::net`，附加完整 CORS 头）。

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::MediaRegistry;
use super::stream;

pub(crate) const CORS_HEADERS: &str = "\
Access-Control-Allow-Origin: *\r\n\
Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
Access-Control-Allow-Headers: Range\r\n\
Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges, X-HP-Actual-Start\r\n";

pub(crate) fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub(crate) fn decode_uri_component(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Ok(val) = u8::from_str_radix(&String::from_utf8_lossy(&bytes[i + 1..i + 3]), 16)
        {
            out.push(val);
            i += 3;
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

pub(crate) fn parse_query(q: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in q.split('&') {
        if pair.is_empty() {
            continue;
        }
        let mut it = pair.splitn(2, '=');
        let k = decode_uri_component(it.next().unwrap_or(""));
        let v = decode_uri_component(it.next().unwrap_or(""));
        map.insert(k, v);
    }
    map
}

pub(crate) fn write_simple_response(
    sock: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
) {
    let header = format!(
        "HTTP/1.1 {status}\r\n{CORS_HEADERS}Content-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = sock.write_all(header.as_bytes());
    if !body.is_empty() {
        let _ = sock.write_all(body);
    }
    let _ = sock.flush();
}

pub(crate) fn serve_loop(
    listener: TcpListener,
    running: Arc<AtomicBool>,
    token: String,
    registry: Arc<Mutex<MediaRegistry>>,
    ffmpeg: Arc<crate::ffmpeg_resolver::FfmpegRuntime>,
) {
    // 阻塞 accept()：空闲时 0 次轮询唤醒；stop() 通过连接 127.0.0.1:port 唤醒退出。
    while running.load(Ordering::Acquire) {
        match listener.accept() {
            Ok((sock, _addr)) => {
                if !running.load(Ordering::Acquire) {
                    break;
                }
                let _ = sock.set_nonblocking(false);
                let _ = sock.set_read_timeout(Some(Duration::from_secs(15)));
                let _ = sock.set_write_timeout(Some(Duration::from_secs(30)));
                let _ = sock.set_nodelay(true);
                let r_tok = token.clone();
                let r_reg = Arc::clone(&registry);
                let r_ff = ffmpeg.ffmpeg_bin();
                std::thread::spawn(move || {
                    handle_connection(sock, &r_tok, &r_reg, r_ff.as_deref());
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(_) => {
                if !running.load(Ordering::Acquire) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
}

fn handle_connection(
    mut sock: TcpStream,
    expected_token: &str,
    registry: &Arc<Mutex<MediaRegistry>>,
    ffmpeg_bin: Option<&std::path::Path>,
) {
    let mut reader = match sock.try_clone() {
        Ok(cloned) => BufReader::new(cloned),
        Err(_) => return,
    };

    let mut request_line = String::new();
    if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
        return;
    }
    let parts: Vec<&str> = request_line.split_whitespace().collect();
    if parts.len() < 2 {
        return;
    }
    let method = parts[0];
    let target = parts[1];

    let mut headers: HashMap<String, String> = HashMap::new();
    loop {
        let mut line = String::new();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let trimmed = line.trim_end();
                if trimmed.is_empty() {
                    break;
                }
                if let Some((k, v)) = trimmed.split_once(':') {
                    headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
                }
            }
        }
    }

    if method.eq_ignore_ascii_case("OPTIONS") {
        let resp = format!(
            "HTTP/1.1 204 No Content\r\n{CORS_HEADERS}Content-Length: 0\r\nConnection: close\r\n\r\n"
        );
        let _ = sock.write_all(resp.as_bytes());
        return;
    }

    let (raw_path, raw_query) = target.split_once('?').unwrap_or((target, ""));
    let prefix = format!("/m/{expected_token}/");
    let Some(rest) = raw_path.strip_prefix(&prefix) else {
        write_simple_response(&mut sock, "403 Forbidden", "text/plain", b"forbidden");
        return;
    };

    let is_head = method.eq_ignore_ascii_case("HEAD");
    if !is_head && !method.eq_ignore_ascii_case("GET") {
        write_simple_response(&mut sock, "405 Method Not Allowed", "text/plain", b"method");
        return;
    }

    let query = parse_query(raw_query);
    if let Some(file_key) = rest.strip_prefix("direct/") {
        let range = headers.get("range").map(|s| s.as_str());
        stream::serve_direct(&mut sock, registry, file_key, range, is_head);
    } else if let Some(file_key) = rest.strip_prefix("remux/") {
        stream::serve_remux(&mut sock, registry, file_key, &query, ffmpeg_bin);
    } else if let Some(file_key) = rest.strip_prefix("keyframe/") {
        stream::serve_keyframe(&mut sock, registry, file_key, &query);
    } else if let Some(font_rest) = rest.strip_prefix("font/") {
        stream::serve_font(&mut sock, registry, font_rest);
    } else if let Some(sub_key) = rest.strip_prefix("sub/") {
        stream::serve_subtitle(&mut sock, registry, sub_key);
    } else if let Some(pgs_rest) = rest.strip_prefix("pgs/") {
        stream::serve_pgs_png(&mut sock, registry, pgs_rest);
    } else {
        write_simple_response(&mut sock, "404 Not Found", "text/plain", b"not found");
    }
}
