//! ZIP / CBZ 只读读取器（按需区间读 + 加密条目检测）。
//!
//! 只读取 EOCD 与中央目录建立索引；单页解压仅定位读取对应条目的压缩字节。

use std::fs::File;
use std::io::Read;
use std::path::Path;

use flate2::read::DeflateDecoder;
use hp_core::{HpError, HpResult};

use crate::image_ext::is_manga_image_name;
use crate::natural_sort::natural_cmp;

const LOCAL_SIG: u32 = 0x0403_4b50;
const CENTRAL_SIG: u32 = 0x0201_4b50;
const EOCD_SIG: u32 = 0x0605_4b50;

const METHOD_STORED: u16 = 0;
const METHOD_DEFLATE: u16 = 8;

const FLAG_ENCRYPTED: u16 = 0x0001;

const EOCD_MIN_LEN: usize = 22;
const MAX_COMMENT_LEN: usize = 0xffff;
const EOCD_WINDOW: usize = EOCD_MIN_LEN + MAX_COMMENT_LEN;
const MAX_IMAGE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct ZipImageEntry {
    pub name: String,
    pub method: u16,
    pub encrypted: bool,
    pub compressed_size: u64,
    pub uncompressed_size: u64,
    pub local_header_offset: u64,
}

#[derive(Debug, Clone)]
pub struct ZipIndex {
    pub entries: Vec<ZipImageEntry>,
    pub has_encrypted_entry: bool,
}

fn read_at(file: &File, buf: &mut [u8], offset: u64) -> std::io::Result<usize> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileExt;
        file.read_at(buf, offset)
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileExt;
        file.seek_read(buf, offset)
    }
    #[cfg(not(any(unix, windows)))]
    {
        use std::io::{Seek, SeekFrom};
        let mut f = file;
        f.seek(SeekFrom::Start(offset))?;
        f.read(buf)
    }
}

fn read_exact_at(file: &File, offset: u64, len: usize) -> HpResult<Vec<u8>> {
    let mut buf = vec![0u8; len];
    let mut done = 0usize;
    while done < len {
        let n = read_at(file, &mut buf[done..], offset + done as u64)
            .map_err(|e| HpError::Io(format!("读取压缩包失败: {e}")))?;
        if n == 0 {
            return Err(HpError::Io("压缩包意外截断".into()));
        }
        done += n;
    }
    Ok(buf)
}

fn u16_le(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}

fn u32_le(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

fn parse_index(file: &File) -> HpResult<ZipIndex> {
    let file_len = file
        .metadata()
        .map_err(|e| HpError::Io(format!("读取压缩包元信息失败: {e}")))?
        .len();
    if file_len < EOCD_MIN_LEN as u64 {
        return Err(HpError::InvalidArgument("不是有效的 ZIP 压缩包".into()));
    }
    let tail_len = (file_len.min(EOCD_WINDOW as u64)) as usize;
    let tail_off = file_len - tail_len as u64;
    let tail = read_exact_at(file, tail_off, tail_len)?;

    let mut eocd_pos = None;
    let max_start = tail.len() - EOCD_MIN_LEN;
    for i in (0..=max_start).rev() {
        if u32_le(&tail, i) == EOCD_SIG {
            eocd_pos = Some(i);
            break;
        }
    }
    let Some(pos) = eocd_pos else {
        return Err(HpError::InvalidArgument(
            "未找到 ZIP 中央目录结束记录".into(),
        ));
    };
    let eocd = &tail[pos..];
    let cd_size = u32_le(eocd, 12) as u64;
    let cd_offset = u32_le(eocd, 16) as u64;
    let entry_count = u16_le(eocd, 10) as usize;
    if cd_offset == 0xffff_ffff || cd_size == 0xffff_ffff || entry_count == 0xffff {
        return Err(HpError::InvalidArgument("暂不支持 ZIP64 压缩包".into()));
    }
    if cd_offset + cd_size > file_len {
        return Err(HpError::InvalidArgument("ZIP 中央目录越界".into()));
    }

    let cd = read_exact_at(file, cd_offset, cd_size as usize)?;
    let mut cursor = 0usize;
    let mut entries = Vec::new();
    let mut has_encrypted_entry = false;

    for _ in 0..entry_count {
        if cursor + 46 > cd.len() || u32_le(&cd, cursor) != CENTRAL_SIG {
            break;
        }
        let flags = u16_le(&cd, cursor + 8);
        let method = u16_le(&cd, cursor + 10);
        let compressed_size = u32_le(&cd, cursor + 20) as u64;
        let uncompressed_size = u32_le(&cd, cursor + 24) as u64;
        let name_len = u16_le(&cd, cursor + 28) as usize;
        let extra_len = u16_le(&cd, cursor + 30) as usize;
        let comment_len = u16_le(&cd, cursor + 32) as usize;
        let local_header_offset = u32_le(&cd, cursor + 42) as u64;

        let name_start = cursor + 46;
        let name_end = name_start + name_len;
        if name_end > cd.len() {
            break;
        }
        let raw_name = String::from_utf8_lossy(&cd[name_start..name_end]).replace('\\', "/");
        cursor = name_end + extra_len + comment_len;

        if raw_name.ends_with('/') {
            continue;
        }
        let encrypted = (flags & FLAG_ENCRYPTED) != 0;
        if encrypted {
            has_encrypted_entry = true;
        }
        if is_manga_image_name(&raw_name) {
            entries.push(ZipImageEntry {
                name: raw_name,
                method,
                encrypted,
                compressed_size,
                uncompressed_size,
                local_header_offset,
            });
        }
    }

    entries.sort_by(|a, b| natural_cmp(&a.name, &b.name));
    Ok(ZipIndex {
        entries,
        has_encrypted_entry,
    })
}

pub fn probe_zip(path: &Path) -> HpResult<ZipIndex> {
    let file = File::open(path).map_err(|e| HpError::NotFound(format!("打开压缩包失败: {e}")))?;
    parse_index(&file)
}

pub fn read_zip_image(path: &Path, entry_name: &str) -> HpResult<Vec<u8>> {
    let file = File::open(path).map_err(|e| HpError::NotFound(format!("打开压缩包失败: {e}")))?;
    let index = parse_index(&file)?;
    let entry = index
        .entries
        .iter()
        .find(|e| e.name == entry_name)
        .ok_or_else(|| HpError::NotFound(format!("压缩包内找不到图像: {entry_name}")))?;
    if entry.encrypted {
        return Err(HpError::InvalidArgument("加密压缩包不支持读取".into()));
    }
    let lfh = read_exact_at(&file, entry.local_header_offset, 30)?;
    if u32_le(&lfh, 0) != LOCAL_SIG {
        return Err(HpError::Io("ZIP 本地文件头签名无效".into()));
    }
    let name_len = u16_le(&lfh, 26) as u64;
    let extra_len = u16_le(&lfh, 28) as u64;
    let data_off = entry.local_header_offset + 30 + name_len + extra_len;
    let raw = read_exact_at(&file, data_off, entry.compressed_size as usize)?;

    match entry.method {
        METHOD_STORED => {
            if raw.len() > MAX_IMAGE_BYTES {
                return Err(HpError::InvalidArgument("单张图像超过大小上限".into()));
            }
            Ok(raw)
        }
        METHOD_DEFLATE => {
            let mut decoder = DeflateDecoder::new(raw.as_slice());
            let mut out = Vec::new();
            decoder
                .by_ref()
                .take((MAX_IMAGE_BYTES + 1) as u64)
                .read_to_end(&mut out)
                .map_err(|e| HpError::Io(format!("解压 ZIP 图像失败: {e}")))?;
            if out.len() > MAX_IMAGE_BYTES {
                return Err(HpError::InvalidArgument("单张图像超过大小上限".into()));
            }
            Ok(out)
        }
        other => Err(HpError::InvalidArgument(format!(
            "不支持的 ZIP 压缩方式: {other}"
        ))),
    }
}
