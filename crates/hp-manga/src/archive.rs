//! 统一压缩包探测与读取接口（ZIP/CBZ、7z/CB7、RAR/CBR）。

use std::path::Path;

use hp_core::{HpError, HpResult};

use crate::{rar_reader, sevenz_reader, zip_reader};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveKind {
    Zip,
    SevenZ,
    Rar,
}

impl ArchiveKind {
    pub fn from_path(path: &Path) -> Option<Self> {
        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
        match ext.as_str() {
            "zip" | "cbz" => Some(Self::Zip),
            "7z" | "cb7" => Some(Self::SevenZ),
            "rar" | "cbr" => Some(Self::Rar),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveProbeResult {
    pub kind: ArchiveKind,
    pub has_images: bool,
    pub image_count: usize,
    pub encrypted: bool,
    pub first_image_key: Option<String>,
}

pub fn probe_archive(path: &Path) -> HpResult<ArchiveProbeResult> {
    let kind = ArchiveKind::from_path(path)
        .ok_or_else(|| HpError::InvalidArgument("不支持的压缩包格式".into()))?;
    match kind {
        ArchiveKind::Zip => {
            let idx = zip_reader::probe_zip(path)?;
            let first = idx.entries.first().map(|e| e.name.clone());
            Ok(ArchiveProbeResult {
                kind,
                has_images: !idx.entries.is_empty(),
                image_count: idx.entries.len(),
                encrypted: idx.has_encrypted_entry,
                first_image_key: first,
            })
        }
        ArchiveKind::SevenZ => {
            let idx = sevenz_reader::probe_sevenz(path)?;
            let first = idx.images.first().cloned();
            Ok(ArchiveProbeResult {
                kind,
                has_images: !idx.images.is_empty(),
                image_count: idx.images.len(),
                encrypted: idx.encrypted,
                first_image_key: first,
            })
        }
        ArchiveKind::Rar => {
            let idx = rar_reader::probe_rar(path)?;
            let first = idx.images.first().cloned();
            Ok(ArchiveProbeResult {
                kind,
                has_images: !idx.images.is_empty(),
                image_count: idx.images.len(),
                encrypted: idx.encrypted,
                first_image_key: first,
            })
        }
    }
}

pub fn list_archive_images(path: &Path) -> HpResult<Vec<String>> {
    let kind = ArchiveKind::from_path(path)
        .ok_or_else(|| HpError::InvalidArgument("不支持的压缩包格式".into()))?;
    match kind {
        ArchiveKind::Zip => {
            let idx = zip_reader::probe_zip(path)?;
            if idx.has_encrypted_entry {
                return Err(HpError::InvalidArgument("加密压缩包不支持读取".into()));
            }
            Ok(idx.entries.into_iter().map(|e| e.name).collect())
        }
        ArchiveKind::SevenZ => {
            let idx = sevenz_reader::probe_sevenz(path)?;
            if idx.encrypted {
                return Err(HpError::InvalidArgument("加密压缩包不支持读取".into()));
            }
            Ok(idx.images)
        }
        ArchiveKind::Rar => {
            let idx = rar_reader::probe_rar(path)?;
            if idx.encrypted {
                return Err(HpError::InvalidArgument("加密压缩包不支持读取".into()));
            }
            Ok(idx.images)
        }
    }
}

pub fn read_archive_image(path: &Path, entry_name: &str) -> HpResult<Vec<u8>> {
    let kind = ArchiveKind::from_path(path)
        .ok_or_else(|| HpError::InvalidArgument("不支持的压缩包格式".into()))?;
    match kind {
        ArchiveKind::Zip => zip_reader::read_zip_image(path, entry_name),
        ArchiveKind::SevenZ => sevenz_reader::read_sevenz_image(path, entry_name),
        ArchiveKind::Rar => rar_reader::read_rar_image(path, entry_name),
    }
}
