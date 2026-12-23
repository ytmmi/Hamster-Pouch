//! hp-manga 集成测试：ZIP/CBZ 读取、加密跳过与文件夹章节聚合。

use std::io::Write;
use std::path::Path;

use hp_manga::{ChapterKind, list_archive_images, probe_archive, probe_folder, read_archive_image};

/// 构造一个最小 STORED ZIP 字节流，可选置位 bit 0（加密标志）。
fn build_minimal_zip(entries: &[(&str, &[u8], bool)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();

    for &(name, data, encrypted) in entries {
        let local_off = out.len() as u32;
        let flags: u16 = if encrypted { 1 } else { 0 };
        let name_bytes = name.as_bytes();
        let len = data.len() as u32;

        // Local file header
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&flags.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // stored
        out.extend_from_slice(&0u16.to_le_bytes()); // mod time
        out.extend_from_slice(&0u16.to_le_bytes()); // mod date
        out.extend_from_slice(&0u32.to_le_bytes()); // crc32 (ignored by reader)
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        // Central directory header
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes()); // version made by
        central.extend_from_slice(&20u16.to_le_bytes()); // version needed
        central.extend_from_slice(&flags.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // stored
        central.extend_from_slice(&0u16.to_le_bytes()); // mod time
        central.extend_from_slice(&0u16.to_le_bytes()); // mod date
        central.extend_from_slice(&0u32.to_le_bytes()); // crc32
        central.extend_from_slice(&len.to_le_bytes());
        central.extend_from_slice(&len.to_le_bytes());
        central.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // extra len
        central.extend_from_slice(&0u16.to_le_bytes()); // comment len
        central.extend_from_slice(&0u16.to_le_bytes()); // disk start
        central.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
        central.extend_from_slice(&0u32.to_le_bytes()); // external attrs
        central.extend_from_slice(&local_off.to_le_bytes());
        central.extend_from_slice(name_bytes);
    }

    let cd_off = out.len() as u32;
    let cd_size = central.len() as u32;
    out.extend_from_slice(&central);

    // EOCD
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // disk number
    out.extend_from_slice(&0u16.to_le_bytes()); // cd disk
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_off.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // comment len
    out
}

fn write_file(path: &Path, bytes: &[u8]) {
    let mut f = std::fs::File::create(path).expect("create test file");
    f.write_all(bytes).expect("write test file");
}

#[test]
fn probes_and_reads_zip_cbz_images_in_natural_order() {
    let dir = tempfile::tempdir().expect("tempdir");
    let cbz = dir.path().join("vol1.cbz");
    let bytes = build_minimal_zip(&[
        ("10.jpg", b"page10", false),
        ("2.jpg", b"page2", false),
        ("readme.txt", b"ignored", false),
    ]);
    write_file(&cbz, &bytes);

    let probe = probe_archive(&cbz).expect("probe");
    assert!(probe.has_images);
    assert!(!probe.encrypted);
    assert_eq!(probe.image_count, 2);
    assert_eq!(probe.first_image_key.as_deref(), Some("2.jpg"));

    let list = list_archive_images(&cbz).expect("list");
    assert_eq!(list, vec!["2.jpg", "10.jpg"]);

    let page = read_archive_image(&cbz, "2.jpg").expect("read page");
    assert_eq!(page, b"page2");
}

#[test]
fn detects_encrypted_zip_and_refuses_listing() {
    let dir = tempfile::tempdir().expect("tempdir");
    let zip = dir.path().join("secret.zip");
    let bytes = build_minimal_zip(&[("001.jpg", b"cipher", true)]);
    write_file(&zip, &bytes);

    let probe = probe_archive(&zip).expect("probe");
    assert!(probe.encrypted);
    assert!(list_archive_images(&zip).is_err());
}

#[test]
fn aggregates_child_folders_and_archives_as_chapters() {
    let dir = tempfile::tempdir().expect("tempdir");
    let ch1 = dir.path().join("Ch 1");
    let ch10 = dir.path().join("Ch 10");
    std::fs::create_dir_all(&ch1).unwrap();
    std::fs::create_dir_all(&ch10).unwrap();
    write_file(&ch1.join("1.png"), b"a");
    write_file(&ch1.join("2.png"), b"b");
    write_file(&ch10.join("1.png"), b"c");

    let ch2 = dir.path().join("Ch 2.cbz");
    write_file(&ch2, &build_minimal_zip(&[("01.jpg", b"x", false)]));

    let enc = dir.path().join("Ch 3.zip");
    write_file(&enc, &build_minimal_zip(&[("01.jpg", b"y", true)]));

    let probe = probe_folder(dir.path()).expect("probe folder");
    assert_eq!(probe.direct_image_count, 0);
    assert_eq!(probe.chapters.len(), 3);
    assert_eq!(probe.chapters[0].title, "Ch 1");
    assert_eq!(probe.chapters[0].kind, ChapterKind::Folder);
    assert_eq!(probe.chapters[0].page_count, 2);
    assert_eq!(probe.chapters[1].title, "Ch 2");
    assert_eq!(probe.chapters[1].kind, ChapterKind::Archive);
    assert_eq!(probe.chapters[2].title, "Ch 10");
}
