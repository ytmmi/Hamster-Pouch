//! 扫描策略的三档模型 + 程序目录的**内容范围**（D263 / 规划 §10.3 的第二阶段）。
//!
//! ## 为什么要"分档"而不是"一刀切"
//!
//! 规划 §10.3 只解决了一个问题：**已登记的程序根**不递归索引（`program_shallow`）。
//! 但真机上的浪费更大：一个**尚未登记**的游戏目录（"看起来像程序"）在第一次扫描时
//! 会被完整走一遍——Unity 游戏的 `*_Data\` 里有几万张 `.png` / `.dds` / `.ogg`，
//! 于是索引先被撑到几万行垃圾，之后用户登记它时又得把这些行清掉（D525 的
//! `d525f7d` 提交补的就是这个清理）。
//!
//! **先写再删**是纯浪费：写库的往返（哈希、解码、缩略图、upsert）全白做。
//! 因此这里把"扫一个目录时该怎么办"抽成一个**三档策略**：
//!
//! | 档 | 适用对象 | 行为 |
//! | --- | --- | --- |
//! | [`ScanStrategy::Full`] | 普通目录 | 递归 + 哈希 + 解码 + 缩略图（既有行为） |
//! | [`ScanStrategy::ProgramShallow`] | **已登记**的程序根 | 只登记根、**不递归**（既有剪枝行为） |
//! | [`ScanStrategy::ProgramCandidate`] | **像程序但未登记**的目录 | **不递归**、内部一行都不写 |
//!
//! 第三档是本轮新增的**性能收益来源**：未登记的游戏目录**从头就没有内部行**，
//! 用户后来登记它时只是把档位从 `program_candidate` 换成 `program_shallow`，
//! **不需要重扫**（内部本来就没索引过）。
//!
//! ## 候选目录"自己的行"为什么不建
//!
//! 候选目录**不产生任何 `files` 行**（连"代表行"也不建）。理由有两条：
//!
//! 1. `media_type = 'program'` 这一档的**身份归 `program.register` 所有**（规划 §5.1）。
//!    扫描器擅自建一条 `program` 行，等于替用户"登记"了一个程序——而"半自动"是
//!    用户裁决过的口径（规划 §12 第 3 项）：候选只是建议，登记必须由用户确认。
//! 2. 候选列表**不读索引**：`program.candidates` 走的是**文件系统**（`hp-core::program_probe`
//!    的纯判据 + 桥接层的一次 `read_dir`），因此候选目录即使没有索引行也照样能被
//!    用户看到并登记。
//!
//! ⇒ 候选目录**整支跳过**（`skip_current_dir`），既不建行也不递归。
//!
//! ## 候选判据：复用 Stage 1 的纯判据，**不做额外系统调用**
//!
//! 判据住在 `hp-core::program_probe`（`is_program_candidate` / `engine_evidence` /
//! `exe_candidates`），那里已经是**一次枚举**的形状（`DirListing`）：
//! 一次 `read_dir` 采到的名字同时用来判指纹、判 exe、判"像不像程序"。
//! 扫描器因此**只多一次 `read_dir`**（`WalkDir` 自己已经枚举过目录，但它的枚举
//! 结果不暴露"扁平的名字列表"，所以这里补一次同目录的 `read_dir`），
//! **绝不**为每个目录发 10 次 `exists()`（那正是 Stage 1 之前的旧实现）。
//!
//! ## 内容范围（`ProgramScanScope`）：用户显式要求时才索引程序内部
//!
//! 用户明确要求：登记为程序后，源面板右键要能「扫描媒体」/「扫描文档」/「扫描全量」，
//! 即**用户主动**索引程序目录内部的素材。落点是一列
//! `programs.scan_scope`（迁移 `repo/0018`），取值三档：
//!
//! | 值 | 含义 | 覆盖的媒体类型 |
//! | --- | --- | --- |
//! | `none`（**默认**） | 不索引内部 | — |
//! | `media` | 「扫描媒体」 | 图片 / 视频 / 音频 |
//! | `document` | 「扫描文档」 | 文本类 / PDF |
//! | `all` | 「扫描全量」 | 全部已知媒体类型 |
//!
//! **默认是 `none`**：这正是本轮性能收益的来源——新登记的程序**默认不索引内部**，
//! 用户要素材得**自己点一次**。
//!
//! **`media` / `document` / `all` 三档之间不是包含关系**：`media` 与 `document`
//! 互斥（媒体 = 图像/视频/音频，文档 = 文本/PDF，与相册属性的口径逐字一致），
//! `all` 是二者之和。**这不是**"多值集合"，而是**单值枚举**——因为它要存进一列，
//! 而"媒体 + 文档"这种组合在用户界面上没有对应的独立入口（要就选「全量」）。

use crate::source::MediaType;

/// 扫描器对**一个目录**采取的策略（三档）。
///
/// **判据与它分离**：本枚举只说"该怎么办"，"这个目录是不是程序"由
/// [`crate::program_probe`] 的纯判据决定。两者分开的理由是判据必须能在
/// 没有真实磁盘的测试里逐条钉死，而策略是**消费**判据的一方。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScanStrategy {
    /// 普通目录：递归 + 哈希 + 解码 + 缩略图（既有行为，一字不改）。
    Full,
    /// **已登记**的程序根：只登记根、**不递归**（既有剪枝行为，保留）。
    ///
    /// 判据是"已登记"而不是"像程序"（规划 §10.3 的硬约束）：
    /// "扫到含 exe 就剪枝"会把用户没登记的东西一起剪掉。
    ProgramShallow,
    /// **像程序但未登记**的目录：**不递归**、内部一行都不建。
    ///
    /// 这是本轮新增的第三档：未登记的游戏目录从头就没有内部行，
    /// 登记它时只是换档、**不需要重扫**。
    ProgramCandidate,
}

impl ScanStrategy {
    /// 该策略下**是否要递归进这个目录**。
    ///
    /// `ProgramShallow` 与 `ProgramCandidate` 都返回 `false`——但它们**不是同一件事**：
    /// 前者是"用户已经登记了，身份归 `program.register`"，后者是"系统猜它像程序，
    /// 等用户确认"。两者的差别体现在**是否建代表行**上（见 `hp-scanner` 的说明）。
    pub fn recurses(&self) -> bool {
        matches!(self, ScanStrategy::Full)
    }
}

/// 程序目录内部的**内容范围**（用户显式选择后才索引）。
///
/// 存进 `programs.scan_scope`（迁移 `repo/0018`），**默认 `None`**。
///
/// 这是一列而不是一张关联表：`files` 表**不能加列**（`FILE_COLUMNS` 的 JOIN 偏移
/// 契约，规划 §10.1），而"程序要索引哪些媒体类型"是**程序自己的属性**，
/// 落在 `programs` 上最自然（那一列不进任何 JOIN，加它零风险）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProgramScanScope {
    /// 不索引内部（**默认**）。程序目录只有代表行。
    None,
    /// 「扫描媒体」：图片 / 视频 / 音频。
    Media,
    /// 「扫描文档」：文本类 / PDF（与相册属性「文档」同口径）。
    Document,
    /// 「扫描全量」：全部已知媒体类型。
    All,
}

impl ProgramScanScope {
    /// 存储层字面量（**不要**随手改字符串：它们写在 `programs.scan_scope` 里）。
    pub fn as_str(&self) -> &'static str {
        match self {
            ProgramScanScope::None => "none",
            ProgramScanScope::Media => "media",
            ProgramScanScope::Document => "document",
            ProgramScanScope::All => "all",
        }
    }

    /// 从存储层字面量解析；未知值按 [`ProgramScanScope::None`] 处理。
    ///
    /// **为什么未知值回落成"不索引"而不是报错**：这一列是**用户偏好**，
    /// 不是数据完整性约束——旧版本读新库、或用户手改过库时出现未知取值时，
    /// 回落成"什么都不索引"是最安全的一侧（多索引的代价远大于少索引）。
    pub fn from_str(s: &str) -> Self {
        match s {
            "media" => ProgramScanScope::Media,
            "document" => ProgramScanScope::Document,
            "all" => ProgramScanScope::All,
            _ => ProgramScanScope::None,
        }
    }

    /// 该范围**允许**入库的媒体类型集合。
    ///
    /// `None` = 空集合（不索引任何内部文件）。
    ///
    /// 口径与相册属性逐字一致：「媒体」= 图像 / 视频 / 音频，「文档」= 文本类 / PDF
    /// （`MediaType::is_book`）。**程序**那一档不在任何一个范围里——程序内部
    /// 不该再套一层"程序"。
    pub fn allowed_media_types(&self) -> &'static [MediaType] {
        match self {
            ProgramScanScope::None => &[],
            ProgramScanScope::Media => &[MediaType::Image, MediaType::Video, MediaType::Audio],
            ProgramScanScope::Document => &[MediaType::Text, MediaType::Pdf],
            ProgramScanScope::All => &[
                MediaType::Image,
                MediaType::Video,
                MediaType::Audio,
                MediaType::Text,
                MediaType::Pdf,
            ],
        }
    }

    /// 该范围是否**允许**这个媒体类型入库。
    pub fn allows(&self, media_type: MediaType) -> bool {
        self.allowed_media_types().contains(&media_type)
    }

    /// 该范围是否**要递归进这个目录**。
    ///
    /// `None` = 不递归（程序内部整体不索引）；其余三档都要递归——
    /// 「扫描媒体」/「扫描文档」/「扫描全量」都是**扫描整棵子树**，
    /// 只是**入库的类型**不同。
    pub fn recurses(&self) -> bool {
        !matches!(self, ProgramScanScope::None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strategy_recursion_flags_match_the_tier_table() {
        // 只有 `full` 递归；`program_shallow` 与 `program_candidate` 都不递归。
        assert!(ScanStrategy::Full.recurses());
        assert!(!ScanStrategy::ProgramShallow.recurses());
        assert!(!ScanStrategy::ProgramCandidate.recurses());
    }

    #[test]
    fn scope_strings_round_trip() {
        for scope in [
            ProgramScanScope::None,
            ProgramScanScope::Media,
            ProgramScanScope::Document,
            ProgramScanScope::All,
        ] {
            assert_eq!(
                ProgramScanScope::from_str(scope.as_str()),
                scope,
                "字面量必须可往返（它们写在 programs.scan_scope 里）"
            );
        }
    }

    /// 未知取值回落成"不索引"——用户偏好列不该把扫描搞崩。
    #[test]
    fn unknown_scope_falls_back_to_none() {
        assert_eq!(ProgramScanScope::from_str("wat"), ProgramScanScope::None);
        assert_eq!(ProgramScanScope::from_str(""), ProgramScanScope::None);
    }

    /// 三档范围与相册属性逐字一致：媒体 = 图像/视频/音频，文档 = 文本/PDF。
    #[test]
    fn media_scope_excludes_documents_and_vice_versa() {
        let media = ProgramScanScope::Media;
        assert!(media.allows(MediaType::Image));
        assert!(media.allows(MediaType::Video));
        assert!(media.allows(MediaType::Audio));
        assert!(!media.allows(MediaType::Text));
        assert!(!media.allows(MediaType::Pdf));
        assert!(!media.allows(MediaType::Program));

        let doc = ProgramScanScope::Document;
        assert!(doc.allows(MediaType::Text));
        assert!(doc.allows(MediaType::Pdf));
        assert!(!doc.allows(MediaType::Image));
        assert!(!doc.allows(MediaType::Video));
        assert!(!doc.allows(MediaType::Audio));
    }

    /// 「全量」= 媒体 + 文档（**程序**那一档永远不在里面）。
    #[test]
    fn all_scope_is_the_union_and_excludes_program() {
        let all = ProgramScanScope::All;
        for media_type in [
            MediaType::Image,
            MediaType::Video,
            MediaType::Audio,
            MediaType::Text,
            MediaType::Pdf,
        ] {
            assert!(all.allows(media_type), "{media_type:?} 应当被全量收录");
        }
        assert!(
            !all.allows(MediaType::Program),
            "程序内部不该再套一层「程序」"
        );
    }

    /// `none` 是**默认**：什么都不索引、也不递归。
    #[test]
    fn none_scope_indexes_nothing_and_does_not_recurse() {
        let none = ProgramScanScope::None;
        assert!(none.allowed_media_types().is_empty());
        assert!(!none.allows(MediaType::Image));
        assert!(!none.recurses());
    }

    #[test]
    fn non_none_scopes_recurse() {
        assert!(ProgramScanScope::Media.recurses());
        assert!(ProgramScanScope::Document.recurses());
        assert!(ProgramScanScope::All.recurses());
    }
}
