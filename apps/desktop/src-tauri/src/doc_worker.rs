//! `hp-doc-worker.exe` 宿主客户端（常驻按需拉起 + 空闲回收 + 崩溃自动重启）。
//!
//! 隔离 `hp-pdf`（hayro 光栅化）与 `hp-manga`（zip/7z/unrar），使桌面主 exe 不再静态链接它们。
//! 所有子进程启动均经 `hp_media::hidden_command`（无控制台闪烁）。

use std::io::{BufRead, BufReader, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use hp_core::{HpError, HpResult};
use serde_json::{Value, json};

const IDLE_REAP: Duration = Duration::from_secs(60);
const MANGA_ARCHIVE_EXTS: &[&str] = &["zip", "cbz", "7z", "cb7", "rar", "cbr"];

struct LiveWorker {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
    last_used: Instant,
}

impl LiveWorker {
    fn kill_quietly(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// 线程安全的 `hp-doc-worker.exe` 客户端。
pub(crate) struct DocWorkerClient {
    inner: Mutex<Option<LiveWorker>>,
}

impl Default for DocWorkerClient {
    fn default() -> Self {
        Self::new()
    }
}

impl DocWorkerClient {
    pub(crate) fn new() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }

    /// 调用 worker 的指定操作；若子进程已崩溃/断管，自动重启并重试一次。
    pub(crate) fn call(&self, op: &str, params: Value) -> HpResult<Value> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| HpError::Io("doc-worker 锁已损坏".into()))?;

        // 超过空闲阈值则先回收旧进程。
        if let Some(worker) = guard.as_mut()
            && worker.last_used.elapsed() >= IDLE_REAP
        {
            worker.kill_quietly();
            *guard = None;
        }

        for attempt in 0..2 {
            if guard.is_none() {
                *guard = Some(spawn_worker()?);
            }
            let Some(worker) = guard.as_mut() else {
                return Err(HpError::Io("无法启动 hp-doc-worker".into()));
            };
            let id = worker.next_id;
            worker.next_id = worker.next_id.wrapping_add(1);
            let req = json!({
                "id": id,
                "op": op,
                "params": params,
            });
            let line = serde_json::to_string(&req)
                .map_err(|e| HpError::Io(format!("序列化 doc-worker 请求失败: {e}")))?;

            let io_res = (|| -> Result<String, std::io::Error> {
                writeln!(worker.stdin, "{line}")?;
                worker.stdin.flush()?;
                let mut buf = String::new();
                let n = worker.stdout.read_line(&mut buf)?;
                if n == 0 {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::UnexpectedEof,
                        "doc-worker stdout EOF",
                    ));
                }
                Ok(buf)
            })();

            match io_res {
                Ok(resp_line) => {
                    worker.last_used = Instant::now();
                    let resp: Value = serde_json::from_str(&resp_line)
                        .map_err(|e| HpError::Io(format!("解析 doc-worker 响应失败: {e}")))?;
                    if resp.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                        return Ok(resp.get("result").cloned().unwrap_or(Value::Null));
                    }
                    let msg = resp
                        .get("error")
                        .and_then(|v| v.as_str())
                        .unwrap_or("doc-worker 未知错误");
                    return Err(HpError::Io(msg.to_string()));
                }
                Err(e) => {
                    // 子进程异常退出或断管：清理后允许自动重启重试一次。
                    if let Some(mut dead) = guard.take() {
                        dead.kill_quietly();
                    }
                    if attempt == 1 {
                        return Err(HpError::Io(format!("doc-worker 通信失败: {e}")));
                    }
                }
            }
        }
        Err(HpError::Io("doc-worker 请求重试耗尽".into()))
    }

    /// 退出前优雅关闭子进程（幂等）。
    pub(crate) fn shutdown(&self) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        if let Some(mut worker) = guard.take() {
            let _ = writeln!(worker.stdin, r#"{{"id":0,"op":"shutdown","params":{{}}}}"#);
            let _ = worker.stdin.flush();
            let start = Instant::now();
            while start.elapsed() < Duration::from_secs(2) {
                if let Ok(Some(_)) = worker.child.try_wait() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            worker.kill_quietly();
        }
    }
}

fn candidate_worker_paths() -> Vec<PathBuf> {
    let exe_name = if cfg!(windows) {
        "hp-doc-worker.exe"
    } else {
        "hp-doc-worker"
    };
    let mut out = Vec::new();
    if let Ok(env_path) = std::env::var("HP_DOC_WORKER_BIN")
        && !env_path.trim().is_empty()
    {
        out.push(PathBuf::from(env_path));
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        out.push(dir.join(exe_name));
        let mut cursor = dir;
        for _ in 0..5 {
            out.push(cursor.join("target").join("release").join(exe_name));
            out.push(cursor.join("target").join("debug").join(exe_name));
            match cursor.parent() {
                Some(p) => cursor = p,
                None => break,
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        let mut cursor = cwd.as_path();
        for _ in 0..4 {
            out.push(cursor.join("target").join("release").join(exe_name));
            out.push(cursor.join("target").join("debug").join(exe_name));
            match cursor.parent() {
                Some(p) => cursor = p,
                None => break,
            }
        }
    }
    out
}

fn spawn_worker() -> HpResult<LiveWorker> {
    let Some(bin) = candidate_worker_paths().into_iter().find(|p| p.is_file()) else {
        return Err(HpError::NotFound("未找到 hp-doc-worker.exe".into()));
    };
    let mut cmd = hp_media::hidden_command(&bin);
    cmd.args(["--idle-secs", "60"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    let mut child = cmd
        .spawn()
        .map_err(|e| HpError::Io(format!("启动 hp-doc-worker 失败: {e}")))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| HpError::Io("获取 doc-worker stdin 失败".into()))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| HpError::Io("获取 doc-worker stdout 失败".into()))?;
    Ok(LiveWorker {
        child,
        stdin,
        stdout: BufReader::new(stdout),
        next_id: 1,
        last_used: Instant::now(),
    })
}

/// 轻量扩展名判定：是否为漫画压缩包（不依赖 `hp-manga` crate）。
pub(crate) fn is_manga_archive_path(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .map(|s| MANGA_ARCHIVE_EXTS.contains(&s.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// 轻量相对路径安全拼接（拒绝 `..` / 绝对路径 / 根前缀）。
pub(crate) fn resolve_chapter_path(root: &Path, rel_key: &str) -> HpResult<PathBuf> {
    let rel = Path::new(rel_key);
    for comp in rel.components() {
        match comp {
            Component::Normal(_) | Component::CurDir => {}
            _ => return Err(HpError::InvalidArgument("非法的章节或页面路径".into())),
        }
    }
    Ok(root.join(rel))
}
