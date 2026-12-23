//! RAR / CBR 读取器（基于 `unrar` crate）。

use std::path::Path;

use hp_core::{HpError, HpResult};
use unrar::Archive;

use crate::image_ext::is_manga_image_name;
use crate::natural_sort::natural_cmp;

const MAX_IMAGE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct RarIndex {
    pub images: Vec<String>,
    pub encrypted: bool,
}

pub fn probe_rar(path: &Path) -> HpResult<RarIndex> {
    let mut archive = Archive::new(path)
        .open_for_listing()
        .map_err(|e| HpError::Io(format!("打开 RAR 压缩包失败: {e}")))?;

    let mut encrypted = false;
    let mut images = Vec::new();
    while let Some(header) = archive
        .read_header()
        .map_err(|e| HpError::Io(format!("读取 RAR 头失败: {e}")))?
    {
        let entry = header.entry();
        if entry.is_encrypted() {
            encrypted = true;
        }
        if entry.is_file() {
            let name = entry.filename.to_string_lossy().replace('\\', "/");
            if is_manga_image_name(&name) {
                images.push(name);
            }
        }
        archive = header
            .skip()
            .map_err(|e| HpError::Io(format!("跳过 RAR 条目失败: {e}")))?;
    }

    images.sort_by(|a, b| natural_cmp(a, b));
    Ok(RarIndex { images, encrypted })
}

pub fn read_rar_image(path: &Path, entry_name: &str) -> HpResult<Vec<u8>> {
    let target = entry_name.replace('\\', "/");
    let mut archive = Archive::new(path)
        .open_for_processing()
        .map_err(|e| HpError::Io(format!("打开 RAR 压缩包失败: {e}")))?;

    while let Some(header) = archive
        .read_header()
        .map_err(|e| HpError::Io(format!("读取 RAR 头失败: {e}")))?
    {
        let entry = header.entry();
        let name = entry.filename.to_string_lossy().replace('\\', "/");
        if entry.is_file() && name == target {
            if entry.is_encrypted() {
                return Err(HpError::InvalidArgument("加密压缩包不支持读取".into()));
            }
            let (bytes, _) = header
                .read()
                .map_err(|e| HpError::Io(format!("解压 RAR 图像失败: {e}")))?;
            if bytes.len() > MAX_IMAGE_BYTES {
                return Err(HpError::InvalidArgument("单张图像超过大小上限".into()));
            }
            return Ok(bytes);
        }
        archive = header
            .skip()
            .map_err(|e| HpError::Io(format!("跳过 RAR 条目失败: {e}")))?;
    }

    Err(HpError::NotFound(format!("RAR 内找不到图像: {entry_name}")))
}
