//! 用**开发包的真实数据**验收启动期数据检查（D256）。
//!
//! 用法：
//! ```text
//! node tools/sync-user-data.mjs --dir <临时副本>   # 先退出应用，复制一份库
//! cargo run -p hp-scanner --example startup_check_probe -- <repo.sqlite3> <repo_id> [缩略图目录]
//! ```
//!
//! 它只读传进来的那个库（默认**不要**直接对着活动库跑：检查会真的删行、真的丢调色板缓存）。
//! 输出一行 JSON，便于和检查前的库做前后对比。

use std::path::Path;

use hp_media::ThumbnailCache;
use hp_scanner::run_startup_check;

fn main() {
    let mut args = std::env::args().skip(1);
    let Some(repo_path) = args.next() else {
        eprintln!("用法: startup_check_probe <仓库库路径> <repoId> [缩略图目录]");
        std::process::exit(2);
    };
    let repo_id = args.next().unwrap_or_else(|| "probe".to_string());
    let cache = args.next().map(ThumbnailCache::new);
    let started = std::time::Instant::now();
    let report = run_startup_check(&repo_id, Path::new(&repo_path), cache.as_ref());
    println!(
        "{{\"formatVersion\":{},\"normalized\":{},\"mtimes\":{},\"palettes\":{},\"subtypeMarks\":{},\"subtypeCleared\":{},\"thumbStatus\":{},\"missingMarked\":{},\"removed\":{},\"sourcesSkipped\":{},\"errors\":{},\"error\":{},\"elapsedMs\":{}}}",
        report.format.version,
        report.format.normalized,
        report.format.mtimes,
        report.format.palettes,
        report.format.subtype_marks,
        report.format.subtype_cleared,
        report.format.thumb_status,
        report.missing.marked,
        report.missing.removed,
        report.missing.sources_skipped,
        report.errors().len(),
        report
            .error
            .as_deref()
            .map(|e| format!("\"{e}\""))
            .unwrap_or_else(|| "null".to_string()),
        started.elapsed().as_millis(),
    );
    for e in report.errors() {
        eprintln!("[处理失败] {e}");
    }
}
