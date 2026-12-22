//! 真实 `.mkv` 样本端到端验证（仅当本机存在 `E:\multimedia-compress` 测试目录时运行）。

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use hp_media::{
    capture_video_frame_ffmpeg, detect_best_hwaccel, extract_pgs_sup, extract_text_subtitle_window,
    index_pgs_sup, parse_pgs_sup, probe_media_tracks, render_pgs_frame_png, render_pgs_indexed_png,
};

fn bundled_bins() -> Option<(PathBuf, PathBuf)> {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let root = manifest_dir.parent()?.parent()?;
    let ffmpeg = root.join("external-cli/ffmpeg/bin/ffmpeg.exe");
    let ffprobe = root.join("external-cli/ffmpeg/bin/ffprobe.exe");
    if ffmpeg.is_file() && ffprobe.is_file() {
        Some((ffmpeg, ffprobe))
    } else {
        None
    }
}

fn first_vtt_start_sec(vtt: &str) -> Option<f64> {
    for line in vtt.lines() {
        if let Some((left, _)) = line.split_once("-->") {
            let s = left.trim().replace(',', ".");
            let parts: Vec<&str> = s.split(':').collect();
            if parts.len() == 3 {
                let h: f64 = parts[0].parse().ok()?;
                let m: f64 = parts[1].parse().ok()?;
                let sec: f64 = parts[2].parse().ok()?;
                return Some(h * 3600.0 + m * 60.0 + sec);
            } else if parts.len() == 2 {
                let m: f64 = parts[0].parse().ok()?;
                let sec: f64 = parts[1].parse().ok()?;
                return Some(m * 60.0 + sec);
            }
        }
    }
    None
}

#[test]
fn verify_real_mkv_samples() {
    let samples = [
        (
            "out_4k_av1",
            r"E:\multimedia-compress\output\电影&剧场版\【4K】世界计划 崩坏的世界与无法歌唱的未来\【4K】世界计划 崩坏的世界与无法歌唱的未来_av1.mkv",
        ),
        (
            "out_1080p_av1",
            r"E:\multimedia-compress\output\电影&剧场版\超时空辉夜姬\Cosmic.Princess.Kaguya.2026.1080p.NF.WEB-DL.MULTi.DDP5.1.H.264-VARYG_av1.mkv",
        ),
        (
            "in_4k_hevc",
            r"E:\multimedia-compress\input\电影&剧场版\【4K】世界计划 崩坏的世界与无法歌唱的未来\【4K】世界计划 崩坏的世界与无法歌唱的未来.mkv",
        ),
        (
            "in_1080p_h264",
            r"E:\multimedia-compress\input\电影&剧场版\超时空辉夜姬\Cosmic.Princess.Kaguya.2026.1080p.NF.WEB-DL.MULTi.DDP5.1.H.264-VARYG.mkv",
        ),
    ];

    if !Path::new(samples[0].1).is_file() {
        eprintln!("[skip] real MKV samples not present on this machine");
        return;
    }
    let Some((ffmpeg, ffprobe)) = bundled_bins() else {
        eprintln!("[skip] bundled ffmpeg/ffprobe not found");
        return;
    };

    let hw = detect_best_hwaccel(&ffmpeg);
    println!("HWACCEL backend = {hw}");
    assert!(!hw.is_empty());

    let tmp = tempfile::tempdir().expect("tempdir");

    for (label, path_str) in samples {
        let path = Path::new(path_str);
        assert!(path.is_file(), "missing sample: {path_str}");

        let t0 = Instant::now();
        let tracks = probe_media_tracks(path, &ffprobe, Duration::from_secs(15))
            .unwrap_or_else(|e| panic!("probe failed for {label}: {e}"));
        let probe_ms = t0.elapsed().as_millis();

        let v0 = tracks.video_tracks.first().expect("video track");
        let ext_subs: Vec<_> = tracks
            .subtitle_tracks
            .iter()
            .filter(|s| s.source == "external")
            .collect();
        let emb_subs: Vec<_> = tracks
            .subtitle_tracks
            .iter()
            .filter(|s| s.source == "embedded")
            .collect();

        println!(
            "[{label}] probe={probe_ms}ms fmt={} video={}/{}bit {}x{} audio={} emb_sub={} ext_sub={} fonts={}",
            tracks.format_name.as_deref().unwrap_or(""),
            v0.codec,
            v0.bit_depth.unwrap_or(0),
            v0.width.unwrap_or(0),
            v0.height.unwrap_or(0),
            tracks.audio_tracks.len(),
            emb_subs.len(),
            ext_subs.len(),
            tracks.font_attachments.len()
        );

        if label.contains("1080p") {
            assert!(
                ext_subs.iter().any(|s| s.kind == "ass"),
                "{label}: expected auto-matched external ASS"
            );
            let t1 = Instant::now();
            let vtt = extract_text_subtitle_window(
                path,
                0,
                60.0,
                180.0,
                false,
                &ffmpeg,
                Duration::from_secs(20),
            )
            .unwrap_or_else(|e| panic!("text sub extract failed for {label}: {e}"));
            let sub_ms = t1.elapsed().as_millis();
            let cue_count = vtt.matches("-->").count();
            let first_sec = first_vtt_start_sec(&vtt).expect("at least one VTT cue");
            println!(
                "[{label}] text_sub_win(60..240s)={sub_ms}ms cues={cue_count} first_ts={first_sec:.3}s"
            );
            assert!(cue_count > 0, "{label}: expected VTT cues");
            assert!(
                first_sec >= 55.0,
                "{label}: expected -copyts to preserve PTS >= 55s, got {first_sec:.3}s"
            );
        }

        if label.contains("4k") {
            let sup_path = tmp.path().join(format!("{label}.sup"));
            let t1 = Instant::now();
            extract_pgs_sup(
                path,
                0,
                60.0,
                Some(180.0),
                &sup_path,
                &ffmpeg,
                Duration::from_secs(20),
            )
            .unwrap_or_else(|e| panic!("pgs extract failed for {label}: {e}"));
            let pgs_ms = t1.elapsed().as_millis();
            let bytes = std::fs::read(&sup_path).expect("read sup");
            let frames = parse_pgs_sup(&bytes);
            assert!(!frames.is_empty(), "{label}: expected decoded PGS frames");
            let first_ms = frames[0].start_ms;
            let png = render_pgs_frame_png(&frames[0]).expect("encode PGS PNG");
            assert!(
                png.starts_with(b"\x89PNG\r\n\x1a\n"),
                "{label}: invalid PGS PNG header"
            );
            println!(
                "[{label}] pgs_win(60..240s)={pgs_ms}ms sup_bytes={} frames={} first_ms={first_ms}ms png_bytes={}",
                bytes.len(),
                frames.len(),
                png.len()
            );
            assert!(
                first_ms >= 55_000,
                "{label}: expected -copyts PGS PTS >= 55000ms, got {first_ms}ms"
            );
        }

        if label == "out_4k_av1" || label == "in_4k_hevc" {
            let out_png = tmp.path().join(format!("{label}_frame.png"));
            let t2 = Instant::now();
            capture_video_frame_ffmpeg(
                path,
                60.0,
                90,
                true,
                false,
                &out_png,
                &ffmpeg,
                Duration::from_secs(20),
            )
            .unwrap_or_else(|e| panic!("frame capture failed for {label}: {e}"));
            let cap_ms = t2.elapsed().as_millis();
            let png_bytes = std::fs::read(&out_png).expect("read frame png");
            assert!(
                png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
                "{label}: invalid captured PNG"
            );
            println!(
                "[{label}] capture_frame(60s,rot=90,flipH)={cap_ms}ms bytes={}",
                png_bytes.len()
            );
        }
    }
}

#[test]
fn verify_full_cached_pgs_sup_lazy_index() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let Some(root) = manifest_dir.parent().and_then(|p| p.parent()) else {
        return;
    };
    let full_sup = root.join(
        "apps/desktop/src-tauri/target/release/dev/dev-20261222-235259/data/cache/player-subs/aed76614da24e837ff7dc8e0461278adea0eab30c865b333006b69b9784a90a9_s0.sup",
    );
    if !full_sup.is_file() {
        eprintln!("[skip] cached full .sup not found");
        return;
    }
    let bytes = std::fs::read(&full_sup).expect("read full sup");
    let t0 = Instant::now();
    let indexed = index_pgs_sup(&bytes);
    let idx_ms = t0.elapsed().as_millis();
    assert!(
        indexed.len() > 1000,
        "expected >1000 frames, got {}",
        indexed.len()
    );

    let t1 = Instant::now();
    let first_png = render_pgs_indexed_png(&indexed[0]).expect("render first frame");
    let mid_png = render_pgs_indexed_png(&indexed[indexed.len() / 2]).expect("render mid frame");
    let last_png = render_pgs_indexed_png(&indexed[indexed.len() - 1]).expect("render last frame");
    let ren_ms = t1.elapsed().as_millis();

    assert!(first_png.starts_with(b"\x89PNG\r\n\x1a\n"));
    assert!(mid_png.starts_with(b"\x89PNG\r\n\x1a\n"));
    assert!(last_png.starts_with(b"\x89PNG\r\n\x1a\n"));
    println!(
        "[full_sup] bytes={} frames={} index_ms={idx_ms}ms render_3_pngs={ren_ms}ms sizes=({}, {}, {})",
        bytes.len(),
        indexed.len(),
        first_png.len(),
        mid_png.len(),
        last_png.len()
    );
}
