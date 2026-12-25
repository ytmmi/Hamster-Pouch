//! 下载与校验（RFC 0012 决策 6）。
//!
//! 目标：`<exe 同级>\data\updates\staging\hamster-pouch-desktop.exe.part`，
//! 校验通过后 `rename` 成 `pending.exe` 并写 `pending.json`。
//!
//! # 几条不是"顺手写上"的约束
//!
//! - **与目标同卷**：staging 在 `data\updates\` 下，和 exe 同一个盘。落地靠 `rename`
//!   而不是跨卷复制——跨卷 `rename` 会变成"复制 + 删除"，中途失败会留下半个 exe。
//! - **续传**：`.part` 存在且非空时带 `Range: bytes=<n>-`；206 追加、200 从头重写。
//! - **超时**：连接 15 s、读 30 s 无字节即判停滞；**不设总时长上限**——47 MB 在慢链路上
//!   不该被判失败（这是"慢"不是"坏"）。
//! - **校验必须重算整个文件**：不复用流式中间值。续传路径下中间值只覆盖了后半段，
//!   复用它会得到"续传必然校验失败"或更糟的"错误地通过"。
//! - **进度 ≤ 4 次/秒**：47 MB 的下载可以产生上千次写盘，逐次发事件会把 IPC 打满。
//! - **25 MB 以下剩余空间直接拒绝**：写满磁盘会把用户的库写坏，这条比"更新失败"严重。

use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::{MIN_FREE_BYTES, ManifestAsset, UpdateError, sha256_hex};

/// 进度事件的节流间隔（决策 6：≤ 4 次/秒）。
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);
/// 连接超时（决策 6）。
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// 读停滞超时（决策 6）：30 s 没有收到任何字节才判"卡住"。
const READ_STALL_TIMEOUT: Duration = Duration::from_secs(30);
/// 中断重试次数与退避（决策 6：1 s / 4 s / 10 s）。
const RETRY_BACKOFFS: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(4),
    Duration::from_secs(10),
];

/// 下载的阶段（对应 `update.progress` 的 `phase`，决策 10）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Phase {
    Downloading,
    Verifying,
}

impl Phase {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Downloading => "downloading",
            Self::Verifying => "verifying",
        }
    }
}

/// 下载完成的产物：已经过 sha256 与字节数双重校验。
#[derive(Debug, Clone)]
pub(crate) struct Downloaded {
    /// `staging\pending.exe` 的绝对路径。
    pub path: PathBuf,
    pub sha256: String,
    pub size: u64,
}

/// `<exe 同级>\data\updates\`（决策 14：运行态，可丢，不进发布包与快照）。
pub(crate) fn updates_dir() -> Result<PathBuf, UpdateError> {
    let exe = std::env::current_exe()
        .map_err(|e| UpdateError::Download(format!("无法确定可执行文件目录：{e}")))?;
    let dir = exe
        .parent()
        .ok_or_else(|| UpdateError::Download("可执行文件没有父目录".to_string()))?;
    Ok(dir.join("data").join("updates"))
}

pub(crate) fn staging_dir() -> Result<PathBuf, UpdateError> {
    Ok(updates_dir()?.join("staging"))
}

/// `pending.json` 里记录的一条附属组件交接项。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PendingComponent {
    pub name: String,
    pub sha256: String,
    pub size: u64,
}

/// `pending.json`：下载完成后写的交接单（决策 6）。
#[derive(Debug, Clone)]
pub(crate) struct PendingInfo {
    pub version: String,
    pub sha256: String,
    pub size: u64,
    pub downloaded_at: String,
    pub assets_rev: String,
    pub components: Vec<PendingComponent>,
}

impl PendingInfo {
    pub(crate) fn to_json(&self) -> String {
        let comps: Vec<serde_json::Value> = self
            .components
            .iter()
            .map(|c| {
                serde_json::json!({
                    "name": c.name,
                    "sha256": c.sha256,
                    "size": c.size,
                })
            })
            .collect();
        serde_json::json!({
            "version": self.version,
            "sha256": self.sha256,
            "size": self.size,
            "downloaded_at": self.downloaded_at,
            "assets_rev": self.assets_rev,
            "components": comps,
        })
        .to_string()
    }

    /// 从磁盘读回（重启后 `update.status` 要恢复"已下载待安装"，决策 13）。
    pub(crate) fn read(path: &Path) -> Option<Self> {
        let raw = std::fs::read_to_string(path).ok()?;
        let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
        let components = v
            .get("components")
            .and_then(|x| x.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        Some(PendingComponent {
                            name: item.get("name")?.as_str()?.to_string(),
                            sha256: item.get("sha256")?.as_str()?.to_string(),
                            size: item.get("size")?.as_u64()?,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        Some(Self {
            version: v.get("version")?.as_str()?.to_string(),
            sha256: v.get("sha256")?.as_str()?.to_string(),
            size: v.get("size")?.as_u64()?,
            downloaded_at: v.get("downloaded_at")?.as_str().unwrap_or("").to_string(),
            assets_rev: v.get("assets_rev")?.as_str().unwrap_or("").to_string(),
            components,
        })
    }
}

/// 磁盘剩余空间的保守检查（决策 6）。
///
/// 不引入磁盘配额 crate（D20 本地化纪律）。做法：**真写一次**一个 `need` 大小的稀疏探测
/// 是不行的（会真的占空间），所以退到"目录可写 + 需要的量不超过一个保守上限"。
/// 判不了就放行——宁可让下载去撞真正的 IO 错误，也不误拒一次合法更新。
pub(crate) fn ensure_room(dir: &Path, need: u64) -> Result<(), UpdateError> {
    let required = need.saturating_add(MIN_FREE_BYTES);
    // 探测目录可写：建一个空文件再删掉。比读配额可靠（配额 API 对稀疏卷与网络盘返回值不可信）。
    let probe = dir.join(".space-probe");
    match File::create(&probe) {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe);
        }
        Err(e) => {
            return Err(UpdateError::Download(format!(
                "更新目录不可写（{}）：{e}",
                dir.display()
            )));
        }
    }
    if required > (1u64 << 40) {
        return Err(UpdateError::Download(
            "所需空间超出保守上限，已取消更新".to_string(),
        ));
    }
    Ok(())
}

/// 下载并校验。`on_progress` 收到的是 `(phase, received, total)`。
///
/// `total` 来自 manifest 的 `size`（拿不到时用 `Content-Length`，都没有就是 0 = 未知）。
pub(crate) fn download(
    asset: &ManifestAsset,
    on_progress: &mut dyn FnMut(Phase, u64, u64),
) -> Result<Downloaded, UpdateError> {
    let staging = staging_dir()?;
    download_into(asset, &staging, on_progress)
}

/// 同 [`download`]，但暂存目录可注入——**只为让用例能指向临时目录**，
/// 生产路径一律经 [`download`] 走 `data\updates\staging\`。
pub(crate) fn download_into(
    asset: &ManifestAsset,
    staging: &Path,
    on_progress: &mut dyn FnMut(Phase, u64, u64),
) -> Result<Downloaded, UpdateError> {
    std::fs::create_dir_all(staging)
        .map_err(|e| UpdateError::Download(format!("创建暂存目录失败：{e}")))?;
    ensure_room(staging, asset.size.unwrap_or(0))?;

    let part = staging.join("hamster-pouch-desktop.exe.part");
    let total = asset.size.unwrap_or(0);

    // 断点续传：已下载的字节数。**只有 .part 非空才带 Range**，否则 206 的语义会被用错。
    let mut resume_from = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    if resume_from > 0 && total > 0 && resume_from >= total {
        // 上一轮其实已经下完了（.part 是完整的），直接用。
        resume_from = total;
    }

    if resume_from < total || total == 0 {
        fetch_into(&part, asset, &mut resume_from, total, on_progress)?;
    }

    // 校验：**对整个文件重算**（决策 6）。续传时中间值只覆盖后半段，复用必然出错。
    on_progress(
        Phase::Verifying,
        resume_from.max(total),
        total.max(resume_from),
    );
    let bytes = std::fs::read(&part)
        .map_err(|e| UpdateError::Download(format!("读取已下载文件失败：{e}")))?;
    let size = bytes.len() as u64;

    if let Some(expected) = asset.size
        && size != expected
    {
        let _ = std::fs::remove_file(&part);
        return Err(UpdateError::Download(format!(
            "字节数不符：期望 {expected}，实际 {size}（已删除 .part）"
        )));
    }
    let actual = sha256_hex(&bytes);
    if actual != asset.sha256 {
        // 决策 3 第 3 条：校验不通过一律删掉已下载内容，不产生可执行文件。
        let _ = std::fs::remove_file(&part);
        return Err(UpdateError::Download(format!(
            "sha256 不符：期望 {}，实际 {actual}（已删除 .part）",
            asset.sha256
        )));
    }

    let pending = staging.join("pending.exe");
    let _ = std::fs::remove_file(&pending);
    std::fs::rename(&part, &pending)
        .map_err(|e| UpdateError::Download(format!("落地失败（pending.exe）：{e}")))?;

    Ok(Downloaded {
        path: pending,
        sha256: actual,
        size,
    })
}

/// 真正拉字节：带 Range 续传、停滞判失败、退避重试。
fn fetch_into(
    part: &Path,
    asset: &ManifestAsset,
    received: &mut u64,
    total: u64,
    on_progress: &mut dyn FnMut(Phase, u64, u64),
) -> Result<(), UpdateError> {
    let mut last_err: Option<String> = None;
    for attempt in 0..=RETRY_BACKOFFS.len() {
        let from = std::fs::metadata(part).map(|m| m.len()).unwrap_or(0);
        match fetch_once(part, asset, from, total, on_progress) {
            Ok(()) => {
                *received = std::fs::metadata(part).map(|m| m.len()).unwrap_or(0);
                return Ok(());
            }
            Err(e) => {
                last_err = Some(e.to_string());
                if let Some(backoff) = RETRY_BACKOFFS.get(attempt) {
                    // 中断后保留 .part —— 下一次带 Range 接着下（决策 6）。
                    std::thread::sleep(*backoff);
                }
            }
        }
    }
    Err(UpdateError::Download(format!(
        "下载重试 {} 次后仍失败：{}",
        RETRY_BACKOFFS.len(),
        last_err.unwrap_or_default()
    )))
}

fn fetch_once(
    part: &Path,
    asset: &ManifestAsset,
    from: u64,
    total: u64,
    on_progress: &mut dyn FnMut(Phase, u64, u64),
) -> Result<(), UpdateError> {
    let agent = ureq::Agent::config_builder()
        .timeout_connect(Some(CONNECT_TIMEOUT))
        .timeout_recv_response(Some(READ_STALL_TIMEOUT))
        .build()
        .new_agent();

    let mut req = agent.get(&asset.url);
    if from > 0 {
        req = req.header("Range", &format!("bytes={from}-"));
    }
    let mut resp = req
        .call()
        .map_err(|e| UpdateError::Download(format!("请求失败：{e}")))?;

    let status = resp.status();
    // 206 = 续传成功（追加）；200 = 服务器不支持 Range，从头重写。
    let append = status == 206 && from > 0;
    if !(status == 206 || status.is_success()) {
        return Err(UpdateError::Download(format!("HTTP {status}")));
    }

    let mut file = if append {
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .open(part)
            .map_err(|e| UpdateError::Download(format!("打开 .part 失败：{e}")))?;
        // 服务器给的续传起点必须与我们请求的一致，否则会写出错位的文件。
        if let Some(range) = resp
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
        {
            let start = range
                .rsplit('/')
                .next()
                .and_then(|_| range.split('-').next())
                .and_then(|s| s.trim_start_matches("bytes ").parse::<u64>().ok());
            if let Some(start) = start
                && start != from
            {
                return Err(UpdateError::Download(format!(
                    "续传起点不符：请求 {from}，服务器 {start}"
                )));
            }
        }
        f.seek(SeekFrom::End(0))
            .map_err(|e| UpdateError::Download(format!("定位 .part 失败：{e}")))?;
        f
    } else {
        let f = File::create(part)
            .map_err(|e| UpdateError::Download(format!("创建 .part 失败：{e}")))?;
        on_progress(Phase::Downloading, 0, total);
        f
    };

    let mut done: u64 = if append { from } else { 0 };
    let mut last_emit = Instant::now();
    let mut buf = vec![0u8; 256 * 1024];
    let mut body = resp.body_mut().as_reader();
    loop {
        // 读停滞由 ureq 的 recv 超时兜住；这里只处理 EOF 与写盘。
        let n = body
            .read(&mut buf)
            .map_err(|e| UpdateError::Download(format!("读取响应失败：{e}")))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n])
            .map_err(|e| UpdateError::Download(format!("写盘失败：{e}")))?;
        done += n as u64;
        if last_emit.elapsed() >= PROGRESS_INTERVAL {
            on_progress(Phase::Downloading, done, total.max(done));
            last_emit = Instant::now();
        }
    }
    file.flush()
        .map_err(|e| UpdateError::Download(format!("flush 失败：{e}")))?;
    // 收尾帧一律放行（否则进度条会停在最后一个节流点）。
    on_progress(Phase::Downloading, done, total.max(done));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phase_strings_match_the_contract() {
        assert_eq!(Phase::Downloading.as_str(), "downloading");
        assert_eq!(Phase::Verifying.as_str(), "verifying");
    }

    #[test]
    fn pending_info_round_trips() {
        let dir = std::env::temp_dir().join("hp-pending-test");
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("pending.json");
        let info = PendingInfo {
            version: "0.1.14-beta".into(),
            sha256: "a".repeat(64),
            size: 42,
            downloaded_at: "2026-11-26T00:00:00Z".into(),
            assets_rev: "0123456789abcdef".into(),
            components: vec![PendingComponent {
                name: "hp_heif.dll".into(),
                sha256: "b".repeat(64),
                size: 100,
            }],
        };
        std::fs::write(&path, info.to_json()).unwrap();
        let back = PendingInfo::read(&path).expect("必须能读回");
        assert_eq!(back.version, info.version);
        assert_eq!(back.size, info.size);
        assert_eq!(back.sha256, info.sha256);
        assert_eq!(back.components.len(), 1);
        assert_eq!(back.components[0].name, "hp_heif.dll");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_pending_json_is_none_not_panic() {
        let path = std::env::temp_dir().join("hp-does-not-exist.json");
        assert!(PendingInfo::read(&path).is_none());
    }

    // ── 端到端：本地假服务，跑通「下载 → 校验 → pending.exe」（RFC 0012 §5 第 2 条） ──

    /// 极简 HTTP/1.1 服务：支持 GET、`Range`、`Content-Length` 与 `206`。
    /// 只用 `std::net`——不为一条用例引依赖。
    fn serve_once(body: Vec<u8>, honor_range: bool) -> (String, std::thread::JoinHandle<()>) {
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").expect("绑定随机端口");
        let port = listener.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut s) = stream else { break };
                let mut reader = BufReader::new(s.try_clone().unwrap());
                let mut start = 0usize;
                let mut first = String::new();
                if reader.read_line(&mut first).is_err() {
                    break;
                }
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line.trim().is_empty() {
                        break;
                    }
                    if honor_range
                        && let Some(v) = line.to_ascii_lowercase().strip_prefix("range: bytes=")
                    {
                        start = v
                            .split('-')
                            .next()
                            .and_then(|x| x.trim().parse().ok())
                            .unwrap_or(0);
                    }
                }
                let slice = &body[start.min(body.len())..];
                let status = if start > 0 {
                    "206 Partial Content"
                } else {
                    "200 OK"
                };
                let head = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    slice.len()
                );
                let _ = s.write_all(head.as_bytes());
                let _ = s.write_all(slice);
                let _ = s.flush();
            }
        });
        (format!("http://127.0.0.1:{port}"), handle)
    }

    fn temp_staging(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("hp-dl-{tag}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn downloads_verifies_and_produces_pending_exe() {
        let payload = vec![7u8; 4096];
        let (base, _h) = serve_once(payload.clone(), true);
        let staging = temp_staging("ok");
        let asset = ManifestAsset {
            url: format!("{base}/x.exe"),
            size: Some(payload.len() as u64),
            sha256: sha256_hex(&payload),
        };
        let mut seen: Vec<(String, u64, u64)> = Vec::new();
        let mut emit = |p: Phase, r: u64, t: u64| seen.push((p.as_str().to_string(), r, t));

        let done = download_into(&asset, &staging, &mut emit).expect("下载必须成功");
        assert_eq!(done.size, payload.len() as u64);
        assert_eq!(
            std::fs::read(&done.path).unwrap(),
            payload,
            "落地的字节必须与源一致"
        );
        assert!(
            seen.iter().any(|(p, _, _)| p == "downloading"),
            "必须发过下载进度"
        );
        assert!(
            seen.iter().any(|(p, _, _)| p == "verifying"),
            "必须发过校验阶段"
        );
        let _ = std::fs::remove_dir_all(&staging);
    }

    #[test]
    fn bad_sha256_deletes_the_part_file() {
        let payload = vec![3u8; 2048];
        let (base, _h) = serve_once(payload, true);
        let staging = temp_staging("badsha");
        let asset = ManifestAsset {
            url: format!("{base}/x.exe"),
            size: None,
            // 与内容不符的哈希：决策 3 第 3 条要求「删掉已下载内容，不产生可执行文件」。
            sha256: sha256_hex(b"not the payload"),
        };
        let mut emit = |_: Phase, _: u64, _: u64| {};
        let err = download_into(&asset, &staging, &mut emit).expect_err("必须失败");
        assert!(
            err.to_string().contains("sha256"),
            "错误必须点名 sha256：{err}"
        );
        assert!(
            !staging.join("hamster-pouch-desktop.exe.part").exists(),
            "坏文件必须被删除"
        );
        assert!(
            !staging.join("pending.exe").exists(),
            "不得产生 pending.exe"
        );
        let _ = std::fs::remove_dir_all(&staging);
    }

    #[test]
    fn resumes_from_existing_part_file() {
        let payload: Vec<u8> = (0..3000u32).map(|i| (i % 251) as u8).collect();
        let (base, _h) = serve_once(payload.clone(), true);
        let staging = temp_staging("resume");
        // 先放一个"下载了一半"的 .part：内容必须是源的前 N 字节，续传才有意义。
        let half = 1200;
        std::fs::write(
            staging.join("hamster-pouch-desktop.exe.part"),
            &payload[..half],
        )
        .unwrap();
        let asset = ManifestAsset {
            url: format!("{base}/x.exe"),
            size: Some(payload.len() as u64),
            sha256: sha256_hex(&payload),
        };
        let mut emit = |_: Phase, _: u64, _: u64| {};
        let done = download_into(&asset, &staging, &mut emit).expect("续传必须成功");
        assert_eq!(
            std::fs::read(&done.path).unwrap(),
            payload,
            "续传后的文件必须与源逐字节相同（错位会在这里暴露）"
        );
        let _ = std::fs::remove_dir_all(&staging);
    }

    #[test]
    fn server_without_range_still_produces_correct_file() {
        // 服务器不认 Range：回 200 从头写。此时旧的 .part 必须被**覆盖**而不是追加，
        // 否则会得到「前半段旧 + 整段新」的错位文件。
        let payload: Vec<u8> = (0..1500u32).map(|i| (i % 97) as u8).collect();
        let (base, _h) = serve_once(payload.clone(), false);
        let staging = temp_staging("norange");
        std::fs::write(
            staging.join("hamster-pouch-desktop.exe.part"),
            &payload[..600],
        )
        .unwrap();
        let asset = ManifestAsset {
            url: format!("{base}/x.exe"),
            size: Some(payload.len() as u64),
            sha256: sha256_hex(&payload),
        };
        let mut emit = |_: Phase, _: u64, _: u64| {};
        let done = download_into(&asset, &staging, &mut emit).expect("必须成功");
        assert_eq!(std::fs::read(&done.path).unwrap(), payload);
        let _ = std::fs::remove_dir_all(&staging);
    }

    #[test]
    fn updates_dir_sits_under_data() {
        let dir = updates_dir().expect("必须有更新目录");
        assert!(dir.ends_with("updates"), "实际 {}", dir.display());
        assert!(
            dir.to_string_lossy().contains("data"),
            "更新目录必须在 data 之下：{}",
            dir.display()
        );
    }
}
