//! 音频**标签**（曲名 / 艺术家）：给音乐播放器的标题行与"占位封面"取真名
//! （2026-11-13 / D167）。
//!
//! ## 为什么读标签，而不是继续从文件名猜
//!
//! 面板此前用文件名切分：`艺人 - 曲名.mp3` 取 `" - "` 左右两侧。但主流下载源的命名
//! 并不统一（B 站导出是 `曲名 - 艺人`，同人专辑是 `01. 曲名`），同一条规则必然把
//! 某一类文件读反——用户看到的就是"占位封面上写着艺人名"。
//!
//! 标签是**文件自己声明的**，没有歧义；文件名只在标签缺失时兜底。
//!
//! ## 为什么用 ffprobe（而不是自己解 ID3/FLAC/Vorbis）
//!
//! 捆绑的 `external-cli/ffmpeg` 里就有 `ffprobe`（同目录、同一次分发），它一个
//! 子进程就能读 ID3v2 / FLAC Vorbis comment / MP4 atoms / Vorbis / APE 的
//! `format_tags`，且与已经用于封面、波形、探测的进程口径一致（都走
//! [`crate::process::hidden_command`]，不会弹控制台窗口）。
//!
//! **失败即"没有标签"**：读不出来（无 ffprobe、超时、容器损坏）都退化成 `None`，
//! 由调用方回退到文件名切分——这不是错误态。

use std::path::Path;
use std::time::Duration;

use hp_core::{HpError, HpResult};

use crate::process::{hidden_command, run_with_timeout};

/// 音频标签。字段都可能为空（文件没打标签是常态）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AudioTags {
    /// 曲名（`TITLE` / `title`）。
    pub title: Option<String>,
    /// 艺术家（`ARTIST` / `album_artist` 兜底）。
    pub artist: Option<String>,
    /// 专辑（`ALBUM` / `album`）。
    pub album: Option<String>,
    /// 内嵌歌词（`LYRICS` / `UNSYNCEDLYRICS` / … 或标签里的一段 JSON，见
    /// [`lyrics_of_tags`]）。
    ///
    /// 只给**音乐播放器**做兜底：同目录若有同名 `.lrc`，以那份为准（用户
    /// 2026-11-13 裁决）——`.lrc` 可以手改、可以双语，文件内的标签改不了。
    pub lyrics: Option<String>,
}

impl AudioTags {
    /// 四个字段都为空——调用方据此决定是否回退到文件名。
    pub fn is_empty(&self) -> bool {
        self.title.is_none()
            && self.artist.is_none()
            && self.album.is_none()
            && self.lyrics.is_none()
    }
}

/// 读 `format_tags` 里的 `title` / `artist`。
///
/// 参数与 [`crate::probe::probe`] 同款：显式给 `ffprobe` 路径与超时，调用方决定
/// 拿不到二进制时怎么办（生产环境一律"没有标签"）。
pub fn read_audio_tags(
    audio_path: &Path,
    ffprobe_bin: &Path,
    timeout: Duration,
) -> HpResult<AudioTags> {
    // `-show_entries format_tags`：只要标签，不扫流，几十毫秒级别。
    let mut cmd = hidden_command(ffprobe_bin);
    cmd.args([
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_entries",
        "format_tags",
    ])
    .arg(audio_path);

    let output = run_with_timeout(&mut cmd, timeout)?;
    if !output.status.success() {
        return Err(HpError::Io(format!(
            "ffprobe 读取标签失败: {}",
            String::from_utf8_lossy(&output.stderr)
        )));
    }

    parse_tags_json(&output.stdout)
}

/// 解析 `ffprobe -show_format -show_streams -print_format json`（如 `files.media_info_json`）
/// 中的音频标签与时长（毫秒）。损坏或缺失 JSON 时安全降级为空值。
pub fn parse_tags_from_probe_json(raw_json: &str) -> (AudioTags, Option<i64>) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw_json) else {
        return (AudioTags::default(), None);
    };
    let duration_ms = parse_duration_ms(&value);
    let format_tags = value.pointer("/format/tags");
    let stream_tags = first_audio_stream_tags(&value);
    let mut tags = extract_tags_from_value(format_tags);
    if tags.title.is_none()
        || tags.artist.is_none()
        || tags.album.is_none()
        || tags.lyrics.is_none()
    {
        let fallback = extract_tags_from_value(stream_tags);
        if tags.title.is_none() {
            tags.title = fallback.title;
        }
        if tags.artist.is_none() {
            tags.artist = fallback.artist;
        }
        if tags.album.is_none() {
            tags.album = fallback.album;
        }
        if tags.lyrics.is_none() {
            tags.lyrics = fallback.lyrics;
        }
    }
    (tags, duration_ms)
}

fn first_audio_stream_tags(value: &serde_json::Value) -> Option<&serde_json::Value> {
    value
        .pointer("/streams")?
        .as_array()?
        .iter()
        .find(|s| s.get("codec_type").and_then(|v| v.as_str()) == Some("audio"))
        .and_then(|s| s.get("tags"))
}

fn parse_duration_ms(value: &serde_json::Value) -> Option<i64> {
    let parse_sec = |v: &serde_json::Value| -> Option<f64> {
        match v {
            serde_json::Value::String(s) => s.trim().parse::<f64>().ok(),
            serde_json::Value::Number(n) => n.as_f64(),
            _ => None,
        }
    };
    let sec = value
        .pointer("/format/duration")
        .and_then(parse_sec)
        .or_else(|| {
            value
                .pointer("/streams")?
                .as_array()?
                .iter()
                .find(|s| s.get("codec_type").and_then(|v| v.as_str()) == Some("audio"))
                .and_then(|s| s.get("duration"))
                .and_then(parse_sec)
        })?;
    if !sec.is_finite() || sec <= 0.0 {
        return None;
    }
    Some((sec * 1000.0).round() as i64)
}

fn extract_tags_from_value(tags: Option<&serde_json::Value>) -> AudioTags {
    let get = |keys: &[&str]| -> Option<String> {
        let map = tags?.as_object()?;
        for key in keys {
            if let Some(raw) = map.get(*key)
                && let Some(text) = tag_text(Some(raw))
            {
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
        // 大小写兜底（部分容器返回混合大小写键名）。
        for (k, raw) in map {
            if keys.iter().any(|want| k.eq_ignore_ascii_case(want))
                && let Some(text) = tag_text(Some(raw))
            {
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
        None
    };

    AudioTags {
        title: get(&["title", "TITLE", "Title"]),
        artist: get(&["artist", "ARTIST", "Artist", "album_artist", "ALBUM_ARTIST"]),
        album: get(&["album", "ALBUM", "Album"]),
        lyrics: lyrics_of_tags(tags),
    }
}

/// 解析 `ffprobe -show_entries format_tags -of json` 的输出。
///
/// 键名大小写随容器而变（Matroska 给 `TITLE`，FLAC 给 `TITLE`，MP4 给 `title`），
/// 因此一律按**小写**比对。空串与纯空白当作"没有这个标签"。
fn parse_tags_json(bytes: &[u8]) -> HpResult<AudioTags> {
    let value: serde_json::Value = serde_json::from_slice(bytes)
        .map_err(|e| HpError::Io(format!("解析 ffprobe 标签 JSON 失败: {e}")))?;
    Ok(extract_tags_from_value(value.pointer("/format/tags")))
}

/// 歌词可能出现的标签名（不同来源的叫法差别很大，逐个试）。
const LYRICS_KEYS: &[&str] = &[
    "LYRICS",
    "lyrics",
    "Lyrics",
    "UNSYNCEDLYRICS",
    "unsyncedlyrics",
    "UNSYNCED LYRICS",
    "unsynced_lyrics",
    "SYNCEDLYRICS",
    "syncedlyrics",
    "LYRIC",
    "lyric",
    "LRC",
    "lrc",
];

/// 内嵌歌词上限（字符）。与 `.lrc` 的读取上限一致：正常歌词是几 KB 量级，
/// 上限只用来挡住"把整张专辑塞进标签"的异常文件。
const LYRICS_MAX_CHARS: usize = 200_000;

/// 从 `format_tags` 里取歌词。
///
/// 两条路径，先专名后兜底：
///
/// 1. [`LYRICS_KEYS`] 里的专名标签，值**就是** LRC 文本（微信/微云、网易云、
///    Foobar 等导出常见这种）；
/// 2. 值本身是一段 JSON（用户 2026-11-13 提到的 `[weiyun]` 文件就是这么存的），
///    从 `lyrics` / `lyric` / `lrc` 字段里取出字符串。
///
/// 认不出来就当没有——歌词是增强，不是播放的前提。
fn lyrics_of_tags(tags: Option<&serde_json::Value>) -> Option<String> {
    let tags = tags?;
    let map = tags.as_object()?;

    for key in LYRICS_KEYS {
        if let Some(text) = tag_text(map.get(*key)) {
            let text = text.trim_start_matches('\u{feff}').trim();
            if !text.is_empty() {
                return Some(truncate_chars(text, LYRICS_MAX_CHARS));
            }
        }
    }

    // 兜底：任何标签里塞了 JSON，就看它有没有 lyrics / lyric / lrc 字段。
    for (_, raw) in map {
        let Some(text) = tag_text(Some(raw)) else {
            continue;
        };
        let trimmed = text.trim();
        if !trimmed.starts_with('{') {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        for key in ["lyrics", "lyric", "lrc", "LRC"] {
            if let Some(found) = value.get(key).and_then(|v| v.as_str()) {
                let found = found.trim();
                if !found.is_empty() {
                    return Some(truncate_chars(found, LYRICS_MAX_CHARS));
                }
            }
        }
    }
    None
}

/// 标签值是字符串或字符串数组（Vorbis 允许多值），取第一条非空。
fn tag_text(raw: Option<&serde_json::Value>) -> Option<String> {
    let raw = raw?;
    let text = match raw {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Array(items) => items
            .iter()
            .find_map(|item| item.as_str())
            .unwrap_or_default()
            .to_string(),
        _ => return None,
    };
    (!text.trim().is_empty()).then_some(text)
}

/// 按**字符**截断（不能按字节切，中文会被切坏）。
fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    text.chars().take(max_chars).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_uppercase_and_lowercase_keys() {
        let upper = br#"{"format":{"tags":{"ARTIST":"DECO*27","TITLE":"Reunion"}}}"#;
        let tags = parse_tags_json(upper).expect("应能解析");
        assert_eq!(tags.title.as_deref(), Some("Reunion"));
        assert_eq!(tags.artist.as_deref(), Some("DECO*27"));

        let lower = br#"{"format":{"tags":{"title":"  Curtain Call  ","artist":"ACANE"}}}"#;
        let tags = parse_tags_json(lower).expect("应能解析");
        assert_eq!(
            tags.title.as_deref(),
            Some("Curtain Call"),
            "两侧空白要修掉"
        );
        assert_eq!(tags.artist.as_deref(), Some("ACANE"));
    }

    #[test]
    fn missing_or_blank_tags_are_none() {
        let none = parse_tags_json(br#"{"format":{}}"#).expect("应能解析");
        assert!(none.is_empty());

        let blank = br#"{"format":{"tags":{"TITLE":"   ","ARTIST":""}}}"#;
        assert!(parse_tags_json(blank).expect("应能解析").is_empty());
    }

    #[test]
    fn falls_back_to_album_artist() {
        let album = br#"{"format":{"tags":{"ALBUM_ARTIST":"Various","TITLE":"Track"}}}"#;
        let tags = parse_tags_json(album).expect("应能解析");
        assert_eq!(
            tags.artist.as_deref(),
            Some("Various"),
            "没有 artist 时用 album_artist 兜底"
        );
    }

    #[test]
    fn reads_lyrics_tag_text() {
        let json =
            br#"{"format":{"tags":{"TITLE":"half","LYRICS":"[00:02.50]first\n[00:07.50]second"}}}"#;
        let tags = parse_tags_json(json).expect("应能解析");
        let lyrics = tags.lyrics.expect("应读到歌词");
        assert!(lyrics.contains("[00:02.50]"), "歌词应是原样的 LRC 文本");
        assert!(lyrics.contains('\n'), "换行要保留");
    }

    #[test]
    fn reads_lyrics_from_json_tag() {
        let json = br#"{"format":{"tags":{"WEIYUN":"{\"lyrics\":\"[00:01.00]in json\"}"}}}"#;
        let tags = parse_tags_json(json).expect("应能解析");
        assert_eq!(tags.lyrics.as_deref(), Some("[00:01.00]in json"));
    }

    #[test]
    fn no_lyrics_is_none() {
        let json = br#"{"format":{"tags":{"TITLE":"x","COMMENT":"{not json"}}}"#;
        assert!(parse_tags_json(json).expect("应能解析").lyrics.is_none());
    }

    #[test]
    fn parses_album_and_duration_from_probe_json() {
        let json = r#"{
            "format": {
                "duration": "243.456",
                "tags": {
                    "TiTlE": "Night",
                    "ALBUM": "Midnight",
                    "artist": "Synth"
                }
            },
            "streams": [
                { "codec_type": "audio", "tags": { "LYRICS": "[00:01.00]la" } }
            ]
        }"#;
        let (tags, duration_ms) = parse_tags_from_probe_json(json);
        assert_eq!(tags.title.as_deref(), Some("Night"));
        assert_eq!(tags.artist.as_deref(), Some("Synth"));
        assert_eq!(tags.album.as_deref(), Some("Midnight"));
        assert_eq!(tags.lyrics.as_deref(), Some("[00:01.00]la"));
        assert_eq!(duration_ms, Some(243_456));

        let (empty, dur) = parse_tags_from_probe_json("{broken");
        assert!(empty.is_empty());
        assert_eq!(dur, None);
    }

    #[test]
    fn reads_tags_from_a_real_file_when_ffprobe_is_bundled() {
        let Some(ffprobe) = bundled_ffprobe() else {
            eprintln!("跳过：未找到捆绑 ffprobe");
            return;
        };
        let dir = tempfile::TempDir::new().expect("建临时目录");
        let audio = dir.path().join("tagged.m4a");
        // 用 ffmpeg 现造一个带 title/artist 的 m4a，避免依赖仓库外的素材。
        let Some(ffmpeg) = bundled_ffmpeg() else {
            eprintln!("跳过：未找到捆绑 ffmpeg");
            return;
        };
        let status = hidden_command(&ffmpeg)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-metadata",
                "title=测试曲名",
                "-metadata",
                "artist=测试艺人",
                "-c:a",
                "aac",
            ])
            .arg(&audio)
            .status()
            .expect("启动 ffmpeg 失败");
        assert!(status.success(), "生成测试音频失败");

        let tags = read_audio_tags(&audio, &ffprobe, Duration::from_secs(10)).expect("应读到标签");
        assert_eq!(tags.title.as_deref(), Some("测试曲名"));
        assert_eq!(tags.artist.as_deref(), Some("测试艺人"));
    }

    fn bundled_ffprobe() -> Option<std::path::PathBuf> {
        let cwd = std::env::current_dir().ok()?;
        let mut dir = cwd.as_path();
        loop {
            let candidate = dir.join("external-cli/ffmpeg/bin/ffprobe.exe");
            if candidate.exists() {
                return Some(candidate);
            }
            dir = dir.parent()?;
        }
    }

    fn bundled_ffmpeg() -> Option<std::path::PathBuf> {
        let cwd = std::env::current_dir().ok()?;
        let mut dir = cwd.as_path();
        loop {
            let candidate = dir.join("external-cli/ffmpeg/bin/ffmpeg.exe");
            if candidate.exists() {
                return Some(candidate);
            }
            dir = dir.parent()?;
        }
    }
}
