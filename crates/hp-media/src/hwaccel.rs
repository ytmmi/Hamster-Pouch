//! FFmpeg 硬件加速后端探测与单帧截图兜底。

use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

use hp_core::{HpError, HpResult};

use crate::process::{hidden_command, run_with_timeout};

static BEST_HWACCEL: OnceLock<String> = OnceLock::new();

/// 探测当前内置 FFmpeg 与系统环境下可用的最佳硬解后端。
/// 返回值：`"qsv"` / `"cuda"` / `"d3d11va"` / `"none"`。
pub fn detect_best_hwaccel(ffmpeg_bin: &Path) -> &'static str {
    BEST_HWACCEL
        .get_or_init(|| {
            let mut cmd = hidden_command(ffmpeg_bin);
            cmd.args(["-hide_banner", "-hwaccels"]);
            let Ok(output) = run_with_timeout(&mut cmd, Duration::from_secs(5)) else {
                return "none".to_string();
            };
            if !output.status.success() {
                return "none".to_string();
            }
            let text = String::from_utf8_lossy(&output.stdout).to_ascii_lowercase();
            // 按本机 4K 实测吞吐优先顺序选择（无对应设备时 FFmpeg 会报错或由播放层回退）
            for candidate in ["qsv", "cuda", "d3d11va"] {
                if text.lines().any(|l| l.trim() == candidate) {
                    return candidate.to_string();
                }
            }
            "none".to_string()
        })
        .as_str()
}

/// 构造视频几何变换的 ffmpeg `-vf` 滤镜串（用于截图兜底）。
fn build_geometry_vf(rotation: i32, flip_h: bool, flip_v: bool) -> Option<String> {
    let mut filters = Vec::new();
    let norm = rotation.rem_euclid(360);
    match norm {
        90 => filters.push("transpose=1"),
        180 => {
            filters.push("hflip");
            filters.push("vflip");
        }
        270 => filters.push("transpose=2"),
        _ => {}
    }
    if flip_h {
        filters.push("hflip");
    }
    if flip_v {
        filters.push("vflip");
    }
    (!filters.is_empty()).then(|| filters.join(","))
}

/// FFmpeg 精确单帧截图兜底（输出 PNG）。
#[allow(clippy::too_many_arguments)]
pub fn capture_video_frame_ffmpeg(
    video_path: &Path,
    time_sec: f64,
    rotation: i32,
    flip_h: bool,
    flip_v: bool,
    out_png: &Path,
    ffmpeg_bin: &Path,
    timeout: Duration,
) -> HpResult<()> {
    if let Some(parent) = out_png.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let safe_time = if time_sec.is_finite() && time_sec > 0.0 {
        time_sec
    } else {
        0.0
    };
    let mut cmd = hidden_command(ffmpeg_bin);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-ss",
        &format!("{safe_time:.3}"),
        "-i",
    ])
    .arg(video_path);

    if let Some(vf) = build_geometry_vf(rotation, flip_h, flip_v) {
        cmd.args(["-vf", &vf]);
    }

    cmd.args(["-frames:v", "1"]).arg(out_png);

    let output = run_with_timeout(&mut cmd, timeout)?;
    if !output.status.success() {
        return Err(HpError::Io(format!(
            "ffmpeg 截取当前帧失败: {}",
            String::from_utf8_lossy(&output.stderr)
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_expected_geometry_filter() {
        assert_eq!(build_geometry_vf(0, false, false), None);
        assert_eq!(
            build_geometry_vf(90, true, false).as_deref(),
            Some("transpose=1,hflip")
        );
        assert_eq!(
            build_geometry_vf(270, false, true).as_deref(),
            Some("transpose=2,vflip")
        );
    }
}
