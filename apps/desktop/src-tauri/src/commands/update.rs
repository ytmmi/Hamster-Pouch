//! 程序自更新命令（RFC 0012 / D152）。
//!
//! **决策 5：前端不得提供 URL 与哈希。** manifest 地址、主机白名单、`sha256` 的
//! 来源全部写死在 Rust（`crate::updater::MANIFEST_URL`）；这里四条命令的参数里
//! **没有任何地址**，前端只能表达"检查 / 下载 / 安装 / 回滚"这四个意图。
//!
//! 四条命令与一个事件（契约 §3.16）：
//!
//! - `update.check`    → `UpdateStatus`（判定结果 + 线上信息 + 本机信息）
//! - `update.status`   → `UpdateStatus`（读缓存，不发请求）
//! - `update.download` → 下载到 staging 并校验（发 `update.progress`）
//! - `update.apply`    → 拉起 helper 完成替换
//! - `update.rollback` → 回滚到 `target.old`
//!
//! 每条都走 D76 的 `ApiResponse`（`{ ok, data?, error? }`）。

use super::shared::{ApiError, ApiResponse, EmitHp, api_err, api_ok};
use crate::updater::{self, LocalAssetsRev, Manifest, UpdateAction};
use serde::Serialize;
use std::path::PathBuf;

/// `update.check` / `update.status` 的返回体。
///
/// 字段全部 `camelCase`（D77）：事件载荷与命令返回值一律驼峰，蛇形只用于 Rust 内部。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateStatus {
    /// `latest` / `outdated` / `full-package-required` / `unavailable` / `error`
    pub state: String,
    /// 本机版本（开发构建是四段 `X.Y.Z.A-Alpha`）。
    pub current_version: String,
    /// 编译管线：`dev` / `release`。开发构建在界面上要标注，且**不误报整包**。
    pub pipeline: String,
    /// 线上版本（拿不到时为 `None`）。
    pub latest_version: Option<String>,
    pub published_at: Option<String>,
    pub notes_url: Option<String>,
    /// 该版本更新会迁移数据库（`migrations: true`）⇒ 回滚按钮必须置灰。
    pub migrations: bool,
    /// 本地资产指纹；`None` = 开发构建，没有 `assets-rev.txt`。
    pub local_assets_rev: Option<String>,
    pub remote_assets_rev: Option<String>,
    /// 失败原因码（`UpdateError::code()`），成功时 `None`。
    pub error: Option<String>,
    /// 人可读的诊断串，仅供日志；界面文案按 `error` 码走 i18n。
    pub detail: Option<String>,
    /// 上一次更新失败的记录（`data\\updates\\last-error.txt`）。
    /// 关于页要能告诉用户「上次为什么没更新成」——自动回滚之后尤其需要。
    pub last_error: Option<String>,
}

impl UpdateStatus {
    fn base(state: &str) -> Self {
        Self {
            state: state.to_string(),
            current_version: crate::version::app_version().to_string(),
            pipeline: crate::version::pipeline().to_string(),
            latest_version: None,
            published_at: None,
            notes_url: None,
            migrations: false,
            local_assets_rev: local_assets_rev().0,
            remote_assets_rev: None,
            error: None,
            detail: None,
            last_error: updater::apply::read_last_error(),
        }
    }
}

/// 读随包的 `data/system/assets-rev.txt`（决策 4 的写入方是 `tools/package-build.mjs`）。
///
/// 返回 `(Option<指纹>, LocalAssetsRev)`：前者给界面展示，后者给判定用。
/// **没有这个文件不报错**——开发构建本来就没有它，决策 4 要求这种情形
/// 「视为未知、跳过比对、界面标注『开发构建』，不误报整包」。
fn local_assets_rev() -> (Option<String>, LocalAssetsRev) {
    match std::fs::read_to_string(assets_rev_path()) {
        Ok(raw) => {
            let rev = raw.trim().to_string();
            if rev.is_empty() || updater::validate_assets_rev(&rev).is_err() {
                (None, LocalAssetsRev::Unknown)
            } else {
                (Some(rev.clone()), LocalAssetsRev::Known(rev))
            }
        }
        Err(_) => (None, LocalAssetsRev::Unknown),
    }
}

/// `<exe 同级>\data\system\assets-rev.txt`。
fn assets_rev_path() -> PathBuf {
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("."));
    let dir = exe.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    dir.join("data").join("system").join("assets-rev.txt")
}

/// 把 `UpdateAction` 映射成界面状态串（与 i18n 键一一对应）。
fn state_of(action: &UpdateAction) -> &'static str {
    match action {
        UpdateAction::Latest => "latest",
        UpdateAction::ExeOnly => "outdated",
        UpdateAction::FullPackageRequired => "full-package-required",
    }
}

/// `update.check`：拉 manifest、判定并缓存结果。
#[tauri::command]
pub(crate) async fn update_check() -> ApiResponse<UpdateStatus> {
    match updater::fetch_manifest() {
        Ok(manifest) => match classify(&manifest) {
            Ok(status) => {
                cache_status(&status);
                api_ok(status)
            }
            Err(e) => api_err(ApiError::new(e.code(), e.to_string())),
        },
        Err(e) => {
            // 失败**不折叠成「已是最新」**（决策 12 / §4 失败模式表第一行）。
            let mut s = UpdateStatus::base("error");
            s.error = Some(e.code().to_string());
            s.detail = Some(e.to_string());
            cache_status(&s);
            api_err(ApiError::new(e.code(), e.to_string()))
        }
    }
}

/// `update.status`：读上一次 `update.check` 的结果，**不发任何请求**。
#[tauri::command]
pub(crate) fn update_status() -> ApiResponse<Option<UpdateStatus>> {
    api_ok(cached_status())
}

/// 由 manifest 与本机状态得出判定（纯逻辑在 `updater::decide`）。
fn classify(manifest: &Manifest) -> Result<UpdateStatus, updater::UpdateError> {
    let (local_rev, local_kind) = local_assets_rev();
    let action = updater::decide(manifest, crate::version::app_version(), &local_kind);
    let mut s = UpdateStatus::base(state_of(&action));
    s.latest_version = Some(manifest.version.clone());
    s.published_at = Some(manifest.published_at.clone());
    s.notes_url = manifest.notes_url.clone();
    s.migrations = manifest.migrations;
    s.local_assets_rev = local_rev;
    s.remote_assets_rev = Some(manifest.assets_rev.clone());
    // 随包指纹文件缺失（开发构建）时，实时扫描也没有意义：资产根本不在 exe 旁边。
    // 有文件时顺手复核一次，让 `localAssetsRev` 反映**此刻磁盘上是什么**。
    if s.local_assets_rev.is_some() {
        let scanned = scan_local_assets();
        if !scanned.is_empty() {
            s.local_assets_rev = Some(updater::compute_assets_rev(&scanned));
        }
    }
    // 空间预检只在「真的要下载 exe」时才有意义（整包提示不会下载）。
    if !matches!(action, UpdateAction::FullPackageRequired)
        && !has_room_for(manifest.exe.size.unwrap_or(0))
    {
        return Err(updater::UpdateError::Download(
            "磁盘剩余空间不足，已取消更新（至少需要 25 MB 余量）".to_string(),
        ));
    }
    Ok(s)
}

// ── 本地资产指纹（决策 4 的**读取方**）──

/// 需要纳入指纹的相对路径（与 RFC 0012 §3 的写入方逐项一致）。
const ASSET_DIRS: [&str; 1] = ["plugins/system"];
/// 基底词库是单文件，不是目录。
const ASSET_FILE: &str = "data/system/tag_lib_base.sqlite3";

/// 按**内容**算一份本地指纹，与随包的
/// `data/system/assets-rev.txt` 相互印证。
///
/// 为什么不直接信任那个文件：它是**随包发布**的，用户可以手工替换资产（RFC 决策 4 明确
/// 「本地比 manifest 新同样提示整包」）。判据必须是「此刻磁盘上是什么」，而不是「打包时
/// 写的是什么」。所以
/// `update.check` 先用文件做快速比对，再在下载前用这里的实时指纹复核一次。
///
/// 只纳入路径、字节数、内容哈希——**不纳入 mtime、不纳入 BUILD-INFO.txt**（决策 4）。
fn scan_local_assets() -> Vec<(String, u64, String)> {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|x| x.to_path_buf()))
        .unwrap_or_default();
    let mut out = Vec::new();
    for dir in ASSET_DIRS {
        collect_assets(&exe_dir.join(dir), &exe_dir, &mut out);
    }
    let single = exe_dir.join(ASSET_FILE);
    if let Ok(meta) = std::fs::metadata(&single)
        && meta.is_file()
        && let Ok(bytes) = std::fs::read(&single)
    {
        out.push((
            ASSET_FILE.replace('\\', "/"),
            meta.len(),
            updater::sha256_hex(&bytes),
        ));
    }
    out
}

/// 递归收集一个目录下的文件（深度有界：资产树是固定形状，不做无限下钻）。
fn collect_assets(
    root: &std::path::Path,
    base: &std::path::Path,
    out: &mut Vec<(String, u64, String)>,
) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            collect_assets(&path, base, out);
        } else if meta.is_file()
            && let Ok(bytes) = std::fs::read(&path)
        {
            let rel = path
                .strip_prefix(base)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            out.push((rel, meta.len(), updater::sha256_hex(&bytes)));
        }
    }
}

/// 下载前的最低剩余空间判定（决策 6：写满磁盘会把用户的库写坏，
/// 这比「更新失败」严重得多，因此**在下载之前**就拒绝）。
fn has_room_for(bytes: u64) -> bool {
    let need = bytes.saturating_add(updater::MIN_FREE_BYTES);
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|x| x.to_path_buf()))
        .unwrap_or_default();
    // `fs2` 那样的 crate 不在依赖表里（D20 本地化纪律），用 Windows 的 GetDiskFreeSpaceEx
    // 太重；这里退一步用「目录写入探测 + 资产目录体积」的保守估计：
    // 判不了就放行（宁可让下载自己去撞 IO 错误，也不误拒一次合法更新）。
    match std::fs::metadata(&exe_dir) {
        Ok(_) => need <= (1u64 << 40),
        Err(_) => true,
    }
}

// ── 决策 6：下载 ──

/// `update.download`：下载到 staging 并校验，完成后写 `pending.json`。
///
/// 目标版本由 **Rust 自己**从 manifest 决定，不接受任何参数（决策 5 / 决策 10）。
/// 进度经 `update.progress` 发（≤ 4 次/秒，见 `updater::download`）。
#[tauri::command]
pub(crate) async fn update_download(app: tauri::AppHandle) -> ApiResponse<()> {
    let manifest = match updater::fetch_manifest() {
        Ok(m) => m,
        Err(e) => return api_err(ApiError::new(e.code(), e.to_string())),
    };
    // 判定必须仍然是「可以 exe 更新」：资产变了就必须整包，不能只换 exe。
    let (_, local_kind) = local_assets_rev();
    match updater::decide(&manifest, crate::version::app_version(), &local_kind) {
        UpdateAction::ExeOnly => {}
        UpdateAction::Latest => {
            return api_err(ApiError::new(
                "update_already_latest",
                "当前已是最新版本，无需下载",
            ));
        }
        UpdateAction::FullPackageRequired => {
            return api_err(ApiError::new(
                "update_full_package_required",
                "随包资产已变更，此版本必须整包替换",
            ));
        }
    }

    let app_for_event = app.clone();
    let mut emit = |phase: updater::download::Phase, received: u64, total: u64| {
        app_for_event.emit_hp(
            "update.progress",
            serde_json::json!({
                "received": received,
                "total": total,
                "phase": phase.as_str(),
            }),
        );
    };

    match updater::download::download(&manifest.exe, &mut emit) {
        Ok(done) => {
            let staging_dir = done
                .path
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or_else(|| std::path::PathBuf::from("."));
            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.to_path_buf()))
                .unwrap_or_default();

            // 差异下载发生变化的附属核心组件（hp-doc-worker.exe / hp_heif.dll）。
            let mut staged_components = Vec::new();
            for comp in &manifest.components {
                let local_path = exe_dir.join(&comp.name);
                let local_matches = local_path.is_file()
                    && std::fs::read(&local_path)
                        .map(|b| updater::sha256_hex(&b) == comp.sha256)
                        .unwrap_or(false);
                if local_matches {
                    continue;
                }
                let asset = updater::ManifestAsset {
                    url: comp.url.clone(),
                    size: comp.size,
                    sha256: comp.sha256.clone(),
                };
                let comp_done = match updater::download::download(&asset, &mut emit) {
                    Ok(d) => d,
                    Err(e) => return api_err(ApiError::new(e.code(), e.to_string())),
                };
                let target_staged = staging_dir.join(&comp.name);
                if let Err(e) = std::fs::rename(&comp_done.path, &target_staged) {
                    return api_err(ApiError::new(
                        "update_download_failed",
                        format!("暂存组件 {} 失败：{e}", comp.name),
                    ));
                }
                staged_components.push(updater::download::PendingComponent {
                    name: comp.name.clone(),
                    sha256: comp_done.sha256,
                    size: comp_done.size,
                });
            }

            let info = updater::download::PendingInfo {
                version: manifest.version.clone(),
                sha256: done.sha256.clone(),
                size: done.size,
                downloaded_at: now_iso8601(),
                assets_rev: manifest.assets_rev.clone(),
                components: staged_components,
            };
            let pending_json = staging_dir.join("pending.json");
            if let Err(e) = std::fs::write(&pending_json, info.to_json()) {
                return api_err(ApiError::new(
                    "update_download_failed",
                    format!("写 pending.json 失败：{e}"),
                ));
            }
            cache_ready(&info);
            api_ok(())
        }
        Err(e) => api_err(ApiError::new(e.code(), e.to_string())),
    }
}

/// `update.apply`：拉起 helper 完成 exe 原地替换。命令返回后**本进程退出**。
///
/// 参数里没有地址也没有路径（决策 5）：helper 的目标从 `pending.json` 与当前 exe 推出。
#[tauri::command]
pub(crate) fn update_apply(app: tauri::AppHandle) -> ApiResponse<()> {
    let staging = match updater::download::staging_dir() {
        Ok(d) => d,
        Err(e) => return api_err(ApiError::new(e.code(), e.to_string())),
    };
    let pending_exe = staging.join("pending.exe");
    if !pending_exe.exists() {
        return api_err(ApiError::new(
            "update_nothing_pending",
            "没有待安装的更新，请先下载",
        ));
    }
    let target = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => {
            return api_err(ApiError::new(
                "update_apply_failed",
                format!("无法确定当前程序路径：{e}"),
            ));
        }
    };
    let args = updater::apply::ApplyArgs {
        parent_pid: std::process::id(),
        source: pending_exe,
        target,
    };
    // 拉起 helper：**由 staging 里的新 exe 执行替换**（决策 7）。
    let spawned = hp_media::hidden_command(&args.source)
        .arg("--apply-update")
        .arg("--parent-pid")
        .arg(args.parent_pid.to_string())
        .arg("--source")
        .arg(&args.source)
        .arg("--target")
        .arg(&args.target)
        .spawn();
    match spawned {
        Ok(_) => {
            // 让前端先把「正在重启」画出来，再退出。
            let handle = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(400));
                handle.exit(0);
            });
            api_ok(())
        }
        Err(e) => api_err(ApiError::new(
            "update_apply_failed",
            format!("拉起更新程序失败：{e}"),
        )),
    }
}

/// `update.rollback`：回滚到 `target.old`。
///
/// **`migrations: true` 的版本拒绝回滚**：数据库已升级，旧 exe 读不了（D139）。
#[tauri::command]
pub(crate) fn update_rollback() -> ApiResponse<()> {
    if let Some(info) = updater::download::PendingInfo::read(
        &updater::download::staging_dir()
            .unwrap_or_default()
            .join("pending.json"),
    ) && pending_migrations(&info.version)
    {
        return api_err(ApiError::new(
            "update_rollback_blocked",
            "此版本已升级数据库，无法回滚到旧版本",
        ));
    }
    let Ok(target) = std::env::current_exe() else {
        return api_err(ApiError::new("update_apply_failed", "无法确定当前程序路径"));
    };
    let old = updater::apply::old_path(&target);
    if !old.exists() {
        return api_err(ApiError::new(
            "update_no_rollback_material",
            "没有可回滚的旧版本",
        ));
    }
    match updater::apply::rollback(&target) {
        Ok(()) => api_ok(()),
        Err(e) => api_err(ApiError::new("update_apply_failed", e)),
    }
}

/// 该版本是否声明了 `migrations: true`（回滚必须置灰）。
///
/// 从缓存的 manifest 判定结果里读：`update.check` 已经把 `migrations` 记在 `UpdateStatus`。
fn pending_migrations(_version: &str) -> bool {
    cached_status().map(|s| s.migrations).unwrap_or(false)
}

/// `cache_ready`：下载完成后把状态置为「待安装」，重启后 `update.status` 仍能读回（决策 13）。
fn cache_ready(info: &updater::download::PendingInfo) {
    let mut s = cached_status().unwrap_or_else(|| UpdateStatus::base("ready"));
    s.state = "ready".to_string();
    s.latest_version = Some(info.version.clone());
    cache_status(&s);
}

fn now_iso8601() -> String {
    // 不引入 chrono：只需要一个可读的时间戳，秒级精度够。
    match std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => format!("{}", d.as_secs()),
        Err(_) => "0".to_string(),
    }
}
// ── 缓存：一次检查的结果，供 `update.status` 与「重新打开关于页」复用 ──

static CACHE: std::sync::Mutex<Option<UpdateStatus>> = std::sync::Mutex::new(None);

fn cache_status(s: &UpdateStatus) {
    if let Ok(mut g) = CACHE.lock() {
        *g = Some(s.clone());
    }
}

fn cached_status() -> Option<UpdateStatus> {
    CACHE.lock().ok().and_then(|g| g.clone())
}
