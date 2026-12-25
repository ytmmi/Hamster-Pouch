//! 本地 HTTP 媒体流服务（仅监听 `127.0.0.1:0`，零新增 Rust 生态依赖）。
//!
//! 职责：
//! - 为 DOM `<video>` 提供带完整 CORS 头的本地 Range 直通流（解决 `asset://` 下
//!   Web Audio API 静默清零与 Canvas 截图 Tainted 限制）；
//! - 为 `.mkv` / 多音轨 / HEVC / FLAC / E-AC-3 等容器提供零拷贝 fMP4 按需转封装流
//!   （视频 `-c:v copy`，音频按需 copy 或转 AAC 256k），并在不兼容时回退 FFmpeg 硬解转码；
//! - 为 `jassub`（ASS 特效字幕）、PGS 透明 PNG 位图与完整字幕缓存提供 CORS 静态服务；
//! - 统一管理按 `client_id` 绑定的活跃 FFmpeg 子进程：新 Seek / 切轨 / 切文件 / 关面板 /
//!   应用退出时立即 `kill + wait`，杜绝僵尸进程与句柄泄漏。

use std::collections::HashMap;
use std::io;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use uuid::Uuid;

mod http;
mod stream;

/// 单个文件会话注册信息。
#[derive(Clone)]
pub(crate) struct RegisteredFile {
    pub path: PathBuf,
    pub video_codec: String,
    pub audio_codecs: Vec<String>,
    pub audio_channels: Vec<i64>,
    pub is_interlaced: bool,
    pub bit_depth: Option<u8>,
}

/// 单个字幕/字体/PGS 资源的注册状态。
#[derive(Default)]
pub(crate) struct MediaRegistry {
    pub files: HashMap<String, RegisteredFile>,
    pub active_children: HashMap<String, (u64, Child)>,
    pub next_child_id: u64,
    pub fonts: HashMap<String, PathBuf>,
    pub subtitles: HashMap<String, PathBuf>,
    pub pgs_frames: HashMap<String, Vec<u8>>,
    pub pgs_lru: Vec<String>,
    pub pgs_tracks: HashMap<String, Arc<HashMap<u32, hp_media::PgsIndexedFrame>>>,
    pub pgs_track_lru: Vec<String>,
    pub probe_cache: HashMap<PathBuf, (u64, u64, hp_media::ProbedMediaTracks)>,
    pub probe_lru: Vec<PathBuf>,
    pub ffprobe_bin: Option<PathBuf>,
}

const MAX_PGS_CACHE_FRAMES: usize = 300;
const MAX_PGS_TRACKS: usize = 4;
const MAX_PROBE_CACHE: usize = 32;

impl MediaRegistry {
    pub(crate) fn insert_pgs_track(
        &mut self,
        cache_key: String,
        frames: HashMap<u32, hp_media::PgsIndexedFrame>,
    ) {
        if self.pgs_tracks.len() >= MAX_PGS_TRACKS
            && !self.pgs_tracks.contains_key(&cache_key)
            && let Some(oldest) = self.pgs_track_lru.first().cloned()
        {
            self.pgs_track_lru.remove(0);
            self.pgs_tracks.remove(&oldest);
        }
        self.pgs_track_lru.retain(|k| k != &cache_key);
        self.pgs_track_lru.push(cache_key.clone());
        self.pgs_tracks.insert(cache_key, Arc::new(frames));
    }
    pub(crate) fn insert_pgs_frame(&mut self, key: String, png: Vec<u8>) {
        if self.pgs_frames.len() >= MAX_PGS_CACHE_FRAMES
            && let Some(oldest) = self.pgs_lru.first().cloned()
        {
            self.pgs_lru.remove(0);
            self.pgs_frames.remove(&oldest);
        }
        self.pgs_lru.retain(|k| k != &key);
        self.pgs_lru.push(key.clone());
        self.pgs_frames.insert(key, png);
    }

    pub(crate) fn insert_client_child(&mut self, client_id: String, child: Child) -> u64 {
        if let Some((_, mut old)) = self.active_children.remove(&client_id) {
            let _ = old.kill();
            let _ = old.wait();
        }
        self.next_child_id = self.next_child_id.wrapping_add(1).max(1);
        let id = self.next_child_id;
        self.active_children.insert(client_id, (id, child));
        id
    }

    pub(crate) fn kill_client(&mut self, client_id: &str) {
        if let Some((_, mut child)) = self.active_children.remove(client_id) {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    pub(crate) fn kill_client_if_id(&mut self, client_id: &str, child_id: u64) {
        let matches = self
            .active_children
            .get(client_id)
            .is_some_and(|(id, _)| *id == child_id);
        if matches && let Some((_, mut child)) = self.active_children.remove(client_id) {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    pub(crate) fn kill_all_children(&mut self) {
        for (_, (_, mut child)) in self.active_children.drain() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// 本地媒体流服务句柄（放入 `AppState` 共享）。
pub(crate) struct MediaServer {
    port: u16,
    token: String,
    running: Arc<AtomicBool>,
    registry: Arc<Mutex<MediaRegistry>>,
    ffmpeg: Arc<crate::ffmpeg_resolver::FfmpegRuntime>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl MediaServer {
    /// 绑定 `127.0.0.1:0` 并启动后台 accept 循环。
    pub(crate) fn start(ffmpeg: Arc<crate::ffmpeg_resolver::FfmpegRuntime>) -> io::Result<Self> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let port = listener.local_addr()?.port();
        // 使用阻塞 accept()：空闲期间 0 次轮询唤醒（stop() 通过回环 connect 唤醒退出）。
        let token = Uuid::new_v4().simple().to_string();
        let running = Arc::new(AtomicBool::new(true));
        let registry = Arc::new(Mutex::new(MediaRegistry::default()));

        let r_flag = Arc::clone(&running);
        let r_reg = Arc::clone(&registry);
        let r_tok = token.clone();
        let r_ff = Arc::clone(&ffmpeg);
        let handle = std::thread::spawn(move || {
            http::serve_loop(listener, r_flag, r_tok, r_reg, r_ff);
        });

        Ok(Self {
            port,
            token,
            running,
            registry,
            ffmpeg,
            worker: Mutex::new(Some(handle)),
        })
    }

    /// 构造一个永远无法响应的占位实例（仅在端口绑定极端失败时兜底，避免启动崩溃）。
    pub(crate) fn disabled(ffmpeg: Arc<crate::ffmpeg_resolver::FfmpegRuntime>) -> Self {
        Self {
            port: 0,
            token: String::new(),
            running: Arc::new(AtomicBool::new(false)),
            registry: Arc::new(Mutex::new(MediaRegistry::default())),
            ffmpeg,
            worker: Mutex::new(None),
        }
    }

    pub(crate) fn is_active(&self) -> bool {
        self.port > 0 && self.running.load(Ordering::Acquire)
    }

    pub(crate) fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}/m/{}", self.port, self.token)
    }

    /// 登记一个可流式访问的媒体文件，返回稳定的 `file_key`（按路径生成或新 UUID）。
    pub(crate) fn register_file(
        &self,
        path: PathBuf,
        video_codec: String,
        audio_codecs: Vec<String>,
        audio_channels: Vec<i64>,
        is_interlaced: bool,
        bit_depth: Option<u8>,
    ) -> String {
        let mut reg = match self.registry.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        for (key, existing) in &mut reg.files {
            if existing.path == path {
                existing.video_codec = video_codec;
                existing.audio_codecs = audio_codecs;
                existing.audio_channels = audio_channels;
                existing.is_interlaced = is_interlaced;
                existing.bit_depth = bit_depth;
                return key.clone();
            }
        }
        const MAX_REGISTERED_FILES: usize = 64;
        if reg.files.len() >= MAX_REGISTERED_FILES
            && let Some(evict_key) = reg.files.keys().next().cloned()
        {
            reg.files.remove(&evict_key);
        }
        let key = Uuid::new_v4().simple().to_string();
        reg.files.insert(
            key.clone(),
            RegisteredFile {
                path,
                video_codec,
                audio_codecs,
                audio_channels,
                is_interlaced,
                bit_depth,
            },
        );
        key
    }

    /// 缓存并复用 `ffprobe` 轨道探测结果（按路径 + 文件大小 + mtime 校验失效）。
    pub(crate) fn probe_tracks_cached(
        &self,
        path: &Path,
        ffprobe_bin: &Path,
        timeout: Duration,
    ) -> hp_core::HpResult<hp_media::ProbedMediaTracks> {
        let meta = std::fs::metadata(path).ok();
        let file_len = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let mtime_secs = meta
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);

        {
            let mut reg = match self.registry.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            if reg.ffprobe_bin.is_none() {
                reg.ffprobe_bin = Some(ffprobe_bin.to_path_buf());
            }
            if let Some((len, mtime, tracks)) = reg.probe_cache.get(path)
                && *len == file_len
                && *mtime == mtime_secs
            {
                return Ok(tracks.clone());
            }
        }

        let probed = hp_media::probe_media_tracks(path, ffprobe_bin, timeout)?;
        {
            let mut reg = match self.registry.lock() {
                Ok(g) => g,
                Err(e) => e.into_inner(),
            };
            let key = path.to_path_buf();
            if reg.probe_cache.len() >= MAX_PROBE_CACHE
                && !reg.probe_cache.contains_key(&key)
                && let Some(oldest) = reg.probe_lru.first().cloned()
            {
                reg.probe_lru.remove(0);
                reg.probe_cache.remove(&oldest);
            }
            reg.probe_lru.retain(|p| p != &key);
            reg.probe_lru.push(key.clone());
            reg.probe_cache
                .insert(key, (file_len, mtime_secs, probed.clone()));
        }
        Ok(probed)
    }

    pub(crate) fn register_font(&self, cache_key: &str, path: PathBuf) -> Option<String> {
        let filename = path.file_name()?.to_str()?.to_string();
        let map_key = format!("{cache_key}/{filename}");
        let mut reg = match self.registry.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        reg.fonts.insert(map_key.clone(), path);
        let encoded = http::encode_uri_component(&filename);
        Some(format!("{}/font/{cache_key}/{encoded}", self.base_url()))
    }

    pub(crate) fn register_subtitle_file(&self, key: String, path: PathBuf) -> String {
        let mut reg = match self.registry.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        reg.subtitles.insert(key.clone(), path);
        format!("{}/sub/{key}", self.base_url())
    }

    /// 登记一条 PGS 字幕轨道的轻量索引帧（不预解码 PNG，按需 HTTP 请求时懒渲染）。
    pub(crate) fn register_pgs_track(
        &self,
        cache_key: &str,
        frames: Vec<hp_media::PgsIndexedFrame>,
    ) -> Vec<(u32, String)> {
        let mut urls = Vec::with_capacity(frames.len());
        let mut indexed = HashMap::with_capacity(frames.len());
        let base = self.base_url();
        for frame in frames {
            let id = frame.id;
            urls.push((id, format!("{base}/pgs/{cache_key}/{id}.png")));
            indexed.insert(id, frame);
        }
        let mut reg = match self.registry.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        reg.insert_pgs_track(cache_key.to_string(), indexed);
        urls
    }

    #[allow(dead_code)]
    pub(crate) fn register_pgs_frames(
        &self,
        cache_key: &str,
        pngs: Vec<(u32, Vec<u8>)>,
    ) -> Vec<(u32, String)> {
        let mut reg = match self.registry.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        let mut urls = Vec::with_capacity(pngs.len());
        for (id, png) in pngs {
            let map_key = format!("{cache_key}/{id}");
            reg.insert_pgs_frame(map_key, png);
            urls.push((id, format!("{}/pgs/{cache_key}/{id}.png", self.base_url())));
        }
        urls
    }

    pub(crate) fn kill_client(&self, client_id: &str) {
        if let Ok(mut reg) = self.registry.lock() {
            reg.kill_client(client_id);
        }
    }

    pub(crate) fn hwaccel_backend(&self) -> &'static str {
        match self.ffmpeg.ffmpeg_bin().as_deref() {
            Some(bin) => hp_media::detect_best_hwaccel(bin),
            None => "none",
        }
    }

    pub(crate) fn hw_encoder_backend(&self) -> &'static str {
        match self.ffmpeg.ffmpeg_bin().as_deref() {
            Some(bin) => hp_media::detect_best_hw_encoder(bin),
            None => "libx264",
        }
    }

    pub(crate) fn direct_url(&self, file_key: &str) -> String {
        format!("{}/direct/{file_key}", self.base_url())
    }

    pub(crate) fn remux_url_template(&self, file_key: &str, client_id: &str) -> String {
        let c = http::encode_uri_component(client_id);
        format!(
            "{}/remux/{file_key}?client={c}&audio={{audio}}&start={{start}}&mode={{mode}}&deint={{deint}}&hwdec={{hwdec}}",
            self.base_url()
        )
    }

    /// 幂等停机：停止监听并强杀全部活跃 FFmpeg 子进程。
    pub(crate) fn stop(&self) {
        let was_running = self.running.swap(false, Ordering::AcqRel);
        if was_running && self.port > 0 {
            // 唤醒阻塞的 listener.accept()
            let _ = std::net::TcpStream::connect_timeout(
                &std::net::SocketAddr::from(([127, 0, 0, 1], self.port)),
                Duration::from_millis(100),
            );
        }
        if let Ok(mut reg) = self.registry.lock() {
            reg.kill_all_children();
            reg.pgs_frames.clear();
            reg.pgs_lru.clear();
            reg.pgs_tracks.clear();
            reg.pgs_track_lru.clear();
        }
        if let Ok(mut worker) = self.worker.lock()
            && let Some(handle) = worker.take()
        {
            let _ = handle.join();
        }
    }

    /// 关闭播放会话时回收 PGS 字幕缓存（极限低内存策略）。
    pub(crate) fn clear_pgs_caches(&self) {
        if let Ok(mut reg) = self.registry.lock() {
            reg.pgs_frames.clear();
            reg.pgs_lru.clear();
            reg.pgs_tracks.clear();
            reg.pgs_track_lru.clear();
        }
    }
}

/// 判断是否应默认走零拷贝 fMP4 转封装流。
pub(crate) fn should_use_remux(
    path: &Path,
    video_codec: &str,
    audio_codecs: &[String],
    audio_track_count: usize,
    is_interlaced: bool,
    bit_depth: Option<u8>,
) -> bool {
    if is_interlaced {
        return true;
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if matches!(ext.as_str(), "mkv" | "ts" | "m2ts" | "avi" | "wmv" | "flv") {
        return true;
    }
    if audio_track_count > 1 {
        return true;
    }
    let vc = video_codec.to_ascii_lowercase();
    if vc == "hevc" || vc == "h265" {
        return true;
    }
    // H.264 10-bit (Hi10P) 不受 WebView2 硬件解码支持，走转封装/转码路径
    if vc == "h264" && bit_depth.is_some_and(|d| d > 8) {
        return true;
    }
    audio_codecs.iter().any(|c| {
        matches!(
            c.to_ascii_lowercase().as_str(),
            "flac" | "eac3" | "ac3" | "dts" | "dca" | "truehd" | "mlp" | "pcm_s16le" | "pcm_s24le"
        )
    })
}

#[allow(dead_code)]
pub(crate) const ACCEPT_POLL: Duration = Duration::from_millis(20);

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::time::Instant;

    fn read_http_head_and_sample(port: u16, path_and_query: &str) -> (String, Vec<u8>, u128) {
        let t0 = Instant::now();
        let mut sock = TcpStream::connect(("127.0.0.1", port)).expect("connect media_server");
        sock.set_read_timeout(Some(Duration::from_secs(15))).ok();
        let req = format!(
            "GET {path_and_query} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
        );
        sock.write_all(req.as_bytes()).expect("write request");

        let mut buf = Vec::new();
        let mut chunk = [0u8; 8192];
        let mut first_ms = 0u128;
        let mut got_body = false;
        while buf.len() < 128 * 1024 {
            match sock.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    buf.extend_from_slice(&chunk[..n]);
                    if !got_body && buf.windows(4).any(|w| w == b"\r\n\r\n") {
                        first_ms = t0.elapsed().as_millis();
                        got_body = true;
                    }
                    if got_body && buf.len() >= 64 * 1024 {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        let split = buf
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .unwrap_or(buf.len());
        let head = String::from_utf8_lossy(&buf[..split]).to_string();
        let body = if split + 4 <= buf.len() {
            buf[split + 4..].to_vec()
        } else {
            Vec::new()
        };
        (head, body, first_ms)
    }

    #[test]
    fn streams_fmp4_and_switches_audio_track_cleanly() {
        let sample = PathBuf::from(
            r"E:\multimedia-compress\output\电影&剧场版\【4K】世界计划 崩坏的世界与无法歌唱的未来\【4K】世界计划 崩坏的世界与无法歌唱的未来_av1.mkv",
        );
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .map(Path::to_path_buf);
        let Some(root) = root else {
            return;
        };
        let ffmpeg = root.join("external-cli/ffmpeg/bin/ffmpeg.exe");
        if !sample.is_file() || !ffmpeg.is_file() {
            eprintln!("[skip] real MKV sample or ffmpeg missing");
            return;
        }

        let rt = Arc::new(crate::ffmpeg_resolver::FfmpegRuntime::new(
            root.to_path_buf(),
            &ffmpeg.to_string_lossy(),
            "",
        ));
        let server = MediaServer::start(rt).expect("start media_server");
        let file_key = server.register_file(
            sample,
            "av1".to_string(),
            vec!["opus".to_string(), "opus".to_string(), "opus".to_string()],
            vec![6, 6, 6],
            false,
            Some(10),
        );
        let prefix = format!("/m/{}/remux/{file_key}", server.token);

        let (head0, body0, lat0) = read_http_head_and_sample(
            server.port,
            &format!("{prefix}?client=t1&audio=0&start=0&mode=copy"),
        );
        assert!(head0.starts_with("HTTP/1.1 200 OK"), "bad head0: {head0}");
        assert!(
            head0
                .to_ascii_lowercase()
                .contains("access-control-allow-origin: *")
        );
        assert!(
            body0.windows(4).any(|w| w == b"ftyp"),
            "missing ftyp in body0 ({} bytes)",
            body0.len()
        );
        println!(
            "[media_server] audio=0 start=0 first_hdr={lat0}ms body={}B",
            body0.len()
        );

        let (head1, body1, lat1) = read_http_head_and_sample(
            server.port,
            &format!("{prefix}?client=t1&audio=1&start=120&mode=copy"),
        );
        assert!(head1.starts_with("HTTP/1.1 200 OK"), "bad head1: {head1}");
        assert!(
            body1.windows(4).any(|w| w == b"ftyp"),
            "missing ftyp in body1 ({} bytes)",
            body1.len()
        );
        println!(
            "[media_server] audio=1 start=120 first_hdr={lat1}ms body={}B",
            body1.len()
        );

        server.kill_client("t1");
        server.stop();
        let active = server
            .registry
            .lock()
            .map(|r| r.active_children.len())
            .unwrap_or(0);
        assert_eq!(active, 0);
    }

    #[test]
    fn lazy_pgs_track_serves_beyond_lru_without_404() {
        let rt = Arc::new(crate::ffmpeg_resolver::FfmpegRuntime::missing_for_test());
        let server = MediaServer::start(rt).expect("start media_server");
        let mut pal = [hp_media::PaletteEntry::default(); 256];
        pal[1] = hp_media::PaletteEntry {
            r: 255,
            g: 255,
            b: 255,
            a: 255,
        };
        let pal = Arc::new(pal);
        let rle = Arc::new(vec![1u8, 1u8, 0x00, 0x00]);
        // 造 520 帧（远超 300 帧 PNG LRU 上限）
        let frames: Vec<hp_media::PgsIndexedFrame> = (0u32..520)
            .map(|id| hp_media::PgsIndexedFrame {
                id,
                start_ms: (id as i64) * 1000,
                end_ms: (id as i64) * 1000 + 800,
                x: 0,
                y: 0,
                width: 2,
                height: 1,
                canvas_width: 1920,
                canvas_height: 1080,
                rle: Arc::clone(&rle),
                palette: Arc::clone(&pal),
            })
            .collect();

        let urls = server.register_pgs_track("emb_test_f", frames);
        assert_eq!(urls.len(), 520);

        // 模拟把 300 帧 LRU 塞满：先请求 0，再请求 200..515，最后回请求 0 仍须 200 PNG
        let path_of = |id: u32| format!("/m/{}/pgs/emb_test_f/{id}.png", server.token);
        let (h0, b0, _) = read_http_head_and_sample(server.port, &path_of(0));
        assert!(h0.starts_with("HTTP/1.1 200 OK"), "frame 0 initial: {h0}");
        assert!(b0.starts_with(b"\x89PNG\r\n\x1a\n"));

        for id in 200u32..515 {
            let (h, _, _) = read_http_head_and_sample(server.port, &path_of(id));
            assert!(h.starts_with("HTTP/1.1 200 OK"), "frame {id}: {h}");
        }

        let (h0_again, b0_again, _) = read_http_head_and_sample(server.port, &path_of(0));
        assert!(
            h0_again.starts_with("HTTP/1.1 200 OK"),
            "frame 0 after eviction: {h0_again}"
        );
        assert!(b0_again.starts_with(b"\x89PNG\r\n\x1a\n"));

        server.stop();
    }

    #[test]
    fn kill_client_if_id_never_kills_newer_child() {
        let mut reg = MediaRegistry::default();
        let make_child = || {
            hp_media::hidden_command("cmd")
                .args(["/C", "exit 0"])
                .spawn()
                .expect("spawn cmd")
        };
        let id1 = reg.insert_client_child("c1".to_string(), make_child());
        let id2 = reg.insert_client_child("c1".to_string(), make_child());
        assert_ne!(id1, id2);
        // 旧请求结束时不得误杀新子进程
        reg.kill_client_if_id("c1", id1);
        assert!(reg.active_children.contains_key("c1"));
        assert_eq!(reg.active_children.get("c1").map(|(id, _)| *id), Some(id2));
        // 新请求自身结束时正常回收
        reg.kill_client_if_id("c1", id2);
        assert!(!reg.active_children.contains_key("c1"));
    }
}
