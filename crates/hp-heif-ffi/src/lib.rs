//! `hp_heif.dll`：HEIC/HEIF/AVIF 进程内解码的独立 C ABI 动态库。
//!
//! 隔离 `libheif` / `aom` / `libde265` 的庞大静态体积（~25–35 MB），让桌面主程序
//! 通过 `LoadLibraryW` + `GetProcAddress` 按需动态加载；缺失或 ABI 不匹配时由宿主
//! 自动降级到 FFmpeg 解码。
//!
//! 所有导出函数均使用 `std::panic::catch_unwind` 包裹，绝不跨 FFI 边界 unwind。

use std::io::Cursor;
use std::panic::catch_unwind;
use std::slice;

use image::{DynamicImage, ImageReader};

/// C ABI 版本号（宿主加载时强校验）。
pub const HP_HEIF_ABI_VERSION: u32 = 1;

const OK: i32 = 0;
const ERR_NULL_ARG: i32 = -1;
const ERR_INVALID_UTF8: i32 = -2;
const ERR_DECODE: i32 = -3;
const ERR_PANIC: i32 = -100;

fn ensure_registered() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        libheif_rs::integration::image::register_all_decoding_hooks();
    });
}

fn write_image_out(
    img: DynamicImage,
    out_w: *mut u32,
    out_h: *mut u32,
    out_channels: *mut u32,
    out_ptr: *mut *mut u8,
    out_len: *mut usize,
) -> i32 {
    let w = img.width();
    let h = img.height();
    let (channels, mut buf): (u32, Vec<u8>) = match img {
        DynamicImage::ImageRgb8(rgb) => (3, rgb.into_raw()),
        DynamicImage::ImageRgba8(rgba) => (4, rgba.into_raw()),
        other => {
            if other.color().has_alpha() {
                (4, other.into_rgba8().into_raw())
            } else {
                (3, other.into_rgb8().into_raw())
            }
        }
    };
    let len = buf.len();
    buf.shrink_to_fit();
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    unsafe {
        *out_w = w;
        *out_h = h;
        *out_channels = channels;
        *out_ptr = ptr;
        *out_len = len;
    }
    OK
}

/// 返回动态库实现的 C ABI 版本号。
#[unsafe(no_mangle)]
pub extern "C" fn hp_heif_abi_version() -> u32 {
    HP_HEIF_ABI_VERSION
}

/// 只读探测 HEIC/HEIF/AVIF 文件头部尺寸（不整帧解码）。
///
/// # Safety
/// 调用方必须保证 `path_utf8` 在 `path_len` 字节内有效可读，且 `out_w` / `out_h` 指向有效可写内存。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hp_heif_probe_dims(
    path_utf8: *const u8,
    path_len: usize,
    out_w: *mut u32,
    out_h: *mut u32,
) -> i32 {
    if path_utf8.is_null() || out_w.is_null() || out_h.is_null() {
        return ERR_NULL_ARG;
    }
    let result = catch_unwind(|| {
        ensure_registered();
        let bytes = unsafe { slice::from_raw_parts(path_utf8, path_len) };
        let Ok(path_str) = std::str::from_utf8(bytes) else {
            return ERR_INVALID_UTF8;
        };
        let Ok(reader) = ImageReader::open(path_str) else {
            return ERR_DECODE;
        };
        let Ok(reader) = reader.with_guessed_format() else {
            return ERR_DECODE;
        };
        let Ok((w, h)) = reader.into_dimensions() else {
            return ERR_DECODE;
        };
        unsafe {
            *out_w = w;
            *out_h = h;
        }
        OK
    });
    result.unwrap_or(ERR_PANIC)
}

/// 解码 HEIC/HEIF/AVIF 文件为 RGB8 (`channels=3`) 或 RGBA8 (`channels=4`) 缓冲区。
/// 返回的缓冲区由本库堆分配，调用方使用完毕后必须调用 `hp_heif_free_buffer` 释放。
///
/// # Safety
/// 调用方必须保证 `path_utf8` 在 `path_len` 字节内有效可读，且所有输出指针指向有效可写内存。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hp_heif_decode_file(
    path_utf8: *const u8,
    path_len: usize,
    out_w: *mut u32,
    out_h: *mut u32,
    out_channels: *mut u32,
    out_ptr: *mut *mut u8,
    out_len: *mut usize,
) -> i32 {
    if path_utf8.is_null()
        || out_w.is_null()
        || out_h.is_null()
        || out_channels.is_null()
        || out_ptr.is_null()
        || out_len.is_null()
    {
        return ERR_NULL_ARG;
    }
    let result = catch_unwind(|| {
        ensure_registered();
        let bytes = unsafe { slice::from_raw_parts(path_utf8, path_len) };
        let Ok(path_str) = std::str::from_utf8(bytes) else {
            return ERR_INVALID_UTF8;
        };
        let Ok(reader) = ImageReader::open(path_str) else {
            return ERR_DECODE;
        };
        let Ok(reader) = reader.with_guessed_format() else {
            return ERR_DECODE;
        };
        let Ok(img) = reader.decode() else {
            return ERR_DECODE;
        };
        write_image_out(img, out_w, out_h, out_channels, out_ptr, out_len)
    });
    result.unwrap_or(ERR_PANIC)
}

/// 解码内存中的 HEIC/HEIF/AVIF 字节为 RGB8 或 RGBA8 缓冲区。
/// 返回的缓冲区由本库堆分配，调用方使用完毕后必须调用 `hp_heif_free_buffer` 释放。
///
/// # Safety
/// 调用方必须保证 `data` 在 `data_len` 字节内有效可读，且所有输出指针指向有效可写内存。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hp_heif_decode_bytes(
    data: *const u8,
    data_len: usize,
    out_w: *mut u32,
    out_h: *mut u32,
    out_channels: *mut u32,
    out_ptr: *mut *mut u8,
    out_len: *mut usize,
) -> i32 {
    if data.is_null()
        || out_w.is_null()
        || out_h.is_null()
        || out_channels.is_null()
        || out_ptr.is_null()
        || out_len.is_null()
    {
        return ERR_NULL_ARG;
    }
    let result = catch_unwind(|| {
        ensure_registered();
        let bytes = unsafe { slice::from_raw_parts(data, data_len) };
        let Ok(reader) = ImageReader::new(Cursor::new(bytes)).with_guessed_format() else {
            return ERR_DECODE;
        };
        let Ok(img) = reader.decode() else {
            return ERR_DECODE;
        };
        write_image_out(img, out_w, out_h, out_channels, out_ptr, out_len)
    });
    result.unwrap_or(ERR_PANIC)
}

/// 释放由 `hp_heif_decode_file` / `hp_heif_decode_bytes` 分配的像素缓冲区。
///
/// # Safety
/// `ptr` 与 `len` 必须来自本库 `hp_heif_decode_file` / `hp_heif_decode_bytes` 且未被释放过。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hp_heif_free_buffer(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    let _ = catch_unwind(|| {
        let _ = unsafe { Vec::from_raw_parts(ptr, len, len) };
    });
}
