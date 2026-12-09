//! 遍历阶段的**数据形状**（D263）：走查到的文件、准备阶段的元数据、以及 stat 口径。
//!
//! ## 为什么单独成模块
//!
//! 这些是**遍历阶段与准备阶段之间传的数据**，与"扫描的策略"（`scan_strategy`）
//! 和"扫描的流程"（`scanner`）都不同层。放在 `scanner.rs` 里会让那个文件
//! 超过单文件 1200 行的硬门禁，而它们本身并没有多少行——
//! 分出来的直接收益是：`scanner.rs` 只剩**流程**，`scan_strategy.rs` 只剩**判据**。
//!
//! ## stat 口径只有一处
//!
//! `file_stat`（实时监听用）与 `entry_stat`（遍历用）必须给出**逐字节相同**的
//! 结果——实时监听拿 `file_stat` 与索引里的值比较，两处若各算一份必然漂移。
//! 两者的口径说明见各自的文档注释。

use std::path::PathBuf;
use std::time::UNIX_EPOCH;

use hp_core::{MediaType, ProgramScanScope};

/// 遍历阶段的**一个文件**：路径 + 当时就从目录枚举里拿到的 size/mtime。
///
/// **为什么把 stat 提前到遍历**(2026-11-23 P2-1)：`WalkDir` 在 Windows 上直接把
/// `FindNextFileW` 的 `WIN32_FIND_DATA` 存进 `DirEntry`，`DirEntry::metadata()`
/// 就是克隆那份缓存、**不发任何系统调用**（walkdir 2.5 `dent.rs` 的 `metadata_internal`
/// 在 `cfg(windows)` + `follow_link == false` 时走 `self.metadata.clone()`）。
/// 而准备阶段的 `file_stat` 是 `std::fs::metadata`，一次真 syscall。实测同一批文件两路
/// 结果**逐条完全一致**（20 000 个小文本：match=20000 / mismatch=0；真实库 12 530 文件：
/// match=12530 / mismatch=0，含纳秒 mtime 字符串），而耗时是 0.36 µs vs 43.4 µs（20 000
/// 文件单目录）与 1.6 µs vs 16.6 µs（真实库）——即省掉整段 stat。
///
/// 代价是每个条目多 32 字节常驻（一个 `i64` + 一个 `String`），5 万文件约 1.6 MB。
#[derive(Debug, Clone)]
pub(crate) struct WalkedFile {
    pub(crate) path: PathBuf,
    /// `None` = 拿不到元数据（符号链接、权限不足等），准备阶段按"跳过"处理，与旧口径一致。
    pub(crate) stat: Option<(i64, String)>,
    /// 该文件**受哪个内容范围约束**（D263）。
    ///
    /// `None` = 不受约束（普通目录，全量索引）。
    /// `Some(scope)` = 它落在某个**已登记程序**的子树里，而那个程序的内容范围是 `scope`：
    /// 媒体类型不在 `scope` 里的文件**不建索引行**（"用户显式选择要索引什么"）。
    ///
    /// **为什么在遍历阶段就定下来**：遍历是 DFS，目录的档位在进入它时就知道了；
    /// 在准备阶段再反查"这个文件属于哪个程序根"要为每个文件重跑一遍前缀匹配。
    pub(crate) scope: Option<ProgramScanScope>,
}

/// 准备阶段**并行采集**的每文件元数据（第 43 轮）。
///
/// 只剩媒体类型：`detect_media_type` 对已知扩展名零 IO（只有无法识别时才嗅探 16 字节
/// magic），不需要数据库、不需要解码，因此可以按块并行——串行版本在慢盘上是大头。
/// stat 已经挪到遍历阶段（见 [`WalkedFile`]），这里不再重复。
pub(crate) struct PrepareMeta {
    pub(crate) media_type: Option<MediaType>,
}

/// 从**目录枚举结果**里取 size/mtime，**省掉一次 `metadata` 系统调用**（P2-1）。
///
/// Windows 上 `WalkDir` 的 `DirEntry` 直接把 `FindNextFileW` 的 `WIN32_FIND_DATA` 存下来，
/// `DirEntry::metadata()` 只是克隆那份缓存（walkdir 2.5 `dent.rs` 的 `metadata_internal`：
/// `cfg(windows)` 且 `follow_link == false` 时走 `self.metadata.clone()`）；其它平台上
/// 它会退回真正的 `symlink_metadata`，结果同样正确，只是没有那次豁免。
///
/// **口径必须与 [`crate::scanner::file_stat`] 完全一致**（size + epoch 纳秒字符串）：
/// 实时监听（`watcher::decide`）拿 `file_stat` 与索引里的值比较，两处若各算一份必然漂移。
pub(crate) fn entry_stat(entry: &walkdir::DirEntry) -> Option<(i64, String)> {
    let meta = entry.metadata().ok()?;
    Some((meta.len() as i64, mtime_nanos(&meta)?))
}

/// 把 `SystemTime` 的 mtime 折成 epoch 纳秒十进制字符串（口径只有这一处）。
fn mtime_nanos(meta: &std::fs::Metadata) -> Option<String> {
    let mtime = meta.modified().ok()?;
    let nanos = mtime
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    Some(nanos.to_string())
}

/// 遍历阶段的**范围栈**：按 **DFS 路径**记住"每一层祖先目录的内容范围"（D263）。
///
/// ## 为什么不能只用深度做键
///
/// `WalkDir` 是 **DFS**：访问完 `A/` 之后会**回到兄弟** `B/`。深度**相同**，
/// 但 `A/` 与 `B/` **不是**对方的祖先。
///
/// 若栈只按深度索引，DFS 回到 `B/`（深度 1）时，`A/`（深度 1）仍在栈里，
/// 会被当成 `B/` 的祖先——于是 `B/` 继承了 `A/` 的范围。后果是用户可见的：
/// 用户在 `A/` 选了「扫描文档」，`B/` 里的**图片**就被错误地按"只收文档"过滤掉了。
///
/// ## 因此栈按**相对路径**索引
///
/// 每个条目记 `(该目录的相对路径, 它的范围)`。取"当前目录该继承的范围"时：
///
/// 1. 弹掉**不是当前目录祖先**的条目（路径前缀比对，`a/b` 是 `a/b/c` 的祖先，
///    但 `a/bc` 不是 `a/b` 的后代——与 `hp-pathrule` 同口径）；
/// 2. 剩下的栈顶就是**最近的祖先**。
///
/// 路径前缀比对是 O(程序路径长度)，而栈深 = 目录深度（通常 ≤ 5），
/// 因此这一步的代价可以忽略。
pub(crate) struct ScopeStack {
    /// `(相对路径, 该层的范围)`，**按 DFS 访问顺序**（栈顶 = 最近的祖先）。
    entries: Vec<(String, Option<ProgramScanScope>)>,
}

impl ScopeStack {
    /// 空栈。
    pub(crate) fn new() -> Self {
        Self {
            entries: Vec::new(),
        }
    }

    /// 当前目录（`dir_rel`）**该继承**的范围（只读继承，不改栈的条目）。
    ///
    /// 调用点必须**每个目录都调一次**——它顺带把**不是当前目录祖先**的条目弹掉
    /// （上一条支路留下的），否则栈顶就不是真正的祖先了。
    ///
    /// `own_scope` = 这一层**自己**的范围（已登记程序根 ⇒ 用户选的范围；
    /// 普通目录 ⇒ `None`，即"继承父目录的"）。
    pub(crate) fn inherited_for(&mut self, dir_rel: &str) -> Option<ProgramScanScope> {
        // ① 弹掉**不是当前目录祖先**的条目（上一条支路留下的）。
        //
        // 判据是**路径前缀**（`a/b` 是 `a/b/c` 的祖先；`a/bc` **不是** `a/b` 的后代）。
        // 深度相同**不足以**判定祖先关系——那正是本类型存在的原因。
        while self
            .entries
            .last()
            .is_some_and(|(path, _)| !is_ancestor_of(path, dir_rel))
        {
            self.entries.pop();
        }
        // ② 栈顶 = 最近的祖先的范围。
        self.entries.last().and_then(|(_, scope)| *scope)
    }

    /// **进入**一个目录：把这一层记进栈（供它的子目录继承）。
    ///
    /// 调用点必须在**跳过判定之后**才调——被整支跳过的目录**不进栈**
    /// （它没有子目录被遍历，记进去只会污染栈）。
    pub(crate) fn enter(&mut self, dir_rel: &str, scope: Option<ProgramScanScope>) {
        self.entries.push((dir_rel.to_string(), scope));
    }

    /// **当前层**的范围（栈顶那一层）。
    ///
    /// 用于**文件**：文件属于它的父目录，而父目录那一层就在栈顶。
    /// 文件**不改变栈的形状**（它不是一个目录层），因此这里只读不弹。
    pub(crate) fn current_scope(&self) -> Option<ProgramScanScope> {
        self.entries.last().and_then(|(_, scope)| *scope)
    }
}

/// `ancestor` 是不是 `path` 的祖先目录（**含自身**）。
///
/// 口径与 `hp-pathrule` 的前缀语义一致：`a/b` 是 `a/b` 与 `a/b/...` 的祖先，
/// 但**不是** `a/bc` 的祖先（必须比对分隔符）。
fn is_ancestor_of(ancestor: &str, path: &str) -> bool {
    if ancestor.is_empty() {
        // 源根是**一切**的祖先。
        return true;
    }
    path == ancestor
        || (path.len() > ancestor.len()
            && path.starts_with(ancestor)
            && path.as_bytes()[ancestor.len()] == b'/')
}

#[cfg(test)]
mod tests {
    use super::*;

    /// **兄弟目录不得继承上一个兄弟的范围**（这是本类型存在的全部理由）。
    ///
    /// DFS 访问完 `A/` 之后会回到**兄弟** `B/`；`A/` 与 `B/` 深度相同但**不是**祖先。
    /// 若栈按深度索引，`B/` 会把 `A/` 当成自己的祖先 ⇒ 继承了 `A/` 的范围。
    #[test]
    fn a_sibling_does_not_inherit_the_previous_siblings_scope() {
        let mut stack = ScopeStack::new();
        // `A/`（深度 1，范围 = 文档）。
        assert_eq!(stack.inherited_for("A"), None, "A 的父目录是源根，无范围");
        stack.enter("A", Some(ProgramScanScope::Document));
        // `A/sub`（深度 2）继承 `A/` 的范围。
        assert_eq!(
            stack.inherited_for("A/sub"),
            Some(ProgramScanScope::Document),
            "子目录继承父目录的范围"
        );
        stack.enter("A/sub", Some(ProgramScanScope::Document));
        // **回到兄弟** `B/`（深度 1）：`A/sub` 与 `A/` 都不是 `B/` 的祖先 ⇒ 两者都弹掉。
        assert_eq!(
            stack.inherited_for("B"),
            None,
            "兄弟目录不得继承上一个兄弟的范围"
        );
    }

    /// **后代继承最近祖先的范围**（正常的树形继承）。
    #[test]
    fn descendants_inherit_the_nearest_ancestor_scope() {
        let mut stack = ScopeStack::new();
        stack.enter("A", Some(ProgramScanScope::Media));
        assert_eq!(stack.inherited_for("A/sub"), Some(ProgramScanScope::Media));
        stack.enter("A/sub", Some(ProgramScanScope::Media));
        assert_eq!(
            stack.inherited_for("A/sub/deep"),
            Some(ProgramScanScope::Media),
            "深层目录继承最近祖先的范围"
        );
    }

    /// **当前层**的范围就是栈顶（文件用它）。
    #[test]
    fn the_current_scope_is_the_stack_top() {
        let mut stack = ScopeStack::new();
        assert_eq!(stack.current_scope(), None, "空栈没有当前层");
        stack.enter("A", Some(ProgramScanScope::All));
        assert_eq!(
            stack.current_scope(),
            Some(ProgramScanScope::All),
            "文件属于它的父目录，父目录那一层就在栈顶"
        );
    }

    /// **祖先判定必须比对分隔符**（`a/bc` 不是 `a/b` 的后代）。
    #[test]
    fn the_ancestor_judgement_compares_the_separator() {
        assert!(is_ancestor_of("a/b", "a/b"));
        assert!(is_ancestor_of("a/b", "a/b/c"));
        assert!(!is_ancestor_of("a/b", "a/bc"));
        assert!(is_ancestor_of("", "anything"));
    }
}
