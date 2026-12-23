//! hp-manga：漫画源探测、自然排序、压缩包读取（ZIP/CBZ、7z/CB7、RAR/CBR）、文件夹章节聚合与 PDF 桥接。

pub mod archive;
pub mod folder;
pub mod image_ext;
pub mod natural_sort;
pub mod pdf_source;
pub mod rar_reader;
pub mod sevenz_reader;
pub mod zip_reader;

pub use archive::{
    ArchiveKind, ArchiveProbeResult, list_archive_images, probe_archive, read_archive_image,
};
pub use folder::{
    ChapterEntry, ChapterKind, FolderProbeResult, list_folder_chapters, list_folder_images,
    probe_folder, resolve_chapter_path,
};
pub use image_ext::{
    MANGA_ARCHIVE_EXTS, MANGA_IMAGE_EXTS, is_manga_archive_ext, is_manga_archive_path,
    is_manga_image_ext, is_manga_image_name, is_manga_image_path,
};
pub use natural_sort::natural_cmp;
pub use pdf_source::{probe_pdf_page_count, render_pdf_page_jpeg};
