//! 文件夹漫画探测与章节聚合（A2 裁决：直接含图目录自动标漫画；手动标父目录聚合子章节）。

use std::path::{Path, PathBuf};

use hp_core::{HpError, HpResult};

use crate::archive::probe_archive;
use crate::image_ext::{is_manga_archive_path, is_manga_image_path};
use crate::natural_sort::natural_cmp;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChapterKind {
    Folder,
    Archive,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChapterEntry {
    /// 相对于作品根目录的路径（正斜杠分隔）。
    pub key: String,
    pub title: String,
    pub kind: ChapterKind,
    pub page_count: usize,
    pub cover_hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderProbeResult {
    pub direct_image_count: usize,
    pub first_image: Option<String>,
    pub chapters: Vec<ChapterEntry>,
}

/// 列出某个目录下**直接**包含的图像文件名（自然排序）。
pub fn list_folder_images(dir: &Path) -> HpResult<Vec<String>> {
    let read =
        std::fs::read_dir(dir).map_err(|e| HpError::NotFound(format!("读取目录失败: {e}")))?;
    let mut names = Vec::new();
    for entry in read.flatten() {
        let p = entry.path();
        if p.is_file() && is_manga_image_path(&p) {
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                if !name.starts_with("._") {
                    names.push(name.to_string());
                }
            }
        }
    }
    names.sort_by(|a, b| natural_cmp(a, b));
    Ok(names)
}

/// 探测文件夹：同时检查直接图像与一层子章节（子图像文件夹 / 子无加密含图压缩包）。
pub fn probe_folder(dir: &Path) -> HpResult<FolderProbeResult> {
    let direct = list_folder_images(dir)?;
    let read =
        std::fs::read_dir(dir).map_err(|e| HpError::NotFound(format!("读取目录失败: {e}")))?;
    let mut chapters = Vec::new();
    for entry in read.flatten() {
        let p = entry.path();
        let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if p.is_dir() {
            if let Ok(imgs) = list_folder_images(&p) {
                if !imgs.is_empty() {
                    chapters.push(ChapterEntry {
                        key: name.to_string(),
                        title: name.to_string(),
                        kind: ChapterKind::Folder,
                        page_count: imgs.len(),
                        cover_hint: imgs.first().map(|img| format!("{name}/{img}")),
                    });
                }
            }
        } else if p.is_file() && is_manga_archive_path(&p) {
            if let Ok(info) = probe_archive(&p) {
                if info.has_images && !info.encrypted {
                    let title = p
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or(name)
                        .to_string();
                    chapters.push(ChapterEntry {
                        key: name.to_string(),
                        title,
                        kind: ChapterKind::Archive,
                        page_count: info.image_count,
                        cover_hint: info.first_image_key,
                    });
                }
            }
        }
    }
    chapters.sort_by(|a, b| natural_cmp(&a.title, &b.title));
    Ok(FolderProbeResult {
        direct_image_count: direct.len(),
        first_image: direct.first().cloned(),
        chapters,
    })
}

/// 列出目录的直接子章节列表（自然排序）。
pub fn list_folder_chapters(dir: &Path) -> HpResult<Vec<ChapterEntry>> {
    Ok(probe_folder(dir)?.chapters)
}

/// 安全拼接章节相对路径，防止 `..` 路径穿越。
pub fn resolve_chapter_path(root: &Path, key: &str) -> HpResult<PathBuf> {
    if key.contains("..") || key.starts_with('/') || key.starts_with('\\') {
        return Err(HpError::InvalidArgument("非法的章节路径".into()));
    }
    Ok(root.join(key))
}
