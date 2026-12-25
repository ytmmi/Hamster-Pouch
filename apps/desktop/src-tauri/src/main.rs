//! 仓鼠颊 Tauri 入口：命令桥接装配（各领域命令见 `commands/` 子模块）。
//!
//! 职责边界（docs/spec/module-boundaries.md）：只做参数校验、状态装配、
//! 调用 crate；业务规则在 crate 层。

// 桌面应用是 GUI 程序：发布构建不弹控制台窗口，也不随启动它的控制台/父进程退出而结束
// （缺这个属性时进程挂在控制台上，父 shell 一结束就被一起收走，表现为"启动后又消失"）。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use hp_ai::AiTaggingService;
use hp_dict::TagLibSet;
use hp_global::GlobalDb;
use hp_media::ThumbnailCache;
use hp_plugin_host::SupervisionRegistry;
use hp_scanner::Scanner;
use tauri::Manager;

use commands::shared::OpenRepo;
use tasks::TaskRegistry;

mod assistant;
mod cache_manager;
mod commands;
mod doc_worker;
mod ffmpeg_resolver;
mod file_drop_bridge;
// 启动期 WebView2 GPU 偏好注入（默认独显优先，核显自动回退）。
mod gpu_pref;
// 内置 MCP（模型上下文协议）服务（D119）：随应用启动的本机 HTTP 服务。
mod mcp;
// 本地 HTTP 媒体流服务（仅监听 127.0.0.1:0）：CORS 直通 Range + FFmpeg 零拷贝转封装。
mod media_server;
// 媒体源实时监听接线（D9）：挂载的源 → `file.changed|missing|restored` 事件。
mod shutdown;
mod source_watch;
// 定期全量校验兜底（D9 的另一半）：漏掉的变化隔几小时由一次增量扫描补齐。
mod tasks;
/// 程序自更新（RFC 0012 / D152）：manifest 判定、白名单、资产指纹与下载/落地。
mod updater;
mod verify_schedule;
// 版本号与编译管线（D230）：开发管线四段版本靠 HP_APP_VERSION 注入，见 build.rs。
mod version;

/// 应用级共享状态（Arc 包装以支持后台扫描线程）。
#[derive(Clone)]
pub(crate) struct AppState {
    pub(crate) global_db: Arc<Mutex<Option<GlobalDb>>>,
    /// 当前打开的仓库句柄：id / 库文件路径 / 连接在**同一把锁的同一个值**里（D192）。
    pub(crate) repo: Arc<Mutex<Option<OpenRepo>>>,
    /// 长任务控制块注册表（扫描 / 卸载）：**单任务闸门** + 按 `task_id` 定位的
    /// 取消/暂停/恢复（缺陷 0003）。取代了原来的全局 `scanning` + `task_cancel` 两个标志。
    pub(crate) tasks: Arc<TaskRegistry>,
    pub(crate) scanner: Arc<Scanner>,
    pub(crate) ffmpeg: Arc<ffmpeg_resolver::FfmpegRuntime>,
    pub(crate) doc_worker: Arc<doc_worker::DocWorkerClient>,
    pub(crate) cache_manager: Arc<cache_manager::CacheManager>,
    pub(crate) thumb_cache: Arc<ThumbnailCache>,
    /* 图书阅读器的单本纯文本解码缓存（`book_text`）**已删除**（2026-10-18）。
     *
     * 它原本缓存"整本解码后的 `String`"以复用；用户实测打开一本 txt 内存涨到
     * 5 GB 以上并卡死（需求 2）。现在纯文本改成**按窗口渐进读取**
     * （`hp_book::text_stream`），翻页只读该页所需的字节窗口、目录按块流式扫描，
     * 因此**没有任何"整本"可缓存**，这个字段与它的 `Mutex` 一并删掉。
     *
     * 这也顺带去掉了旧实现的一个隐患：缓存在持锁期间解码，同一本书的并发请求
     * 被串行化；现在每个请求各开自己的 `File`。
     */
    /// 插件包存储根目录（RFC 0004）。
    pub(crate) plugin_root: Arc<PathBuf>,
    /// 面板控件 schema 缓存，键 `(plugin_id, panel_id, plugin_version)`（D61）。
    pub(crate) panel_schema_cache: Arc<Mutex<hp_plugin_host::PanelSchemaCache>>,
    /// external-process 进程监督注册表（重启退避 + 不健康标记，D40）。
    pub(crate) supervision: Arc<Mutex<SupervisionRegistry>>,
    /// AI 打标任务队列（内存，D6/D17）。
    pub(crate) ai: Arc<Mutex<AiTaggingService>>,
    /// 内置 tag 基底库（RFC 0008 四库，`data/system/tag_lib_base.sqlite3`，延迟加载）。
    pub(crate) tag_lib: Arc<Mutex<Option<TagLibSet>>>,
    /// 内置 MCP 服务的生命周期（D119）：默认不运行，由设置项 `mcp.*` 驱动。
    pub(crate) mcp: Arc<mcp::McpRuntime>,
    /// 本地 HTTP 媒体流服务：Range 直通、零拷贝 fMP4 转封装、字幕/字体/PGS 静态服务。
    pub(crate) media_server: Arc<media_server::MediaServer>,
    /// AI 助手运行时（流式取消、沙箱审批阻塞、会话权限）。
    pub(crate) assistant: Arc<assistant::AssistantRuntime>,
}

/// 解析应用数据子目录（`thumbnails` / `plugins`）：`<exe 同目录>\data\<name>`。
///
/// **为什么落在 exe 同目录**（2026-09 用户裁定）：全局库、仓库库、缩略图缓存、插件
/// 安装目录全部集中在应用文件夹内的 `data\` 下——以一个文件夹为单位整体复制/备份/排除，
/// 结构与正常运行一致。数据库按三类区分（系统 `data\system\` / 用户 `data\user\repos\` /
/// 插件 `data\plugins\`，见 `commands/shared.rs` 的 `app_data_root`）。
/// **不再使用** `%APPDATA%`（Roaming：域/漫游环境会随登录同步，对 WAL SQLite 有损坏
/// 风险，见 `docs/issues/0012`）与 `%LOCALAPPDATA%`；旧位置数据由用户验证后手动处理，
/// 本实现**不写自动迁移**。
fn resolve_data_dir(name: &str) -> PathBuf {
    commands::shared::app_data_root()
        .map(|root| root.join(name))
        .unwrap_or_else(|_| PathBuf::from(name))
}

fn make_state() -> AppState {
    // 缩略图缓存与插件安装目录与数据库同根：`<exe 同目录>\data\`（便携布局）。
    let data_root = commands::shared::app_data_root().unwrap_or_else(|_| PathBuf::from("data"));
    let app_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."));
    let thumb_root = resolve_data_dir("thumbnails");
    let plugin_root = resolve_data_dir("plugins");
    let _ = std::fs::create_dir_all(&thumb_root);
    let _ = std::fs::create_dir_all(&plugin_root);
    let ffmpeg = Arc::new(ffmpeg_resolver::FfmpegRuntime::new(app_dir, "", ""));
    let doc_worker = Arc::new(doc_worker::DocWorkerClient::new());
    let cache_manager = Arc::new(cache_manager::CacheManager::new(
        data_root,
        cache_manager::CachePolicyConfig::default(),
    ));
    let media_srv = media_server::MediaServer::start(Arc::clone(&ffmpeg)).unwrap_or_else(|e| {
        eprintln!("[media_server] 启动失败（直通/转封装流不可用）: {e}");
        media_server::MediaServer::disabled(Arc::clone(&ffmpeg))
    });
    AppState {
        global_db: Arc::new(Mutex::new(None)),
        repo: Arc::new(Mutex::new(None)),
        tasks: Arc::new(TaskRegistry::new()),
        scanner: Arc::new(Scanner::new()),
        ffmpeg,
        doc_worker,
        cache_manager,
        thumb_cache: Arc::new(ThumbnailCache::new(thumb_root)),
        plugin_root: Arc::new(plugin_root),
        panel_schema_cache: Arc::new(Mutex::new(hp_plugin_host::PanelSchemaCache::new())),
        supervision: Arc::new(Mutex::new(SupervisionRegistry::new())),
        ai: Arc::new(Mutex::new(AiTaggingService::new())),
        tag_lib: Arc::new(Mutex::new(None)),
        mcp: Arc::new(mcp::McpRuntime::new()),
        media_server: Arc::new(media_srv),
        assistant: Arc::new(assistant::AssistantRuntime::new()),
    }
}

fn main() {
    // **RFC 0012 决策 7：分流点必须是 main() 的第一行，早于 Tauri、早于任何 data\ 读写。**
    // apply 模式碰到的目标文件可能正是别的版本铺的目录，任何 data\ 读写（日志、库、
    // 缩略图）都会在「程序文件正在被换掉」的窗口里制造第二个故障点。
    //
    // 参数不全时 parse_args 返回 None（正常启动的 argv 本来就没有这些），
    // 因此这条分支对日常双击图标零影响。
    let argv: Vec<String> = std::env::args().skip(1).collect();
    if let Some(args) = updater::apply::parse_args(&argv) {
        std::process::exit(updater::apply::run_helper(&args));
    }
    // 必须在 Tauri / WebView2 初始化之前执行：GPU 子进程在环境创建时绑定显卡。
    gpu_pref::apply_startup_gpu_preference();
    tauri::Builder::default()
        // **单实例锁必须是第一个注册的 plugin**（RFC 0012 决策 9）：第二实例聚焦第一实例后退出。
        // 没有它，「更新时用户又双击了图标」就是两个进程抢同一个 `data\\`，D139 的
        // 「不新旧混跑」当场破防；更新流程里的「替换 exe」更是要求同一时刻只有一个进程。
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // 第二个实例已经把窗口交还给第一个，这里只把它提到前台。
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        // 原生系统对话框：媒体源「选取文件夹」入口（权限见 capabilities/default.json 的 dialog:allow-open）。
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let state = make_state();
            app.manage(state);
            // 初始隐藏主窗口，避免 WebView 加载期间白屏；前端首屏就绪后主动 show。
            if let Some(win) = app.get_webview_window("main") {
                file_drop_bridge::attach(&win, app.handle().clone());
                let _ = win.hide();
            }
            // 兜底：若前端 5s 内未主动显示（如加载失败），强制显示。
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(5));
                if let Some(win) = handle.get_webview_window("main")
                    && !win.is_visible().unwrap_or(true)
                {
                    let _ = win.show();
                }
            });
            // 装配 tag 库（RFC 0008 / D36）：移至后台线程避免冷启动阻塞主线程。
            // 以**只读**方式打开：数据包是只读资产，宿主只读不写。
            {
                let handle = app.handle().clone();
                std::thread::Builder::new()
                    .name("taglib-init".into())
                    .spawn(move || {
                        let plugin_root = handle.state::<AppState>().plugin_root.as_ref().clone();
                        if let Some(set) = commands::shared::build_tag_lib_set(&plugin_root) {
                            if let Some((merged, dup)) = set.duplicate_stats() {
                                eprintln!(
                                    "[taglib] 装配完成：{} 层，归并后概念 {merged} 条（合并重复 {dup} 条）",
                                    set.len()
                                );
                            }
                            if !commands::shared::set_tag_lib(&handle.state::<AppState>(), set) {
                                eprintln!("[taglib] 装配失败：tag 库锁中毒");
                            }
                        }
                    })
                    .ok();
            }
            // 随包系统插件的**默认安装**（D40 / RFC 0009）：不依赖前端先发哪条命令。
            // `ensure_global` 既有的调用点（ai / blueprint / layout / interface_pages / mcp）
            // 都是懒加载：用户可能一直没触发其中任何一条，于是出现"系统插件随包配套了、
            // 却没被安装"的观感。这里在启动时就把全局库打开并播种一次
            // （`seed_bundled_plugins_once` 幂等，见 `commands/plugin.rs`），
            // 同时把发布包里编译机残留的 `source_ref` 自愈成本机包内路径。
            // 放后台线程：磁盘/杀软第一次打开库可能慢，不该拖住首屏；
            // 失败只记日志——插件装不上是功能缺失，不该让应用起不来。
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let state = handle.state::<AppState>();
                    if let Err(e) = commands::shared::ensure_global(&state) {
                        eprintln!("[plugin] 启动播种随包系统插件失败（不影响启动）: {e}");
                    } else {
                        commands::repo::apply_runtime_settings(&state);
                    }
                    state.cache_manager.start();
                });
            }
            // 按设置项应用内置 MCP 服务（D119）：缺省关闭，因此这里通常是空操作；
            // 用户在设置里打开过则随应用启动直接可用（端口被占用只记日志，不阻断启动）。
            mcp::reload(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::repo::repo_create,
            commands::repo::repo_open,
            commands::repo::repo_close,
            commands::repo::repo_list,
            commands::repo::repo_backup,
            commands::repo::repo_rename,
            commands::repo::repo_delete,
            commands::repo::repo_set_default,
            commands::repo::repo_get_default,
            commands::repo::setting_get,
            commands::repo::setting_set,
            commands::repo::setting_list,
            commands::repo::setting_reset,
            commands::source::source_mount,
            commands::source::source_unmount,
            commands::source::source_unmount_preview,
            commands::source::source_rename,
            commands::source::source_list,
            commands::source::source_tree,
            commands::source::source_scan,
            commands::source::source_health,
            commands::source::source_relocate,
            commands::source::source_exclusions,
            commands::source::source_exclude,
            commands::source::source_unexclude,
            commands::source::task_cancel,
            commands::source::task_status,
            commands::source::task_pause,
            commands::source::task_resume,
            commands::album::album_create,
            commands::album::album_create_snapshot,
            commands::album::album_create_sync,
            commands::album::album_move,
            commands::album::album_unsync,
            commands::album::album_set_media_type,
            commands::album::album_add_member,
            commands::album::album_remove_member,
            commands::album::album_list,
            commands::album::album_members,
            commands::album::album_sync,
            commands::album::album_rename,
            commands::album::album_delete,
            commands::tag::tag_add,
            commands::tag::tag_remove,
            commands::tag::tag_list,
            commands::tag::tag_for_file,
            commands::tag::tag_relation_add,
            commands::tag::tag_relation_remove,
            commands::tag::tag_relation_list,
            commands::tag::tag_relation_parents,
            commands::tag::tag_relation_children,
            commands::tag::tag_tree,
            commands::tag::tag_rename,
            commands::tag::tag_create_root,
            commands::tag::tag_create_child,
            commands::tag::tag_create_sibling,
            commands::tag::tag_file_with_parents,
            commands::tag::tag_add_parent_child,
            commands::manga::manga_list,
            commands::manga::manga_meta,
            commands::manga::pages::manga_pages,
            commands::manga::pages::manga_page_image,
            commands::manga::cover::manga_cover,
            commands::manga::cover::manga_set_cover,
            commands::manga::cover::manga_clear_cover,
            commands::manga::cover::manga_set_cover_from_page,
            commands::work::work_profile,
            commands::work::work_update_profile,
            commands::work::work_record_reading,
            commands::work::work_reading_sessions,
            commands::work::work_reading_stats_batch,
            commands::work::work_related,
            commands::work::work_reveal,
            commands::tag::tag_move,
            commands::tag::tag_detach,
            commands::tag::tag_delete,
            commands::rating::rating_set,
            commands::rating::rating_get,
            commands::rating::rating_batch,
            commands::color::color_get,
            commands::color::color_set,
            commands::color::color_extract,
            commands::color::color_ensure_batch,
            commands::file::file_metadata,
            commands::file::file_query,
            commands::file::file_path,
            commands::file::preview::thumb_get,
            commands::file::preview::preview_get,
            commands::file::file_rename,
            commands::file::file_trash,
            commands::file::task::file_reanalyze,
            commands::file::task::file_backfill,
            commands::file::file_reverify,
            // 文件标记（D102）：可多值、与类目正交的用户标记；蓝图按它分派行为。
            commands::file::file_set_marks,
            commands::file::file_mark_folder,
            commands::file::file_purge_mark,
            commands::file::file_reveal,
            commands::file::drag::file_start_drag,
            // 播放器面板的旁挂取料：内嵌封面（缓存在 `<hash>.audio-cover.jpg`）与
            // 同名 `.lrc` 歌词（编码自动判定）。无封面 / 无歌词返回 null，不是错误。
            commands::player::player_media,
            // 音乐预览与收藏：批量元数据（零子进程）、按需封面、自定义封面覆盖与 file_favorites。
            commands::music::music_favorites,
            commands::music::music_set_favorite,
            commands::music::music_set_favorites_batch,
            commands::music::music_meta_batch,
            commands::music::music_cover,
            commands::music::music_set_cover,
            commands::music::music_clear_cover,
            // 媒体播放器视频增强：轨道探测、本地 HTTP 流会话、字幕/字体/PGS、截图。
            commands::player_video::player_probe_tracks,
            commands::player_video::player_open_session,
            commands::player_video::player_close_session,
            commands::player_video::player_load_subtitle,
            commands::player_video::player_save_frame,
            commands::player_video::player_capture_frame,
            // 图书预览面板的取数：EPUB 作者/简介/内嵌封面（磁盘缓存，按内容哈希失效）。
            commands::book::book_meta,
            // 查看器的正文取数：txt/md（判编码后按字符分页）与 epub（按章节分页，
            // 章节 XHTML 由 hp-book 转成类型化块——**不返回 HTML**）。
            commands::book::book_content,
            // 图书阅读器的目录取数（EPUB nav/NCX；txt 内置小说章节规则；md 顶层标题；
            // pdf 无目录）。游标与 `book_content` 同语义，因此"跳章"就是换一个 cursor。
            commands::book::book_toc,
            commands::book::book_search,
            // 封面覆盖（用户口径"txt 右键可以更换封面颜色或自定义图片"）：
            // 批量读（面板一页一次）/ 单读 / 设（颜色或图片）/ 清除（回默认封面）。
            commands::book::book_covers,
            commands::book::book_cover,
            commands::book::book_set_cover,
            commands::book::book_clear_cover,
            // 阅读批注（书签 / 笔记 / 高亮，D113）：列 / 增 / 删。
            // 与 `book.*` 分开命名——前者是"读者留下的东西"（写库、按仓库隔离）。
            commands::reader::reader_annotations,
            commands::reader::reader_add_annotation,
            commands::reader::reader_delete_annotation,
            // 程序实体与启动域（D262 / commands-events.md §3.21）。九条命令：
            // 候选（只读目录项、不落库）/ 登记（幂等）/ 取消登记（只删索引）/
            // 列表 / 详情 / 更新 / 图标（三档回落）/ 启动（三道安全边界）/ 统计。
            commands::program::scan::program_candidates,
            commands::program::register::program_register,
            commands::program::register::program_unregister,
            commands::program::register::program_ignore,
            commands::program::register::program_unignore,
            commands::program::register::program_ignored_list,
            commands::program::register::program_promote_parent,
            commands::program::register::program_list,
            commands::program::register::program_get,
            commands::program::register::program_update,
            commands::program::register::program_run_stats,
            commands::stats::stats_overview,
            commands::stats::stats_timeseries,
            commands::stats::stats_calendar,
            commands::stats::stats_heatmap,
            commands::stats::stats_day_detail,
            commands::stats::stats_ranking,
            commands::stats::stats_record_playback,
            commands::program::icon::program_icon,
            commands::program::launch::program_launch,
            commands::program::launch::program_reveal,
            commands::program::scoped_scan::program_scoped_scan,
            // D268 补的三条（规划 §15.6）：封面（真数据，修 D-3 的空转）/
            // 设为封面（只改索引，不碰磁盘）/ 已登记程序根的主 exe 候选（修 D-1）。
            commands::program::cover::program_cover,
            commands::program::cover::program_set_cover,
            commands::program::cover::program_set_custom_cover,
            commands::program::cover::program_exe_candidates,
            commands::program::import_exe::program_import_exe,
            // D272（规划 §15.12 裁决 1 的连带项）：全仓库已登记的程序根。
            // 归在 `source.*` 域——它的消费方是「源」面板与媒体预览的目录视图
            // （都在回答关于"目录"的问题），而不是程序实体自己的域。
            commands::program::roots::source_program_roots,
            commands::fsops::fsops_copy,
            commands::fsops::fsops_move,
            commands::plugin::plugin_list,
            commands::plugin::plugin_discover,
            commands::plugin::plugin_install_local,
            commands::plugin::plugin_install_bundled,
            commands::plugin_lifecycle::plugin_enable,
            commands::plugin_lifecycle::plugin_disable,
            commands::plugin_lifecycle::plugin_state,
            commands::plugin_contributions::plugin_contributions,
            commands::plugin_catalog::plugin_catalog,
            commands::plugin_lifecycle::plugin_load,
            commands::plugin::plugin_versions,
            commands::plugin::plugin_rollback,
            commands::plugin_control_channel::plugin_panel_schema,
            commands::plugin_panel_data::plugin_panel_data,
            commands::plugin_control_channel::plugin_validate_control,
            commands::plugin_control_event::plugin_control_event,
            commands::python_runtime::plugin_python_runtime_status,
            commands::python_runtime::plugin_python_runtime_selftest,
            commands::ai::ai_config_create,
            commands::ai::ai_config_list,
            commands::ai::ai_config_remove,
            commands::ai::ai_tagging_submit,
            commands::ai::ai_tagging_status,
            commands::ai::ai_tagging_run,
            commands::assistant::assistant_provider_list,
            commands::assistant::assistant_provider_save,
            commands::assistant::assistant_provider_remove,
            commands::assistant::assistant_provider_test,
            commands::assistant::assistant_provider_models,
            commands::assistant::assistant_session_list,
            commands::assistant::assistant_session_create,
            commands::assistant::assistant_session_delete,
            commands::assistant::assistant_message_list,
            commands::assistant::assistant_send,
            commands::assistant::assistant_cancel,
            commands::assistant::assistant_approve,
            commands::assistant::assistant_rollback,
            commands::layout::layout_save,
            commands::layout::layout_list,
            commands::layout::layout_get,
            commands::layout::layout_rename,
            commands::layout::layout_delete,
            commands::layout::layout_set_default,
            commands::layout::layout_get_default,
            commands::layout::layout_blueprints,
            commands::layout::layout_bind_repo,
            commands::layout::layout_export,
            commands::layout::layout_import,
            commands::layout::layout_ensure_seed,
            commands::layout::layout_sync_builtin,
            commands::blueprint::blueprint_list,
            commands::blueprint::blueprint_get,
            commands::blueprint::blueprint_get_default,
            commands::blueprint::blueprint_create,
            commands::blueprint::blueprint_ensure_seeded,
            commands::blueprint::blueprint_save,
            commands::blueprint::blueprint_sync_builtin,
            commands::blueprint::blueprint_export,
            commands::blueprint::blueprint_delete,
            commands::blueprint::blueprint_set_default,
            commands::blueprint::blueprint_validate,
            commands::blueprint::blueprint_current_layer_get,
            commands::blueprint::blueprint_current_layer_set,
            commands::blueprint::blueprint_template_list,
            commands::blueprint::blueprint_template_install,
            // 垂直「界面页」标签条（D124）：按仓库读写页面组 JSON。
            commands::interface_pages::interface_pages_get,
            commands::interface_pages::interface_pages_set,
            // 源/相册面板「添加标记」（D134）：按仓库读写面板本地打标 JSON。
            commands::panel_marks::panel_marks_get,
            commands::panel_marks::panel_marks_set,
            // 内置 MCP 服务（D119）：只有"看状态 / 立即重应用"两条命令，
            // 启停由设置项 `mcp.*` 驱动。
            commands::mcp::mcp_status,
            commands::mcp::mcp_reload,
            commands::cache::cache_stats,
            commands::cache::cache_clean,
            commands::ffmpeg::media_ffmpeg_status,
            commands::ffmpeg::media_ffmpeg_test,
            // 「关于」页（D140）：运行时事实 + 用浏览器打开 GitHub。
            commands::app_info::app_info,
            commands::update::update_check,
            commands::update::update_status,
            commands::update::update_download,
            commands::update::update_apply,
            commands::update::update_rollback,
            commands::app_info::app_open_url,
            commands::shared::debug_log,
            commands::tagdict::tag_dict_suggest,
            commands::tagdict::taglib_status,
        ])
        .build(tauri::generate_context!())
        .expect("仓鼠颊启动失败")
        // **退出钩子（RFC 0012 决策 9）**：以前这里是裸 `.run(...)`，MCP 服务、源监听、
        // 兜底调度与 WAL 库全靠 OS 兜底——进程消失时 MCP 的 TCP 连接是被 RST 掐断的，
        // 库也要多做一次崩溃恢复。现在在退出前按固定顺序收尾（见 `shutdown.rs`）。
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit = event {
                shutdown::run(app);
            }
        });
}
