//! 漫画压缩包与直接含图目录扫描集成测试（A2 + dismissed mark interlock）。

use std::io::Write;
use std::path::Path;
use std::sync::Arc;

use hp_core::{MediaType, Source};
use hp_repo::RepoDb;
use hp_scanner::{ArchiveMangaProbe, ScanOptions, Scanner};

fn make_png(path: &Path) {
    let img = image::RgbImage::from_fn(16, 16, |x, y| image::Rgb([x as u8, y as u8, 42]));
    img.save(path).expect("保存 PNG 失败");
}

fn build_minimal_zip(entries: &[(&str, &[u8], bool)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for &(name, data, encrypted) in entries {
        let local_off = out.len() as u32;
        let flags: u16 = if encrypted { 1 } else { 0 };
        let name_bytes = name.as_bytes();
        let len = data.len() as u32;
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&flags.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&flags.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&len.to_le_bytes());
        central.extend_from_slice(&len.to_le_bytes());
        central.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&local_off.to_le_bytes());
        central.extend_from_slice(name_bytes);
    }
    let cd_off = out.len() as u32;
    let cd_size = central.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_off.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn setup(tmp: &tempfile::TempDir) -> (RepoDb, Source) {
    let source_dir = tmp.path().join("manga-src");
    std::fs::create_dir_all(&source_dir).expect("创建源目录失败");
    let mut db = RepoDb::create(tmp.path().join("repo.sqlite3"), "漫画测试仓库").expect("建库失败");
    let source = db
        .mount_source("test-repo", source_dir.to_str().unwrap(), None, None)
        .expect("挂载源失败");
    (db, source)
}

#[test]
fn scans_archives_and_image_folders_and_respects_dismissed_marks() {
    let tmp = tempfile::tempdir().unwrap();
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path);

    // 1. 直接含图目录（不剪枝：子图也要入库）
    let ch_dir = root.join("SeriesA/Ch1");
    std::fs::create_dir_all(&ch_dir).unwrap();
    make_png(&ch_dir.join("001.png"));

    // 2. 无加密含图 CBZ
    let mut f_ok = std::fs::File::create(root.join("vol1.cbz")).unwrap();
    f_ok.write_all(&build_minimal_zip(&[("01.jpg", b"abc", false)]))
        .unwrap();

    // 3. 加密含图 ZIP（不应自动标 manga）
    let mut f_enc = std::fs::File::create(root.join("secret.zip")).unwrap();
    f_enc
        .write_all(&build_minimal_zip(&[("01.jpg", b"xyz", true)]))
        .unwrap();

    let scanner = Scanner::new();
    let probe: ArchiveMangaProbe = Arc::new(|p: &Path| {
        hp_manga::probe_archive(p)
            .map(|r| r.has_images && !r.encrypted)
            .unwrap_or(false)
    });
    let opts = ScanOptions {
        archive_manga_probe: Some(probe.clone()),
        ..ScanOptions::default()
    };
    scanner
        .scan_source(&mut db, &source, &opts, &mut |_| {})
        .expect("首次扫描失败");

    // 校验 CBZ
    let cbz = db
        .get_file_by_path(source.id.as_str(), "vol1.cbz")
        .unwrap()
        .expect("cbz 应入库");
    assert_eq!(cbz.media_type, MediaType::Archive);
    assert!(cbz.marks.iter().any(|m| m.as_str() == "manga"));

    // 校验加密 ZIP
    let enc = db
        .get_file_by_path(source.id.as_str(), "secret.zip")
        .unwrap()
        .expect("secret.zip 应入库");
    assert_eq!(enc.media_type, MediaType::Archive);
    assert!(!enc.marks.iter().any(|m| m.as_str() == "manga"));

    // 校验直接含图目录及其子图（不剪枝）
    let folder = db
        .get_file_by_path(source.id.as_str(), "SeriesA/Ch1")
        .unwrap()
        .expect("含图目录应生成 folder 行");
    assert_eq!(folder.media_type, MediaType::Folder);
    assert!(folder.marks.iter().any(|m| m.as_str() == "manga"));

    let img = db
        .get_file_by_path(source.id.as_str(), "SeriesA/Ch1/001.png")
        .unwrap()
        .expect("含图目录内的图片仍应正常入库");
    assert_eq!(img.media_type, MediaType::Image);

    // 4. 取消 manga 标记并登记 dismissed，全量重扫不得复活
    db.remove_file_mark(cbz.id.as_str(), "manga").unwrap();
    db.dismiss_file_mark(cbz.id.as_str(), "manga").unwrap();
    db.remove_file_mark(folder.id.as_str(), "manga").unwrap();
    db.dismiss_file_mark(folder.id.as_str(), "manga").unwrap();

    let full_opts = ScanOptions {
        full: true,
        archive_manga_probe: Some(probe),
        ..ScanOptions::default()
    };
    scanner
        .scan_source(&mut db, &source, &full_opts, &mut |_| {})
        .expect("全量重扫失败");

    let cbz_after = db
        .get_file_by_path(source.id.as_str(), "vol1.cbz")
        .unwrap()
        .unwrap();
    assert!(!cbz_after.marks.iter().any(|m| m.as_str() == "manga"));

    let folder_after = db
        .get_file_by_path(source.id.as_str(), "SeriesA/Ch1")
        .unwrap()
        .unwrap();
    assert!(!folder_after.marks.iter().any(|m| m.as_str() == "manga"));
}
