//! 漫画图像与压缩包扩展名白名单。

use std::path::Path;

/// 漫画支持解码的图像扩展名（小写、不含点）。
pub const MANGA_IMAGE_EXTS: &[&str] = &[
    "jpg", "jpeg", "jfif", "png", "webp", "gif", "bmp", "avif", "tif", "tiff",
];

/// 漫画支持的压缩包扩展名（小写、不含点）。
pub const MANGA_ARCHIVE_EXTS: &[&str] = &["zip", "cbz", "7z", "cb7", "rar", "cbr"];

/// 从文件名或条目路径判断是否为漫画图像。
pub fn is_manga_image_name(name: &str) -> bool {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    // 跳过 macOS 元数据垃圾文件。
    if base.starts_with("._") || name.contains("__MACOSX/") {
        return false;
    }
    let Some((_, ext)) = base.rsplit_once('.') else {
        return false;
    };
    is_manga_image_ext(ext)
}

/// 扩展名（不含点，大小写不敏感）是否为漫画图像。
pub fn is_manga_image_ext(ext: &str) -> bool {
    let lower = ext.trim_start_matches('.').to_ascii_lowercase();
    MANGA_IMAGE_EXTS.contains(&lower.as_str())
}

/// 路径是否为漫画图像文件。
pub fn is_manga_image_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(is_manga_image_ext)
}

/// 扩展名（不含点，大小写不敏感）是否为漫画压缩包。
pub fn is_manga_archive_ext(ext: &str) -> bool {
    let lower = ext.trim_start_matches('.').to_ascii_lowercase();
    MANGA_ARCHIVE_EXTS.contains(&lower.as_str())
}

/// 路径是否为漫画压缩包文件。
pub fn is_manga_archive_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(is_manga_archive_ext)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_images_and_skips_macos_junk() {
        assert!(is_manga_image_name("001.JPG"));
        assert!(is_manga_image_name("ch1/002.webp"));
        assert!(!is_manga_image_name("__MACOSX/._001.jpg"));
        assert!(!is_manga_image_name("._cover.png"));
        assert!(!is_manga_image_name("info.txt"));
        assert!(is_manga_archive_ext("cbz"));
        assert!(is_manga_archive_ext("RAR"));
        assert!(!is_manga_archive_ext("tar"));
    }
}
