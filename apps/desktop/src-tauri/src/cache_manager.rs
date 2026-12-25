//! 桌面端运行时缓存管理器（统一治理 `manga-pages`、`thumbnails`、`cache`、`debug.log`）。
//!
//! 触发策略：
//! - 启动后延迟 15 s 跑一次后台扫描；
//! - 之后每 30 min 定期巡检一次；
//! - 写入累计达到 32 MiB 时立即唤醒后台线程执行清理。
//!
//! 全部等待都经 `Condvar` 响应退出信号，保证关闭应用时无残留线程。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime};

use hp_dto::{CacheCleanResponseDto, CachePartitionStatsDto, CacheStatsResponseDto};
use hp_media::cache_gc::{
    CachePartitionPolicy, clear_partition, rotate_log_if_needed, stat_partition, sweep_partition,
};

const STARTUP_DELAY: Duration = Duration::from_secs(15);
const PERIODIC_INTERVAL: Duration = Duration::from_secs(30 * 60);
const WRITE_THRESHOLD_BYTES: u64 = 32 * 1024 * 1024;
const MIB: u64 = 1024 * 1024;

/// 可热更新的缓存策略快照（与设置项 `cache.*` 一一对应）。
#[derive(Debug, Clone)]
pub(crate) struct CachePolicyConfig {
    pub manga_max_mb: u32,
    pub manga_ttl_days: u32,
    pub thumb_max_mb: u32,
    pub thumb_ttl_days: u32,
    pub player_max_mb: u32,
    pub player_ttl_days: u32,
    pub log_max_mb: u32,
}

impl Default for CachePolicyConfig {
    fn default() -> Self {
        Self {
            manga_max_mb: 512,
            manga_ttl_days: 7,
            thumb_max_mb: 1024,
            thumb_ttl_days: 30,
            player_max_mb: 256,
            player_ttl_days: 7,
            log_max_mb: 5,
        }
    }
}

struct WakeState {
    stop: bool,
    sweep_requested: bool,
}

struct Inner {
    data_root: PathBuf,
    policy: Mutex<CachePolicyConfig>,
    wake_lock: Mutex<WakeState>,
    wake_cv: Condvar,
    bytes_written: AtomicU64,
    started: AtomicBool,
    worker: Mutex<Option<JoinHandle<()>>>,
}

/// 应用级运行时缓存治理句柄（可廉价 `Clone`）。
#[derive(Clone)]
pub(crate) struct CacheManager {
    inner: Arc<Inner>,
}

impl CacheManager {
    pub(crate) fn new(data_root: PathBuf, initial: CachePolicyConfig) -> Self {
        Self {
            inner: Arc::new(Inner {
                data_root,
                policy: Mutex::new(initial),
                wake_lock: Mutex::new(WakeState {
                    stop: false,
                    sweep_requested: false,
                }),
                wake_cv: Condvar::new(),
                bytes_written: AtomicU64::new(0),
                started: AtomicBool::new(false),
                worker: Mutex::new(None),
            }),
        }
    }

    /// 启动后台清理线程（幂等）。
    pub(crate) fn start(&self) {
        if self.inner.started.swap(true, Ordering::SeqCst) {
            return;
        }
        let inner = Arc::clone(&self.inner);
        let handle = std::thread::Builder::new()
            .name("hp-cache-gc".into())
            .spawn(move || {
                // ① 启动后延迟 15 s 首次清理（可被退出中断）。
                if wait_or_stop(&inner, STARTUP_DELAY) {
                    return;
                }
                run_sweep_inner(&inner);

                // ② 循环：每 30 min 或收到写入阈值唤醒。
                loop {
                    if wait_or_stop(&inner, PERIODIC_INTERVAL) {
                        return;
                    }
                    run_sweep_inner(&inner);
                }
            })
            .ok();
        if let Ok(mut guard) = self.inner.worker.lock() {
            *guard = handle;
        }
    }

    /// 退出前停止后台线程（幂等）。
    pub(crate) fn stop(&self) {
        if let Ok(mut wake) = self.inner.wake_lock.lock() {
            wake.stop = true;
            self.inner.wake_cv.notify_all();
        }
        if let Ok(mut guard) = self.inner.worker.lock()
            && let Some(handle) = guard.take()
        {
            let _ = handle.join();
        }
    }

    /// 热更新缓存配额与 TTL（`setting_set` / `setting_reset` 触发）。
    pub(crate) fn update_policy(&self, next: CachePolicyConfig) {
        if let Ok(mut guard) = self.inner.policy.lock() {
            *guard = next;
        }
        self.request_sweep();
    }

    /// 获取当前策略快照。
    pub(crate) fn policy_snapshot(&self) -> CachePolicyConfig {
        self.inner
            .policy
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    /// 记录一次缓存写入字节数；累计达到 32 MiB 时唤醒后台清理。
    pub(crate) fn record_write(&self, bytes: u64) {
        if bytes == 0 {
            return;
        }
        let total = self.inner.bytes_written.fetch_add(bytes, Ordering::Relaxed) + bytes;
        if total >= WRITE_THRESHOLD_BYTES {
            self.inner.bytes_written.store(0, Ordering::Relaxed);
            self.request_sweep();
        }
    }

    /// 主动唤醒后台线程执行一次清理。
    pub(crate) fn request_sweep(&self) {
        if let Ok(mut wake) = self.inner.wake_lock.lock()
            && !wake.stop
        {
            wake.sweep_requested = true;
            self.inner.wake_cv.notify_all();
        }
    }

    /// 统计所有受管分区的当前占用。
    pub(crate) fn stats(&self) -> CacheStatsResponseDto {
        let cfg = self.policy_snapshot();
        let manga_dir = self.inner.data_root.join("manga-pages");
        let thumb_dir = self.inner.data_root.join("thumbnails");
        let player_dir = self.inner.data_root.join("cache");
        let log_path = self.inner.data_root.join("debug.log");

        let manga_s = stat_partition(&manga_dir);
        let thumb_s = stat_partition(&thumb_dir);
        let player_s = stat_partition(&player_dir);
        let log_bytes = std::fs::metadata(&log_path).map(|m| m.len()).unwrap_or(0);
        let log_count = if log_path.exists() { 1 } else { 0 };

        let total_bytes = manga_s
            .total_bytes
            .saturating_add(thumb_s.total_bytes)
            .saturating_add(player_s.total_bytes)
            .saturating_add(log_bytes);

        let partitions = vec![
            CachePartitionStatsDto {
                id: "manga_pages".into(),
                path: manga_dir.to_string_lossy().to_string(),
                file_count: manga_s.file_count,
                total_bytes: manga_s.total_bytes,
                max_bytes: u64::from(cfg.manga_max_mb) * MIB,
                ttl_days: cfg.manga_ttl_days,
            },
            CachePartitionStatsDto {
                id: "thumbnails".into(),
                path: thumb_dir.to_string_lossy().to_string(),
                file_count: thumb_s.file_count,
                total_bytes: thumb_s.total_bytes,
                max_bytes: u64::from(cfg.thumb_max_mb) * MIB,
                ttl_days: cfg.thumb_ttl_days,
            },
            CachePartitionStatsDto {
                id: "player_cache".into(),
                path: player_dir.to_string_lossy().to_string(),
                file_count: player_s.file_count,
                total_bytes: player_s.total_bytes,
                max_bytes: u64::from(cfg.player_max_mb) * MIB,
                ttl_days: cfg.player_ttl_days,
            },
            CachePartitionStatsDto {
                id: "debug_log".into(),
                path: log_path.to_string_lossy().to_string(),
                file_count: log_count,
                total_bytes: log_bytes,
                max_bytes: u64::from(cfg.log_max_mb) * MIB,
                ttl_days: 0,
            },
        ];

        CacheStatsResponseDto {
            partitions,
            total_bytes,
            log_bytes,
        }
    }

    /// 清理指定分区或全部受管分区。
    pub(crate) fn clean(&self, partition: &str) -> Result<CacheCleanResponseDto, String> {
        let mut deleted_files: u64 = 0;
        let mut freed_bytes: u64 = 0;

        let clean_dir = |name: &str, deleted: &mut u64, freed: &mut u64| {
            let report = clear_partition(&self.inner.data_root.join(name));
            *deleted = deleted.saturating_add(report.deleted_files);
            *freed = freed.saturating_add(report.freed_bytes);
        };
        let clean_log = |deleted: &mut u64, freed: &mut u64| {
            for fname in ["debug.log", "debug.log.1"] {
                let p = self.inner.data_root.join(fname);
                if let Ok(meta) = std::fs::metadata(&p) {
                    let size = meta.len();
                    if fname == "debug.log" {
                        if std::fs::write(&p, b"").is_ok() {
                            *deleted += 1;
                            *freed = freed.saturating_add(size);
                        }
                    } else if std::fs::remove_file(&p).is_ok() {
                        *deleted += 1;
                        *freed = freed.saturating_add(size);
                    }
                }
            }
        };

        match partition {
            "manga_pages" => clean_dir("manga-pages", &mut deleted_files, &mut freed_bytes),
            "thumbnails" => clean_dir("thumbnails", &mut deleted_files, &mut freed_bytes),
            "player_cache" => clean_dir("cache", &mut deleted_files, &mut freed_bytes),
            "debug_log" => clean_log(&mut deleted_files, &mut freed_bytes),
            "all" => {
                clean_dir("manga-pages", &mut deleted_files, &mut freed_bytes);
                clean_dir("thumbnails", &mut deleted_files, &mut freed_bytes);
                clean_dir("cache", &mut deleted_files, &mut freed_bytes);
                clean_log(&mut deleted_files, &mut freed_bytes);
            }
            other => return Err(format!("未知缓存分区: {other}")),
        }

        Ok(CacheCleanResponseDto {
            deleted_files,
            freed_bytes,
        })
    }
}

fn wait_or_stop(inner: &Inner, timeout: Duration) -> bool {
    let Ok(guard) = inner.wake_lock.lock() else {
        return true;
    };
    if guard.stop {
        return true;
    }
    let (mut guard, _) = inner
        .wake_cv
        .wait_timeout_while(guard, timeout, |s| !s.stop && !s.sweep_requested)
        .unwrap_or_else(|e| e.into_inner());
    let should_stop = guard.stop;
    guard.sweep_requested = false;
    should_stop
}

fn run_sweep_inner(inner: &Inner) {
    let cfg = inner.policy.lock().map(|g| g.clone()).unwrap_or_default();
    let now = SystemTime::now();

    let manga_policy = CachePartitionPolicy {
        root: inner.data_root.join("manga-pages"),
        max_bytes: u64::from(cfg.manga_max_mb) * MIB,
        ttl_days: cfg.manga_ttl_days,
        priority_prefixes: Vec::new(),
        priority_suffixes: Vec::new(),
    };
    let thumb_policy = CachePartitionPolicy {
        root: inner.data_root.join("thumbnails"),
        max_bytes: u64::from(cfg.thumb_max_mb) * MIB,
        ttl_days: cfg.thumb_ttl_days,
        priority_prefixes: vec!["book-".into(), "cleanable-covers".into()],
        priority_suffixes: vec!["@".into(), ".preview.jpg".into()],
    };
    let player_policy = CachePartitionPolicy {
        root: inner.data_root.join("cache"),
        max_bytes: u64::from(cfg.player_max_mb) * MIB,
        ttl_days: cfg.player_ttl_days,
        priority_prefixes: Vec::new(),
        priority_suffixes: Vec::new(),
    };

    let _ = sweep_partition(&manga_policy, now);
    let _ = sweep_partition(&thumb_policy, now);
    let _ = sweep_partition(&player_policy, now);
    rotate_log_if_needed(
        &inner.data_root.join("debug.log"),
        u64::from(cfg.log_max_mb) * MIB,
    );
}
