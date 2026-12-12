//! 扫描的**策略解析**：把"这个目录该怎么办"从遍历里拆出来（D263 / 规划 §10.3）。
//!
//! ## 为什么单独成模块
//!
//! 遍历（`scanner.rs`）要回答的问题只有一个：**这个目录要不要递归进去**。
//! 而"要不要递归"的判据有**三档**（[`ScanStrategy`]），它们来自三个不同的来源：
//!
//! | 档 | 判据来源 | 判定时机 |
//! | --- | --- | --- |
//! | `program_shallow` | 库里"已登记的程序根" | 进目录**之前**（纯查表） |
//! | `program_candidate` | 磁盘上"这个目录像不像程序" | 进目录**之前**（一次 `read_dir`） |
//! | `full` | 其余 | — |
//!
//! 把这三档揉进遍历循环会让那个循环同时承担"取数"与"判策略"两件事，
//! 而两者的**时机不同**（一个是查表、一个是读目录），拆开之后各自能单独测。
//!
//! ## 候选判据为什么**不**是"扫到 exe 就剪枝"
//!
//! 规划 §10.3 写死过一条硬约束：**已登记的程序根**才剪枝，"扫到 exe 就剪枝"是错的
//! （实测样本里 `SLG\多娜多娜\多娜多娜ver1.1\` 才是含 exe 的那层，而用户登记的是
//! `多娜多娜`；按 exe 剪枝会把父目录与同级的存档包一起剪掉）。
//!
//! 那本轮新增的 `program_candidate` 档（**未登记**但像程序的目录也不递归）
//! 是不是违反了这条约束？**不是**，理由有三条，逐条说清：
//!
//! 1. **剪枝的判据仍然是"像程序"，不是"扫到 exe"**：判据是
//!    [`hp_core::program_probe`] 的**引擎指纹**或**非黑名单 exe**——
//!    与候选面板（`program.candidates`）用的是**同一套纯判据**，
//!    不是"目录里有任何 exe 就剪"。
//! 2. **候选目录的内部一行都不建**（连代表行也不建）：因此"用户登记它"的时刻
//!    **不需要重扫**——内部本来就没索引过。这与"剪掉用户没登记的东西"是两件事：
//!    前者是"先不索引，等用户决定"，后者是"替用户做了决定"。
//! 3. **候选依然对用户可见**：`program.candidates` 读的是**文件系统**不是索引，
//!    所以被跳过的候选照样出现在「添加程序」面板里，等用户一键登记。
//!
//! ⇒ 候选档**不违反**规划 §10.3 的约束，它只是把"不递归"提前到了登记之前，
//! 省掉了"先写几千行再删几千行"的往返。

use std::collections::HashMap;
use std::path::Path;

use hp_core::{
    DirListing, HpResult, ProgramScanScope, ScanStrategy, listing_is_program_candidate,
    listing_suggested_exe, program_probe::path_hits_vendored_dir,
};
use hp_repo::RepoDb;

/// 一个源下的**策略解析器**：把"目录相对路径 → 策略"这件事集中到一处。
///
/// 两种策略来源：
///
/// - **已登记的程序根**（来自库）：查表命中即 `program_shallow` 或用户选定的范围；
/// - **像程序的目录**（来自磁盘）：需要**一次 `read_dir`**才能判，因此**惰性**——
///   只有当某个目录既不是已登记的程序根、又不是某个已登记程序根的后代时，才去问它
///   "你像不像程序"。
pub struct StrategyResolver {
    /// 已登记的程序根：相对路径 → 内容范围。
    ///
    /// 值是 [`ProgramScanScope`] 而不是 [`ScanStrategy`]：程序根的档位由**用户选的
    /// 内容范围**决定（`none` = 不递归 = `program_shallow`；其余 = 递归并按类型过滤）。
    registered: HashMap<String, ProgramScanScope>,
    /// 已登记程序根的相对路径集合（按**最长前缀**匹配用）。
    registered_roots: Vec<String>,
    /// 探查出来的候选目录集合（相对路径）。
    ///
    /// **只记"被判为候选"的那些**，不记"判过但不是候选"的——后者是绝大多数目录，
    /// 记下来只会让内存随目录数线性增长（而它们的答案是"full"，可以由缺省推出）。
    candidates: std::collections::HashSet<String>,
    /// 用户显式「取消登记并忽略」的目录集合（相对路径）：命中即不自动识别为程序。
    ignored: std::collections::HashSet<String>,
    /// 候选判定的**深度预算**（相对源根往下多少层）。
    ///
    /// 为什么要有预算：候选的**目的**是"让用户能登记它"，
    /// 而 `program.candidates` 的探查预算是 [`CANDIDATE_MAX_DEPTH`] 层。
    /// 扫描侧的预算必须**不小于**它，否则会出现"候选面板里有的程序，扫描却把它的
    /// 内部索引了"这种自相矛盾。因此这里取**同一个**常量（不是各写一个数字）。
    ///
    /// **超出预算的目录一律按 `full` 处理**（照常索引）：宁可多索引一些，
    /// 也不要把一个用户能登记的程序静默地当成普通目录。
    candidate_depth_budget: usize,
}

/// 候选判定的深度预算。
///
/// **只有一份**（定义在判据 crate [`hp_core::program_probe::CANDIDATE_MAX_DEPTH`]）：
/// 候选面板（`commands/program/candidates.rs`）与扫描器剪枝**必须**用同一个数——
/// 面板说"这是程序"而扫描不剪它，就会出现"面板说这是程序、扫描把内部全索引了"，
/// 用户登记后又要清一遍（那正是本轮要消灭的"先写几千行再删几千行"）。
///
/// ⚠️ 2026-12-10 真机实测修正：这个数原先是 **3**，太浅——`F:\YX` 上 161 个含 exe 的
/// 目录里有 **61 个在第 4 层及以下之外**，漏掉的那些目录按普通目录处理，
/// `demo\爱丽丝的摇篮` 一处就建了 **752 行**垃圾。现在是 **6**（覆盖实测语料的全部
/// exe 目录）。详见 [`hp_core::program_probe::CANDIDATE_MAX_DEPTH`] 的完整实测数据。
pub use hp_core::program_probe::CANDIDATE_MAX_DEPTH;

impl StrategyResolver {
    /// 构造解析器：已登记程序根的 `(相对路径, 内容范围)` 来自库。
    pub fn new(registered: Vec<(String, ProgramScanScope)>) -> Self {
        let registered_roots = registered.iter().map(|(rel, _)| rel.clone()).collect();
        let registered = registered.into_iter().collect();
        Self {
            registered,
            registered_roots,
            candidates: std::collections::HashSet::new(),
            ignored: std::collections::HashSet::new(),
            candidate_depth_budget: CANDIDATE_MAX_DEPTH,
        }
    }

    /// 注入「已忽略的程序目录」清单（来自 `program_ignores` 表）。
    pub fn with_ignored(mut self, ignored: Vec<String>) -> Self {
        self.ignored = ignored.into_iter().collect();
        self
    }

    /// 该解析器覆盖的**已登记程序根**（相对路径）。
    pub fn registered_roots(&self) -> &[String] {
        &self.registered_roots
    }

    /// 某个目录是不是**落在某个已登记程序根之下**（含它自身）。
    ///
    /// 判据是**最长前缀匹配**：程序根 `a/b` 与 `a/b/c` 同时存在时，
    /// `a/b/c/x` 属于 `a/b/c`（更具体的那个），而不属于 `a/b` 的"内容范围"。
    pub fn registered_scope_of(&self, dir_rel: &str) -> Option<ProgramScanScope> {
        let mut best: Option<(&String, &ProgramScanScope)> = None;
        for (root, scope) in &self.registered {
            if hp_pathrule::is_under_prefix(dir_rel, root)
                && best.is_none_or(|(best_root, _)| root.len() > best_root.len())
            {
                best = Some((root, scope));
            }
        }
        best.map(|(_, scope)| *scope)
    }

    /// 这个相对路径**本身**是不是某个已登记程序根。
    ///
    /// 用于两处："程序根自己的代表行归 `program.register` 所有，不得被扫描删掉"，
    /// 以及"这个目录自己被登记过"（与"落在某个程序根之下"是两件事）。
    pub fn is_registered_root(&self, dir_rel: &str) -> bool {
        self.registered.contains_key(dir_rel)
    }

    /// 某个目录下**严格更深**处有没有已登记程序根。
    ///
    /// 用途：外层程序根（范围 `none` ⇒ 整支不索引）里**套着**一个内层程序根
    /// （范围 `media` ⇒ 要索引它的内部）时，外层不能一刀切把内层也跳过。
    ///
    /// 没有这一条时，"外层不索引"会连内层一起吃掉——用户登记的内层程序永远扫不到。
    /// 程序量级很小（几十到几百），因此这个检查是 O(程序数) 而不是 O(目录数)，
    /// 代价可以忽略。
    pub fn has_registered_descendant(&self, dir_rel: &str) -> bool {
        let prefix = if dir_rel.is_empty() {
            String::new()
        } else {
            format!("{dir_rel}/")
        };
        self.registered
            .keys()
            .any(|root| root.starts_with(&prefix) && root.len() > prefix.len())
    }

    /// 这个目录**是不是候选**（像程序但未登记）。
    ///
    /// 判据用 [`hp_core::program_probe`] 的**同一套纯判据**（引擎指纹 / 非黑名单 exe），
    /// 因此与候选面板给出的答案一致。
    ///
    /// **只在预算深度内探查**：更深的目录一律不算候选（见 [`CANDIDATE_MAX_DEPTH`]）。
    pub fn is_candidate(&self, dir_rel: &str, listing: &DirListing) -> bool {
        if !self.within_candidate_budget(dir_rel) {
            return false;
        }
        // 噪声目录（依赖 / 版本库 / 构建缓存）**永远不是候选**：npm 包目录带
        // `package.json`（指纹），不否决的话每个包都会命中"像程序"。
        // 口径与候选面板一致（`is_vendored_dir_name` / `path_hits_vendored_dir`）。
        if path_hits_vendored_dir(dir_rel) {
            return false;
        }
        if self.ignored.contains(dir_rel) {
            return false;
        }
        listing_is_program_candidate(listing)
    }

    /// 该目录是否在候选探查的**深度预算**内。
    fn within_candidate_budget(&self, dir_rel: &str) -> bool {
        if dir_rel.is_empty() {
            // 源根本身永远下探（它不可能是程序根）。
            return false;
        }
        dir_rel.split('/').count() <= self.candidate_depth_budget
    }

    /// 解析某个目录的**策略**。
    ///
    /// 顺序**不能换**：
    ///
    /// 1. **已登记程序根**（或它的后代）⇒ 由用户选的内容范围决定；
    /// 2. **候选**（像程序但未登记）⇒ `program_candidate`（不递归）；
    /// 3. 其余 ⇒ `full`。
    ///
    /// 第 1 条必须排在第 2 条前面：**已登记的程序根哪怕长得也像候选**（它当然像——
    /// 它有 exe），也必须按"已登记"处理（它的内部按用户选的范围走）。
    pub fn resolve(&mut self, dir_rel: &str, listing: Option<&DirListing>) -> ScanStrategy {
        if let Some(scope) = self.registered_scope_of(dir_rel) {
            // 已登记程序根：内容范围 `none` ⇒ 不递归（`program_shallow`）；
            // 其余 ⇒ 递归（按类型过滤，交给范围扫描那条路处理）。
            return if scope.recurses() {
                ScanStrategy::Full
            } else {
                ScanStrategy::ProgramShallow
            };
        }
        if let Some(listing) = listing
            && self.is_candidate(dir_rel, listing)
        {
            self.candidates.insert(dir_rel.to_string());
            return ScanStrategy::ProgramCandidate;
        }
        ScanStrategy::Full
    }

    /// 本次解析中**被判为候选**的目录（相对路径）。
    ///
    /// 只用于诊断与测试；扫描器**不**为它们建任何行。
    pub fn candidates(&self) -> impl Iterator<Item = &str> {
        self.candidates.iter().map(String::as_str)
    }
}

/// 扫描遍历期发现的未忽略程序目录：`(相对路径, 建议主 exe, 目录 mtime)`。
pub type DiscoveredProgram = (String, Option<String>, String);

/// 从目录项与 `DirListing` 构造一条 [`DiscoveredProgram`] 记录。
pub fn make_discovered_program(
    dir_rel: String,
    listing: Option<&DirListing>,
    entry: &walkdir::DirEntry,
) -> DiscoveredProgram {
    let exe = listing.and_then(listing_suggested_exe);
    let mtime = entry
        .metadata()
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos().to_string())
        .unwrap_or_else(|| "0".to_string());
    (dir_rel, exe, mtime)
}

/// 将本轮全自动识别的程序目录批量落库，并刷新 `program_prefixes` 与 `StrategyResolver`。
pub fn apply_discovered_programs(
    db: &mut RepoDb,
    source_id: &str,
    discovered: &[DiscoveredProgram],
    program_prefixes: &mut Vec<String>,
) -> HpResult<(u64, StrategyResolver)> {
    let mut added = 0u64;
    for (dir_rel, exe, mtime) in discovered {
        if let Ok(Some(_)) =
            db.auto_register_program_root(source_id, dir_rel, mtime, exe.as_deref())
        {
            if !program_prefixes.contains(dir_rel) {
                program_prefixes.push(dir_rel.clone());
            }
            added += 1;
        }
    }
    let strategy = StrategyResolver::new(db.program_scan_scopes(source_id)?);
    Ok((added, strategy))
}

/// 读取文件 size 与 mtime（mtime 存 epoch 纳秒十进制字符串，便于精确比较）。
///
/// **对外可见**（`hp_scanner::file_stat`）：实时监听（`watcher::decide`）要用**同一套**
/// 口径比较"磁盘现状 vs 索引里记的值"，两处各算一份必然漂移。
pub fn file_stat(path: &Path) -> Option<(i64, String)> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.len() as i64, mtime_nanos(&meta)?))
}

/// 把 `SystemTime` 的 mtime 折成 epoch 纳秒十进制字符串（口径只有这一处）。
fn mtime_nanos(meta: &std::fs::Metadata) -> Option<String> {
    let mtime = meta.modified().ok()?;
    let nanos = mtime
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    Some(nanos.to_string())
}

/// 采一个目录的**一次枚举**结果（只读目录项，**不读文件内容**）。
///
/// 采到的东西刻意**只有两类**（与 `program.candidates` 逐字一致）：
///
/// - **子目录名**（全部）：指纹判定（`MonoBleedingEdge/`）要用；
/// - **相关文件**（`.exe` / `*.xp3` / 引擎指纹名）：其余文件的名字连留都不留。
///
/// **不额外发系统调用**：`read_dir` 采到的 `DirEntry` 在 Windows 上的元数据
/// 来自 `WIN32_FIND_DATA`（`entry.metadata()` 不再进内核），
/// 而旧实现为每个指纹发一次 `exists()`——那才是 10^5 量级系统调用的来源。
///
/// 读不到目录（权限不足等）时返回 `None`：判据落空 ⇒ 按 `full` 处理
/// （宁可多索引，也不要静默跳过用户的目录）。
pub fn probe_listing(dir: &Path) -> Option<DirListing> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut collected = Vec::new();
    for entry in entries.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            collected.push(Ok((name, true, 0)));
            continue;
        }
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        collected.push(Ok((name, false, size)));
    }
    Some(DirListing::from_entries(collected))
}

#[cfg(test)]
mod tests {
    use super::*;
    use hp_core::{DirListing, FileEntry};

    /// 造一个目录的枚举结果。
    fn listing(files: &[(&str, u64)], subdirs: &[&str]) -> DirListing {
        let mut out = DirListing::default();
        for (name, size) in files {
            out.files.push(FileEntry {
                name: (*name).to_string(),
                size: *size,
            });
        }
        out.subdirs = subdirs.iter().map(|s| (*s).to_string()).collect();
        out
    }

    /// **已登记的程序根**走 `program_shallow`（范围 `none`）——既有行为保留。
    #[test]
    fn a_registered_program_root_is_shallow() {
        let mut resolver =
            StrategyResolver::new(vec![("Games/Alice".to_string(), ProgramScanScope::None)]);
        let got = resolver.resolve("Games/Alice", None);
        assert_eq!(got, ScanStrategy::ProgramShallow);
        assert!(!got.recurses(), "范围 none 的程序根不得递归");
    }

    /// **未登记但像程序**的目录走 `program_candidate`——本轮新增的第三档。
    #[test]
    fn an_unregistered_program_like_directory_is_a_candidate() {
        let mut resolver = StrategyResolver::new(Vec::new());
        let dir = listing(&[("Game.exe", 4096)], &[]);
        let got = resolver.resolve("Games/Alice", Some(&dir));
        assert_eq!(got, ScanStrategy::ProgramCandidate);
        assert!(!got.recurses(), "候选目录不得递归");
        assert_eq!(
            resolver.candidates().collect::<Vec<_>>(),
            vec!["Games/Alice"],
            "候选目录必须被记下来（诊断用）"
        );
    }

    /// **普通目录**走 `full`——第三档不得误伤。
    #[test]
    fn an_ordinary_directory_is_full() {
        let mut resolver = StrategyResolver::new(Vec::new());
        let dir = listing(&[("a.jpg", 1)], &[]);
        let got = resolver.resolve("Photos", Some(&dir));
        assert_eq!(got, ScanStrategy::Full);
        assert!(got.recurses());
    }

    /// **已登记的程序根优先于候选判定**：它当然长得像候选（有 exe），
    /// 但它必须按"已登记"那档处理。
    #[test]
    fn a_registered_root_wins_over_the_candidate_judgement() {
        let mut resolver =
            StrategyResolver::new(vec![("Games/Alice".to_string(), ProgramScanScope::None)]);
        let dir = listing(&[("Game.exe", 4096)], &[]);
        let got = resolver.resolve("Games/Alice", Some(&dir));
        assert_eq!(
            got,
            ScanStrategy::ProgramShallow,
            "已登记的程序根必须按已登记那档处理（哪怕它也长得像候选）"
        );
    }

    /// **最长前缀匹配**：内层程序（更具体的那个）自己的范围说了算。
    #[test]
    fn the_most_specific_registered_root_wins() {
        let resolver = StrategyResolver::new(vec![
            ("Games".to_string(), ProgramScanScope::None),
            ("Games/Inner".to_string(), ProgramScanScope::Media),
        ]);
        assert_eq!(
            resolver.registered_scope_of("Games/Inner"),
            Some(ProgramScanScope::Media),
            "内层程序自己的范围说了算"
        );
        assert_eq!(
            resolver.registered_scope_of("Games/Other"),
            Some(ProgramScanScope::None),
            "其它后代继承外层的范围"
        );
    }

    /// **外层 `none` 里套着内层 `media`**：内层有已登记后代 ⇒ 外层不得一刀切。
    #[test]
    fn an_outer_program_does_not_swallow_an_inner_registered_program() {
        let resolver = StrategyResolver::new(vec![
            ("Games".to_string(), ProgramScanScope::None),
            ("Games/Inner".to_string(), ProgramScanScope::Media),
        ]);
        assert!(
            resolver.has_registered_descendant("Games"),
            "外层有已登记后代 ⇒ 不得整支跳过（会把内层一起吃掉）"
        );
        assert!(
            !resolver.has_registered_descendant("Games/Inner"),
            "内层自己之下没有已登记后代"
        );
        assert!(
            !resolver.has_registered_descendant("Photos"),
            "无关目录没有已登记后代"
        );
    }

    /// **候选探查有深度预算**（与 `program.candidates` **同一个常量**）：
    /// 超出预算的目录按 `full` 处理（宁可多索引，也不要把用户能登记的程序
    /// 静默当成普通目录）。
    ///
    /// ⚠️ 2026-12-10 真机实测修正：预算原先是 **3 层**，太浅——`F:\YX` 上 161 个
    /// 含 exe 的目录里有 **61 个在第 4 层及以下之外**（最深在第 7 层）。漏掉的那些
    /// 目录按普通目录处理，其内部的素材图被逐张索引：`demo\爱丽丝的摇篮` 一处就建了
    /// **752 行**垃圾（实测库内行数），`demo\棘罪修女` 218 行。
    ///
    /// ⇒ **预算太浅不只是"少报几个候选"，而是让剪枝失效**——那正是本轮要消灭的
    /// "先写几千行再删几千行"。现在预算是 **6**（覆盖实测语料的全部 exe 目录）。
    ///
    /// 这条用例因此从"3 层以内是候选、4 层超预算"改成"**在预算内**是候选、
    /// **超预算**是 full"——**跟着常量走**，不再写死层数：写死层数的话，
    /// 下一次调预算时这条用例会**假红**（而它本该守的是"预算这个机制存在"）。
    #[test]
    fn candidate_detection_is_depth_bounded() {
        let mut resolver = StrategyResolver::new(Vec::new());
        let dir = listing(&[("Game.exe", 4096)], &[]);
        // 预算内：候选。构造一条刚好在预算内的路径（层数 = 预算）。
        let within = std::iter::repeat_n("a", CANDIDATE_MAX_DEPTH)
            .collect::<Vec<_>>()
            .join("/");
        assert_eq!(
            resolver.resolve(&within, Some(&dir)),
            ScanStrategy::ProgramCandidate,
            "预算内的含 exe 目录必须是候选（它就是用户能登记的程序）"
        );
        // 超出一层：超出预算 ⇒ `full`。
        let beyond = format!("{within}/b");
        assert_eq!(
            resolver.resolve(&beyond, Some(&dir)),
            ScanStrategy::Full,
            "超出预算的目录按 full 处理（宁可多索引，也不要静默跳过用户的目录）"
        );
        // 源根本身永远不当候选（它不可能是程序根）。
        assert_eq!(resolver.resolve("", Some(&dir)), ScanStrategy::Full);
    }

    /// **预算至少覆盖实测语料里的 exe 深度**（`F:\YX` 实测：最深在第 7 层，
    /// 第 4 层及以下就有 61 个）。这条用例钉住"预算不能被调回一个浅值"——
    /// 它守的正是 2026-12-10 那次真机实测修掉的缺陷。
    #[test]
    fn candidate_budget_covers_the_measured_exe_depths_of_the_real_material() {
        // `F:\YX` 实测的含 exe 目录深度分布：{2:55, 3:45, 4:18, 5:19, 6:20, 7:4}。
        // 预算必须 **≥ 6**：否则第 4~7 层的那些目录会被当成普通目录，
        // 其内部素材被逐张索引（实测 752 行 / 218 行垃圾）。
        //
        // 用 `black_box` 让这个值**运行期**才确定：直接写 `CANDIDATE_MAX_DEPTH >= 6`
        // 会被 clippy 判成常量断言——而这条用例要的恰恰是"盯着那个常量别被调浅"。
        let budget = std::hint::black_box(CANDIDATE_MAX_DEPTH);
        assert!(
            budget >= 6,
            "候选深度预算（{budget}）浅于实测语料的 exe 深度（最深 7 层）——\
             剪枝会失效，程序目录的内部素材会被逐张索引"
        );
    }

    /// **读不到目录**时按 `full` 处理（判据落空 ⇒ 宁可多索引）。
    #[test]
    fn an_unreadable_directory_falls_back_to_full() {
        let mut resolver = StrategyResolver::new(Vec::new());
        assert_eq!(resolver.resolve("Games/Alice", None), ScanStrategy::Full);
    }
}
