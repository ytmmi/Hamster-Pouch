//! 媒体源领域模型（RFC 0003 / database-schema.md 第 4.2 节）。

use std::fmt;

use uuid::Uuid;

use crate::repo::RepoId;

/// 媒体源稳定 ID（UUID v4 文本）。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SourceId(String);

impl SourceId {
    /// 生成新的媒体源 ID。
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

impl fmt::Display for SourceId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// 文件媒体类型。`files` 表存 `image`/`video`/`audio`/`text`/`pdf`/`program`。
///
/// `multimedia` 是相册属性概念（M3），不属于文件媒体类型。
///
/// **六类的入库口径各不相同**（这是本节最重要的一件事）：
/// - 音频（`Audio`）是 D11 的**占位行**：无内容哈希、无缩略图、无派生数据；
/// - 文本（`Text`，2026-10）是**完整索引行**（内容哈希照算，用于移动识别与去重），
///   只是不产出感知哈希 / 缩略图 / 调色板；
/// - PDF（`Pdf`，2026-10-11）与文本**同一档**：照算内容哈希、不产出索引期派生数据。
///   它的封面与正文都是**栅格化**出来的，成本高（实测 20–122 ms/页），因此走
///   `book.meta` / `book.content` 的**按内容哈希磁盘缓存**，不进索引（见 `hp-pdf`）；
/// - 程序（`Program`，2026-12-08 / D262）是**文件夹级**条目：`relative_path` 指向
///   **目录**，`content_hash` 恒 `NULL`、不产出任何派生数据，专属字段在 `programs`
///   表里（见该变体的文档）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaType {
    Image,
    Video,
    Audio,
    /// 文本类（`txt` / `md` / `epub` 等，扩展名判定，无内容兜底）。
    ///
    /// 它是**类目**（蓝图 `class` 节点的 `media_type` 取值之一）；其下的**子类**细分
    /// （`epub` / `txt` / `md`）由蓝图 `subclass` 节点按扩展名表达，
    /// **标记**（`book` / `manga` …）是与类目正交的另一维，见 [`crate::file::FileMark`]。
    Text,
    /// PDF 文档（`pdf`，扩展名判定；**有**内容兜底，见 `hp-scanner` 的
    /// `sniff_media_type` 的 `%PDF-` 分支）。
    ///
    /// 它是**类目**，其下**没有子类**（`subclass_formats_for("pdf")` 为空）：
    /// PDF 只有一种格式，再分一层没有语义。封面（第一页）与逐页正文由 `hp-pdf`
    /// 栅格化，走 `book.meta` / `book.content` 的磁盘缓存。
    Pdf,
    /// **程序**（绿色版程序文件夹，2026-12-08 / D262）——本轮唯一的**文件夹级**条目。
    ///
    /// 与其余五档的**根本区别**：它们的 `relative_path` 指向**文件**，这一档指向**目录**。
    /// 后果是一条必须由代码与门禁共同守住的硬约束（规划 §10.2）：
    /// **凡按 `relative_path` 拼绝对路径去读内容 / 操作磁盘的入口，都必须先判
    /// `media_type != Program`**——否则会把一个 GB 级目录交给解码器、回收站或复制器。
    /// 已加判的六条命令见 `commands/{file,fsops}.rs`（`reject_program_rows`）。
    ///
    /// 它**不走**扫描器的扩展名判定（目录没有扩展名），只由 `program.register` 写入；
    /// 因此 `ext_to_media_type` 里刻意**没有**它的分支。`content_hash` 恒 `NULL`
    /// （目录哈希要把 GB 级读一遍，见规划 §3.2 ⑦），缩略图状态恒 `NotGenerated`，
    /// 图标走 `program.icon` 的独立缓存路径（`path_for_program_icon`）。
    ///
    /// 它**不是**类目类型的新取值：`CLASS_MEDIA_TYPES` 仍 9 项
    /// （程序类目用 `unlimited`，细分交给 `game` / `tool` 标记，见 D262 裁决 7）。
    Program,
    /// 压缩包（`zip` / `cbz` / `7z` / `cb7` / `rar` / `cbr`，含图像的无加密包默认打 `manga` 标记）。
    Archive,
    /// 文件夹级条目（例如被识别或标记为漫画的图像文件夹 / 合集父文件夹）。
    /// 与 `Program` 同样指向**目录**，因此磁盘操作命令一律经 [`MediaType::is_dir_entry`] 拒绝。
    Folder,
}

impl MediaType {
    /// 存储层字符串表示。
    pub fn as_str(&self) -> &'static str {
        match self {
            MediaType::Image => "image",
            MediaType::Video => "video",
            MediaType::Audio => "audio",
            MediaType::Text => "text",
            MediaType::Pdf => "pdf",
            MediaType::Program => "program",
            MediaType::Archive => "archive",
            MediaType::Folder => "folder",
        }
    }

    /// 从存储层字符串解析；未知值返回 `None`。
    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "image" => Some(MediaType::Image),
            "video" => Some(MediaType::Video),
            "audio" => Some(MediaType::Audio),
            "text" => Some(MediaType::Text),
            "pdf" => Some(MediaType::Pdf),
            "program" => Some(MediaType::Program),
            "archive" => Some(MediaType::Archive),
            "folder" => Some(MediaType::Folder),
            _ => None,
        }
    }

    /// 该类型是否是**文本类**（子类型只在文本类上有意义）。
    pub fn is_text(&self) -> bool {
        *self == MediaType::Text
    }

    /// 该类型是否是**"书"**（图书预览面板列出的那些：文本类 + PDF）。
    ///
    /// 这是图书预览**取数口径的唯一来源**：面板请求 `mediaTypes: ['text','pdf']`，
    /// 蓝图侧 `bookpreview` 的类目域也是这两个（外加各自的细分）。
    /// 单列一个谓词是为了让"哪些算书"这件事只有一处定义——
    /// 面板、扫描器、相册三处各写一遍必然漂移。
    pub fn is_book(&self) -> bool {
        matches!(self, MediaType::Text | MediaType::Pdf)
    }

    /// 该类型是否是**程序**（`relative_path` 指向**目录**的那一档）。
    ///
    /// 判据只有一处，因为"这一行能不能按文件去操作"必须只有一个答案：
    /// 六条会碰磁盘的命令（`file.trash` / `file.rename` / `fsops.copy` / `fsops.move` /
    /// `file.reanalyze` / `file.backfill`）全部经它拒绝程序行（D262 / 规划 §13.1 ①）。
    ///
    /// 与 [`MediaType::is_book`] 并列而不是各命令内联 `== MediaType::Program`：
    /// 将来若出现第二种"文件夹级"条目（例如压缩包挂载点），改这一处即可。
    pub fn is_program(&self) -> bool {
        *self == MediaType::Program
    }

    /// 该类型是否指向**目录**（`Program` 或 `Folder`）。
    /// 凡按 `relative_path` 拼绝对路径去读写文件或操作磁盘的入口必须经它拒绝。
    pub fn is_dir_entry(&self) -> bool {
        matches!(self, MediaType::Program | MediaType::Folder)
    }

    /// 该类型是否可作为**漫画来源**（压缩包、文件夹或 PDF）。
    pub fn is_manga_source(&self) -> bool {
        matches!(
            self,
            MediaType::Archive | MediaType::Folder | MediaType::Pdf
        )
    }
}

impl fmt::Display for MediaType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 媒体源：仓库挂载的真实本地文件夹，可嵌套（RFC 0003）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Source {
    pub id: SourceId,
    pub repo_id: RepoId,
    pub local_path: String,
    pub alias: Option<String>,
    pub parent_source_id: Option<SourceId>,
    pub mounted: bool,
    pub mounted_at: String,
}
