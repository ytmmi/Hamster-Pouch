//! 程序**图标**的编解码（D262 / 规划 §5.4）。
//!
//! 两个函数，各自只做一件事——**桥接层不碰 `image` crate**：
//!
//! - [`open_dir_icon_image`]：把目录里的候选图片（`icon.ico` / `cover.png` …）解码并
//!   缩到目标边长；
//! - [`program_icon_webp`]：把 RGBA 像素编码成 WebP 落到缓存文件。
//!
//! 为什么放在 `hp-media` 而不是桥接层：**"怎么解图、怎么编码"是媒体能力**
//! （D19：`hp-media` 承载解码 / 缩略图 / 调色板）。桥接层只该决定"什么时候要一张图标、
//! 放哪、状态记什么"。这不仅是一处分区问题：复用这里的编码路径意味着程序图标与
//! 缩略图走**同一套已验证的 WebP 实现**（含 libwebp 快路径与原子落盘）。
//!
//! ### 为什么编码走 `DynamicImage` 而不是直接收 `RgbaImage`
//!
//! `windows` crate 那边拿到的是裸 `Vec<u8>` + 边长（`GetDIBits` 的输出），
//! 而本 crate 的 `encode_webp` 的入参是 `&DynamicImage`。直接收 RGBA + 尺寸在
//! 本函数里构造成 `DynamicImage` 更省事，也避免调用方为了"凑类型"再去窥探 `image`。

use std::path::Path;

use hp_core::{HpError, HpResult};

use crate::webp::encode_webp_rgba;

/// 把目录里的候选图片解码并等比缩到 `max_dim` 之内（不放大）。
///
/// 解码失败返回 `None` 而不是 `Err`：这是一个**回落链**里的一环（第 ② 档），
/// 一个坏的 `icon.png` 该让第 ③ 档（文字封面）接手，而不是让整个 `program.icon`
/// 报错——用户看到的应当是"这个程序没有图标"，不是"取图标失败"。
///
/// `ico` 与 `webp` 由 `image` crate 的 default-formats 覆盖；这条路径与图书预览的
/// 内嵌封面**同一套解码器**，不额外引入依赖（D20）。
pub fn open_dir_icon_image(path: &Path, max_dim: u32) -> Option<image::DynamicImage> {
    let img = image::open(path).ok()?;
    // `thumbnail` 是"等比缩到框内、不放大"，与缩略图那边同一套算法。
    Some(img.thumbnail(max_dim, max_dim))
}

/// 把一张已解码的图像编码成 WebP 并落到 `output`（等比**不**再缩放，尺寸由调用方定）。
///
/// 调用方有两档输入：`Embedded` 的裸像素要先经 [`program_icon_webp`] 构造，
/// 目录图片则是已经解码好的 `DynamicImage`——两条路最后都汇到这里，
/// 因此"怎么编码"只有一处。
pub fn encode_program_icon(img: &image::DynamicImage, output: &Path) -> HpResult<()> {
    // 确保分片目录存在（`path_for_program_icon` 落在 `<cache>/<2-char>/` 子目录下）。
    if let Some(parent) = output.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)
            .map_err(|e| HpError::Io(format!("创建程序图标缓存目录失败: {e}")))?;
    }
    // **不启用 ffmpeg 降级**：图标是纯本地生成的小图（≤128³），起一个 ffmpeg 进程
    // 只为编一张 64 KiB 的图不划算；走带 Alpha 通道的 libwebp 编码。
    encode_webp_rgba(img, output)
}

/// 把 RGBA 像素（`w*h*4`，自左上到右下）编码成 WebP 并落到 `output`。
pub fn program_icon_webp(rgba: &[u8], width: u32, height: u32, output: &Path) -> HpResult<()> {
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or_else(|| HpError::InvalidArgument("图标尺寸溢出".into()))?;
    if rgba.len() != expected {
        return Err(HpError::InvalidArgument(format!(
            "图标像素长度不符：期望 {expected}，实际 {}",
            rgba.len()
        )));
    }
    // `RgbaImage::from_raw` 要的是 `Vec`；这里复制一次（128×128×4 = 64 KiB，可忽略）。
    let buf = image::RgbaImage::from_raw(width, height, rgba.to_vec())
        .ok_or_else(|| HpError::InvalidArgument("图标像素无法构造为图像".into()))?;
    let mut dyn_img = image::DynamicImage::ImageRgba8(buf);
    if width > 128 || height > 128 {
        dyn_img = dyn_img.thumbnail(128, 128);
    }
    encode_program_icon(&dyn_img, output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pixel_length_is_validated_before_encoding() {
        let dir = tempfile::tempdir().expect("临时目录");
        let out = dir.path().join("icon.webp");
        // 长度不符 → `validation`（不是 panic、不是写出坏文件）。
        let err = program_icon_webp(&[0u8; 16], 4, 4, &out).expect_err("长度不符必须拒绝");
        assert_eq!(err.code(), "validation");
        assert!(!out.exists(), "被拒绝时不该留下文件");
    }

    #[test]
    fn oversized_dimensions_do_not_overflow() {
        let dir = tempfile::tempdir().expect("临时目录");
        let out = dir.path().join("icon.webp");
        let err = program_icon_webp(&[], u32::MAX, u32::MAX, &out).expect_err("溢出必须拒绝");
        assert_eq!(err.code(), "validation");
    }

    #[test]
    fn a_valid_rgba_buffer_encodes_to_a_non_empty_webp() {
        let dir = tempfile::tempdir().expect("临时目录");
        let out = dir.path().join("icon.webp");
        std::fs::create_dir_all(out.parent().unwrap()).unwrap();
        // 16×16 的不透明红块。
        let mut rgba = Vec::with_capacity(16 * 16 * 4);
        for _ in 0..(16 * 16) {
            rgba.extend_from_slice(&[220, 40, 40, 255]);
        }
        program_icon_webp(&rgba, 16, 16, &out).expect("合法缓冲应能编码");
        let len = std::fs::metadata(&out).expect("应写出文件").len();
        assert!(len > 0, "WebP 文件不得为空");
    }

    #[test]
    fn transparent_rgba_preserves_alpha_in_webp() {
        let dir = tempfile::tempdir().expect("临时目录");
        let out = dir.path().join("alpha.webp");
        let mut rgba = Vec::with_capacity(16 * 16 * 4);
        for y in 0..16 {
            for _x in 0..16 {
                if y < 8 {
                    rgba.extend_from_slice(&[0, 0, 0, 0]);
                } else {
                    rgba.extend_from_slice(&[200, 60, 40, 255]);
                }
            }
        }
        program_icon_webp(&rgba, 16, 16, &out).expect("透明图标应能编码");
        let decoded = image::open(&out).expect("应能解回 WebP").to_rgba8();
        assert_eq!(decoded.get_pixel(0, 0)[3], 0, "透明区域应保持 alpha = 0");
        assert_eq!(
            decoded.get_pixel(0, 15)[3],
            255,
            "不透明区域应保持 alpha = 255"
        );
    }
}
