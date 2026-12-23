//! FFmpeg 硬件加速后端真实探活（解码 + 编码）与单帧截图兜底。

use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

use hp_core::{HpError, HpResult};

use crate::process::{hidden_command, run_with_timeout};

const PROBE_TIMEOUT: Duration = Duration::from_secs(3);

/// 当前机器上经真实初始化/单帧编码验证可用的硬解与硬编后端。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HwCodecCaps {
    /// `"d3d11va"` | `"cuda"` | `"qsv"` | `"amf"` | `"none"`
    pub decoder: &'static str,
    /// `"h264_nvenc"` | `"h264_qsv"` | `"h264_amf"` | `"libx264"`
    pub encoder: &'static str,
}

static BEST_HW_CAPS: OnceLock<HwCodecCaps> = OnceLock::new();

fn probe_hw_device_init(ffmpeg_bin: &Path, device: &str) -> bool {
    let mut cmd = hidden_command(ffmpeg_bin);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-init_hw_device",
        device,
        "-f",
        "lavfi",
        "-i",
        "nullsrc=s=64x64:d=0.04",
        "-frames:v",
        "1",
        "-f",
        "null",
        "-",
    ]);
    run_with_timeout(&mut cmd, PROBE_TIMEOUT).is_ok_and(|out| out.status.success())
}

fn probe_hw_encoder(ffmpeg_bin: &Path, encoder: &str) -> bool {
    let mut cmd = hidden_command(ffmpeg_bin);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=128x128:d=0.04:r=25",
        "-frames:v",
        "1",
        "-c:v",
        encoder,
        "-f",
        "null",
        "-",
    ]);
    run_with_timeout(&mut cmd, PROBE_TIMEOUT).is_ok_and(|out| out.status.success())
}

fn list_compiled_hwaccels(ffmpeg_bin: &Path) -> String {
    let mut cmd = hidden_command(ffmpeg_bin);
    cmd.args(["-hide_banner", "-hwaccels"]);
    let Ok(output) = run_with_timeout(&mut cmd, Duration::from_secs(5)) else {
        return String::new();
    };
    if !output.status.success() {
        return String::new();
    }
    String::from_utf8_lossy(&output.stdout).to_ascii_lowercase()
}

/// 真实探测并缓存当前机器可用的最佳硬解与硬编后端。
pub fn detect_hw_caps(ffmpeg_bin: &Path) -> HwCodecCaps {
    *BEST_HW_CAPS.get_or_init(|| {
        let compiled = list_compiled_hwaccels(ffmpeg_bin);
        let mut decoder = "none";
        for candidate in ["d3d11va", "cuda", "qsv", "amf"] {
            if compiled.lines().any(|l| l.trim() == candidate)
                && probe_hw_device_init(ffmpeg_bin, candidate)
            {
                decoder = candidate;
                break;
            }
        }
        let mut encoder = "libx264";
        for candidate in ["h264_nvenc", "h264_qsv", "h264_amf"] {
            if probe_hw_encoder(ffmpeg_bin, candidate) {
                encoder = candidate;
                break;
            }
        }
        HwCodecCaps { decoder, encoder }
    })
}

/// 探测当前内置 FFmpeg 与系统环境下可用的最佳硬解后端。
/// 返回值：`"d3d11va"` / `"cuda"` / `"qsv"` / `"amf"` / `"none"`。
pub fn detect_best_hwaccel(ffmpeg_bin: &Path) -> &'static str {
    detect_hw_caps(ffmpeg_bin).decoder
}

/// 探测当前内置 FFmpeg 与系统环境下可用的最佳 H.264 编码器。
/// 返回值：`"h264_nvenc"` / `"h264_qsv"` / `"h264_amf"` / `"libx264"`。
pub fn detect_best_hw_encoder(ffmpeg_bin: &Path) -> &'static str {
    detect_hw_caps(ffmpeg_bin).encoder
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
