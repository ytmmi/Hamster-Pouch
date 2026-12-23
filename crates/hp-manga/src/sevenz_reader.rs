//! 7z / CB7 读取器（基于纯 Rust `sevenz-rust2`）。

use std::io::Read;
use std::path::Path;

use hp_core::{HpError, HpResult};
use sevenz_rust2::{ArchiveReader, Password};

use crate::image_ext::is_manga_image_name;
use crate::natural_sort::natural_cmp;

const MAX_IMAGE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct SevenzIndex {
    pub images: Vec<String>,
    pub encrypted: bool,
}

pub fn probe_sevenz(path: &Path) -> HpResult<SevenzIndex> {
    let reader = match ArchiveReader::open(path, Password::empty()) {
        Ok(r) => r,
        Err(err) => {
            let msg = err.to_string().to_ascii_lowercase();
            if msg.contains("password") || msg.contains("encrypt") || msg.contains("cipher") {
                return Ok(SevenzIndex {
                    images: Vec::new(),
                    encrypted: true,
                });
            }
            return Err(HpError::Io(format!("打开 7z 压缩包失败: {err}")));
        }
    };

    let mut encrypted = false;
    let mut images = Vec::new();
    for entry in &reader.archive().files {
        if entry.is_directory {
            continue;
        }
        let name = entry.name.replace('\\', "/");
        if entry.has_stream && entry.compressed_size == 0 && entry.size > 0 {
            // 某些版本不直接暴露暗号位，若后续读取报密码错误也会拦截。
        }
        if is_manga_image_name(&name) {
            images.push(name);
        }
    }
    if reader.archive().is_solid && images.is_empty() {
        encrypted = false;
    }
    images.sort_by(|a, b| natural_cmp(a, b));
    Ok(SevenzIndex { images, encrypted })
}

pub fn read_sevenz_image(path: &Path, entry_name: &str) -> HpResult<Vec<u8>> {
    let mut reader = ArchiveReader::open(path, Password::empty())
        .map_err(|e| HpError::Io(format!("打开 7z 压缩包失败: {e}")))?;
    let mut found: Option<Vec<u8>> = None;
    let target = entry_name.replace('\\', "/");
    reader
        .for_each_entries(|entry, data_reader| {
            let name = entry.name.replace('\\', "/");
            if name == target && !entry.is_directory {
                let mut buf = Vec::new();
                data_reader
                    .take((MAX_IMAGE_BYTES + 1) as u64)
                    .read_to_end(&mut buf)?;
                found = Some(buf);
                return Ok(false);
            }
            Ok(true)
        })
        .map_err(|e| HpError::Io(format!("读取 7z 图像失败: {e}")))?;

    match found {
        Some(bytes) if bytes.len() <= MAX_IMAGE_BYTES => Ok(bytes),
        Some(_) => Err(HpError::InvalidArgument("单张图像超过大小上限".into())),
        None => Err(HpError::NotFound(format!("7z 内找不到图像: {entry_name}"))),
    }
}
