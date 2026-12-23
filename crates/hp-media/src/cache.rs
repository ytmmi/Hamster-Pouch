//! 缩略图缓存：按内容哈希分目录存放缩略图文件（缓存位置属于实现期开放点）。
//!
//! **落盘格式按媒体类型分流**（用户 2026-10-08 口径：同像素、同质量下取体积更小的格式）：
//! 图片缩略图用 **WebP**，视频首帧缩略图仍用 **JPEG**。实测依据与取舍理由见
//! `docs/issues/0029` 与 `thumbnail` 模块文档。因此文件名后缀随媒体类型不同，
//! 但**分片目录相同**（都以内容哈希前 2 位分片），预览文件也共用该目录。

use std::path::{Path, PathBuf};

use hp_core::{HpError, HpResult, MediaType};

use crate::thumbnail::IMAGE_THUMB_MAX_DIM;

/// 缩略图落盘格式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThumbFormat {
    /// 图片缩略图：WebP（有损，经 ffmpeg 的 libwebp）。
    Webp,
    /// 视频首帧缩略图：JPEG。
    Jpeg,
    /// 音频**波形图**：PNG（`ffmpeg` 的 `showwavespic`，**背景透明**）。
    ///
    /// PNG 而不是 WebP/JPEG：波形图靠**透明背景**与主题配色共存
    /// （见 `waveform` 模块文档），两种有损格式都没有 alpha 通道可用。
    /// 体积也很小（实测 30 分钟音频 → 2.2 KB），无损 PNG 无需让位于有损压缩。
    WaveformPng,
}

impl ThumbFormat {
    /// 该格式的落盘扩展名。
    pub fn extension(self) -> &'static str {
        match self {
            ThumbFormat::Webp => "webp",
            ThumbFormat::Jpeg => "jpg",
            ThumbFormat::WaveformPng => "png",
        }
    }

    /// 某媒体类型在该缓存目录里的**缩略图**格式；文本 / PDF / 程序不生成缩略图，返回 `None`。
    ///
    /// **音频返回 [`ThumbFormat::WaveformPng`]**（2026-10-17 / D115）：音频从 D11 占位行
    /// 升级为完整索引后，网格单元里显示的就是这张**波形图**——它占据图片缩略图同一个
    /// 位置（`thumb.get` → `.mp-thumb`），因此属于"缩略图"这一格的格式。
    /// **但它不是内容的视觉缩略**：波形图由**音频内容**生成，与图片缩略图"缩小的原图"
    /// 是两种东西（详见 `waveform` 模块文档）。
    ///
    /// 文本（`text`）与 PDF（`pdf`）的"封面"都**不是**缩略图：
    /// - `epub` 的内嵌封面由 `hp_book` 解析后按原格式落到
    ///   [`ThumbnailCache::path_for_book_cover`]；`txt` 根本没有封面
    ///   （前端用文件名渲染文字封面）；
    /// - PDF 的封面是**第一页栅格化**出来的，由 `hp_pdf` 编码成 JPEG 后落到**同一个**
    ///   `path_for_book_cover`（`ext = "jpg"`）——它同样是"书的封面"，
    ///   不该另立一个缓存路径。
    ///
    /// 程序（`program`，D262）走**第三条路**：它没有内容哈希（目录哈希不可接受），
    /// 因此本函数对它恒为 `None`，图标落在
    /// [`ThumbnailCache::path_for_program_icon`]（按 `file_id` 命名）。
    /// 别把它接到这里来——那会让 `thumb.get` 拿一个空哈希去拼路径。
    pub fn for_media_type(media_type: MediaType) -> Option<Self> {
        match media_type {
            MediaType::Image => Some(ThumbFormat::Webp),
            MediaType::Video => Some(ThumbFormat::Jpeg),
            MediaType::Audio => Some(ThumbFormat::WaveformPng),
            MediaType::Text
            | MediaType::Pdf
            | MediaType::Program
            | MediaType::Archive
            | MediaType::Folder => None,
        }
    }
}

/// 缩略图缓存：`root/<前2位>/<content_hash>.<ext>`。
#[derive(Debug, Clone)]
pub struct ThumbnailCache {
    root: PathBuf,
}

/// 被替换的程序自定义封面在缓存区中的可清理记录（`cleanable-covers/*.cleanable.json`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanableCacheFile {
    pub path: PathBuf,
    pub file_name: String,
    pub program_id: String,
    pub marked_at: String,
    pub size: u64,
}

impl ThumbnailCache {
    /// 以 `root` 为缓存根目录创建缓存管理器。
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    /// 缓存根目录。
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// 某内容哈希的分片目录（前 2 位；哈希过短时归入 `xx`）。
    ///
    /// 所有格式共用同一分片目录——格式只影响文件名后缀。
    pub fn shard_dir(&self, content_hash: &str) -> PathBuf {
        let prefix = if content_hash.len() >= 2 {
            &content_hash[..2]
        } else {
            "xx"
        };
        self.root.join(prefix)
    }

    /// 某内容哈希、某格式的缩略图路径。
    pub fn path_for_format(&self, content_hash: &str, format: ThumbFormat) -> PathBuf {
        self.shard_dir(content_hash)
            .join(format!("{content_hash}.{}", format.extension()))
    }

    /// 图片缩略图路径（WebP）。
    pub fn path_for_image(&self, content_hash: &str) -> PathBuf {
        self.path_for_image_at(content_hash, IMAGE_THUMB_MAX_DIM)
    }

    /// 图片缩略图在**指定长边档**下的缓存路径（缺陷 0046：自适应分辨率）。
    ///
    /// 首档（[`IMAGE_THUMB_MAX_DIM`] = 320）沿用旧文件名 `<hash>.webp`——升级后既有
    /// 缓存文件直接命中，不会因为"新增了尺寸维度"就把整个缓存判废重算。
    /// 其它档写 `<hash>@<dim>.webp`，仍落在同一分片目录：`@` 在 Windows / macOS / Linux
    /// 文件名里都合法，且 `<hash>@480.webp` 与 `<hash>.preview.jpg`、`<hash>.bookmeta.json`
    /// 这类同前缀文件按 `@` / `.` 分隔得开，不会互相覆盖。
    ///
    /// 档位值来自 [`crate::image_thumb_dim_for`]（请求像素已吸附到档梯），
    /// 这里不做吸附——传入什么档就存什么档，文件名与内容一致。
    pub fn path_for_image_at(&self, content_hash: &str, dim: u32) -> PathBuf {
        let shard = self.shard_dir(content_hash);
        if dim <= IMAGE_THUMB_MAX_DIM {
            shard.join(format!("{content_hash}.webp"))
        } else {
            shard.join(format!("{content_hash}@{dim}.webp"))
        }
    }

    /// 视频首帧缩略图路径（JPEG）。
    pub fn path_for_video(&self, content_hash: &str) -> PathBuf {
        self.path_for_format(content_hash, ThumbFormat::Jpeg)
    }

    /// 音频**波形图**路径（PNG；2026-10-17 / D115）。
    ///
    /// 与缩略图同分片、同名不同后缀，互不冲突。
    pub fn path_for_audio(&self, content_hash: &str) -> PathBuf {
        self.path_for_format(content_hash, ThumbFormat::WaveformPng)
    }

    /// 某内容哈希对应的**全分辨率预览**路径（与缩略图同分片、同名不同后缀，
    /// 互不冲突；见 `preview.get` 命令与 `docs/issues/0019`）。
    ///
    /// 预览保持 JPEG：它是查看器 100% 检视用的原始尺寸图，与"缩略图格式"是两件事。
    pub fn path_for_preview(&self, content_hash: &str) -> PathBuf {
        self.shard_dir(content_hash)
            .join(format!("{content_hash}.preview.jpg"))
    }

    /// 电子书**内嵌封面**的缓存路径（`<hash>.cover.<ext>`）。
    ///
    /// 与缩略图同分片、同名不同后缀，互不冲突。`ext` 由 `hp_book` 按封面图片的
    /// magic bytes 给出（`jpg` / `png` / `gif` / `webp` / `bmp` / `svg`）——
    /// 这里**不转码**：封面是书的门面，原样保留原格式与原质量。
    pub fn path_for_book_cover(&self, content_hash: &str, ext: &str) -> PathBuf {
        self.shard_dir(content_hash)
            .join(format!("{content_hash}.cover.{ext}"))
    }

    /// 电子书**元数据缓存**路径（`<hash>.bookmeta.json`）。
    ///
    /// 缓存的是"解析一次 EPUB 才知道的东西"（作者 / 简介 / 封面扩展名）。
    /// 没有它，面板每次装载都要把整本 epub 读一遍并解压封面——一本书几十兆，
    /// 那点延迟在卡片网格里是看得见的。**内容以内容哈希为键**：文件一变，
    /// 哈希就变，旧缓存自然失效（与缩略图同一套失效口径）。
    pub fn path_for_book_meta(&self, content_hash: &str) -> PathBuf {
        self.shard_dir(content_hash)
            .join(format!("{content_hash}.bookmeta.json"))
    }

    /// 电子书**目录缓存**路径（`<hash>.booktoc.json`）。
    ///
    /// 目录是"扫一遍全书才知道"的东西：纯文本要逐块读盘、逐行套小说章节规则
    /// （实测 24 MB 的书 release 下 60–130 ms，dev 构建下 0.4–1.1 s），
    /// EPUB 要解 nav / NCX。**同一本书第二次打开目录是逐字不变的**，
    /// 所以按内容哈希落盘复用——与元数据同一套失效口径（文件一变哈希就变）。
    ///
    /// 记录里另带一个**规则版本号**：`TOC_MAX_ENTRIES` 或标题识别规则演进时，
    /// 旧缓存不会因为文件没变就永远命中，版本号对不上即重扫。
    pub fn path_for_book_toc(&self, content_hash: &str) -> PathBuf {
        self.shard_dir(content_hash)
            .join(format!("{content_hash}.booktoc.json"))
    }

    /// 电子书**正文插图**的缓存路径（`<hash>.book-<章节>-<序号>.<ext>`）。
    ///
    /// EPUB 的章节正文里可能有插图（实测语料 22/22 本都有，共 420 个 `<img>`），
    /// 它们要落盘才能交给前端 `convertFileSrc` 渲染。与封面/元数据**同分片、
    /// 同名不同后缀**，因此互不冲突，且同一本书第二次打开直接命中缓存。
    ///
    /// 序号是**章内**的图片序号（同一章里第几张），章节号是 spine 序号——
    /// 两者一起保证同一本书内不重名。
    pub fn path_for_book_content_image(
        &self,
        content_hash: &str,
        section: u32,
        index: usize,
        ext: &str,
    ) -> PathBuf {
        self.shard_dir(content_hash)
            .join(format!("{content_hash}.book-{section}-{index}.{ext}"))
    }

    /// 音频**内嵌封面**的缓存路径（`<hash>.audio-cover.jpg`）。
    ///
    /// 封面是从音频容器里解出来的，每首歌只解一次：解一次要起一个 ffmpeg 子进程
    /// （读整段容器头 + 解一帧图），播放器每次切换歌曲都重解是不可接受的开销。
    /// 与波形图/缩略图同一套失效口径——**内容哈希是键**，文件一变哈希就变。
    pub fn path_for_audio_cover(&self, content_hash: &str) -> PathBuf {
        self.shard_dir(content_hash)
            .join(format!("{content_hash}.audio-cover.jpg"))
    }

    /// 音频**无内嵌封面**的标记路径（`<hash>.audio-cover.none`）。
    ///
    /// 没有封面是常态（实测语料里大量 mp3 只带 ID3 文本标签），不落这个标记的话，
    /// 每打开一次播放器就要为同一首歌再起一次 ffmpeg 去证明"它确实没有封面"——
    /// 拿不到图是**确定性的结论**，值得缓存。空文件即为标记（内容无意义）。
    pub fn path_for_audio_cover_missing(&self, content_hash: &str) -> PathBuf {
        self.shard_dir(content_hash)
            .join(format!("{content_hash}.audio-cover.none"))
    }

    /// 删除某内容哈希对应的**全部**缓存产物，返回删掉的文件数。
    ///
    /// 为什么按"文件名前缀"扫分片目录、而不是逐个 `path_for_*` 列路径：同一哈希的产物形态
    /// 会随功能增加（缩略图各档 `@dim`、预览、波形、封面、元数据、目录、正文插图……），
    /// 逐个列举必然漏掉后加的那一种，而漏掉的正是"排除之后还赖在磁盘上的大文件"。
    /// 分片目录里每个文件名都以 `<hash>` 开头（见各 `path_for_*`），前缀匹配就是这条
    /// 不变式的直接表达。
    ///
    /// 删除单文件失败**吞掉**：缓存是纯可再生数据，删不掉只是浪费磁盘；反过来因为一个
    /// 被占用的文件就让整个排除操作报错，用户会看到"排除成功但缩略图还在"。
    /// 分片目录清空后顺手删掉（失败忽略），免得反复排除/恢复在缓存根留下成片空目录。
    pub fn purge_hash(&self, content_hash: &str) -> u64 {
        if content_hash.is_empty() {
            return 0;
        }
        let dir = self.shard_dir(content_hash);
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return 0;
        };
        let dotted = format!("{content_hash}.");
        let at = format!("{content_hash}@");
        let mut removed = 0u64;
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                continue;
            };
            if !(name.starts_with(&dotted) || name.starts_with(&at)) {
                continue;
            }
            if std::fs::remove_file(entry.path()).is_ok() {
                removed += 1;
            }
        }
        let _ = std::fs::remove_dir(&dir);
        removed
    }

    /// **程序图标**的缓存路径（`<key[0..2]>/<key>.program-icon.webp`；2026-12-08 / D262）。
    ///
    /// 与上面所有 `path_for_*` 的**根本区别**：`key` 是 `files.id`（UUID），**不是内容哈希**。
    /// 程序行没有内容哈希——算它意味着把整个目录读一遍（规划 §3.2 ⑦ 实测单个游戏可达
    /// GB 级）。UUID 在重扫时会被复用（`scanner.rs` 的 id 复用），因此"同一个程序重扫后
    /// 图标仍命中"这条性质成立。
    ///
    /// 名字里带 `.program-icon.` 这一段是有意的：`purge_hash` 按 `<hash>.` 前缀扫分片目录，
    /// 而程序图标**不以任何内容哈希开头**，所以两者天然互不误删（卸载源时按
    /// `programs.file_id` 逐个清理，见 `purge_program_icons`）。
    pub fn path_for_program_icon(&self, program_key: &str) -> PathBuf {
        self.shard_dir(program_key)
            .join(format!("{program_key}.program-icon.webp"))
    }

    /// 删除某**程序**（按 `file_id`）的图标缓存，返回删掉的文件数。
    ///
    /// `purge_hash` 只看内容哈希前缀，管不到这一条——两者是**两条独立的键**，
    /// 这也是本函数存在的唯一理由（卸载源时两张表都要清）。
    pub fn purge_program_icon(&self, program_key: &str) -> u64 {
        if program_key.is_empty() {
            return 0;
        }
        let dir = self.shard_dir(program_key);
        let path = self.path_for_program_icon(program_key);
        let removed = u64::from(std::fs::remove_file(&path).is_ok());
        // 分片目录里若无别的产物则顺手删掉（失败忽略，与 `purge_hash` 同口径）。
        let _ = std::fs::remove_dir(&dir);
        removed
    }

    /// 被替换的自定义程序封面缓存目录（`<thumb_root>/cleanable-covers/`）。
    pub fn cleanable_covers_dir(&self) -> PathBuf {
        self.root.join("cleanable-covers")
    }

    /// 将被替换/废弃的程序自定义封面移入缓存目录并写入 `.cleanable.json` 标记文件，
    /// 使其作为可被清理的缓存文件被追踪与回收。
    pub fn mark_cleanable_program_cover(
        &self,
        src_path: &Path,
        program_key: &str,
        file_name: &str,
    ) -> HpResult<Option<PathBuf>> {
        let trimmed = file_name.trim();
        if trimmed.is_empty() || !src_path.is_file() {
            return Ok(None);
        }
        let dir = self.cleanable_covers_dir();
        std::fs::create_dir_all(&dir)
            .map_err(|e| HpError::Io(format!("创建可清理封面缓存目录失败: {e}")))?;

        let mut target_name = trimmed.to_string();
        let mut target = dir.join(&target_name);
        if target.exists() {
            let suffix = hp_core::time::now_iso().replace([':', '-', '.'], "");
            let (stem, ext) = match trimmed.rsplit_once('.') {
                Some((s, e)) => (s, Some(e)),
                None => (trimmed, None),
            };
            let mut idx = 0u32;
            loop {
                target_name = match ext {
                    Some(e) if idx == 0 => format!("{stem}.{suffix}.{e}"),
                    Some(e) => format!("{stem}.{suffix}.{idx}.{e}"),
                    None if idx == 0 => format!("{stem}.{suffix}"),
                    None => format!("{stem}.{suffix}.{idx}"),
                };
                target = dir.join(&target_name);
                if !target.exists() {
                    break;
                }
                idx += 1;
            }
        }

        // 注意：hp-media 结构门禁要求 `std::fs::rename` 只出现在 `thumbnail/atomic.rs`，
        // 这里用 copy + remove_file 迁移文件并保证跨卷也安全。
        std::fs::copy(src_path, &target)
            .map_err(|e| HpError::Io(format!("归档可清理封面缓存失败: {e}")))?;
        let _ = std::fs::remove_file(src_path);

        let marker_path = dir.join(format!("{target_name}.cleanable.json"));
        let marker = serde_json::json!({
            "kind": "program_custom_cover",
            "programId": program_key,
            "fileName": target_name,
            "originalName": trimmed,
            "markedAt": hp_core::time::now_iso(),
            "cleanable": true,
        });
        let bytes = serde_json::to_vec_pretty(&marker)
            .map_err(|e| HpError::Io(format!("序列化可清理封面标记失败: {e}")))?;
        std::fs::write(&marker_path, bytes)
            .map_err(|e| HpError::Io(format!("写入可清理封面标记失败: {e}")))?;

        Ok(Some(target))
    }

    /// 列出所有已标记为可清理的程序自定义封面缓存文件。
    pub fn list_cleanable_program_covers(&self) -> Vec<CleanableCacheFile> {
        let dir = self.cleanable_covers_dir();
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for entry in entries.flatten() {
            let marker_name = entry.file_name();
            let Some(marker_str) = marker_name.to_str() else {
                continue;
            };
            if !marker_str.ends_with(".cleanable.json") {
                continue;
            }
            let Ok(raw) = std::fs::read(entry.path()) else {
                continue;
            };
            let Ok(val) = serde_json::from_slice::<serde_json::Value>(&raw) else {
                continue;
            };
            if val.get("cleanable").and_then(|v| v.as_bool()) != Some(true) {
                continue;
            }
            let Some(file_name) = val
                .get("fileName")
                .and_then(|v| v.as_str())
                .map(str::to_string)
            else {
                continue;
            };
            let file_path = dir.join(&file_name);
            if !file_path.is_file() {
                continue;
            }
            let size = std::fs::metadata(&file_path).map(|m| m.len()).unwrap_or(0);
            let program_id = val
                .get("programId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let marked_at = val
                .get("markedAt")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            out.push(CleanableCacheFile {
                path: file_path,
                file_name,
                program_id,
                marked_at,
                size,
            });
        }
        out.sort_by(|a, b| a.file_name.cmp(&b.file_name));
        out
    }

    /// 清理所有已标记的可清理程序自定义封面及其 `.cleanable.json` 标记文件，返回清理的封面数。
    pub fn purge_cleanable_program_covers(&self) -> u64 {
        let dir = self.cleanable_covers_dir();
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return 0;
        };
        let mut removed = 0u64;
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name();
            let is_marker = name
                .to_str()
                .is_some_and(|s| s.ends_with(".cleanable.json"));
            if std::fs::remove_file(&path).is_ok() && !is_marker {
                removed += 1;
            }
        }
        let _ = std::fs::remove_dir(&dir);
        removed
    }

    /// 确保缓存根目录存在。
    pub fn ensure_dir(&self) -> HpResult<()> {
        std::fs::create_dir_all(&self.root)
            .map_err(|e| HpError::Io(format!("创建缩略图缓存目录失败: {e}")))
    }

    /// 确保某内容哈希对应的缩略图父目录存在。
    pub fn ensure_dir_for(&self, content_hash: &str) -> HpResult<()> {
        std::fs::create_dir_all(self.shard_dir(content_hash))
            .map_err(|e| HpError::Io(format!("创建缩略图子目录失败: {e}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_thumbnail_is_webp() {
        let cache = ThumbnailCache::new("C:/tmp/thumbs");
        let p = cache.path_for_image("abcdef0123456789");
        assert_eq!(p, PathBuf::from("C:/tmp/thumbs/ab/abcdef0123456789.webp"));
    }

    #[test]
    fn video_thumbnail_is_jpeg() {
        let cache = ThumbnailCache::new("C:/tmp/thumbs");
        let p = cache.path_for_video("abcdef0123456789");
        assert_eq!(p, PathBuf::from("C:/tmp/thumbs/ab/abcdef0123456789.jpg"));
    }

    /// 档梯命名（缺陷 0046）：首档沿用旧名（兼容既有缓存），其它档带 `@dim`。
    #[test]
    fn image_thumbnail_path_carries_dim_above_base() {
        let cache = ThumbnailCache::new("C:/tmp/thumbs");
        assert_eq!(
            cache.path_for_image_at("abcdef0123456789", 320),
            PathBuf::from("C:/tmp/thumbs/ab/abcdef0123456789.webp")
        );
        assert_eq!(
            cache.path_for_image_at("abcdef0123456789", 960),
            PathBuf::from("C:/tmp/thumbs/ab/abcdef0123456789@960.webp")
        );
        // 旧入口与新入口在首档必须给出**同一个路径**，否则升级后缓存全废。
        assert_eq!(
            cache.path_for_image("abcdef0123456789"),
            cache.path_for_image_at("abcdef0123456789", 320)
        );
    }

    #[test]
    fn format_follows_media_type() {
        assert_eq!(
            ThumbFormat::for_media_type(MediaType::Image),
            Some(ThumbFormat::Webp)
        );
        assert_eq!(
            ThumbFormat::for_media_type(MediaType::Video),
            Some(ThumbFormat::Jpeg)
        );
        // 音频（2026-10-17 / D115）：占位行升级后，它在这一格显示的是**波形图**
        // （PNG，背景透明）。**是 PNG 不是 WebP/JPEG**：两种有损格式都没有 alpha，
        // 而透明背景正是"一张图配三套主题"的前提（见 `waveform` 模块文档）。
        assert_eq!(
            ThumbFormat::for_media_type(MediaType::Audio),
            Some(ThumbFormat::WaveformPng)
        );
        assert_eq!(ThumbFormat::WaveformPng.extension(), "png");
        // 文本没有"缩略图"：epub 封面走 `path_for_book_cover`，txt 走前端文字封面。
        assert_eq!(ThumbFormat::for_media_type(MediaType::Text), None);
        assert_eq!(ThumbFormat::for_media_type(MediaType::Pdf), None);
    }

    #[test]
    fn audio_waveform_shares_shard_but_not_file() {
        // 波形图与图片/视频缩略图**同分片、不同文件**：内容哈希相同的图片与音频
        // （理论上可能，比如同一个哈希前缀）不会互相覆盖。
        let cache = ThumbnailCache::new("C:/tmp/thumbs");
        let audio = cache.path_for_audio("abcdef0123456789");
        assert_eq!(
            audio,
            PathBuf::from("C:/tmp/thumbs/ab/abcdef0123456789.png")
        );
        let img = cache.path_for_image("abcdef0123456789");
        let vid = cache.path_for_video("abcdef0123456789");
        assert_eq!(audio.parent(), img.parent(), "三种格式共用分片目录");
        assert_ne!(audio, img, "波形图与图片缩略图不得共用同一缓存文件");
        assert_ne!(audio, vid, "波形图与视频缩略图不得共用同一缓存文件");
    }

    #[test]
    fn book_cover_shares_shard_but_not_file() {
        let cache = ThumbnailCache::new("C:/tmp/thumbs");
        let cover = cache.path_for_book_cover("abcdef0123456789", "png");
        let thumb = cache.path_for_image("abcdef0123456789");
        assert_eq!(
            cover,
            PathBuf::from("C:/tmp/thumbs/ab/abcdef0123456789.cover.png")
        );
        assert_eq!(cover.parent(), thumb.parent(), "封面与缩略图共用分片目录");
        assert_ne!(cover, thumb, "封面与缩略图不得共用同一缓存文件");
    }

    #[test]
    fn book_toc_shares_shard_but_not_file() {
        // 目录缓存与封面 / 元数据 / 插图**同分片、不同文件**：同一本书的四种缓存
        // 各自独立，不会互相覆盖。
        let cache = ThumbnailCache::new("C:/tmp/thumbs");
        let toc = cache.path_for_book_toc("abcdef0123456789");
        assert_eq!(
            toc,
            PathBuf::from("C:/tmp/thumbs/ab/abcdef0123456789.booktoc.json")
        );
        assert_eq!(
            toc.parent(),
            cache.path_for_book_meta("abcdef0123456789").parent(),
            "目录与元数据共用分片目录"
        );
        assert_ne!(toc, cache.path_for_book_meta("abcdef0123456789"));
        assert_ne!(toc, cache.path_for_book_cover("abcdef0123456789", "png"));
        assert_ne!(toc, cache.path_for_image("abcdef0123456789"));
    }

    #[test]
    fn formats_share_shard_but_not_file() {
        let cache = ThumbnailCache::new("C:/tmp/thumbs");
        let img = cache.path_for_image("abcdef0123456789");
        let vid = cache.path_for_video("abcdef0123456789");
        assert_eq!(img.parent(), vid.parent(), "两种格式共用分片目录");
        assert_ne!(img, vid, "两种格式不得共用同一缓存文件");
    }

    #[test]
    fn preview_path_shares_shard_but_has_own_name() {
        let cache = ThumbnailCache::new("C:/tmp/thumbs");
        let thumb = cache.path_for_image("abcdef0123456789");
        let preview = cache.path_for_preview("abcdef0123456789");
        assert_eq!(
            preview,
            PathBuf::from("C:/tmp/thumbs/ab/abcdef0123456789.preview.jpg")
        );
        assert_ne!(thumb, preview, "预览与缩略图不得共用同一缓存文件");
    }

    #[test]
    fn short_hash_uses_fallback() {
        let cache = ThumbnailCache::new("C:/tmp/thumbs");
        let p = cache.path_for_image("a");
        assert_eq!(p, PathBuf::from("C:/tmp/thumbs/xx/a.webp"));
    }

    #[test]
    fn cleanable_program_cover_marks_lists_and_purges() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
        let user_dir = tmp.path().join("user_covers");
        std::fs::create_dir_all(&user_dir).unwrap();
        let old_cover = user_dir.join("program-p1-abcd1234.png");
        std::fs::write(&old_cover, b"fake-png-bytes").unwrap();

        let moved = cache
            .mark_cleanable_program_cover(&old_cover, "p1", "program-p1-abcd1234.png")
            .expect("mark cleanable")
            .expect("should return path");
        assert!(!old_cover.exists(), "原自定义封面应从 user_covers 移出");
        assert!(moved.is_file(), "归档后的缓存文件应存在");
        assert!(
            cache
                .cleanable_covers_dir()
                .join("program-p1-abcd1234.png.cleanable.json")
                .is_file(),
            "应写入 .cleanable.json 标记文件"
        );

        let listed = cache.list_cleanable_program_covers();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].program_id, "p1");
        assert_eq!(listed[0].file_name, "program-p1-abcd1234.png");
        assert_eq!(listed[0].size, 14);

        let purged = cache.purge_cleanable_program_covers();
        assert_eq!(purged, 1);
        assert!(cache.list_cleanable_program_covers().is_empty());
        assert!(!moved.exists());
    }
}
