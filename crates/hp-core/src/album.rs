//! 虚拟相册领域模型（RFC 0002 / database-schema.md 第 4.6 节）。

use std::fmt;

use uuid::Uuid;

use crate::file::FileId;
use crate::repo::RepoId;
use crate::source::{MediaType, SourceId};

/// 相册稳定 ID（UUID v4 文本）。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct AlbumId(String);

impl AlbumId {
    /// 生成新的相册 ID。
    pub fn generate() -> Self {
        Self(Uuid::new_v4().to_string())
    }

    /// 从已有文本构造（用于从仓库库读回）。
    pub fn from_raw(raw: impl Into<String>) -> Self {
        Self(raw.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for AlbumId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// 相册类型（RFC 0002）：固定型只维护显式成员；跟随源型额外维护同步规则。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlbumKind {
    /// 固定型：创建时登记成员，之后不自动跟随源变化。
    Fixed,
    /// 跟随源型：按同步规则维护成员关系。
    FollowSource,
}

impl AlbumKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            AlbumKind::Fixed => "fixed",
            AlbumKind::FollowSource => "follow_source",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "fixed" => Some(AlbumKind::Fixed),
            "follow_source" => Some(AlbumKind::FollowSource),
            _ => None,
        }
    }
}

impl fmt::Display for AlbumKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 相册媒体属性（D10）。与文件媒体类型 [`MediaType`] 不同，额外包含 `multimedia`、
/// `unlimited`，以及 **`document` / `program` 两档**（2026-12-08 / D262）。
///
/// 相册只显示属性包含类型的文件。
///
/// **`unlimited` 与 `multimedia` 的差别**（2026-12-08 裁决 5 之后这条差别变得实质性了）：
/// - `unlimited` = **字面意义上什么都能放**（图像 / 视频 / 音频 / 书 / 程序）；
/// - `multimedia` = **仅**图像 / 视频 / 音频。用户口径："媒体的定义就是图像视频音频"。
///
/// 此前（D10 起）两者对可收集合**完全一致**，差别只在缺省语义与是否派生自动标记。
/// 裁决 5 把 `document` 与 `program` 加进取值域后，`unlimited` 才真正"无限制"。
///
/// 1. `unlimited` 是**缺省语义**——新建相册默认就是它（用户 2026-11-05 口径），
///    "没有限制"要让用户一眼看出来，而不是默认就叫"媒体"；
/// 2. `unlimited` **不派生任何自动标记**（`multimedia` 会派生 `media` 标记），
///    因为"无限制"本身不是一种限制条件，给它打标记会让标记轴凭空多出一个恒真条件。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlbumMediaType {
    Image,
    Video,
    Audio,
    Multimedia,
    Unlimited,
    /// **文档**（= "书"：文本类 + PDF；2026-12-08 / D262）。
    ///
    /// **这是补既有遗漏**，不是新需求：`MediaType` 早在 2026-10 就多了 `Text`、
    /// 2026-10-11 又多了 `Pdf`，但相册属性自 D10 起一直是五档——于是"书"在任何
    /// 相册属性下都收不进去。这个洞此前被当成"设计"写在文档里
    /// （`panel-standard.md`：「相册与'书'……本版按"面板不按相册取数"绕开」），
    /// 现按用户裁决补齐。
    Document,
    /// **程序**（`MediaType::Program`；2026-12-08 / D262）。
    ///
    /// 只收程序行（`relative_path` 指向**目录**的那一档）。`multimedia` **不收**它
    /// （同上"媒体"的定义）。
    Program,
}

impl AlbumMediaType {
    /// 存储层字符串表示。
    pub fn as_str(&self) -> &'static str {
        match self {
            AlbumMediaType::Image => "image",
            AlbumMediaType::Video => "video",
            AlbumMediaType::Audio => "audio",
            AlbumMediaType::Multimedia => "multimedia",
            AlbumMediaType::Unlimited => "unlimited",
            AlbumMediaType::Document => "document",
            AlbumMediaType::Program => "program",
        }
    }

    /// 从存储层字符串解析；未知值返回 `None`。
    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "image" => Some(AlbumMediaType::Image),
            "video" => Some(AlbumMediaType::Video),
            "audio" => Some(AlbumMediaType::Audio),
            "multimedia" => Some(AlbumMediaType::Multimedia),
            "unlimited" => Some(AlbumMediaType::Unlimited),
            "document" => Some(AlbumMediaType::Document),
            "program" => Some(AlbumMediaType::Program),
            _ => None,
        }
    }

    /// 本相册属性是否包含给定文件媒体类型（D10）。
    ///
    /// **穷尽 match**（不写 `_ =>`）：加一档属性时这里**必然编译报错**，是好事——
    /// D262 加 `Document` / `Program` 就是靠它把"还有哪些地方要跟着改"逼出来的。
    ///
    /// 收集合的口径（2026-12-08 用户裁决 5）：
    ///
    /// | 属性 | 收哪些 `MediaType` |
    /// | --- | --- |
    /// | `unlimited` | **全部五档**（含书、含程序） |
    /// | `multimedia` | **仅** image / video / audio（**不收**书、**不收**程序） |
    /// | `image` / `video` / `audio` | 各自 |
    /// | `document` | `is_book()`（文本类 + PDF） |
    /// | `program` | 程序 |
    ///
    /// **必须与成员分页 SQL 逐项同口径**（`query_album_members_page` 的五个布尔），
    /// 否则就是"有成员但看不见"：属性放行而分页列不出，成员行照写、列表永远是空。
    /// 卸载源的影响评估也会因此多算。
    ///
    /// 「文档」的收集合用 [`MediaType::is_book`] 而**不是**逐个列 `Text | Pdf`：
    /// `is_book()` 本来就是"书"的唯一判据（图书预览取数、`default_file_marks` 都用它），
    /// 另写一份之后加第三种"书"格式（如 `mobi`）时两处必然漂移。
    pub fn contains(&self, file_type: MediaType) -> bool {
        match self {
            // 无限制：字面意义上什么都能放 ⇒ 收程序、也收文档。
            AlbumMediaType::Unlimited => true,
            // 媒体：图像 / 视频 / 音频。**不收**书、**不收**程序、**不收**压缩包与文件夹。
            AlbumMediaType::Multimedia => {
                matches!(
                    file_type,
                    MediaType::Image | MediaType::Video | MediaType::Audio
                )
            }
            AlbumMediaType::Image => file_type == MediaType::Image,
            AlbumMediaType::Video => file_type == MediaType::Video,
            AlbumMediaType::Audio => file_type == MediaType::Audio,
            // 文档 = 书（文本类 + PDF），判据复用 is_book()。
            AlbumMediaType::Document => file_type.is_book(),
            AlbumMediaType::Program => file_type.is_program(),
        }
    }

    /// 本属性展开成成员分页需要的**五个媒体布尔**（`want_image` … `want_program`）。
    ///
    /// 单列这个函数是为了让"属性 → SQL 布尔"只有**一处**实现：`commands/album.rs`
    /// 与服务层都调它，而不是各自再写一个 `match`。两处各写一遍正是
    /// "列表与计数不一致"的来源（D113 记过的同形态缺陷）。
    ///
    /// 返回值顺序固定为 `(image, video, audio, document, program)`——
    /// 与 `query_album_members_page` 的形参顺序逐一对应。
    pub fn member_flags(&self) -> (bool, bool, bool, bool, bool) {
        (
            self.contains(MediaType::Image),
            self.contains(MediaType::Video),
            self.contains(MediaType::Audio),
            self.contains(MediaType::Text) && self.contains(MediaType::Pdf),
            self.contains(MediaType::Program),
        )
    }
}

impl fmt::Display for AlbumMediaType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 相册成员加入来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AddedBy {
    /// 用户手动加入。
    User,
    /// 跟随源同步规则加入。
    SyncRule,
}

impl AddedBy {
    pub fn as_str(&self) -> &'static str {
        match self {
            AddedBy::User => "user",
            AddedBy::SyncRule => "sync_rule",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "user" => Some(AddedBy::User),
            "sync_rule" => Some(AddedBy::SyncRule),
            _ => None,
        }
    }
}

impl fmt::Display for AddedBy {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 跟随源同步模式（RFC 0002）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncMode {
    /// 只增量加入，不移除已有成员。
    AddOnly,
    /// 镜像源：移除非 pinned 成员。
    Mirror,
}

impl SyncMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            SyncMode::AddOnly => "add_only",
            SyncMode::Mirror => "mirror",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "add_only" => Some(SyncMode::AddOnly),
            "mirror" => Some(SyncMode::Mirror),
            _ => None,
        }
    }
}

impl fmt::Display for SyncMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 相册：成员关系容器，不拥有真实文件（RFC 0002）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Album {
    pub id: AlbumId,
    pub repo_id: RepoId,
    /// 父相册；可空表示顶层相册。
    pub parent_album_id: Option<AlbumId>,
    pub name: String,
    pub kind: AlbumKind,
    /// 媒体属性；`None` 表示继承父相册（D10）。顶层空值视作 `multimedia`。
    pub media_type: Option<AlbumMediaType>,
    /// 所属**同步根相册**；同步根自己指向自己，非镜像相册为 `None`（D128）。
    pub sync_root_album_id: Option<AlbumId>,
    /// 本相册镜像的源内相对目录（已归一化为 `/`、无首尾斜杠，`""` 表示源根）（D128）。
    pub sync_dir_path: Option<String>,
    /// 同一父级内的展示顺序，0 起递增（D132）。
    ///
    /// 只在兄弟之间有意义：不同父级的序号互不比较，因此移动到别的父级时
    /// 只需重排目标父级的序号。读侧用 `(sort_order, created_at)` 兜底，
    /// 迁移民的老数据全为 0 时仍按创建时间排序。
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// 相册成员关系行：`album_member` 表一一对应。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlbumMember {
    pub album_id: AlbumId,
    pub file_id: FileId,
    pub added_at: String,
    pub added_by: AddedBy,
    /// 跟随型中用户手动固定成员，防止被同步移除。
    pub pinned: bool,
}

/// 跟随源同步规则：`album_sync_rule` 表一一对应。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlbumSyncRule {
    pub album_id: AlbumId,
    pub source_id: SourceId,
    /// 是否包含嵌套子源。
    pub include_subsources: bool,
    /// 独立媒体过滤字段，与相册属性联动（D13）。
    pub media_type: AlbumMediaType,
    /// 附加筛选 DSL；具体格式属于实现期开放点。
    pub filter_json: Option<String>,
    pub sync_mode: SyncMode,
    pub enabled: bool,
}

/// 跟随源同步状态：`album_sync_state` 表一一对应。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlbumSyncState {
    pub album_id: AlbumId,
    pub source_id: SourceId,
    pub last_synced_at: Option<String>,
    pub last_scan_cursor: Option<String>,
    pub status: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn album_media_type_contains_matches_spec() {
        assert!(AlbumMediaType::Multimedia.contains(MediaType::Image));
        assert!(AlbumMediaType::Multimedia.contains(MediaType::Video));
        assert!(AlbumMediaType::Multimedia.contains(MediaType::Audio));
        assert!(AlbumMediaType::Image.contains(MediaType::Image));
        assert!(!AlbumMediaType::Image.contains(MediaType::Video));
        assert!(!AlbumMediaType::Image.contains(MediaType::Audio));

        assert!(AlbumMediaType::Video.contains(MediaType::Video));
        assert!(!AlbumMediaType::Video.contains(MediaType::Image));
        assert!(!AlbumMediaType::Video.contains(MediaType::Audio));

        assert!(AlbumMediaType::Audio.contains(MediaType::Audio));
        assert!(!AlbumMediaType::Audio.contains(MediaType::Image));
        assert!(!AlbumMediaType::Audio.contains(MediaType::Video));

        // `unlimited` 是**字面意义的无限制**（D262 起与 `multimedia` **不再一致**）：
        // 它收书、也收程序；`multimedia` 只收三个媒体档。
        assert!(AlbumMediaType::Unlimited.contains(MediaType::Image));
        assert!(AlbumMediaType::Unlimited.contains(MediaType::Video));
        assert!(AlbumMediaType::Unlimited.contains(MediaType::Audio));
        assert!(AlbumMediaType::Unlimited.contains(MediaType::Text));
        assert!(AlbumMediaType::Unlimited.contains(MediaType::Pdf));
        assert!(AlbumMediaType::Unlimited.contains(MediaType::Program));
    }

    /// **`multimedia` 不含"书"也不含程序**（2026-12-08 裁决 5 之后的完整口径）。
    ///
    /// 历史：D95 起 `multimedia` 就不含书（"图像 + 视频 + 音频"不是"索引里的一切"）；
    /// D262 加进 `document` / `program` 两档之后，这条**多了一条**——`multimedia`
    /// 同样不收程序（用户原话："媒体的定义就是图像视频音频"）。
    ///
    /// 它与 `query_album_members_page` 的 SQL 布尔必须一致，否则 `multimedia` 的跟随源
    /// 相册会把文本 / PDF / 程序写成成员，而成员分页永远列不出它们（"有成员但看不见"）。
    #[test]
    fn multimedia_never_contains_books_or_programs() {
        for excluded in [MediaType::Text, MediaType::Pdf, MediaType::Program] {
            assert!(
                !AlbumMediaType::Multimedia.contains(excluded),
                "multimedia 不应包含 {excluded:?}（它只收图像 / 视频 / 音频）"
            );
        }
        // 三个媒体档仍然收。
        for media in [MediaType::Image, MediaType::Video, MediaType::Audio] {
            assert!(AlbumMediaType::Multimedia.contains(media));
        }
        // **只有 `unlimited` 收书与程序**——这是"无限制"这个字的字面含义。
        for only_unlimited in [MediaType::Text, MediaType::Pdf, MediaType::Program] {
            let takers: Vec<&str> = [
                AlbumMediaType::Image,
                AlbumMediaType::Video,
                AlbumMediaType::Audio,
                AlbumMediaType::Multimedia,
                AlbumMediaType::Unlimited,
                AlbumMediaType::Document,
                AlbumMediaType::Program,
            ]
            .iter()
            .filter(|t| t.contains(only_unlimited))
            .map(|t| t.as_str())
            .collect();
            let expected: Vec<&str> = match only_unlimited {
                MediaType::Text | MediaType::Pdf => {
                    vec!["unlimited", "document"]
                }
                MediaType::Program => vec!["unlimited", "program"],
                _ => unreachable!(),
            };
            assert_eq!(takers, expected, "{only_unlimited:?} 只该被这几档属性收下");
        }
    }

    /// 相册的"书"判据**就是**图书预览的收录集：两处必须用同一个 `MediaType::is_book`。
    #[test]
    fn album_book_bucket_matches_the_book_category() {
        assert!(MediaType::Text.is_book());
        assert!(MediaType::Pdf.is_book());
        // 反向：媒体预览的三个类型不是"书"（相册的「媒体」档收它们）。
        for media in [MediaType::Image, MediaType::Video, MediaType::Audio] {
            assert!(
                !media.is_book(),
                "{media:?} 不是书，相册的「媒体」档应当收它"
            );
            assert!(AlbumMediaType::Multimedia.contains(media));
        }
        // 「文档」档的收集合与 `is_book()` **逐项相等**（不另写一份判据：将来加第三种
        // "书"格式时两处必然漂移，这正是 `is_book` 单列出来的理由）。
        for media in [
            MediaType::Image,
            MediaType::Video,
            MediaType::Audio,
            MediaType::Text,
            MediaType::Pdf,
            MediaType::Program,
        ] {
            assert_eq!(
                AlbumMediaType::Document.contains(media),
                media.is_book(),
                "「文档」档必须与 is_book() 逐项相等（{media:?}）"
            );
        }
    }

    #[test]
    fn album_media_type_roundtrip() {
        for v in [
            AlbumMediaType::Image,
            AlbumMediaType::Video,
            AlbumMediaType::Audio,
            AlbumMediaType::Multimedia,
            AlbumMediaType::Unlimited,
            AlbumMediaType::Document,
            AlbumMediaType::Program,
        ] {
            assert_eq!(AlbumMediaType::from_str(v.as_str()), Some(v));
        }
        assert_eq!(AlbumMediaType::from_str("unknown"), None);
    }

    #[test]
    fn album_kind_roundtrip() {
        for v in [AlbumKind::Fixed, AlbumKind::FollowSource] {
            assert_eq!(AlbumKind::from_str(v.as_str()), Some(v));
        }
        assert_eq!(AlbumKind::from_str("unknown"), None);
    }

    #[test]
    fn added_by_roundtrip() {
        for v in [AddedBy::User, AddedBy::SyncRule] {
            assert_eq!(AddedBy::from_str(v.as_str()), Some(v));
        }
        assert_eq!(AddedBy::from_str("unknown"), None);
    }

    #[test]
    fn sync_mode_roundtrip() {
        for v in [SyncMode::AddOnly, SyncMode::Mirror] {
            assert_eq!(SyncMode::from_str(v.as_str()), Some(v));
        }
        assert_eq!(SyncMode::from_str("unknown"), None);
    }

    #[test]
    fn album_id_generate_is_unique_and_displayable() {
        let a = AlbumId::generate();
        let b = AlbumId::generate();
        assert_ne!(a, b);
        assert_eq!(a.to_string(), a.as_str());
    }
}
