//! MCP 媒体播放器与设置控制工具：定义与执行桥接。
//!
//! 职责边界：不重写业务逻辑，直接调用 `crate::commands::player_video::*` 与
//! `crate::commands::repo::setting_*`；实时播放控制通过 `emit_hp_checked` 广播
//! `player.play` / `player.control` 到前端媒体播放器面板。

use serde_json::{Value, json};
use tauri::Manager;

use super::jsonrpc::{INVALID_PARAMS, RpcError};
use super::tools::{
    ToolSpec, block_on_async, flatten, opt_bool, opt_f64, opt_i64, opt_str, req_str, string,
    to_json,
};
use crate::AppState;
use crate::commands::shared::emit_hp_checked;

/// 播放器只读工具（`write: false`）。
pub(super) fn read_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "player_probe_tracks",
            title: "探测视频轨道与特性",
            description: "异步探测视频轨（含 color_range/field_order/is_interlaced/is_vfr/is_hdr）、音轨、内封/外挂字幕、字体附件与章节。复用 MediaServer 探测缓存。",
            write: false,
            schema: super::tools::object(json!({ "fileId": string("文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "player_open_session",
            title: "打开播放流会话",
            description: "打开或刷新本地 HTTP 播放会话，返回 direct_url、remux_url_template、playback_mode、真实探活的 hwaccel_backend 与 hw_encoder。",
            write: false,
            schema: super::tools::object(
                json!({
                    "fileId": string("文件 ID。"),
                    "clientId": string("客户端标识（缺省 mcp-player）。"),
                }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "player_load_subtitle",
            title: "加载字幕",
            description: "加载外挂或内封字幕（SRT/WebVTT、ASS/SSA 与字体附件、PGS/SUP 位图）。",
            write: false,
            schema: super::tools::object(
                json!({
                    "fileId": string("文件 ID。"),
                    "source": {
                        "type": "string",
                        "enum": ["embedded", "external"],
                        "description": "字幕来源。",
                    },
                    "subIndex": { "type": "integer", "description": "内封字幕 0-based 序号。" },
                    "kind": {
                        "type": "string",
                        "enum": ["text", "ass", "pgs"],
                        "description": "字幕渲染类型。",
                    },
                    "externalPath": string("外挂字幕绝对路径（source=external 时必填）。"),
                    "startSec": { "type": "number", "description": "内封字幕首窗起始秒数。" },
                }),
                &["fileId", "source", "kind"],
            ),
        },
    ]
}

/// 播放器与设置写工具（`write: true`，受 `mcp.allowWrite` 开关约束）。
pub(super) fn write_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "setting_set",
            title: "写入设置项",
            description: "按设置注册表校验并写入单个应用/面板设置值（如 panel.player.qualityPreset），并广播 setting.changed 热更新界面。",
            write: true,
            schema: super::tools::object(
                json!({
                    "key": string("设置键（如 panel.player.qualityPreset）。"),
                    "value": {
                        "type": ["string", "number", "boolean"],
                        "description": "设置值（标量）。",
                    },
                }),
                &["key", "value"],
            ),
        },
        ToolSpec {
            name: "setting_reset",
            title: "重置设置项",
            description: "删除单个已写入的设置值，使其恢复声明默认值并广播 setting.changed。",
            write: true,
            schema: super::tools::object(json!({ "key": string("设置键。") }), &["key"]),
        },
        ToolSpec {
            name: "player_close_session",
            title: "关闭播放流会话",
            description: "终止指定客户端的活跃 FFmpeg 转封装/转码子进程。",
            write: true,
            schema: super::tools::object(
                json!({ "clientId": string("客户端标识（缺省 mcp-player）。") }),
                &[],
            ),
        },
        ToolSpec {
            name: "player_capture_frame",
            title: "FFmpeg 抽帧截图",
            description: "使用内置 FFmpeg 在指定时间点截取当前视频帧为 PNG 并保存到指定路径。",
            write: true,
            schema: super::tools::object(
                json!({
                    "fileId": string("文件 ID。"),
                    "timeSec": { "type": "number", "description": "截图时间点（秒）。" },
                    "savePath": string("保存 PNG 的绝对路径。"),
                    "rotation": { "type": "integer", "description": "旋转角度 0/90/180/270，缺省 0。" },
                    "flipH": { "type": "boolean", "description": "水平翻转，缺省 false。" },
                    "flipV": { "type": "boolean", "description": "垂直翻转，缺省 false。" },
                }),
                &["fileId", "timeSec", "savePath"],
            ),
        },
        ToolSpec {
            name: "player_play",
            title: "在媒体播放器中播放文件",
            description: "校验文件存在后，向前端媒体播放器面板派发播放请求事件 player.play。",
            write: true,
            schema: super::tools::object(json!({ "fileId": string("文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "player_control",
            title: "控制实时媒体播放器",
            description: "向前端媒体播放器面板发送控制指令（play / pause / toggle / seek / toggleRail / setAudio）。",
            write: true,
            schema: super::tools::object(
                json!({
                    "action": {
                        "type": "string",
                        "enum": ["play", "pause", "toggle", "seek", "toggleRail", "setAudio"],
                        "description": "控制动作。",
                    },
                    "timeSec": { "type": "number", "description": "seek 目标时间（秒）。" },
                    "open": { "type": "boolean", "description": "toggleRail 显式开关状态（省略则取反）。" },
                    "audioIndex": { "type": "integer", "description": "setAudio 目标音轨 0-based 序号。" },
                }),
                &["action"],
            ),
        },
    ]
}

/// 分派执行播放器与设置工具；返回 `None` 表示工具名不属于本模块。
pub(super) fn call(
    app: &tauri::AppHandle,
    repo_id: String,
    name: &str,
    args: &Value,
) -> Option<Result<Result<Value, String>, RpcError>> {
    let state = app.state::<AppState>();
    let res: Result<Result<Value, String>, RpcError> = match name {
        "player_probe_tracks" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(
                crate::commands::player_video::player_probe_tracks(repo_id, file_id, state),
            ))
        })(),
        "player_open_session" => (|| {
            let file_id = req_str(args, "fileId")?;
            let client_id = opt_str(args, "clientId").unwrap_or_else(|| "mcp-player".to_string());
            Ok(block_on_async(
                crate::commands::player_video::player_open_session(
                    repo_id, file_id, client_id, state,
                ),
            ))
        })(),
        "player_close_session" => {
            let client_id = opt_str(args, "clientId").unwrap_or_else(|| "mcp-player".to_string());
            Ok(
                block_on_async(crate::commands::player_video::player_close_session(
                    client_id, state,
                ))
                .map(|_| json!({ "closed": true })),
            )
        }
        "player_load_subtitle" => (|| {
            let file_id = req_str(args, "fileId")?;
            let source = req_str(args, "source")?;
            let kind = req_str(args, "kind")?;
            let sub_index = opt_i64(args, "subIndex").and_then(|v| u32::try_from(v).ok());
            let external_path = opt_str(args, "externalPath");
            let start_sec = opt_f64(args, "startSec");
            Ok(block_on_async(
                crate::commands::player_video::player_load_subtitle(
                    repo_id,
                    file_id,
                    source,
                    sub_index,
                    kind,
                    external_path,
                    start_sec,
                    state,
                ),
            ))
        })(),
        "player_capture_frame" => (|| {
            let file_id = req_str(args, "fileId")?;
            let Some(time_sec) = opt_f64(args, "timeSec") else {
                return Err(RpcError::new(INVALID_PARAMS, "缺少参数 timeSec（数字）"));
            };
            let save_path = req_str(args, "savePath")?;
            let rotation = opt_i64(args, "rotation").unwrap_or(0) as i32;
            let flip_h = opt_bool(args, "flipH").unwrap_or(false);
            let flip_v = opt_bool(args, "flipV").unwrap_or(false);
            Ok(block_on_async(
                crate::commands::player_video::player_capture_frame(
                    repo_id, file_id, time_sec, rotation, flip_h, flip_v, save_path, state,
                ),
            ))
        })(),
        "setting_set" => (|| {
            let key = req_str(args, "key")?;
            let Some(value) = args.get("value").cloned() else {
                return Err(RpcError::new(INVALID_PARAMS, "缺少参数 value"));
            };
            let scoped_repo = if repo_id.is_empty() {
                None
            } else {
                Some(repo_id)
            };
            Ok(flatten(crate::commands::repo::setting_set(
                key,
                value,
                scoped_repo,
                state,
                app.clone(),
            ))
            .and_then(to_json))
        })(),
        "setting_reset" => (|| {
            let key = req_str(args, "key")?;
            let scoped_repo = if repo_id.is_empty() {
                None
            } else {
                Some(repo_id)
            };
            Ok(flatten(crate::commands::repo::setting_reset(
                key,
                scoped_repo,
                state,
                app.clone(),
            ))
            .and_then(to_json))
        })(),
        "player_play" => (|| {
            let file_id = req_str(args, "fileId")?;
            if let Err(err) = flatten(crate::commands::file::file_metadata(
                repo_id,
                file_id.clone(),
                state,
            )) {
                return Ok(Err(err));
            }
            let dispatched = emit_hp_checked(app, "player.play", json!({ "fileId": file_id }));
            Ok(Ok(json!({ "dispatched": dispatched, "fileId": file_id })))
        })(),
        "player_control" => (|| {
            let action = req_str(args, "action")?;
            let payload = json!({
                "action": action,
                "timeSec": opt_f64(args, "timeSec"),
                "open": opt_bool(args, "open"),
                "audioIndex": opt_i64(args, "audioIndex"),
            });
            let dispatched = emit_hp_checked(app, "player.control", payload);
            Ok(Ok(json!({ "dispatched": dispatched, "action": action })))
        })(),
        _ => return None,
    };
    Some(res)
}
