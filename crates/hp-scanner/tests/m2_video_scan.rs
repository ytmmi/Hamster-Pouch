//! M2 视频扫描回归：真实 ffmpeg/ffprobe 下的视频索引、首帧缩略图、进度收敛。
//!
//! 依赖仓库内捆绑的 `external-cli/ffmpeg`；缺失时跳过（不把 CI 卡在外部依赖上）。

use std::path::{Path, PathBuf};
use std::time::Duration;

use hp_core::ThumbStatus;
use hp_repo::RepoDb;
use hp_scanner::{ScanOptions, ScanPhase, ScanProgress, Scanner};

/// 捆绑的 ffmpeg/ffprobe；不存在则返回 None。
fn bundled_bins() -> Option<(PathBuf, PathBuf)> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()?
        .parent()?
        .join("external-cli/ffmpeg/bin");
    let ffmpeg = dir.join("ffmpeg.exe");
    let ffprobe = dir.join("ffprobe.exe");
    (ffmpeg.exists() && ffprobe.exists()).then_some((ffmpeg, ffprobe))
}

/// 用捆绑 ffmpeg 生成一段确定性测试视频。
fn make_video(ffmpeg: &Path, path: &Path) {
    let out = std::process::Command::new(ffmpeg)
        .args(["-y", "-f", "lavfi", "-i"])
        .arg("testsrc=duration=3:size=640x360:rate=15")
        .args(["-pix_fmt", "yuv420p"])
        .arg(path)
        .output()
        .expect("启动 ffmpeg 失败");
    assert!(
        out.status.success(),
        "生成测试视频失败: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn options(ffmpeg: PathBuf, ffprobe: PathBuf, cache: hp_media::ThumbnailCache) -> ScanOptions {
    ScanOptions {
        full: false,
        ffmpeg_bin: Some(ffmpeg),
        ffprobe_bin: Some(ffprobe),
        archive_manga_probe: None,
        thumbnail_cache: Some(cache),
        video_timeout: Duration::from_secs(20),
    }
}

/// 用捆绑 ffmpeg 生成一段确定性测试音频（前半正弦、后半静音）。
///
/// 前半有声 / 后半无声是**有意的**：它让"波形图真的按时间画了"这件事可断言。
fn make_audio(ffmpeg: &Path, path: &Path) {
    let out = std::process::Command::new(ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=2",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=44100:cl=mono:d=2",
            "-filter_complex",
            "[0:a][1:a]concat=n=2:v=0:a=1[a]",
            "-map",
            "[a]",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "128k",
        ])
        .arg(path)
        .output()
        .expect("启动 ffmpeg 失败");
    assert!(
        out.status.success(),
        "生成测试音频失败: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// **端到端：音频走完整链路**（2026-10-17 / D115）。
///
/// 这条覆盖的是"从磁盘上的一个 mp3，到索引里一行完整记录、再到缓存里一张波形 PNG"。
/// 单元测试各自绿**不等于**这条路通：`scan_task` 算哈希与元数据、`scanner` 写行、
/// `thumb.get` 的音频分流调 `generate_waveform`——三条链路各自有分支，
/// 只有端到端跑一次才知道它们接得上。
///
/// 依赖仓库内捆绑的 ffmpeg；缺失时跳过（与视频用例同款，不把 CI 卡在外部依赖上）。
#[test]
fn audio_source_scans_fully_and_yields_a_waveform_png() {
    let Some((ffmpeg, ffprobe)) = bundled_bins() else {
        eprintln!("跳过：未找到 external-cli/ffmpeg");
        return;
    };

    let tmp = tempfile::tempdir().expect("创建临时目录失败");
    let src_dir = tmp.path().join("audio");
    std::fs::create_dir_all(&src_dir).expect("创建媒体源目录失败");
    let audio_path = src_dir.join("song.mp3");
    make_audio(&ffmpeg, &audio_path);

    let mut db = RepoDb::create(tmp.path().join("repo.sqlite3"), "测试仓库").expect("创建仓库失败");
    let source = db
        .mount_source("test-repo", src_dir.to_str().unwrap(), None, None)
        .expect("挂载媒体源失败");

    let cache = hp_media::ThumbnailCache::new(tmp.path().join("thumbs"));
    let scanner = Scanner::new();
    let opts = options(ffmpeg.clone(), ffprobe, cache.clone());
    let mut progress = |_p: &ScanProgress| {};
    let outcome = scanner
        .scan_source(&mut db, &source, &opts, &mut progress)
        .expect("扫描失败");
    assert_eq!(outcome.indexed, 1, "音频应被索引");

    // ① 索引行：**不再是占位行**（D115）——有内容哈希、`ok` 状态、ffprobe 元数据；
    //    感知哈希仍为空（音频没有视觉本体）。
    let row = db
        .get_file_by_path(source.id.as_str(), "song.mp3")
        .expect("查询失败")
        .expect("音频应已索引");
    assert!(
        row.content_hash.is_some(),
        "音频升级后应有内容哈希（D115 取代 D11 占位行）"
    );
    assert_eq!(row.verify_status, hp_core::VerifyStatus::Ok, "状态应为 ok");
    assert!(
        row.perceptual_hash.is_none(),
        "音频没有视觉本体，不该有感知哈希"
    );
    let info = row
        .media_info_json
        .as_deref()
        .expect("音频应有 ffprobe 元数据（D115）");
    assert!(info.contains("duration"), "元数据里应有时长，实际：{info}");
    assert!(
        info.contains("\"codec_type\": \"audio\"") || info.contains("\"codec_type\":\"audio\""),
        "元数据里应有音频流，实际：{info}"
    );

    // ② 波形图：走**生产代码路径**（`thumb.get` → `generate_thumbnail` 的音频分流 =
    //    `generate_waveform`），按内容哈希落到缩略图缓存；PNG 魔数 + 能解回、尺寸等于约定值。
    //
    //    **分片目录由调用方先建**：这是本 crate 的既有约定（`ThumbnailCache::ensure_dir_for`
    //    就是给调用方用的），`extract_thumbnail` / `generate_image_thumbnail` /
    //    `generate_image_preview` 四个生成函数**都**如此——生产侧的 `thumb_get`
    //    在分派之前就为**所有**媒体类型建好了它。因此这里照做，不另立第五种约定。
    //    （这条由本用例第一版实测发现：不建目录时 ffmpeg 报 "Could not open file"，
    //    说明"生成函数自己建目录"从来不是本 crate 的契约。）
    let hash = row.content_hash.clone().expect("应有哈希");
    let wave_path = cache.path_for_audio(&hash);
    assert!(
        !wave_path.exists(),
        "前提校验：扫描期**不该**生成波形图（按需生成，与视频首帧同款）——\
         若它在扫描期就出现，说明有第二条生成路径"
    );
    cache.ensure_dir_for(&hash).expect("建分片目录失败");
    hp_media::generate_waveform(
        &audio_path,
        &wave_path,
        hp_media::WAVE_SIZE,
        &ffmpeg,
        Duration::from_secs(30),
    )
    .unwrap_or_else(|e| panic!("波形图应生成成功，实际失败：{e}"));
    assert!(wave_path.exists(), "波形图应落盘");

    let mut head = [0u8; 8];
    {
        use std::io::Read;
        std::fs::File::open(&wave_path)
            .expect("打开波形图失败")
            .read_exact(&mut head)
            .expect("读取波形图失败");
    }
    assert_eq!(
        head,
        [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A],
        "应为 PNG"
    );
    let img = image::open(&wave_path).expect("读取波形图失败");
    assert_eq!(
        (img.width(), img.height()),
        hp_media::WAVE_SIZE,
        "波形尺寸应等于唯一尺寸常量（三处共用同一张）"
    );

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn video_source_scans_with_thumbnail_and_progress_reaches_total() {
    let Some((ffmpeg, ffprobe)) = bundled_bins() else {
        eprintln!("跳过：未找到 external-cli/ffmpeg");
        return;
    };

    let tmp = tempfile::tempdir().expect("创建临时目录失败");
    let src_dir = tmp.path().join("videos");
    std::fs::create_dir_all(&src_dir).expect("创建媒体源目录失败");
    make_video(&ffmpeg, &src_dir.join("clip.mp4"));

    let mut db = RepoDb::create(tmp.path().join("repo.sqlite3"), "测试仓库").expect("创建仓库失败");
    let source = db
        .mount_source("test-repo", src_dir.to_str().unwrap(), None, None)
        .expect("挂载媒体源失败");

    let scanner = Scanner::new();
    let opts = options(
        ffmpeg,
        ffprobe,
        hp_media::ThumbnailCache::new(tmp.path().join("thumbs")),
    );

    let mut frames: Vec<(ScanPhase, u64, u64)> = Vec::new();
    let outcome = {
        let mut progress = |p: &ScanProgress| frames.push((p.phase, p.processed, p.total));
        scanner
            .scan_source(&mut db, &source, &opts, &mut progress)
            .expect("扫描失败")
    };

    assert_eq!(outcome.indexed, 1, "视频应被索引");
    assert!(!outcome.cancelled);

    // 进度必须收敛到 100%：旧实现逐文件上报 processed=i，最后一格永远停在 total-1。
    let last_indexing = frames
        .iter()
        .rfind(|(phase, _, _)| *phase == ScanPhase::Indexing)
        .expect("应有索引阶段进度");
    assert_eq!(
        (last_indexing.1, last_indexing.2),
        (1, 1),
        "索引阶段最后一帧应为 1/1，实际 {last_indexing:?}"
    );
    // 进度单调不减（遍历阶段 total=0 表示未知，不参与比较）
    let mut prev = 0u64;
    for (phase, processed, total) in &frames {
        if *phase == ScanPhase::Indexing && *total > 0 {
            assert!(*processed >= prev, "进度不得回退: {frames:?}");
            prev = *processed;
        }
    }

    // 视频行：内容哈希 + 首帧缩略图 + 首帧感知哈希 + ffprobe 元数据
    let row = db
        .get_file_by_path(source.id.as_str(), "clip.mp4")
        .expect("查询失败")
        .expect("视频应已索引");
    assert!(row.content_hash.is_some(), "视频应有内容哈希");
    assert_eq!(
        row.thumb_status,
        ThumbStatus::Generated,
        "视频应生成首帧缩略图"
    );
    assert!(row.perceptual_hash.is_some(), "首帧应产生感知哈希");
    assert!(
        row.media_info_json
            .as_deref()
            .is_some_and(|j| j.contains("duration")),
        "应缓存 ffprobe 媒体信息"
    );

    // 二次扫描（size/mtime 未变）不应重复抽帧/探测
    let mut frames2: Vec<u64> = Vec::new();
    let outcome2 = {
        let mut progress = |p: &ScanProgress| frames2.push(p.processed);
        scanner
            .scan_source(&mut db, &source, &opts, &mut progress)
            .expect("二次扫描失败")
    };
    assert_eq!(outcome2.indexed, 0, "未变更的视频不应重新索引");
    assert_eq!(
        outcome2.changed, 0,
        "未变更的视频不应重建行（省掉重复哈希/抽帧）"
    );
    assert!(frames2.contains(&1), "二次扫描同样应上报到 100%");
}

#[test]
fn cancel_is_not_an_error_and_reports_cancelled() {
    // 取消必须走"已完成部分"的 Ok 结果，而不是 Err——否则命令层会把它当扫描错误弹给用户。
    let tmp = tempfile::tempdir().expect("创建临时目录失败");
    let src_dir = tmp.path().join("photos");
    std::fs::create_dir_all(&src_dir).expect("创建媒体源目录失败");
    for i in 0..50u8 {
        let img = image::GrayImage::from_fn(16, 16, |x, y| {
            image::Luma([(x.wrapping_add(y).wrapping_add(i as u32)) as u8])
        });
        img.save(src_dir.join(format!("p{i:02}.png")))
            .expect("写测试图失败");
    }

    let mut db = RepoDb::create(tmp.path().join("repo.sqlite3"), "测试仓库").expect("创建仓库失败");
    let source = db
        .mount_source("test-repo", src_dir.to_str().unwrap(), None, None)
        .expect("挂载媒体源失败");

    let scanner = Scanner::new();
    let scanner_for_scan = scanner.clone();
    let (tx, rx) = std::sync::mpsc::channel::<bool>();

    let handle = std::thread::spawn(move || {
        let options = ScanOptions::default();
        let mut progress = |p: &ScanProgress| {
            // current 非空 = 已进入逐文件索引（此时 reset 早已执行）
            let _ = tx.send(p.current.is_some());
        };
        let mut db = db;
        scanner_for_scan.scan_source(&mut db, &source, &options, &mut progress)
    });

    // 等到第一个"逐文件"进度帧后再取消，保证取消落在扫描进行中
    let mut started = false;
    while !started {
        match rx.recv_timeout(Duration::from_secs(30)) {
            Ok(v) => started = v,
            Err(_) => panic!("未等到索引阶段进度帧"),
        }
    }
    scanner.cancel();

    let outcome = handle
        .join()
        .expect("扫描线程不应 panic")
        .expect("取消不应作为错误返回");
    assert!(outcome.cancelled, "取消后应标记 cancelled");
}

/// 缺陷 0003 的回归（扫描器侧）：**外部**取消标志是"任务自己的"通道，
/// 在扫描开始**之前**置位也必须生效——`scan_source_with_cancel` 开头的 `reset()`
/// 只清 `Scanner` 自身的标志，不得把已登记任务的取消请求抹掉。
///
/// 这条正是"登记任务后立刻取消"的窗口：桥接层在启动线程**之前**登记任务并置位控制块标志，
/// 扫描线程随后才进入 `scan_source_inner` 的 `reset()`。旧实现（只有 `Scanner` 自身标志）
/// 会在这时丢掉取消请求，表现为"点了取消没反应"。
#[test]
fn external_cancel_flag_survives_scan_start_reset() {
    let tmp = tempfile::tempdir().expect("创建临时目录失败");
    let src_dir = tmp.path().join("photos");
    std::fs::create_dir_all(&src_dir).expect("创建媒体源目录失败");
    for i in 0..20u8 {
        let img = image::GrayImage::from_fn(8, 8, |x, y| {
            image::Luma([(x.wrapping_add(y).wrapping_add(i as u32)) as u8])
        });
        img.save(src_dir.join(format!("p{i:02}.png")))
            .expect("写测试图失败");
    }

    let mut db = RepoDb::create(tmp.path().join("repo.sqlite3"), "测试仓库").expect("创建仓库失败");
    let source = db
        .mount_source("test-repo", src_dir.to_str().unwrap(), None, None)
        .expect("挂载媒体源失败");

    let scanner = Scanner::new();
    let options = ScanOptions::default();
    // 任务登记后立刻取消：此时扫描线程还没开始，reset() 尚未执行
    let external = std::sync::atomic::AtomicBool::new(true);
    let mut progress = |_: &ScanProgress| {};
    let outcome = scanner
        .scan_source_with_cancel(&external, &mut db, &source, &options, &mut progress)
        .expect("取消不应作为错误返回");

    assert!(
        outcome.cancelled,
        "外部取消标志必须生效（不得被扫描启动时的 reset 清掉）"
    );
    assert_eq!(
        outcome.indexed, 0,
        "取消发生在索引之前 → 不应写入任何文件行"
    );
}
