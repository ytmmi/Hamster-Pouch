//! PDF 漫画源桥接：委托 `hp-pdf` 完成页数探测与逐页栅格化。

use std::path::Path;

use hp_core::{HpError, HpResult};

/// 读取 PDF 总页数（作为漫画页数）。
pub fn probe_pdf_page_count(path: &Path) -> HpResult<usize> {
    let pdf = hp_pdf::open_pdf_file(path)?
        .ok_or_else(|| HpError::Io("无法打开 PDF 文件（可能已加密或已损坏）".into()))?;
    Ok(hp_pdf::page_count(&pdf))
}

/// 栅格化 PDF 指定页（0-indexed）为 JPEG 字节。
pub fn render_pdf_page_jpeg(path: &Path, page_index: usize, max_side_px: u32) -> HpResult<Vec<u8>> {
    let pdf = hp_pdf::open_pdf_file(path)?
        .ok_or_else(|| HpError::Io("无法打开 PDF 文件（可能已加密或已损坏）".into()))?;
    hp_pdf::render_page_jpeg(&pdf, page_index, max_side_px)
        .ok_or_else(|| HpError::NotFound(format!("无法渲染 PDF 第 {} 页", page_index + 1)))
}
