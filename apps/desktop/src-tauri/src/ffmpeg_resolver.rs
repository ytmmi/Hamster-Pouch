//! FFmpeg / FFprobe 动态解析与热重载运行时。
//!
//! 解析优先级（对 `ffmpeg` 与 `ffprobe` 各自独立，从高到低）：
//! 1. 环境变量：`HP_FFMPEG_BIN` / `HP_FFPROBE_BIN`；
//! 2. 用户自定义设置：`media.ffmpegPath` / `media.ffprobePath`
//!    - 支持直接填 exe 文件路径，也支持填包含 `ffmpeg.exe` 或 `bin/ffmpeg.exe` 的目录；
//!    - 当 `media.ffprobePath` 留空且 `media.ffmpegPath` 解析成功时，自动派生同目录 `ffprobe.exe`；
//! 3. 随包内置目录：`<app_dir>/external-cli/ffmpeg/bin/{ffmpeg,ffprobe}.exe`（开发态回退向上查找仓库）；
//! 4. 系统 `PATH` 环境变量扫描；
//! 5. `Missing`（优雅降级，不报错崩溃）。

use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// FFmpeg / FFprobe 二进制来源标识。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum FfmpegSource {
    Env,
    Custom,
    Bundled,
    SystemPath,
    Missing,
}

impl FfmpegSource {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Env => "env",
            Self::Custom => "custom",
            Self::Bundled => "bundled",
            Self::SystemPath => "system_path",
            Self::Missing => "missing",
        }
    }
}

/// 单个可执行文件的解析结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ResolvedBin {
    pub path: Option<PathBuf>,
    pub source: FfmpegSource,
}

/// 成对的 FFmpeg / FFprobe 解析快照。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FfmpegSnapshot {
    pub ffmpeg: ResolvedBin,
    pub ffprobe: ResolvedBin,
    pub bundled_present: bool,
}

/// 线程安全、支持热重载的 FFmpeg 运行时句柄。
pub(crate) struct FfmpegRuntime {
    app_dir: PathBuf,
    inner: RwLock<FfmpegSnapshot>,
}

fn exe_file_name(stem: &str) -> String {
    if cfg!(windows) {
        format!("{stem}.exe")
    } else {
        stem.to_string()
    }
}

/// 若用户传入的是目录，则尝试 `<dir>/<stem>.exe` 或 `<dir>/bin/<stem>.exe`；
/// 若传入的是文件且存在，则原样返回。
pub(crate) fn normalize_bin_path(raw: &str, stem: &str) -> Option<PathBuf> {
    let trimmed = raw.trim().trim_matches('"');
    if trimmed.is_empty() {
        return None;
    }
    let candidate = PathBuf::from(trimmed);
    if candidate.is_file() {
        return Some(candidate);
    }
    if candidate.is_dir() {
        let name = exe_file_name(stem);
        let direct = candidate.join(&name);
        if direct.is_file() {
            return Some(direct);
        }
        let in_bin = candidate.join("bin").join(&name);
        if in_bin.is_file() {
            return Some(in_bin);
        }
    }
    None
}

fn find_in_path(stem: &str, path_var: Option<&str>) -> Option<PathBuf> {
    let name = exe_file_name(stem);
    let raw = path_var?;
    for dir in std::env::split_paths(raw) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        let candidate = dir.join(&name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn bundled_path(app_dir: &Path, stem: &str) -> Option<PathBuf> {
    let name = exe_file_name(stem);
    let direct = app_dir
        .join("external-cli")
        .join("ffmpeg")
        .join("bin")
        .join(&name);
    if direct.is_file() {
        return Some(direct);
    }
    #[cfg(all(debug_assertions, not(test)))]
    {
        if let Some(found) = crate::commands::shared::external_bin(stem) {
            return Some(found);
        }
    }
    None
}

/// 纯解析函数：供运行时与单元测试共用。
pub(crate) fn resolve_snapshot_with_env(
    app_dir: &Path,
    custom_ffmpeg: &str,
    custom_ffprobe: &str,
    env_ffmpeg: Option<&str>,
    env_ffprobe: Option<&str>,
    path_var: Option<&str>,
) -> FfmpegSnapshot {
    let bundled_ff = bundled_path(app_dir, "ffmpeg");
    let bundled_fp = bundled_path(app_dir, "ffprobe");
    let bundled_present = bundled_ff.is_some();

    let ffmpeg = if let Some(p) = env_ffmpeg.and_then(|v| normalize_bin_path(v, "ffmpeg")) {
        ResolvedBin {
            path: Some(p),
            source: FfmpegSource::Env,
        }
    } else if let Some(p) = normalize_bin_path(custom_ffmpeg, "ffmpeg") {
        ResolvedBin {
            path: Some(p),
            source: FfmpegSource::Custom,
        }
    } else if let Some(p) = bundled_ff {
        ResolvedBin {
            path: Some(p),
            source: FfmpegSource::Bundled,
        }
    } else if let Some(p) = find_in_path("ffmpeg", path_var) {
        ResolvedBin {
            path: Some(p),
            source: FfmpegSource::SystemPath,
        }
    } else {
        ResolvedBin {
            path: None,
            source: FfmpegSource::Missing,
        }
    };

    let ffprobe = if let Some(p) = env_ffprobe.and_then(|v| normalize_bin_path(v, "ffprobe")) {
        ResolvedBin {
            path: Some(p),
            source: FfmpegSource::Env,
        }
    } else if let Some(p) = normalize_bin_path(custom_ffprobe, "ffprobe") {
        ResolvedBin {
            path: Some(p),
            source: FfmpegSource::Custom,
        }
    } else if ffmpeg.source == FfmpegSource::Custom
        && let Some(ff_path) = ffmpeg.path.as_deref()
        && let Some(parent) = ff_path.parent()
        && let Some(sibling) = Some(parent.join(exe_file_name("ffprobe"))).filter(|p| p.is_file())
    {
        // 当用户只配置了 ffmpeg 路径时，自动派生同目录 ffprobe。
        ResolvedBin {
            path: Some(sibling),
            source: FfmpegSource::Custom,
        }
    } else if let Some(p) = bundled_fp {
        ResolvedBin {
            path: Some(p),
            source: FfmpegSource::Bundled,
        }
    } else if let Some(p) = find_in_path("ffprobe", path_var) {
        ResolvedBin {
            path: Some(p),
            source: FfmpegSource::SystemPath,
        }
    } else {
        ResolvedBin {
            path: None,
            source: FfmpegSource::Missing,
        }
    };

    FfmpegSnapshot {
        ffmpeg,
        ffprobe,
        bundled_present,
    }
}

impl FfmpegRuntime {
    pub(crate) fn new(app_dir: PathBuf, custom_ffmpeg: &str, custom_ffprobe: &str) -> Self {
        let snap = Self::compute_snapshot(&app_dir, custom_ffmpeg, custom_ffprobe);
        Self {
            app_dir,
            inner: RwLock::new(snap),
        }
    }

    pub(crate) fn preview(&self, custom_ffmpeg: &str, custom_ffprobe: &str) -> FfmpegSnapshot {
        Self::compute_snapshot(&self.app_dir, custom_ffmpeg, custom_ffprobe)
    }

    fn compute_snapshot(
        app_dir: &Path,
        custom_ffmpeg: &str,
        custom_ffprobe: &str,
    ) -> FfmpegSnapshot {
        let env_ff = std::env::var("HP_FFMPEG_BIN").ok();
        let env_fp = std::env::var("HP_FFPROBE_BIN").ok();
        let path_var = std::env::var("PATH").ok();
        resolve_snapshot_with_env(
            app_dir,
            custom_ffmpeg,
            custom_ffprobe,
            env_ff.as_deref(),
            env_fp.as_deref(),
            path_var.as_deref(),
        )
    }

    /// 热重载（`setting_set` / `setting_reset` 修改 `media.ffmpeg*` / `media.ffprobe*` 后调用）。
    pub(crate) fn reload(&self, custom_ffmpeg: &str, custom_ffprobe: &str) -> FfmpegSnapshot {
        let next = Self::compute_snapshot(&self.app_dir, custom_ffmpeg, custom_ffprobe);
        if let Ok(mut guard) = self.inner.write() {
            *guard = next.clone();
        }
        next
    }

    pub(crate) fn snapshot(&self) -> FfmpegSnapshot {
        self.inner
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| FfmpegSnapshot {
                ffmpeg: ResolvedBin {
                    path: None,
                    source: FfmpegSource::Missing,
                },
                ffprobe: ResolvedBin {
                    path: None,
                    source: FfmpegSource::Missing,
                },
                bundled_present: false,
            })
    }

    pub(crate) fn ffmpeg_bin(&self) -> Option<PathBuf> {
        self.inner.read().ok().and_then(|g| g.ffmpeg.path.clone())
    }

    pub(crate) fn ffprobe_bin(&self) -> Option<PathBuf> {
        self.inner.read().ok().and_then(|g| g.ffprobe.path.clone())
    }

    /// 构造一个永远缺失的占位运行时（仅供单元测试使用）。
    #[cfg(test)]
    pub(crate) fn missing_for_test() -> Self {
        Self {
            app_dir: PathBuf::new(),
            inner: RwLock::new(FfmpegSnapshot {
                ffmpeg: ResolvedBin {
                    path: None,
                    source: FfmpegSource::Missing,
                },
                ffprobe: ResolvedBin {
                    path: None,
                    source: FfmpegSource::Missing,
                },
                bundled_present: false,
            }),
        }
    }
}

/// 探测指定可执行文件的 `-version` 首行（带 5 s 超时保护，使用 `hidden_command` 无控制台闪现）。
pub(crate) fn probe_version(bin: &Path) -> Result<String, String> {
    let mut cmd = hp_media::hidden_command(bin);
    cmd.arg("-version")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("启动失败: {e}"))?;
    let start = Instant::now();
    let timeout = Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed() < timeout => {
                std::thread::sleep(Duration::from_millis(20));
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("探测版本超时（5s）".into());
            }
            Err(e) => return Err(format!("等待进程失败: {e}")),
        }
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("读取输出失败: {e}"))?;
    if !out.status.success() {
        return Err(format!("退出码异常: {:?}", out.status.code()));
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let first = text.lines().next().unwrap_or("").trim();
    if first.is_empty() {
        return Err("未返回版本信息".into());
    }
    Ok(first.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn touch(path: &Path) {
        if let Some(p) = path.parent() {
            std::fs::create_dir_all(p).expect("mkdir");
        }
        std::fs::write(path, b"fake").expect("write");
    }

    #[test]
    fn priority_env_custom_bundled_path_missing() {
        let dir = TempDir::new().expect("tempdir");
        let app_dir = dir.path().join("app");
        let env_dir = dir.path().join("env");
        let custom_dir = dir.path().join("custom");
        let path_dir = dir.path().join("sys");

        let ff_name = exe_file_name("ffmpeg");
        let fp_name = exe_file_name("ffprobe");

        let env_ff = env_dir.join(&ff_name);
        let custom_ff = custom_dir.join(&ff_name);
        let custom_fp = custom_dir.join(&fp_name);
        let bundled_ff = app_dir
            .join("external-cli")
            .join("ffmpeg")
            .join("bin")
            .join(&ff_name);
        let bundled_fp = app_dir
            .join("external-cli")
            .join("ffmpeg")
            .join("bin")
            .join(&fp_name);
        let sys_ff = path_dir.join(&ff_name);

        touch(&env_ff);
        touch(&custom_ff);
        touch(&custom_fp);
        touch(&bundled_ff);
        touch(&bundled_fp);
        touch(&sys_ff);

        let sys_path = path_dir.to_string_lossy().to_string();

        // 1. Env wins over everything
        let s1 = resolve_snapshot_with_env(
            &app_dir,
            &custom_dir.to_string_lossy(),
            "",
            Some(&env_ff.to_string_lossy()),
            None,
            Some(&sys_path),
        );
        assert_eq!(s1.ffmpeg.source, FfmpegSource::Env);
        assert_eq!(s1.ffmpeg.path.as_deref(), Some(env_ff.as_path()));

        // 2. Custom dir normalizes and derives sibling ffprobe
        let s2 = resolve_snapshot_with_env(
            &app_dir,
            &custom_dir.to_string_lossy(),
            "",
            None,
            None,
            Some(&sys_path),
        );
        assert_eq!(s2.ffmpeg.source, FfmpegSource::Custom);
        assert_eq!(s2.ffmpeg.path.as_deref(), Some(custom_ff.as_path()));
        assert_eq!(s2.ffprobe.source, FfmpegSource::Custom);
        assert_eq!(s2.ffprobe.path.as_deref(), Some(custom_fp.as_path()));

        // 3. Bundled wins over system PATH when no env/custom
        let s3 = resolve_snapshot_with_env(&app_dir, "", "", None, None, Some(&sys_path));
        assert_eq!(s3.ffmpeg.source, FfmpegSource::Bundled);
        assert!(s3.bundled_present);

        // 4. Deleting bundled falls back to system PATH
        std::fs::remove_dir_all(app_dir.join("external-cli")).expect("remove bundled");
        let s4 = resolve_snapshot_with_env(&app_dir, "", "", None, None, Some(&sys_path));
        assert_eq!(s4.ffmpeg.source, FfmpegSource::SystemPath);
        assert_eq!(s4.ffmpeg.path.as_deref(), Some(sys_ff.as_path()));
        assert!(!s4.bundled_present);

        // 5. Missing when nothing exists
        let s5 = resolve_snapshot_with_env(&app_dir, "", "", None, None, Some(""));
        assert_eq!(s5.ffmpeg.source, FfmpegSource::Missing);
        assert!(s5.ffmpeg.path.is_none());
    }
}
