//! 纯 Rust HDMV PGS (`.sup`) 图形字幕提取与解析器（零额外外部依赖）。

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use hp_core::{HpError, HpResult};
use image::{Rgba, RgbaImage};

use crate::process::{hidden_command, run_with_timeout};
use crate::thumbnail::{commit, temp_sibling};

const SEG_PDS: u8 = 0x14;
const SEG_ODS: u8 = 0x15;
const SEG_PCS: u8 = 0x16;
const SEG_END: u8 = 0x80;

/// 解码后的一帧 PGS 字幕（含时间轴、位置与透明 RGBA 像素）。
#[derive(Debug, Clone)]
pub struct PgsCueFrame {
    pub id: u32,
    pub start_ms: i64,
    pub end_ms: i64,
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub canvas_width: u32,
    pub canvas_height: u32,
    pub rgba: Vec<u8>,
}

/// 轻量索引帧：保留压缩 RLE 与共享调色板，按需渲染单帧 PNG（避免全片预解码阻塞与 OOM）。
#[derive(Debug, Clone)]
pub struct PgsIndexedFrame {
    pub id: u32,
    pub start_ms: i64,
    pub end_ms: i64,
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub canvas_width: u32,
    pub canvas_height: u32,
    pub rle: Arc<Vec<u8>>,
    pub palette: Arc<[PaletteEntry; 256]>,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct PaletteEntry {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

struct PendingObj {
    object_id: u16,
    width: u16,
    height: u16,
    rle: Vec<u8>,
    expected_len: usize,
}

struct CompObj {
    object_id: u16,
    x: u16,
    y: u16,
}

struct PendingComp {
    pts_ms: i64,
    canvas_w: u16,
    canvas_h: u16,
    palette_id: u8,
    objects: Vec<CompObj>,
}

/// 将 BT.709 YCbCr + Alpha 转换为 RGBA。
fn ycbcr_to_rgba(y: u8, cr: u8, cb: u8, a: u8) -> PaletteEntry {
    let yf = y as f32;
    let crf = cr as f32 - 128.0;
    let cbf = cb as f32 - 128.0;
    let r = (yf + 1.402 * crf).round().clamp(0.0, 255.0) as u8;
    let g = (yf - 0.34414 * cbf - 0.71414 * crf)
        .round()
        .clamp(0.0, 255.0) as u8;
    let b = (yf + 1.772 * cbf).round().clamp(0.0, 255.0) as u8;
    PaletteEntry { r, g, b, a }
}

/// 解码 PGS RLE 位图数据为 RGBA 字节数组。
pub fn decode_pgs_rle(
    rle: &[u8],
    width: usize,
    height: usize,
    palette: &[PaletteEntry; 256],
) -> Vec<u8> {
    let total_pixels = width.saturating_mul(height);
    let mut out = vec![0u8; total_pixels * 4];
    let mut x = 0usize;
    let mut y = 0usize;
    let mut i = 0usize;

    let push_pixels =
        |count: usize, entry: PaletteEntry, out: &mut [u8], x: &mut usize, y: &mut usize| {
            for _ in 0..count {
                if *y >= height {
                    return;
                }
                if *x < width {
                    let idx = (*y * width + *x) * 4;
                    if idx + 3 < out.len() {
                        out[idx] = entry.r;
                        out[idx + 1] = entry.g;
                        out[idx + 2] = entry.b;
                        out[idx + 3] = entry.a;
                    }
                }
                *x += 1;
            }
        };

    while i < rle.len() && y < height {
        let byte = rle[i];
        i += 1;
        if byte != 0 {
            push_pixels(1, palette[byte as usize], &mut out, &mut x, &mut y);
            continue;
        }
        if i >= rle.len() {
            break;
        }
        let b2 = rle[i];
        i += 1;
        if b2 == 0 {
            // 行结束
            x = 0;
            y += 1;
            continue;
        }
        let flag = b2 & 0xC0;
        let len_low = (b2 & 0x3F) as usize;
        match flag {
            0x00 => {
                // 短透明游程 (1..63)
                push_pixels(len_low, palette[0], &mut out, &mut x, &mut y);
            }
            0x40 => {
                // 长透明游程 (up to 16383)
                if i >= rle.len() {
                    break;
                }
                let len = (len_low << 8) | (rle[i] as usize);
                i += 1;
                push_pixels(len, palette[0], &mut out, &mut x, &mut y);
            }
            0x80 => {
                // 短色值游程 (3..63)
                if i >= rle.len() {
                    break;
                }
                let color = rle[i] as usize;
                i += 1;
                push_pixels(len_low, palette[color], &mut out, &mut x, &mut y);
            }
            _ => {
                // 0xC0: 长色值游程
                if i + 1 >= rle.len() {
                    break;
                }
                let len = (len_low << 8) | (rle[i] as usize);
                let color = rle[i + 1] as usize;
                i += 2;
                push_pixels(len, palette[color], &mut out, &mut x, &mut y);
            }
        }
    }
    out
}

/// 解析 `.sup` 原始字节流为轻量索引帧列表（不预解码 RGBA / PNG）。
pub fn index_pgs_sup(data: &[u8]) -> Vec<PgsIndexedFrame> {
    let mut pos = 0usize;
    let mut palettes: HashMap<u8, Arc<[PaletteEntry; 256]>> = HashMap::new();
    let mut objects: HashMap<u16, PendingObj> = HashMap::new();
    let mut pending_comp: Option<PendingComp> = None;
    let mut frames: Vec<PgsIndexedFrame> = Vec::new();
    let mut next_id: u32 = 0;

    while pos + 13 <= data.len() {
        if data[pos] != b'P' || data[pos + 1] != b'G' {
            pos += 1;
            continue;
        }
        let pts_90k =
            u32::from_be_bytes([data[pos + 2], data[pos + 3], data[pos + 4], data[pos + 5]]);
        let pts_ms = (pts_90k as i64) / 90;
        let seg_type = data[pos + 10];
        let seg_size = u16::from_be_bytes([data[pos + 11], data[pos + 12]]) as usize;
        let payload_start = pos + 13;
        let payload_end = payload_start + seg_size;
        if payload_end > data.len() {
            break;
        }
        let payload = &data[payload_start..payload_end];
        pos = payload_end;

        match seg_type {
            SEG_PCS if payload.len() >= 11 => {
                let canvas_w = u16::from_be_bytes([payload[0], payload[1]]);
                let canvas_h = u16::from_be_bytes([payload[2], payload[3]]);
                let palette_id = payload[9];
                let num_objs = payload[10] as usize;
                let mut objs = Vec::new();
                let mut off = 11usize;
                for _ in 0..num_objs {
                    if off + 8 > payload.len() {
                        break;
                    }
                    let object_id = u16::from_be_bytes([payload[off], payload[off + 1]]);
                    let cropped = (payload[off + 3] & 0x40) != 0;
                    let x = u16::from_be_bytes([payload[off + 4], payload[off + 5]]);
                    let y = u16::from_be_bytes([payload[off + 6], payload[off + 7]]);
                    objs.push(CompObj { object_id, x, y });
                    off += if cropped { 16 } else { 8 };
                }
                pending_comp = Some(PendingComp {
                    pts_ms,
                    canvas_w,
                    canvas_h,
                    palette_id,
                    objects: objs,
                });
            }
            SEG_PDS if payload.len() >= 2 => {
                let pal_id = payload[0];
                let entry = palettes
                    .entry(pal_id)
                    .or_insert_with(|| Arc::new([PaletteEntry::default(); 256]));
                let table = Arc::make_mut(entry);
                let mut off = 2usize;
                while off + 5 <= payload.len() {
                    let idx = payload[off] as usize;
                    let y = payload[off + 1];
                    let cr = payload[off + 2];
                    let cb = payload[off + 3];
                    let a = payload[off + 4];
                    table[idx] = ycbcr_to_rgba(y, cr, cb, a);
                    off += 5;
                }
            }
            SEG_ODS if payload.len() >= 4 => {
                let object_id = u16::from_be_bytes([payload[0], payload[1]]);
                let seq_flag = payload[3];
                let is_first = (seq_flag & 0x80) != 0;
                if is_first && payload.len() >= 11 {
                    let data_len = ((payload[4] as usize) << 16)
                        | ((payload[5] as usize) << 8)
                        | (payload[6] as usize);
                    let width = u16::from_be_bytes([payload[7], payload[8]]);
                    let height = u16::from_be_bytes([payload[9], payload[10]]);
                    let rle_len = data_len.saturating_sub(4);
                    let mut rle = Vec::with_capacity(rle_len);
                    rle.extend_from_slice(&payload[11..]);
                    objects.insert(
                        object_id,
                        PendingObj {
                            object_id,
                            width,
                            height,
                            rle,
                            expected_len: rle_len,
                        },
                    );
                } else if let Some(existing) = objects.get_mut(&object_id) {
                    existing.rle.extend_from_slice(&payload[4..]);
                }
            }
            SEG_END => {
                if let Some(comp) = pending_comp.take() {
                    // 把之前未封口的字幕帧结束时间补齐为当前显示集合的 PTS。
                    for prev in frames.iter_mut().rev() {
                        if prev.end_ms == 0 || prev.end_ms > comp.pts_ms {
                            prev.end_ms = comp.pts_ms.max(prev.start_ms + 1);
                        } else {
                            break;
                        }
                    }
                    if !comp.objects.is_empty()
                        && let Some(pal) = palettes.get(&comp.palette_id)
                    {
                        for co in comp.objects {
                            if let Some(obj) = objects.get(&co.object_id)
                                && obj.width > 0
                                && obj.height > 0
                                && obj.rle.len() + 64 >= obj.expected_len
                            {
                                frames.push(PgsIndexedFrame {
                                    id: next_id,
                                    start_ms: comp.pts_ms,
                                    end_ms: 0,
                                    x: co.x as u32,
                                    y: co.y as u32,
                                    width: obj.width as u32,
                                    height: obj.height as u32,
                                    canvas_width: comp.canvas_w.max(1) as u32,
                                    canvas_height: comp.canvas_h.max(1) as u32,
                                    rle: Arc::new(obj.rle.clone()),
                                    palette: Arc::clone(pal),
                                });
                                next_id += 1;
                                let _ = obj.object_id;
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }

    for frame in &mut frames {
        if frame.end_ms == 0 {
            frame.end_ms = frame.start_ms + 4000;
        }
    }
    frames
}

/// 将单个索引帧按需解码并编码为 PNG 字节。
pub fn render_pgs_indexed_png(frame: &PgsIndexedFrame) -> HpResult<Vec<u8>> {
    let rgba = decode_pgs_rle(
        &frame.rle,
        frame.width as usize,
        frame.height as usize,
        &frame.palette,
    );
    let img = RgbaImage::from_raw(frame.width, frame.height, rgba)
        .ok_or_else(|| HpError::Io("PGS 位图尺寸与缓冲区不匹配".into()))?;
    let mut bytes = Vec::new();
    let mut cursor = std::io::Cursor::new(&mut bytes);
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut cursor, image::ImageFormat::Png)
        .map_err(|e| HpError::Io(format!("编码 PGS PNG 失败: {e}")))?;
    Ok(bytes)
}

/// 解析 `.sup` 原始字节流为带起止时间戳的 RGBA 字幕帧列表。
pub fn parse_pgs_sup(data: &[u8]) -> Vec<PgsCueFrame> {
    index_pgs_sup(data)
        .into_iter()
        .map(|f| {
            let rgba = decode_pgs_rle(&f.rle, f.width as usize, f.height as usize, &f.palette);
            PgsCueFrame {
                id: f.id,
                start_ms: f.start_ms,
                end_ms: f.end_ms,
                x: f.x,
                y: f.y,
                width: f.width,
                height: f.height,
                canvas_width: f.canvas_width,
                canvas_height: f.canvas_height,
                rgba,
            }
        })
        .collect()
}

/// 将单帧 PGS RGBA 位图编码为 PNG 字节。
pub fn render_pgs_frame_png(frame: &PgsCueFrame) -> HpResult<Vec<u8>> {
    let img = RgbaImage::from_raw(frame.width, frame.height, frame.rgba.clone())
        .ok_or_else(|| HpError::Io("PGS 位图尺寸与缓冲区不匹配".into()))?;
    let mut bytes = Vec::new();
    let mut cursor = std::io::Cursor::new(&mut bytes);
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut cursor, image::ImageFormat::Png)
        .map_err(|e| HpError::Io(format!("编码 PGS PNG 失败: {e}")))?;
    Ok(bytes)
}

/// 使用内置 ffmpeg 提取 PGS 字幕流（支持时间窗口或全片）到 `.sup` 文件（原子落盘）。
pub fn extract_pgs_sup(
    video_path: &Path,
    sub_index: u32,
    start_sec: f64,
    duration_sec: Option<f64>,
    out_path: &Path,
    ffmpeg_bin: &Path,
    timeout: Duration,
) -> HpResult<()> {
    if let Some(parent) = out_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp = temp_sibling(out_path);
    let mut cmd = hidden_command(ffmpeg_bin);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y"]);
    if start_sec.is_finite() && start_sec > 0.0 {
        // -copyts 保留原片 PTS，避免窗口抽取把字幕时间轴归零
        cmd.args(["-ss", &format!("{start_sec:.3}"), "-copyts"]);
    }
    if let Some(dur) = duration_sec
        && dur.is_finite()
        && dur > 0.0
    {
        cmd.args(["-t", &format!("{dur:.3}")]);
    }
    cmd.arg("-i")
        .arg(video_path)
        .args([
            "-vn",
            "-an",
            "-map",
            &format!("0:s:{sub_index}"),
            "-c:s",
            "copy",
            "-f",
            "sup",
        ])
        .arg(&tmp);

    let output = run_with_timeout(&mut cmd, timeout)?;
    if !output.status.success() {
        let _ = std::fs::remove_file(&tmp);
        return Err(HpError::Io(format!(
            "提取 PGS 字幕失败: {}",
            String::from_utf8_lossy(&output.stderr)
        )));
    }
    commit(&tmp, out_path)
}

#[allow(dead_code)]
fn _touch_rgba(_p: Rgba<u8>) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_pgs_rle_basic_runs() {
        let mut pal = [PaletteEntry::default(); 256];
        pal[1] = PaletteEntry {
            r: 255,
            g: 255,
            b: 255,
            a: 255,
        };
        // row 0: pixel 1, 2x transparent, pixel 1, EOL
        let rle = [1u8, 0x00, 0x02, 1u8, 0x00, 0x00];
        let rgba = decode_pgs_rle(&rle, 4, 1, &pal);
        assert_eq!(rgba.len(), 16);
        assert_eq!(&rgba[0..4], &[255, 255, 255, 255]);
        assert_eq!(&rgba[4..8], &[0, 0, 0, 0]);
        assert_eq!(&rgba[8..12], &[0, 0, 0, 0]);
        assert_eq!(&rgba[12..16], &[255, 255, 255, 255]);
    }

    #[test]
    fn indexes_cropped_pcs_objects_and_renders_png_lazily() {
        let push_seg = |out: &mut Vec<u8>, pts_ms: u32, seg_type: u8, payload: &[u8]| {
            out.extend_from_slice(b"PG");
            out.extend_from_slice(&(pts_ms * 90).to_be_bytes());
            out.extend_from_slice(&0u32.to_be_bytes());
            out.push(seg_type);
            out.extend_from_slice(&(payload.len() as u16).to_be_bytes());
            out.extend_from_slice(payload);
        };
        let mut sup = Vec::new();
        // PDS palette 0, entry 1 = white opaque
        push_seg(&mut sup, 1000, SEG_PDS, &[0, 0, 1, 235, 128, 128, 255]);
        // ODS obj 0 (2x1) and obj 1 (2x1)
        let rle = [1u8, 1u8, 0x00, 0x00];
        let mut ods0 = vec![0, 0, 0, 0xC0, 0, 0, (rle.len() + 4) as u8, 0, 2, 0, 1];
        ods0.extend_from_slice(&rle);
        push_seg(&mut sup, 1000, SEG_ODS, &ods0);
        let mut ods1 = vec![0, 1, 0, 0xC0, 0, 0, (rle.len() + 4) as u8, 0, 2, 0, 1];
        ods1.extend_from_slice(&rle);
        push_seg(&mut sup, 1000, SEG_ODS, &ods1);
        // PCS with 2 objects: obj 0 has cropped_flag=0x40 (16 bytes), obj 1 normal (8 bytes)
        let mut pcs = vec![0x07, 0x80, 0x04, 0x38, 0x10, 0, 0, 0x80, 0, 0, 2];
        pcs.extend_from_slice(&[0, 0, 0, 0x40, 0, 10, 0, 20, 0, 0, 0, 0, 0, 2, 0, 1]);
        pcs.extend_from_slice(&[0, 1, 0, 0x00, 0, 30, 0, 40]);
        push_seg(&mut sup, 1000, SEG_PCS, &pcs);
        push_seg(&mut sup, 1000, SEG_END, &[]);

        let frames = index_pgs_sup(&sup);
        assert_eq!(frames.len(), 2);
        assert_eq!((frames[0].x, frames[0].y), (10, 20));
        assert_eq!((frames[1].x, frames[1].y), (30, 40));
        let png = render_pgs_indexed_png(&frames[1]).expect("render png");
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
    }
}
