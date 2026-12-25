//! 运行时缓存目录的统计、LRU/TTL 清理、命中时间戳续期与日志轮转。
//!
//! 统一覆盖 `manga-pages`、`thumbnails`、`cache` 与 `debug.log`：
//! - **不删临时文件**：跳过 `.tmp` / `.part` / `.writing` 后缀，避免踩到并发写入；
//! - **两阶段清理**：先按 TTL 删过期项，再按 `(priority DESC, mtime ASC)` 删除直到低于 90% 水位；
//! - **删除失败静默跳过**：Windows 下正在被 WebView2 / 解码器占用的文件留待下轮清理；
//! - **纯 `std` 实现**：不依赖异步运行时或数据库，方便在桌面端与单元测试中直接调用。

use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// 缓存分区清理策略。
#[derive(Debug, Clone)]
pub struct CachePartitionPolicy {
    pub root: PathBuf,
    /// 容量上限（字节）；`0` 表示清空。
    pub max_bytes: u64,
    /// 过期天数；`0` 表示不做 TTL 过期淘汰。
    pub ttl_days: u32,
    /// 优先淘汰的文件名/相对路径前缀（如 `book-`、`cleanable-covers`）。
    pub priority_prefixes: Vec<String>,
    /// 优先淘汰的文件名后缀或片段（如 `.preview.jpg`、`@`）。
    pub priority_suffixes: Vec<String>,
}

/// 单个缓存分区的当前占用统计。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PartitionStats {
    pub file_count: u64,
    pub total_bytes: u64,
    pub oldest_mtime_ms: Option<u64>,
}

/// 一次清理或清空的执行结果。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GcReport {
    pub scanned_files: u64,
    pub deleted_files: u64,
    pub freed_bytes: u64,
    pub remaining_bytes: u64,
}

#[derive(Debug, Clone)]
struct FileEntry {
    path: PathBuf,
    size: u64,
    mtime: SystemTime,
    priority: bool,
}

fn is_temp_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".tmp") || lower.ends_with(".part") || lower.ends_with(".writing")
}

fn is_priority_entry(root: &Path, path: &Path, policy: &CachePartitionPolicy) -> bool {
    if policy.priority_prefixes.is_empty() && policy.priority_suffixes.is_empty() {
        return false;
    }
    let rel = path
        .strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/");
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy())
        .unwrap_or_default();

    for prefix in &policy.priority_prefixes {
        if rel.starts_with(prefix) || file_name.starts_with(prefix) {
            return true;
        }
    }
    for suffix in &policy.priority_suffixes {
        if file_name.contains(suffix) || rel.contains(suffix) {
            return true;
        }
    }
    false
}

fn walk_files(dir: &Path, out: &mut Vec<(PathBuf, Option<fs::Metadata>)>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            walk_files(&path, out);
        } else if ft.is_file() && !is_temp_file(&path) {
            let meta = entry.metadata().ok();
            out.push((path, meta));
        }
    }
}

fn prune_empty_dirs(root: &Path, dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            prune_empty_dirs(root, &path);
        }
    }
    if dir != root {
        let _ = fs::remove_dir(dir);
    }
}

fn to_unix_ms(t: SystemTime) -> Option<u64> {
    t.duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
}

/// 统计指定缓存分区的占用情况（目录不存在时返回全 0）。
pub fn stat_partition(root: &Path) -> PartitionStats {
    if !root.exists() {
        return PartitionStats::default();
    }
    let mut paths = Vec::new();
    walk_files(root, &mut paths);
    let mut stats = PartitionStats::default();
    for (path, cached_meta) in paths {
        let meta = match cached_meta.or_else(|| fs::metadata(&path).ok()) {
            Some(m) => m,
            None => continue,
        };
        stats.file_count += 1;
        stats.total_bytes = stats.total_bytes.saturating_add(meta.len());
        if let Ok(mtime) = meta.modified()
            && let Some(ms) = to_unix_ms(mtime)
        {
            stats.oldest_mtime_ms = Some(match stats.oldest_mtime_ms {
                Some(cur) => cur.min(ms),
                None => ms,
            });
        }
    }
    stats
}

/// 执行单分区清理：先按 TTL 淘汰，再按优先集 + LRU 压至 90% 水位。
pub fn sweep_partition(policy: &CachePartitionPolicy, now: SystemTime) -> GcReport {
    if !policy.root.exists() {
        return GcReport::default();
    }
    let mut paths = Vec::new();
    walk_files(&policy.root, &mut paths);

    let mut entries = Vec::with_capacity(paths.len());
    let mut total_bytes: u64 = 0;
    for (path, cached_meta) in paths {
        let meta = match cached_meta.or_else(|| fs::metadata(&path).ok()) {
            Some(m) => m,
            None => continue,
        };
        let size = meta.len();
        let mtime = meta.modified().unwrap_or(now);
        let priority = is_priority_entry(&policy.root, &path, policy);
        total_bytes = total_bytes.saturating_add(size);
        entries.push(FileEntry {
            path,
            size,
            mtime,
            priority,
        });
    }

    let scanned_files = entries.len() as u64;
    let mut deleted_files: u64 = 0;
    let mut freed_bytes: u64 = 0;
    let mut remaining_bytes = total_bytes;

    // Pass 1: TTL 淘汰
    let ttl_limit = if policy.ttl_days > 0 {
        Some(Duration::from_secs(u64::from(policy.ttl_days) * 86_400))
    } else {
        None
    };

    let mut survivors = Vec::with_capacity(entries.len());
    for entry in entries {
        let expired = ttl_limit
            .and_then(|limit| now.duration_since(entry.mtime).ok().map(|age| age > limit))
            .unwrap_or(false);
        if expired {
            if fs::remove_file(&entry.path).is_ok() {
                deleted_files += 1;
                freed_bytes = freed_bytes.saturating_add(entry.size);
                remaining_bytes = remaining_bytes.saturating_sub(entry.size);
            } else {
                survivors.push(entry);
            }
        } else {
            survivors.push(entry);
        }
    }

    // Pass 2: 超出上限时按（优先项在前，mtime 从旧到新）淘汰至 90% 水位
    if remaining_bytes > policy.max_bytes {
        let target = if policy.max_bytes == 0 {
            0
        } else {
            (u128::from(policy.max_bytes) * 90 / 100) as u64
        };
        survivors.sort_by(|a, b| {
            b.priority
                .cmp(&a.priority)
                .then_with(|| a.mtime.cmp(&b.mtime))
        });
        for entry in survivors {
            if remaining_bytes <= target {
                break;
            }
            if fs::remove_file(&entry.path).is_ok() {
                deleted_files += 1;
                freed_bytes = freed_bytes.saturating_add(entry.size);
                remaining_bytes = remaining_bytes.saturating_sub(entry.size);
            }
        }
    }

    if deleted_files > 0 {
        prune_empty_dirs(&policy.root, &policy.root);
    }

    GcReport {
        scanned_files,
        deleted_files,
        freed_bytes,
        remaining_bytes,
    }
}

/// 清空整个缓存分区（保留根目录与活动临时文件）。
pub fn clear_partition(root: &Path) -> GcReport {
    if !root.exists() {
        return GcReport::default();
    }
    let mut paths = Vec::new();
    walk_files(root, &mut paths);
    let scanned_files = paths.len() as u64;
    let mut deleted_files: u64 = 0;
    let mut freed_bytes: u64 = 0;
    let mut remaining_bytes: u64 = 0;

    for (path, cached_meta) in paths {
        let size = cached_meta
            .or_else(|| fs::metadata(&path).ok())
            .map(|m| m.len())
            .unwrap_or(0);
        if fs::remove_file(&path).is_ok() {
            deleted_files += 1;
            freed_bytes = freed_bytes.saturating_add(size);
        } else {
            remaining_bytes = remaining_bytes.saturating_add(size);
        }
    }

    if deleted_files > 0 {
        prune_empty_dirs(root, root);
    }

    GcReport {
        scanned_files,
        deleted_files,
        freed_bytes,
        remaining_bytes,
    }
}

/// 命中缓存时节流更新文件 `mtime`（供 LRU 淘汰判断活跃度）。
///
/// 只有当文件距今已超过 `min_interval` 时才打开写入句柄并刷新时间戳；
/// 只读/被占用文件静默忽略错误。
pub fn touch_mtime_throttled(path: &Path, min_interval: Duration) {
    let Ok(meta) = fs::metadata(path) else {
        return;
    };
    let now = SystemTime::now();
    if let Ok(modified) = meta.modified()
        && let Ok(age) = now.duration_since(modified)
        && age < min_interval
    {
        return;
    }
    if let Ok(file) = OpenOptions::new().write(true).open(path) {
        let _ = file.set_modified(now);
    }
}

/// 若诊断日志超过 `max_bytes`，将其轮转为 `<name>.1`（覆盖旧备份）。
pub fn rotate_log_if_needed(log_path: &Path, max_bytes: u64) {
    if max_bytes == 0 {
        return;
    }
    let Ok(meta) = fs::metadata(log_path) else {
        return;
    };
    if meta.len() <= max_bytes {
        return;
    }
    let mut rotated_os = log_path.as_os_str().to_os_string();
    rotated_os.push(".1");
    let rotated = PathBuf::from(rotated_os);
    let _ = fs::remove_file(&rotated);
    if crate::thumbnail::rename_in_place(log_path, &rotated).is_ok() {
        let _ = File::create(log_path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::TempDir;

    fn write_file_with_age(path: &Path, bytes: usize, age_secs: u64, now: SystemTime) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("create parent dir");
        }
        let mut f = File::create(path).expect("create test file");
        f.write_all(&vec![0xAB; bytes]).expect("write test bytes");
        let ts = now - Duration::from_secs(age_secs);
        f.set_modified(ts).expect("set mtime");
    }

    #[test]
    fn sweep_evicts_expired_ttl_and_preserves_tmp() {
        let dir = TempDir::new().expect("tempdir");
        let now = SystemTime::now();
        let old_file = dir.path().join("old.jpg");
        let fresh_file = dir.path().join("fresh.jpg");
        let tmp_file = dir.path().join("active.jpg.tmp");

        write_file_with_age(&old_file, 100, 10 * 86_400, now);
        write_file_with_age(&fresh_file, 100, 86_400, now);
        write_file_with_age(&tmp_file, 100, 30 * 86_400, now);

        let policy = CachePartitionPolicy {
            root: dir.path().to_path_buf(),
            max_bytes: 1024 * 1024,
            ttl_days: 7,
            priority_prefixes: Vec::new(),
            priority_suffixes: Vec::new(),
        };

        let report = sweep_partition(&policy, now);
        assert_eq!(report.scanned_files, 2);
        assert_eq!(report.deleted_files, 1);
        assert_eq!(report.freed_bytes, 100);
        assert!(!old_file.exists());
        assert!(fresh_file.exists());
        assert!(tmp_file.exists());
    }

    #[test]
    fn sweep_evicts_priority_before_base_and_stops_at_watermark() {
        let dir = TempDir::new().expect("tempdir");
        let now = SystemTime::now();

        let base_old = dir.path().join("base_old.webp");
        let prio_new = dir.path().join("item@640.webp");
        let prio_old = dir.path().join("book-1.preview.jpg");
        let base_new = dir.path().join("base_new.webp");

        // 4 files × 100B = 400B; max_bytes = 250B -> target watermark = 225B (need to drop >= 2 files)
        write_file_with_age(&base_old, 100, 500, now);
        write_file_with_age(&prio_new, 100, 100, now);
        write_file_with_age(&prio_old, 100, 200, now);
        write_file_with_age(&base_new, 100, 50, now);

        let policy = CachePartitionPolicy {
            root: dir.path().to_path_buf(),
            max_bytes: 250,
            ttl_days: 0,
            priority_prefixes: vec!["book-".into()],
            priority_suffixes: vec!["@".into(), ".preview.jpg".into()],
        };

        let report = sweep_partition(&policy, now);
        assert_eq!(report.deleted_files, 2);
        assert_eq!(report.remaining_bytes, 200);
        assert!(!prio_old.exists());
        assert!(!prio_new.exists());
        assert!(base_old.exists());
        assert!(base_new.exists());
    }

    #[test]
    fn touch_mtime_throttled_respects_interval() {
        let dir = TempDir::new().expect("tempdir");
        let now = SystemTime::now();
        let file = dir.path().join("page.jpg");
        write_file_with_age(&file, 16, 1200, now);

        let old_mtime = fs::metadata(&file)
            .expect("meta")
            .modified()
            .expect("mtime");
        touch_mtime_throttled(&file, Duration::from_secs(600));
        let new_mtime = fs::metadata(&file)
            .expect("meta")
            .modified()
            .expect("mtime");
        assert!(new_mtime > old_mtime);

        // Calling again immediately should not fail and keeps it recent
        touch_mtime_throttled(&file, Duration::from_secs(600));
        let after_second = fs::metadata(&file)
            .expect("meta")
            .modified()
            .expect("mtime");
        assert_eq!(new_mtime, after_second);
    }

    #[test]
    fn clear_partition_removes_files_and_empty_subdirs() {
        let dir = TempDir::new().expect("tempdir");
        let now = SystemTime::now();
        let nested = dir.path().join("a").join("b").join("x.jpg");
        write_file_with_age(&nested, 64, 10, now);

        let report = clear_partition(dir.path());
        assert_eq!(report.deleted_files, 1);
        assert_eq!(report.freed_bytes, 64);
        assert!(dir.path().exists());
        assert!(!dir.path().join("a").exists());
    }

    #[test]
    fn rotate_log_if_needed_rolls_over_when_over_limit() {
        let dir = TempDir::new().expect("tempdir");
        let log = dir.path().join("debug.log");
        fs::write(&log, vec![b'x'; 200]).expect("write log");

        rotate_log_if_needed(&log, 500);
        assert!(!dir.path().join("debug.log.1").exists());

        rotate_log_if_needed(&log, 100);
        assert!(dir.path().join("debug.log.1").exists());
        assert_eq!(
            fs::metadata(dir.path().join("debug.log.1"))
                .expect("meta")
                .len(),
            200
        );
        assert_eq!(fs::metadata(&log).expect("meta").len(), 0);
    }
}
