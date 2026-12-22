//! 内封文本/ASS 字幕抽取、MKV 字体附件提取与外挂字幕读取。

use std::path::{Path, PathBuf};
use std::time::Duration;

use hp_core::{HpError, HpResult};

use crate::process::{hidden_command, run_with_timeout};
use crate::thumbnail::{commit, temp_sibling};

/// 从指定起始时间抽取一个时间窗口的内封字幕（`webvtt` 或 `ass`），避免全盘扫描大 MKV。
pub fn extract_text_subtitle_window(
    video_path: &Path,
    sub_index: u32,
    start_sec: f64,
    duration_sec: f64,
    as_ass: bool,
    ffmpeg_bin: &Path,
    timeout: Duration,
) -> HpResult<String> {
    let mut cmd = hidden_command(ffmpeg_bin);
    let safe_start = if start_sec.is_finite() && start_sec > 0.0 {
        start_sec
    } else {
        0.0
    };
    let safe_dur = if duration_sec.is_finite() && duration_sec > 0.0 {
        duration_sec
    } else {
        300.0
    };
    cmd.args(["-hide_banner", "-loglevel", "error"]);
    if safe_start > 0.0 {
        // -copyts 保留原片 PTS，-ss / -t 放 -i 前以快速定位并限制读取窗口
        cmd.args([
            "-ss",
            &format!("{safe_start:.3}"),
            "-copyts",
            "-t",
            &format!("{safe_dur:.3}"),
        ]);
    } else {
        cmd.args(["-t", &format!("{safe_dur:.3}")]);
    }
    cmd.arg("-i").arg(video_path).args([
        "-vn",
        "-an",
        "-map",
        &format!("0:s:{sub_index}"),
        "-f",
        if as_ass { "ass" } else { "webvtt" },
        "-",
    ]);

    let output = run_with_timeout(&mut cmd, timeout)?;
    if !output.status.success() {
        return Err(HpError::Io(format!(
            "抽取字幕窗口失败: {}",
            String::from_utf8_lossy(&output.stderr)
        )));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

/// 全量抽取单条内封字幕至缓存文件（原子落盘）。
pub fn extract_text_subtitle_full(
    video_path: &Path,
    sub_index: u32,
    as_ass: bool,
    out_path: &Path,
    ffmpeg_bin: &Path,
    timeout: Duration,
) -> HpResult<()> {
    if let Some(parent) = out_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp = temp_sibling(out_path);
    let mut cmd = hidden_command(ffmpeg_bin);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
        .arg(video_path)
        .args([
            "-vn",
            "-an",
            "-map",
            &format!("0:s:{sub_index}"),
            "-f",
            if as_ass { "ass" } else { "webvtt" },
        ])
        .arg(&tmp);

    let output = run_with_timeout(&mut cmd, timeout)?;
    if !output.status.success() {
        let _ = std::fs::remove_file(&tmp);
        return Err(HpError::Io(format!(
            "全量抽取字幕失败: {}",
            String::from_utf8_lossy(&output.stderr)
        )));
    }
    commit(&tmp, out_path)
}

/// 提取 MKV 全部内封字体附件到 `out_dir`，返回实际提取到的字体文件路径列表。
pub fn extract_font_attachments(
    video_path: &Path,
    out_dir: &Path,
    ffmpeg_bin: &Path,
    timeout: Duration,
) -> HpResult<Vec<PathBuf>> {
    std::fs::create_dir_all(out_dir)
        .map_err(|e| HpError::Io(format!("创建字体缓存目录失败: {e}")))?;

    let mut cmd = hidden_command(ffmpeg_bin);
    cmd.current_dir(out_dir)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-dump_attachment:t",
            "",
            "-i",
        ])
        .arg(video_path);

    // 注意：ffmpeg 仅执行 -dump_attachment 而没有输出文件时通常会返回非零退出码，
    // 这是正常行为，因此以目录内实际产出的字体文件为准。
    let _ = run_with_timeout(&mut cmd, timeout);

    let mut fonts = Vec::new();
    if let Ok(entries) = std::fs::read_dir(out_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let lower = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if lower.ends_with(".ttf")
                || lower.ends_with(".otf")
                || lower.ends_with(".ttc")
                || lower.ends_with(".woff")
                || lower.ends_with(".woff2")
            {
                fonts.push(path);
            }
        }
    }
    fonts.sort();
    Ok(fonts)
}

/// 将 SRT 字幕文本转换为标准 WebVTT（时间逗号替换为点号，添加 `WEBVTT` 文件头）。
pub fn srt_to_webvtt(srt: &str) -> String {
    let cleaned = srt.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    if cleaned.trim_start().starts_with("WEBVTT") {
        return cleaned;
    }
    let mut out = String::with_capacity(cleaned.len() + 16);
    out.push_str("WEBVTT\n\n");
    for line in cleaned.split('\n') {
        if line.contains("-->") {
            let fixed = line
                .split("-->")
                .map(|part| part.trim().replace(',', "."))
                .collect::<Vec<_>>()
                .join(" --> ");
            out.push_str(&fixed);
        } else {
            out.push_str(line);
        }
        out.push('\n');
    }
    out
}

/// 读取外挂文本字幕（自动识别 UTF-8 / UTF-8 BOM / UTF-16LE / UTF-16BE）。
pub fn read_external_subtitle_text(path: &Path, max_bytes: usize) -> HpResult<String> {
    let bytes = std::fs::read(path).map_err(|e| HpError::Io(format!("读取外挂字幕失败: {e}")))?;
    if bytes.len() > max_bytes {
        return Err(HpError::InvalidArgument(format!(
            "字幕文件过大（超过 {} MB）",
            max_bytes / (1024 * 1024)
        )));
    }
    let text = if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        String::from_utf8_lossy(&bytes[3..]).to_string()
    } else if bytes.starts_with(&[0xFF, 0xFE]) {
        let u16s: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&u16s)
    } else if bytes.starts_with(&[0xFE, 0xFF]) {
        let u16s: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&u16s)
    } else {
        String::from_utf8_lossy(&bytes).to_string()
    };
    Ok(text.trim_start_matches('\u{feff}').to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_srt_timestamps_to_webvtt() {
        let srt = "\u{feff}1\r\n00:00:01,500 --> 00:00:03,250\r\nHello\r\n";
        let vtt = srt_to_webvtt(srt);
        assert!(vtt.starts_with("WEBVTT\n\n"));
        assert!(vtt.contains("00:00:01.500 --> 00:00:03.250"));
        assert!(vtt.contains("Hello"));
    }
}
