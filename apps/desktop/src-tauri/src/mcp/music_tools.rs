//! 音乐播放器与收藏 MCP 工具集。

use serde_json::{Value, json};
use tauri::Manager;

use super::jsonrpc::{INVALID_PARAMS, RpcError};
use super::tools::{
    ToolSpec, block_on_async, boolean, flatten, number, object, opt_f64, req_bool, req_str,
    req_str_list, string, string_array,
};
use crate::AppState;
use crate::commands::shared::emit_hp_checked;

/// 只读工具（`write: false`）。
pub(super) fn read_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "music_favorites",
            title: "列出收藏音乐",
            description: "返回当前仓库所有已收藏音乐文件的 ID 列表。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "music_meta_batch",
            title: "批量读取音乐元数据",
            description: "批量查询一组音频文件的标签元数据（曲名、艺人、专辑、时长等）。",
            write: false,
            schema: object(
                json!({ "fileIds": string_array("音频文件 ID 列表。") }),
                &["fileIds"],
            ),
        },
        ToolSpec {
            name: "music_cover",
            title: "读取音乐封面",
            description: "获取单个音频文件的封面覆盖或内嵌/同名封面信息。",
            write: false,
            schema: object(json!({ "fileId": string("音频文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "player_media",
            title: "读取音视频旁挂取料",
            description: "获取音频/视频的内嵌封面、同名封面、同名 .lrc 歌词及主色板。",
            write: false,
            schema: object(json!({ "fileId": string("音视频文件 ID。") }), &["fileId"]),
        },
    ]
}

/// 写工具（`write: true`，受 `mcp.allowWrite` 约束）。
pub(super) fn write_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "music_set_favorite",
            title: "设置音乐收藏状态",
            description: "收藏或取消收藏单个音频文件。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("音频文件 ID。"),
                    "favorited": boolean("true 为收藏，false 为取消收藏。"),
                }),
                &["fileId", "favorited"],
            ),
        },
        ToolSpec {
            name: "music_set_favorites_batch",
            title: "批量设置音乐收藏",
            description: "批量收藏或取消收藏一组音频文件。",
            write: true,
            schema: object(
                json!({
                    "fileIds": string_array("音频文件 ID 列表。"),
                    "favorited": boolean("true 为收藏，false 为取消收藏。"),
                }),
                &["fileIds", "favorited"],
            ),
        },
        ToolSpec {
            name: "music_set_cover",
            title: "设置音乐封面",
            description: "为音频文件设置自定义封面（本地图片或纯色）。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("音频文件 ID。"),
                    "kind": string("封面类型（如 file / color）。"),
                    "value": string("封面值（本地图片路径或色值）。"),
                }),
                &["fileId", "kind", "value"],
            ),
        },
        ToolSpec {
            name: "music_clear_cover",
            title: "清除音乐自定义封面",
            description: "清除音频文件的自定义封面覆盖，恢复默认提取封面。",
            write: true,
            schema: object(json!({ "fileId": string("音频文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "music_play",
            title: "在音乐播放器中播放音频",
            description: "校验音频文件存在后，向前端音乐播放器面板派发播放请求事件 music.play。",
            write: true,
            schema: object(json!({ "fileId": string("音频文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "music_control",
            title: "控制实时音乐播放器",
            description: "向前端音乐播放器面板发送控制指令（play / pause / toggle / seek / next / prev）。",
            write: true,
            schema: object(
                json!({
                    "action": {
                        "type": "string",
                        "enum": ["play", "pause", "toggle", "seek", "next", "prev"],
                        "description": "控制动作。",
                    },
                    "timeSec": number("可选：seek 目标时间（秒）。"),
                }),
                &["action"],
            ),
        },
    ]
}

/// 分发执行；非本模块工具返回 `None`。
pub(super) fn call(
    app: &tauri::AppHandle,
    repo_id: String,
    name: &str,
    args: &Value,
) -> Option<Result<Result<Value, String>, RpcError>> {
    let state = app.state::<AppState>();
    let res: Result<Result<Value, String>, RpcError> = match name {
        "music_favorites" => Ok(block_on_async(crate::commands::music::music_favorites(
            repo_id, state,
        ))),
        "music_meta_batch" => (|| {
            let file_ids = req_str_list(args, "fileIds")?;
            Ok(block_on_async(crate::commands::music::music_meta_batch(
                repo_id, file_ids, state,
            )))
        })(),
        "music_cover" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(crate::commands::music::music_cover(
                repo_id, file_id, state,
            )))
        })(),
        "player_media" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(crate::commands::player::player_media(
                repo_id, file_id, state,
            )))
        })(),
        "music_set_favorite" => (|| {
            let file_id = req_str(args, "fileId")?;
            let favorited = req_bool(args, "favorited")?;
            Ok(block_on_async(crate::commands::music::music_set_favorite(
                repo_id, file_id, favorited, state,
            )))
        })(),
        "music_set_favorites_batch" => (|| {
            let file_ids = req_str_list(args, "fileIds")?;
            let favorited = req_bool(args, "favorited")?;
            Ok(block_on_async(
                crate::commands::music::music_set_favorites_batch(
                    repo_id, file_ids, favorited, state,
                ),
            ))
        })(),
        "music_set_cover" => (|| {
            let file_id = req_str(args, "fileId")?;
            let kind = req_str(args, "kind")?;
            let value = req_str(args, "value")?;
            Ok(block_on_async(crate::commands::music::music_set_cover(
                repo_id, file_id, kind, value, state,
            )))
        })(),
        "music_clear_cover" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(crate::commands::music::music_clear_cover(
                repo_id, file_id, state,
            )))
        })(),
        "music_play" => (|| {
            let file_id = req_str(args, "fileId")?;
            if let Err(err) = flatten(crate::commands::file::file_path(
                repo_id.clone(),
                file_id.clone(),
                state,
            )) {
                return Ok(Err(err));
            }
            let dispatched = emit_hp_checked(
                app,
                "music.play",
                json!({ "repoId": repo_id, "fileId": file_id }),
            );
            Ok(Ok(json!({ "dispatched": dispatched, "fileId": file_id })))
        })(),
        "music_control" => (|| {
            let action = req_str(args, "action")?;
            if !matches!(
                action.as_str(),
                "play" | "pause" | "toggle" | "seek" | "next" | "prev"
            ) {
                return Err(RpcError::new(
                    INVALID_PARAMS,
                    format!("不支持的音乐控制动作: {action}"),
                ));
            }
            let payload = json!({
                "action": action,
                "timeSec": opt_f64(args, "timeSec"),
            });
            let dispatched = emit_hp_checked(app, "music.control", payload);
            Ok(Ok(json!({ "dispatched": dispatched, "action": action })))
        })(),
        _ => return None,
    };
    Some(res)
}
