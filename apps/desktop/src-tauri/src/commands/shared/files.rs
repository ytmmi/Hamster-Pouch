//! 文件行 → 前端列表项的转换。

use super::prelude::*;

/// 相册成员 / 文件查询返回项。
#[derive(Serialize)]
pub(crate) struct AlbumFileItem {
    pub(crate) id: String,
    pub(crate) source_id: String,
    pub(crate) relative_path: String,
    pub(crate) media_type: String,
    /// 文件的**标记集合**（D102：可多值、与类目正交；`book` / `manga` / …）。
    ///
    /// 与 `media_type` 的分工见 `hp_core::FileMark`：`media_type` 是扫描判定的**类目**，
    /// 标记是**用户在条目上的选择**。前端据此决定"这本书要不要去取内嵌封面"
    /// 以及蓝图按标记分派的行为。
    pub(crate) marks: Vec<String>,
    pub(crate) size: i64,
    pub(crate) mtime: String,
    /// 图片的**显示宽高**（EXIF 方向已应用，0043）；非图片或未回填为 `None`。
    ///
    /// 消费方（媒体预览虚拟化、胶片栏）必须把 `None` 当"还没补"降级成估计值，
    /// 不得当成 0 或 1:1——那会把"未知"渲染成错得确定的布局。
    pub(crate) width: Option<u32>,
    pub(crate) height: Option<u32>,
    /// **本条成员真正所属的相册 id**（D246）。
    ///
    /// 相册成员按**子树**聚合（D244）后，父相册的列表里会混进子相册的成员；界面据此把
    /// "相册自己的文件"与"来自子相册的文件"分开（用户口径：两者**平行**，不是嵌套）。
    /// `file.query` 的结果没有"所属相册"这一层，一律为 `None`。
    pub(crate) album_id: Option<String>,
    /// 调色板主色列表（`#rrggbb`），来自 `color_refs` 缓存；未提取或版本过期时为空数组。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) colors: Vec<String>,
}

/// 文件索引行 → 返回项。
pub(crate) fn file_to_item(f: FileIndexRow) -> AlbumFileItem {
    AlbumFileItem {
        id: f.id.as_str().to_string(),
        source_id: f.source_id.as_str().to_string(),
        relative_path: f.relative_path,
        media_type: f.media_type.as_str().to_string(),
        marks: f.marks.iter().map(|m| m.as_str().to_string()).collect(),
        size: f.size,
        mtime: f.mtime,
        width: f.width,
        height: f.height,
        album_id: None,
        colors: Vec::new(),
    }
}

/// 从 `color_refs.color_json` 解析调色板颜色列表（与前端 `parsePaletteJson` 同口径）。
pub(crate) fn parse_palette_colors(color_json: &str) -> Vec<String> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(color_json) else {
        return Vec::new();
    };
    let locked = val.get("locked").and_then(|v| v.as_bool()).unwrap_or(false);
    let version = val.get("version").and_then(|v| v.as_u64());
    if !locked && version != Some(hp_media::PALETTE_FORMAT_VERSION as u64) {
        return Vec::new();
    }
    val.get("colors")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// 批量回填 `items` 的 `colors` 字段（单次 SQL 查询，避免 N+1）。
pub(crate) fn attach_colors(db: &RepoDb, items: &mut [AlbumFileItem]) -> HpResult<()> {
    if items.is_empty() {
        return Ok(());
    }
    let ids: Vec<&str> = items.iter().map(|it| it.id.as_str()).collect();
    let map = db.list_color_refs_for_files(&ids)?;
    for item in items.iter_mut() {
        if let Some(json) = map.get(&item.id) {
            item.colors = parse_palette_colors(json);
        }
    }
    Ok(())
}
