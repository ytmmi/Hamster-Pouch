//! `hp-doc-worker`：PDF 与漫画压缩包解析的独立常驻工作进程。
//!
//! 通信协议：按行分隔的 JSON-RPC over stdin/stdout（stderr 用于日志）。
//! - 请求：`{ "id": u64, "op": "...", "params": { ... } }`
//! - 响应：`{ "id": u64, "ok": true, "result": ... }` 或 `{ "id": u64, "ok": false, "error": "..." }`
//!
//! 生命周期：
//! - stdin EOF 立即退出（父进程崩溃不会留孤儿进程）；
//! - 收到 `shutdown` 命令后立即干净退出；
//! - 空闲超时自动退出（默认 60 s，可通过 `--idle-secs <n>` 配置）。

use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use hp_core::{HpError, HpResult};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const WORKER_ABI_VERSION: u32 = 1;
const DEFAULT_IDLE_SECS: u64 = 60;

#[derive(Deserialize)]
struct Request {
    id: u64,
    op: String,
    #[serde(default)]
    params: Value,
}

#[derive(Serialize)]
struct Response {
    id: u64,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn parse_idle_secs() -> u64 {
    let args: Vec<String> = std::env::args().collect();
    let mut i = 1;
    while i < args.len() {
        if args[i] == "--idle-secs"
            && let Some(val) = args.get(i + 1)
            && let Ok(secs) = val.parse::<u64>()
        {
            return secs.max(5);
        }
        i += 1;
    }
    DEFAULT_IDLE_SECS
}

fn req_str<'a>(params: &'a Value, key: &str) -> HpResult<&'a str> {
    params
        .get(key)
        .and_then(|v| v.as_str())
        .ok_or_else(|| HpError::InvalidArgument(format!("缺少参数 {key}")))
}

fn req_u64(params: &Value, key: &str) -> HpResult<u64> {
    params
        .get(key)
        .and_then(|v| v.as_u64())
        .ok_or_else(|| HpError::InvalidArgument(format!("缺少参数 {key}")))
}

fn write_atomic(target: &Path, bytes: &[u8]) -> HpResult<()> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| HpError::Io(format!("创建输出目录失败: {e}")))?;
    }
    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("output");
    let tmp = target.with_file_name(format!("{file_name}.{}.tmp", std::process::id()));
    std::fs::write(&tmp, bytes).map_err(|e| HpError::Io(format!("写入临时文件失败: {e}")))?;
    if let Err(e) = std::fs::rename(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(HpError::Io(format!("提交输出文件失败: {e}")));
    }
    Ok(())
}

fn handle_op(op: &str, params: &Value) -> HpResult<Value> {
    match op {
        "ping" => Ok(json!({ "abi": WORKER_ABI_VERSION })),
        "pdf.meta" => {
            let path = Path::new(req_str(params, "path")?);
            let cover_out = params.get("cover_out").and_then(|v| v.as_str());
            let meta = hp_pdf::read_pdf_meta(path).unwrap_or_default();
            let mut cover_ext: Option<String> = None;
            let mut cover_bytes_written: u64 = 0;
            if let (Some(cover), Some(out)) = (&meta.cover, cover_out) {
                let target = Path::new(out);
                write_atomic(target, &cover.bytes)?;
                cover_ext = Some(cover.ext.to_string());
                cover_bytes_written = cover.bytes.len() as u64;
            }
            Ok(json!({
                "author": meta.author,
                "description": meta.description,
                "cover_ext": cover_ext,
                "cover_bytes_written": cover_bytes_written,
            }))
        }
        "pdf.page_count" => {
            let path = Path::new(req_str(params, "path")?);
            let count = match hp_pdf::open_pdf_file(path)? {
                Some(pdf) => hp_pdf::page_count(&pdf),
                None => 0,
            };
            Ok(json!({ "count": count }))
        }
        "pdf.render_page" => {
            let path = Path::new(req_str(params, "path")?);
            let page_index = req_u64(params, "page_index")? as usize;
            let out_path = Path::new(req_str(params, "out_path")?);
            let max_width = params
                .get("max_width")
                .and_then(|v| v.as_u64())
                .map(|v| v as u32)
                .unwrap_or(hp_pdf::PDF_PAGE_WIDTH);
            let Some(pdf) = hp_pdf::open_pdf_file(path)? else {
                return Ok(json!({ "ok": false, "total": 0, "index": 0, "bytes_written": 0 }));
            };
            let total = hp_pdf::page_count(&pdf);
            if total == 0 {
                return Ok(json!({ "ok": false, "total": 0, "index": 0, "bytes_written": 0 }));
            }
            let idx = page_index.min(total - 1);
            if let Some(jpeg) = hp_pdf::render_page_jpeg(&pdf, idx, max_width) {
                write_atomic(out_path, &jpeg)?;
                Ok(json!({
                    "ok": true,
                    "total": total,
                    "index": idx,
                    "bytes_written": jpeg.len() as u64,
                }))
            } else {
                Ok(json!({
                    "ok": false,
                    "total": total,
                    "index": idx,
                    "bytes_written": 0,
                }))
            }
        }
        "manga.probe_archive" => {
            let path = Path::new(req_str(params, "path")?);
            let p = hp_manga::probe_archive(path)?;
            Ok(json!({
                "has_images": p.has_images,
                "encrypted": p.encrypted,
                "image_count": p.image_count,
                "first_image_key": p.first_image_key,
            }))
        }
        "manga.probe_folder" => {
            let path = Path::new(req_str(params, "path")?);
            let p = hp_manga::probe_folder(path)?;
            let chapters: Vec<Value> = p
                .chapters
                .into_iter()
                .map(|c| {
                    json!({
                        "key": c.key,
                        "title": c.title,
                        "kind": match c.kind {
                            hp_manga::ChapterKind::Folder => "folder",
                            hp_manga::ChapterKind::Archive => "archive",
                        },
                        "page_count": c.page_count,
                        "cover_hint": c.cover_hint,
                    })
                })
                .collect();
            Ok(json!({
                "direct_image_count": p.direct_image_count,
                "first_image": p.first_image,
                "chapters": chapters,
            }))
        }
        "manga.probe_pdf_page_count" => {
            let path = Path::new(req_str(params, "path")?);
            let count = hp_manga::probe_pdf_page_count(path).unwrap_or(0);
            Ok(json!({ "count": count }))
        }
        "manga.list_archive_images" => {
            let path = Path::new(req_str(params, "path")?);
            let pages = hp_manga::list_archive_images(path)?;
            Ok(json!({ "pages": pages }))
        }
        "manga.list_folder_images" => {
            let path = Path::new(req_str(params, "path")?);
            let pages = hp_manga::list_folder_images(path)?;
            Ok(json!({ "pages": pages }))
        }
        "manga.list_folder_chapters" => {
            let path = Path::new(req_str(params, "path")?);
            let chapters: Vec<Value> = hp_manga::list_folder_chapters(path)?
                .into_iter()
                .map(|c| {
                    json!({
                        "key": c.key,
                        "title": c.title,
                        "kind": match c.kind {
                            hp_manga::ChapterKind::Folder => "folder",
                            hp_manga::ChapterKind::Archive => "archive",
                        },
                        "page_count": c.page_count,
                        "cover_hint": c.cover_hint,
                    })
                })
                .collect();
            Ok(json!({ "chapters": chapters }))
        }
        "manga.extract_archive_page" => {
            let archive_path = Path::new(req_str(params, "archive_path")?);
            let page_key = req_str(params, "page_key")?;
            let out_path = Path::new(req_str(params, "out_path")?);
            let max_side_px = params
                .get("max_side_px")
                .and_then(|v| v.as_u64())
                .unwrap_or(1800) as u32;
            let thumb_max_side = params
                .get("thumb_max_side")
                .and_then(|v| v.as_u64())
                .unwrap_or(640) as u32;

            let raw = hp_manga::read_archive_image(archive_path, page_key)?;
            if max_side_px <= thumb_max_side {
                // 封面/缩略图档（≤ 640 px）：缩放并压缩为 WebP（回退 JPEG）。
                let (actual_path, mime, written) =
                    encode_thumb_and_write(&raw, out_path, max_side_px)?;
                Ok(json!({
                    "out_path": actual_path.to_string_lossy().to_string(),
                    "mime": mime,
                    "bytes_written": written,
                }))
            } else {
                // 阅读器原页（> 640 px）：保留原始格式与原始分辨率，不做重压。
                write_atomic(out_path, &raw)?;
                Ok(json!({
                    "out_path": out_path.to_string_lossy().to_string(),
                    "mime": Value::Null,
                    "bytes_written": raw.len() as u64,
                }))
            }
        }
        "manga.render_pdf_page" => {
            let pdf_path = Path::new(req_str(params, "pdf_path")?);
            let page_index = req_u64(params, "page_index")? as usize;
            let out_path = Path::new(req_str(params, "out_path")?);
            let max_side_px = params
                .get("max_side_px")
                .and_then(|v| v.as_u64())
                .unwrap_or(1600) as u32;
            let bytes = hp_manga::render_pdf_page_jpeg(pdf_path, page_index, max_side_px)?;
            write_atomic(out_path, &bytes)?;
            Ok(json!({
                "out_path": out_path.to_string_lossy().to_string(),
                "bytes_written": bytes.len() as u64,
            }))
        }
        "compress_thumb_file" => {
            let src_path = Path::new(req_str(params, "src_path")?);
            let out_path = Path::new(req_str(params, "out_path")?);
            let max_side_px = params
                .get("max_side_px")
                .and_then(|v| v.as_u64())
                .unwrap_or(640) as u32;
            let raw =
                std::fs::read(src_path).map_err(|e| HpError::Io(format!("读取源图片失败: {e}")))?;
            let (actual_path, mime, written) = encode_thumb_and_write(&raw, out_path, max_side_px)?;
            Ok(json!({
                "out_path": actual_path.to_string_lossy().to_string(),
                "mime": mime,
                "bytes_written": written,
            }))
        }
        other => Err(HpError::InvalidArgument(format!("未知操作: {other}"))),
    }
}

fn encode_thumb_and_write(
    raw: &[u8],
    target: &Path,
    max_side_px: u32,
) -> HpResult<(PathBuf, &'static str, u64)> {
    let img =
        image::load_from_memory(raw).map_err(|e| HpError::Io(format!("解码缩略图源失败: {e}")))?;
    // hp_media::encode_image_thumbnail 内部自动按 max_side_px 缩放并优先输出 WebP，
    // 不可用时降级写 JPEG 到同一目标路径。
    hp_media::encode_image_thumbnail(img, target, max_side_px, None, Duration::from_secs(10))?;
    let bytes = std::fs::metadata(target).map(|m| m.len()).unwrap_or(0);
    Ok((target.to_path_buf(), "image/webp", bytes))
}

fn main() {
    let idle_limit = Duration::from_secs(parse_idle_secs());
    let last_activity = Arc::new(Mutex::new(Instant::now()));

    // 空闲看门狗：连续 idle_limit 无请求则退出，释放内存。
    let watchdog_activity = Arc::clone(&last_activity);
    std::thread::Builder::new()
        .name("hp-doc-worker-idle".into())
        .spawn(move || {
            loop {
                std::thread::sleep(Duration::from_secs(5));
                let idle = watchdog_activity
                    .lock()
                    .map(|t| t.elapsed())
                    .unwrap_or(Duration::ZERO);
                if idle >= idle_limit {
                    std::process::exit(0);
                }
            }
        })
        .ok();

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());

    for line in stdin.lock().lines() {
        let Ok(line) = line else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(mut t) = last_activity.lock() {
            *t = Instant::now();
        }
        let req: Request = match serde_json::from_str(trimmed) {
            Ok(r) => r,
            Err(e) => {
                let resp = Response {
                    id: 0,
                    ok: false,
                    result: None,
                    error: Some(format!("JSON 解析失败: {e}")),
                };
                if let Ok(s) = serde_json::to_string(&resp) {
                    let _ = writeln!(out, "{s}");
                    let _ = out.flush();
                }
                continue;
            }
        };
        if req.op == "shutdown" {
            let resp = Response {
                id: req.id,
                ok: true,
                result: Some(json!({ "bye": true })),
                error: None,
            };
            if let Ok(s) = serde_json::to_string(&resp) {
                let _ = writeln!(out, "{s}");
                let _ = out.flush();
            }
            break;
        }

        let resp = match handle_op(&req.op, &req.params) {
            Ok(val) => Response {
                id: req.id,
                ok: true,
                result: Some(val),
                error: None,
            },
            Err(e) => Response {
                id: req.id,
                ok: false,
                result: None,
                error: Some(e.to_string()),
            },
        };
        if let Ok(s) = serde_json::to_string(&resp) {
            let _ = writeln!(out, "{s}");
            let _ = out.flush();
        }
        if let Ok(mut t) = last_activity.lock() {
            *t = Instant::now();
        }
    }
}
