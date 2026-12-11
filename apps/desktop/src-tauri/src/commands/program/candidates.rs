//! 程序候选的**发现侧**（`program.candidates` 的原料，D262 / 规划 §3.2 / §4.3）。
//!
//! ## 为什么从"每个目录都探测一遍"改成"先找 exe"
//!
//! 旧实现对**每一个目录**都跑一遍判定：
//!
//! - `engine_evidence()`：10 次 `Path::exists()`（每个指纹一次系统调用）；
//! - `exe_candidates()`：一次 `read_dir` + **每个条目**一次 `metadata()`；
//! - `nested_program_hint()`：再一次 `read_dir` + **每个子目录**再一次 `read_dir`。
//!
//! 于是一个大游戏库上的系统调用是 10^5 量级，而这一切**同步跑在 UI 线程**——
//! 表现就是点开「添加程序」面板时界面冻住。
//!
//! 新口径是 **exe 优先**：每个目录**只枚举一次**，采到的名字同时用于
//! 判引擎指纹、判 exe、判"这个目录像不像程序"——于是
//!
//! - 没有 exe、也没有指纹的目录**直接出局**，不再做任何额外探测；
//! - 指纹判定**不再单独发 `exists()`**，而是在已采到的名字里比对。
//!
//! ## 判据在 `hp-core::program_probe`，这里只做"取材"
//!
//! "什么算 exe"、"什么算引擎指纹"、"程序根是哪一层"这些判据是**纯函数**
//! （`hp-core` 的 `program_probe` 模块），能在没有真实磁盘的测试里逐条钉死；
//! 本模块只负责把磁盘上的事实搬进来（`read_dir` 一次枚举）并组装成 DTO。
//!
//! ## 程序根在哪一层（规划 §4.3 的核心开放点）
//!
//! **含 exe 的目录 ≠ 程序根**：实测样本 `SLG\多娜多娜\多娜多娜ver1.1\` 里才有 exe，
//! 而用户心里的程序是 `多娜多娜`。因此发现分两段：
//!
//! 1. **先找到 exe**（exe 优先）；
//! 2. **再判定程序根在哪一层**（`DirIndex::resolve_program_root`）：
//!    指纹自带边界 → 就是它；父目录是程序集合 → 就是它；否则父目录才是程序根，
//!    引擎层作为 `nested_program_hint` 提示给用户。
//!
//! **这里绝不自动登记**：候选只是建议，落库由用户点确认（规划 §4.3 的裁决）。
//!
//! ## 什么算"能作为程序的目录"（2026-12-12 修正）
//!
//! 判据原来是"有指纹或有非黑名单 exe"，实测在 `F:\YX\新建文件夹\SLG`（4 个游戏）
//! 上冒出 **99 条**候选：`Tool\node_modules` 下 95 个 npm 包目录个个带 `package.json`
//! （指纹），把 4 个游戏压在列表底下。现在加了两道否决：
//!
//! 1. **噪声目录**（[`is_vendored_dir_name`]）不枚举：依赖 / 版本库 / 构建缓存不是程序；
//! 2. **嵌套候选不单列**（[`drop_nested_groups`]）：外层候选已经代表这棵子树，
//!    内层（`Tool`、`Tool\loaders`）不再各占一行；确实要单独登记内层时把「探测范围」
//!    切到「当前目录」，让 `dirPrefix` 指到那一层。

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use hp_core::program_probe::{
    DirIndex, DirListing, FileEntry, ProgramRootKind, is_relevant_file, is_vendored_dir_name,
    join_relative, looks_like_launcher,
};
use hp_dto::{ProgramCandidate, ProgramLaunchItem};

/// 一次目录枚举的**观测回调**（进度上报与取消检查的挂点）。
///
/// 为什么用回调而不是返回值：枚举是**递归**的，而"每枚举一个目录就报一次进度、
/// 检查一次取消"这件事必须发生在递归的**每一层**。回调让递归体保持纯函数
/// （不依赖 Tauri / 任务控制块），于是本模块的用例仍能在没有真实磁盘、
/// 没有事件总线的环境里跑。
///
/// 回调返回 `false` = **请求停止**（取消）：递归体立刻停止下探。
pub(crate) type VisitFn<'a> = dyn FnMut(&str) -> bool + 'a;

/// 候选探测的**深度预算**：从给定的 `dirPrefix` 往下最多走这么多层。
///
/// **只有一份**（定义在判据 crate [`hp_core::program_probe::CANDIDATE_MAX_DEPTH`]）：
/// 候选面板与扫描器剪枝（`hp-scanner` 的 `scan_strategy.rs`）**必须**用同一个数——
/// 面板说"这是程序"而扫描不剪它，就会出现"面板说这是程序、扫描把内部全索引了"，
/// 用户登记后又要清一遍。
///
/// 语义与旧实现**一致**（`dirPrefix` 缺省时 = 源根），因此"探查范围根"这个概念
/// 同时充当了**程序根的上界**：程序根不会比用户给的范围更高
/// （见 [`hp_core::program_probe::DirIndex::resolve_program_root`]）。
pub(crate) use hp_core::program_probe::CANDIDATE_MAX_DEPTH;

/// 一个程序根候选的**聚合结果**（落到同一个根上的多条证据合并到一处）。
///
/// 为什么要聚合：同一个程序根可能由好几层贡献证据——例如 `多娜多娜` 本身带指纹
/// （指纹档），而 `多娜多娜ver1.1` 里的 exe 又被解析到同一个根（祖先档）。
/// 面板要的是**一行一个程序**，不是一行一个目录。
struct RootGroup {
    /// 程序根的相对路径（`/` 分隔，相对源根）。
    root_rel: String,
    /// 判定依据（合并时取**最强**的那条：指纹 > 直含 exe > 父目录兜底）。
    kind: ProgramRootKind,
    /// 引擎指纹证据（根的在前，逐条去重）。
    evidence: Vec<String>,
    /// 主 exe 候选（**相对程序根**的路径 + 字节数）。
    exes: Vec<(String, u64)>,
    /// 引擎层目录名（exe 不在程序根的直接子项里时）。
    nested: Option<String>,
}

impl RootGroup {
    /// 合并一条判定依据（**取更强的那条**）。
    ///
    /// 强度序：指纹（自带边界，最硬）> 直含 exe > 父目录兜底。
    fn merge_kind(&mut self, kind: ProgramRootKind) {
        if kind_rank(kind) > kind_rank(self.kind) {
            self.kind = kind;
        }
    }

    /// 合并一批证据（**去重且保持顺序**）。
    fn merge_evidence(&mut self, evidence: &[String]) {
        for item in evidence {
            if !self.evidence.iter().any(|e| e == item) {
                self.evidence.push(item.clone());
            }
        }
    }
}

/// 判定依据的**强度**（数值越大越硬）。
fn kind_rank(kind: ProgramRootKind) -> u8 {
    match kind {
        ProgramRootKind::Fingerprint => 2,
        ProgramRootKind::DirectExe => 1,
        ProgramRootKind::Wrapped => 0,
    }
}

/// `program.candidates` 的发现侧：列出**尚未登记**的程序候选（读完即用，**不落库**）。
///
/// `source_root` = 源本地路径；`dir_prefix` = 用户限定的目录前缀（相对源根）。
/// `registered` = **已登记**的程序根相对路径集合（那一支整支跳过）。
///
/// **只在测试里用**：生产路径走 [`discover_candidates_with`]（带观测：进度 + 取消）。
/// 保留这个薄封装是为了让用例读起来就是"一次发现"，不必每次都传一个空回调。
#[cfg(test)]
pub(crate) fn discover_candidates(
    source_root: &Path,
    dir_prefix: Option<&str>,
    source_id: &str,
    registered: &BTreeSet<String>,
) -> Vec<ProgramCandidate> {
    discover_candidates_with(source_root, dir_prefix, source_id, registered, &mut |_| {
        true
    })
}

/// [`discover_candidates`] 的**带观测**版本：枚举途中每到一个目录就调一次 `visit`。
///
/// `visit` 拿到的是**相对源根**的目录路径（源根 = 空串），返回 `false` 即停止
/// （取消）。停止时**已枚举的部分照常参与聚合**——但调用方通常会把这批结果丢掉
/// （取消 = 这一轮不作数，候选是"读完即用"的建议，不是可以半截入库的事实）。
pub(crate) fn discover_candidates_with(
    source_root: &Path,
    dir_prefix: Option<&str>,
    source_id: &str,
    registered: &BTreeSet<String>,
    visit: &mut VisitFn<'_>,
) -> Vec<ProgramCandidate> {
    // 探查范围根：前缀归一后拼回绝对路径（归一失败 = 当作"探整个源"）。
    let start_rel = dir_prefix
        .and_then(normalize_dir_prefix)
        .unwrap_or_default();
    let start = if start_rel.is_empty() {
        source_root.to_path_buf()
    } else {
        source_root.join(&start_rel)
    };

    // ── 阶段一：一次枚举一个目录，采齐"判据需要的一切" ──
    let mut index = DirIndex::new();
    let cancelled = !enumerate_tree(&start, &start_rel, registered, 0, &mut index, visit);

    // ── 阶段二：exe 优先 → 判定程序根 → 按根聚合 ──
    let groups = group_by_program_root(&index, &start_rel);

    let mut out: Vec<ProgramCandidate> = groups
        .into_iter()
        .map(|group| ProgramCandidate {
            dir_relative_path: group.root_rel,
            source_id: source_id.to_string(),
            evidence: group.evidence,
            exe_candidates: group
                .exes
                .iter()
                .map(|(path, _)| ProgramLaunchItem {
                    label: launch_label(path),
                    path: path.clone(),
                })
                .collect(),
            nested_program_hint: group.nested,
            root_kind: root_kind_str(group.kind),
        })
        .collect();
    // 排序稳定：按相对路径，保证同一批候选每次列出的顺序一致。
    out.sort_by(|a, b| a.dir_relative_path.cmp(&b.dir_relative_path));
    // **被取消的一轮不作数**：候选是"读完即用"的建议，半截的列表会让用户以为
    // "扫过了就没有了"（而下一轮完整扫描里它还会再出现）。
    if cancelled {
        out.clear();
    }
    out
}

/// 递归枚举（带深度预算），把每个目录的**一次**枚举结果记进清单。
///
/// **已登记的程序根整支跳过**（它的内部也不会再有"该登记"的东西）。
///
/// 返回 `false` = **被叫停**（`visit` 返回了 `false`）。
fn enumerate_tree(
    dir: &Path,
    rel: &str,
    registered: &BTreeSet<String>,
    depth: usize,
    index: &mut DirIndex,
    visit: &mut VisitFn<'_>,
) -> bool {
    if !rel.is_empty() && registered.contains(rel) {
        return true;
    }
    // **先问一次**：这一层还没枚举，但用户可能已经点了取消。
    if !visit(rel) {
        return false;
    }
    let Some(listing) = scan_dir(dir) else {
        // 目录读不到（权限 / 已拔盘）：**跳过这一层**，不算取消。
        return true;
    };
    let subdirs = listing.subdirs.clone();
    index.insert(rel, listing);
    if depth >= CANDIDATE_MAX_DEPTH {
        return true;
    }
    // 子目录名先收集再排序：`read_dir` 的顺序不保证，不稳定会让候选列表每次抖动。
    let mut subdirs = subdirs;
    subdirs.sort();
    for sub in subdirs {
        // **噪声目录整支不枚举**（依赖 / 版本库 / 构建缓存）：它们不是程序，
        // 而且一个 `node_modules` 就是上万次 `read_dir`——既慢又是一堆假候选。
        // 口径必须与扫描器一致（`hp-scanner` 对同样的目录名整支跳过）。
        if is_vendored_dir_name(&sub) {
            continue;
        }
        let sub_rel = join_relative(rel, &sub);
        if !enumerate_tree(
            &dir.join(&sub),
            &sub_rel,
            registered,
            depth + 1,
            index,
            visit,
        ) {
            return false;
        }
    }
    true
}

/// 一个目录的**一次**枚举（只读目录项，**不读文件内容**）。
///
/// 采到的东西刻意**只有两类**：
///
/// - **子目录名**（全部）：遍历、指纹（`MonoBleedingEdge/`）与"程序性"判定都要用；
/// - **相关文件**（`.exe` / `*.xp3` / 引擎指纹名）：其余文件的名字连留都不留——
///   大目录动辄几千个文件，全留会让"索引"本身变成内存问题。
///
/// **不额外发系统调用**：`DirEntry` 在 Windows 上的元数据来自 `read_dir` 已经取到的
/// `WIN32_FIND_DATA`（`entry.metadata()` / `entry.file_type()` 都不再进内核），
/// 而旧实现的 `dir.join(name).exists()` 每查一个名字就要进一次内核。
fn scan_dir(dir: &Path) -> Option<DirListing> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut listing = DirListing::default();
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(name) = file_name.to_str() else {
            continue;
        };
        // 子目录：名字全留（目录链接 / junction 的 `FILE_ATTRIBUTE_DIRECTORY` 也在内）。
        match entry.file_type() {
            Ok(file_type) if file_type.is_dir() => {
                listing.subdirs.push(name.to_string());
                continue;
            }
            Ok(_) => {}
            Err(_) => continue,
        }
        // 文件：只留"相关"的。
        if !is_relevant_file(name) {
            continue;
        }
        // 字节数只用于"体积大的优先"排序（Unity 的 stub 只有几百 KB，主程序通常更大）。
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        listing.files.push(FileEntry {
            name: name.to_string(),
            size,
        });
    }
    Some(listing)
}

/// 把落地的 exe / 指纹目录**按程序根聚合**。
///
/// 这一步是"exe 优先"的落点：遍历的是**每一个**目录，但只有**含 exe 或含指纹**
/// 的目录才会产生一条记录；程序根由 [`hp_core::program_probe::DirIndex::resolve_program_root`]
/// 判定（指纹自带边界 / 父目录是程序集合 / 否则上移一层）。
fn group_by_program_root(index: &DirIndex, probe_root_rel: &str) -> Vec<RootGroup> {
    let mut groups: BTreeMap<String, RootGroup> = BTreeMap::new();
    for dir_rel in index.keys() {
        // **源根（空相对路径）不当候选**：它的相对路径是空串，而
        // `program.register` 的 `normalize_rel` 拒绝空串——登记不了的东西
        // 列出来只会让用户点一个必然失败的按钮。
        if dir_rel.is_empty() {
            continue;
        }
        let exes = index.exe_candidates(dir_rel);
        let fingerprints = index.engine_evidence(dir_rel);
        // **既没有 exe 也没有指纹 → 永远不是候选**（规划 §3.2 ⑥：空目录、
        // 只有压缩包的目录都不该冒出来）。
        if exes.is_empty() && fingerprints.is_empty() {
            continue;
        }
        let (root_rel, kind, nested) = if exes.is_empty() {
            // 只有指纹：指纹自带边界 → 它自己就是程序根。
            (dir_rel.to_string(), ProgramRootKind::Fingerprint, None)
        } else {
            let resolved = index.resolve_program_root(dir_rel, probe_root_rel);
            (resolved.root, resolved.kind, resolved.nested_dir)
        };
        let group = groups.entry(root_rel.clone()).or_insert_with(|| RootGroup {
            root_rel: root_rel.clone(),
            kind,
            evidence: Vec::new(),
            exes: Vec::new(),
            nested: None,
        });
        group.merge_kind(kind);
        group.merge_evidence(&fingerprints);
        // 根自己的指纹也要算（它是"这个根像程序"的最强证据）。
        group.merge_evidence(&index.engine_evidence(&root_rel));
        if group.nested.is_none() {
            group.nested = nested;
        }
        for exe in exes {
            group
                .exes
                .push((relative_to_root(&root_rel, dir_rel, &exe.name), exe.size));
        }
    }
    let mut out = drop_nested_groups(groups.into_values().collect());
    for group in &mut out {
        group.exes.sort_by(|a, b| {
            let rank_a = u8::from(!looks_like_launcher(&a.0));
            let rank_b = u8::from(!looks_like_launcher(&b.0));
            rank_a.cmp(&rank_b).then(b.1.cmp(&a.1)).then(a.0.cmp(&b.0))
        });
    }
    out
}

/// 去掉**套在别的候选里**的候选：外层候选已经代表这棵子树。
///
/// 实测反例（`F:\YX\新建文件夹\SLG`）：`Ikenai_Life\Ikenai_Life` 是游戏根，
/// 但它下面的 `Tool`（24 个 launcher，没有引擎指纹）和 `Tool\loaders` 各自
/// 也符合"有非黑名单 exe"，于是各占一行——4 个游戏的边上多出两条工具链。
///
/// 取舍：**保留最外层**。内层通常不是用户要打开的程序（是启动器/工具），
/// 而且"想单独登记内层"仍能从「探测范围 = 当前目录」做到——那时 `dirPrefix`
/// 指向内层，外层根本不在探查范围内，不会被丢掉。
///
/// 只做**严格前缀**判定（`outer/` 开头才算套住），所以
/// `Games/A` 与 `Games/AB` 互不影响。
fn drop_nested_groups(groups: Vec<RootGroup>) -> Vec<RootGroup> {
    let roots: Vec<String> = groups.iter().map(|g| g.root_rel.clone()).collect();
    groups
        .into_iter()
        .filter(|group| {
            !roots.iter().any(|outer| {
                outer != &group.root_rel && group.root_rel.starts_with(&format!("{outer}/"))
            })
        })
        .collect()
}

/// exe 的路径改写成**相对程序根**（`ProgramLaunchItem.path` 的契约）。
///
/// 程序根与 exe 所在目录相同时就是文件名；否则带上中间那段
/// （`多娜多娜ver1.1/Game.exe`）。
fn relative_to_root(root_rel: &str, dir_rel: &str, file_name: &str) -> String {
    if dir_rel == root_rel {
        return file_name.to_string();
    }
    let prefix = format!("{root_rel}/");
    match dir_rel.strip_prefix(&prefix) {
        Some(sub) => format!("{sub}/{file_name}"),
        // 理论上到不了这里（根一定是 exe 目录的祖先）；兜底成绝对相对路径，
        // 宁可给出一条看不懂的路径，也不给一条**指向别的目录**的路径。
        None => format!("{dir_rel}/{file_name}"),
    }
}

/// 主 exe 的显示标签（去扩展名的文件名）。
fn launch_label(rel_path: &str) -> String {
    let file_name = rel_path.rsplit('/').next().unwrap_or(rel_path);
    file_name
        .rsplit_once('.')
        .map(|(stem, _)| stem.to_string())
        .unwrap_or_else(|| file_name.to_string())
}

/// 判定依据 → DTO 的**闭集字面量**（`fingerprint` / `direct` / `wrapped`）。
///
/// 字面量是**契约的一部分**（前端按它分档显示），因此在这里钉死一份映射——
/// `hp-core` 那侧用的是枚举，两边必须逐字一致。
fn root_kind_str(kind: ProgramRootKind) -> String {
    kind.as_str().to_string()
}

/// 用户给的目录前缀**归一**（相对源根、`/` 分隔、不含 `..`）。
///
/// 归一失败（绝对路径 / 含 `..` / 含空段）→ 返回 `None`，调用方按"探整个源"处理。
/// 这不是"宽容"：前缀只用来**缩小**探查范围，一个逃逸的前缀会让探查跑到源外去。
pub(crate) fn normalize_dir_prefix(raw: &str) -> Option<String> {
    let rel = raw.trim().replace('\\', "/");
    let rel = rel.trim_matches('/');
    if rel.is_empty() {
        return None;
    }
    if Path::new(rel).is_absolute() || rel.contains(':') {
        return None;
    }
    if rel
        .split('/')
        .any(|seg| seg.is_empty() || seg == "." || seg == "..")
    {
        return None;
    }
    Some(rel.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 建一棵典型的实测目录树（规划 §3.1 / §3.2 ① 的形态）：
    ///
    /// ```text
    /// SLG/
    ///   多娜多娜/                     ← 用户视角的程序根（**不含 exe**）
    ///     多娜多娜ver1.1/             ← 引擎层（exe 在这一层）
    ///       Game.exe
    ///   官方中文版适用全CG存档/        ← 同级：用户的存档包（不是程序）
    ///     cover.png
    /// ```
    fn build_donadonna_tree(root: &Path) {
        let inner = root.join("SLG").join("多娜多娜").join("多娜多娜ver1.1");
        std::fs::create_dir_all(&inner).expect("创建目录失败");
        std::fs::write(inner.join("Game.exe"), b"MZ fake exe").expect("写 exe 失败");
        let sibling = root.join("SLG").join("官方中文版适用全CG存档");
        std::fs::create_dir_all(&sibling).expect("创建同级目录失败");
        std::fs::write(sibling.join("cover.png"), b"png").expect("写 png 失败");
    }

    /// 空的已登记集合（大多数用例用它）。
    fn none_registered() -> BTreeSet<String> {
        BTreeSet::new()
    }

    /// **反例必须被钉死**：exe 在 `多娜多娜ver1.1\`，程序根必须是 `多娜多娜`。
    ///
    /// 这是"扫到含 exe 的目录就登记"那条错误路线的**变异防护**：
    /// 一旦有人把程序根判成 exe 所在的那层，本用例立刻红。
    #[test]
    fn nested_engine_folder_resolves_to_the_outer_program_root() {
        let tmp = tempfile::tempdir().expect("临时目录");
        build_donadonna_tree(tmp.path());
        let candidates = discover_candidates(tmp.path(), None, "s1", &none_registered());
        let paths: Vec<&str> = candidates
            .iter()
            .map(|c| c.dir_relative_path.as_str())
            .collect();
        assert_eq!(
            paths,
            vec!["SLG/多娜多娜"],
            "程序根必须是用户心智里的那一层，实际 {paths:?}"
        );
        let candidate = &candidates[0];
        // exe 的路径**相对程序根**（不是相对源根）——登记时按它填即可。
        assert_eq!(
            candidate.exe_candidates[0].path, "多娜多娜ver1.1/Game.exe",
            "主 exe 的路径必须相对程序根"
        );
        assert_eq!(candidate.exe_candidates[0].label, "Game");
        // 引擎层作为提示下沉（**不自动下移**）。
        assert_eq!(
            candidate.nested_program_hint.as_deref(),
            Some("多娜多娜ver1.1")
        );
        assert_eq!(candidate.root_kind, "wrapped");
    }

    /// **指纹自带边界**：exe 所在目录带 `UnityPlayer.dll` → 它就是程序根。
    #[test]
    fn engine_fingerprint_makes_the_exe_directory_the_program_root() {
        let tmp = tempfile::tempdir().expect("临时目录");
        let inner = tmp
            .path()
            .join("SLG")
            .join("多娜多娜")
            .join("多娜多娜ver1.1");
        std::fs::create_dir_all(&inner).expect("创建目录失败");
        std::fs::write(inner.join("Game.exe"), b"MZ fake exe").expect("写 exe 失败");
        std::fs::write(inner.join("UnityPlayer.dll"), b"x").expect("写 dll 失败");
        let candidates = discover_candidates(tmp.path(), None, "s1", &none_registered());
        let paths: Vec<&str> = candidates
            .iter()
            .map(|c| c.dir_relative_path.as_str())
            .collect();
        assert_eq!(
            paths,
            vec!["SLG/多娜多娜/多娜多娜ver1.1"],
            "带指纹的目录自带边界，实际 {paths:?}"
        );
        assert_eq!(candidates[0].root_kind, "fingerprint");
        assert!(
            candidates[0]
                .evidence
                .iter()
                .any(|e| e == "UnityPlayer.dll"),
            "指纹要作为证据显示"
        );
        assert_eq!(candidates[0].nested_program_hint, None);
    }

    /// **同级分组**：`ACT` 下有多个游戏目录时，每个游戏目录**自己**就是程序根
    /// （规划 §3.1 的 `ACT\` 有 12 个游戏目录）。
    #[test]
    fn sibling_game_directories_are_separate_program_roots() {
        let tmp = tempfile::tempdir().expect("临时目录");
        let lost = tmp.path().join("ACT").join("LostLife");
        std::fs::create_dir_all(&lost).expect("创建目录失败");
        std::fs::write(lost.join("LostLife.exe"), b"MZ").expect("写 exe 失败");
        let sisi = tmp.path().join("ACT").join("SiNiSistar").join("win");
        std::fs::create_dir_all(&sisi).expect("创建目录失败");
        std::fs::write(sisi.join("Game.exe"), b"MZ").expect("写 exe 失败");
        let candidates = discover_candidates(tmp.path(), None, "s1", &none_registered());
        let paths: Vec<&str> = candidates
            .iter()
            .map(|c| c.dir_relative_path.as_str())
            .collect();
        assert_eq!(
            paths,
            vec!["ACT/LostLife", "ACT/SiNiSistar"],
            "父目录是程序集合时不要上移，实际 {paths:?}"
        );
        // `SiNiSistar` 的 exe 在引擎层 `win\` → 那一层是提示。
        let sisi_candidate = candidates
            .iter()
            .find(|c| c.dir_relative_path == "ACT/SiNiSistar")
            .expect("应有 SiNiSistar 候选");
        assert_eq!(sisi_candidate.nested_program_hint.as_deref(), Some("win"));
        assert_eq!(
            sisi_candidate.exe_candidates[0].path, "win/Game.exe",
            "exe 路径相对程序根"
        );
    }

    /// **空目录 / 非程序目录不冒候选**（规划 §3.2 ⑥）。
    #[test]
    fn empty_and_non_program_directories_are_not_candidates() {
        let tmp = tempfile::tempdir().expect("临时目录");
        std::fs::create_dir_all(tmp.path().join("新建文件夹").join("ATC")).expect("建目录失败");
        std::fs::write(
            tmp.path().join("新建文件夹").join("ATC").join("x.txt"),
            b"x",
        )
        .expect("写文件失败");
        let candidates = discover_candidates(tmp.path(), None, "s1", &none_registered());
        assert!(
            candidates.is_empty(),
            "空目录与普通文件目录都不是程序，实际 {:?}",
            candidates
                .iter()
                .map(|c| &c.dir_relative_path)
                .collect::<Vec<_>>()
        );
    }

    /// **只有黑名单 exe 的目录不是候选**（规划 §3.2 ② 的干扰 exe）。
    #[test]
    fn directories_with_only_blacklisted_exes_are_not_candidates() {
        let tmp = tempfile::tempdir().expect("临时目录");
        let dir = tmp.path().join("Noise");
        std::fs::create_dir_all(&dir).expect("建目录失败");
        std::fs::write(dir.join("UnityCrashHandler64.exe"), b"MZ").expect("写 exe 失败");
        std::fs::write(dir.join("setup.exe"), b"MZ").expect("写 exe 失败");
        let candidates = discover_candidates(tmp.path(), None, "s1", &none_registered());
        assert!(
            candidates.is_empty(),
            "黑名单 exe 不构成程序，实际 {:?}",
            candidates
                .iter()
                .map(|c| &c.dir_relative_path)
                .collect::<Vec<_>>()
        );
    }

    /// **已登记的程序根整支跳过**（它内部不该再冒出候选）。
    #[test]
    fn registered_program_roots_are_skipped_entirely() {
        let tmp = tempfile::tempdir().expect("临时目录");
        build_donadonna_tree(tmp.path());
        let mut registered = none_registered();
        registered.insert("SLG/多娜多娜".to_string());
        let candidates = discover_candidates(tmp.path(), None, "s1", &registered);
        assert!(
            candidates.is_empty(),
            "已登记的程序根不再作为候选（内部整支跳过），实际 {:?}",
            candidates
                .iter()
                .map(|c| &c.dir_relative_path)
                .collect::<Vec<_>>()
        );
    }

    /// **结果顺序稳定**：按相对路径排，同一批候选每次列出的顺序一致。
    #[test]
    fn candidates_are_sorted_by_relative_path() {
        let tmp = tempfile::tempdir().expect("临时目录");
        for name in ["zeta", "alpha", "middle"] {
            let dir = tmp.path().join(name);
            std::fs::create_dir_all(&dir).expect("建目录失败");
            std::fs::write(dir.join("Game.exe"), b"MZ").expect("写 exe 失败");
        }
        let candidates = discover_candidates(tmp.path(), None, "s1", &none_registered());
        let paths: Vec<&str> = candidates
            .iter()
            .map(|c| c.dir_relative_path.as_str())
            .collect();
        assert_eq!(paths, vec!["alpha", "middle", "zeta"]);
    }

    /// **主 exe 的建议值**：像启动器的、体积大的排前面（与旧实现同一口径）。
    #[test]
    fn the_suggested_exe_prefers_launcher_like_and_bigger_files() {
        let tmp = tempfile::tempdir().expect("临时目录");
        let dir = tmp.path().join("Game");
        std::fs::create_dir_all(&dir).expect("建目录失败");
        std::fs::write(dir.join("plain.exe"), vec![0u8; 10]).expect("写 exe 失败");
        std::fs::write(dir.join("Game.exe"), vec![0u8; 4096]).expect("写 exe 失败");
        std::fs::write(dir.join("UnityCrashHandler64.exe"), b"MZ").expect("写 exe 失败");
        let candidates = discover_candidates(tmp.path(), None, "s1", &none_registered());
        let names: Vec<&str> = candidates[0]
            .exe_candidates
            .iter()
            .map(|e| e.path.as_str())
            .collect();
        assert_eq!(
            names,
            vec!["Game.exe", "plain.exe"],
            "黑名单排除 + 启动器优先"
        );
    }

    /// **目录前缀**：前缀限定范围，程序根不会比它更高。
    #[test]
    fn dir_prefix_limits_the_probe_scope() {
        let tmp = tempfile::tempdir().expect("临时目录");
        build_donadonna_tree(tmp.path());
        // 另一个前缀下什么都没有 → 没有候选。
        let candidates = discover_candidates(tmp.path(), Some("ACT"), "s1", &none_registered());
        assert!(candidates.is_empty());
        // 前缀指到 `SLG` 时仍能找到同一个程序根。
        let candidates = discover_candidates(tmp.path(), Some("SLG"), "s1", &none_registered());
        let paths: Vec<&str> = candidates
            .iter()
            .map(|c| c.dir_relative_path.as_str())
            .collect();
        assert_eq!(paths, vec!["SLG/多娜多娜"]);
    }

    /// **源根不当候选**：它的相对路径是空串，而 `program.register` 的
    /// `normalize_rel` 拒绝空串——登记不了的东西列出来只会让用户点一个必然失败的按钮。
    #[test]
    fn the_source_root_itself_is_not_a_candidate() {
        let tmp = tempfile::tempdir().expect("临时目录");
        // exe 直接躺在源根这一层。
        std::fs::write(tmp.path().join("Game.exe"), b"MZ").expect("写 exe 失败");
        let candidates = discover_candidates(tmp.path(), None, "s1", &none_registered());
        assert!(
            candidates.is_empty(),
            "源根不当候选（登记不了空相对路径），实际 {:?}",
            candidates
                .iter()
                .map(|c| &c.dir_relative_path)
                .collect::<Vec<_>>()
        );
    }

    /// **噪声目录不是程序**（2026-12-12 实测反例）：`Tool\node_modules\*\` 里每个
    /// npm 包目录都带 `package.json`（指纹），曾经让一个只有 4 个游戏的源冒出 95 条
    /// 假候选，把游戏全压在列表底下。
    ///
    /// 钉住的是**两条**：①噪声目录不被枚举（不在 `VisitFn` 里、也不进候选）；
    /// ②同源里的真游戏照常出现（否决不能把游戏一起吃掉）。
    #[test]
    fn dependency_directories_are_not_candidates_and_are_not_even_visited() {
        let tmp = tempfile::tempdir().expect("临时目录");
        // 真游戏：`SLG/Game/Game.exe`
        let game = tmp.path().join("SLG").join("Game");
        std::fs::create_dir_all(&game).expect("建目录失败");
        std::fs::write(game.join("Game.exe"), b"MZ").expect("写 exe 失败");
        // 工具链里的依赖：`SLG/Tool/node_modules/acorn/{package.json,acorn.exe}`
        let package = tmp
            .path()
            .join("SLG")
            .join("Tool")
            .join("node_modules")
            .join("acorn");
        std::fs::create_dir_all(&package).expect("建目录失败");
        std::fs::write(package.join("package.json"), b"{}").expect("写 package.json 失败");
        std::fs::write(package.join("acorn.exe"), b"MZ").expect("写 exe 失败");

        let mut visited: Vec<String> = Vec::new();
        let mut visit = |rel: &str| {
            visited.push(rel.to_string());
            true
        };
        let candidates =
            discover_candidates_with(tmp.path(), None, "s1", &none_registered(), &mut visit);
        let paths: Vec<&str> = candidates
            .iter()
            .map(|c| c.dir_relative_path.as_str())
            .collect();
        // `SLG` 下只有 `Game` 一个"像程序"的子目录 ⇒ 程序根上移到 `SLG`
        // （包一层是既有口径，见 `resolve_program_root` 的 ③），`Game` 作为提示。
        assert_eq!(paths, vec!["SLG"], "噪声目录不是程序，实际 {paths:?}");
        assert_eq!(
            candidates[0].nested_program_hint.as_deref(),
            Some("Game"),
            "引擎层作为提示下沉"
        );
        assert!(
            !candidates[0].evidence.iter().any(|e| e == "package.json"),
            "npm 包的 package.json 不能被当成程序指纹，实际 {:?}",
            candidates[0].evidence
        );
        assert!(
            !visited.iter().any(|rel| rel.contains("node_modules")),
            "依赖目录连枚举都不该进，实际访问 {visited:?}"
        );
    }

    /// **嵌套候选不单列**：外层候选已经代表这棵子树。
    ///
    /// 实测形态：游戏根里塞了一整套带指纹的 Unity 目录（`Game\Data\UnityPlayer.dll`）。
    /// 那一层自己符合"像程序"（指纹自带边界），但它只是游戏根的一部分——
    /// 单独列出来会让用户误以为有两个程序。
    #[test]
    fn candidates_nested_inside_another_candidate_are_folded_away() {
        let tmp = tempfile::tempdir().expect("临时目录");
        let outer = tmp.path().join("Game");
        std::fs::create_dir_all(&outer).expect("建目录失败");
        std::fs::write(outer.join("Game.exe"), b"MZ").expect("写 exe 失败");
        // 内层：自带引擎指纹 ⇒ 自己就会解析成程序根。
        let inner = outer.join("Data");
        std::fs::create_dir_all(&inner).expect("建目录失败");
        std::fs::write(inner.join("Game.exe"), b"MZ").expect("写 exe 失败");
        std::fs::write(inner.join("UnityPlayer.dll"), b"x").expect("写 dll 失败");

        let candidates = discover_candidates(tmp.path(), None, "s1", &none_registered());
        let paths: Vec<&str> = candidates
            .iter()
            .map(|c| c.dir_relative_path.as_str())
            .collect();
        assert_eq!(
            paths,
            vec!["Game"],
            "内层候选被外层代表，不该单列，实际 {paths:?}"
        );

        // 但把范围切到内层时它自己仍是候选（外层不在探查范围内）。
        let scoped = discover_candidates(tmp.path(), Some("Game/Data"), "s1", &none_registered());
        let scoped_paths: Vec<&str> = scoped
            .iter()
            .map(|c| c.dir_relative_path.as_str())
            .collect();
        assert_eq!(
            scoped_paths,
            vec!["Game/Data"],
            "探测范围指到内层时，内层自己可被单独登记，实际 {scoped_paths:?}"
        );
    }

    #[test]
    fn dir_prefix_normalisation_rejects_escapes() {
        assert_eq!(normalize_dir_prefix("SLG").as_deref(), Some("SLG"));
        assert_eq!(normalize_dir_prefix(" SLG/ ").as_deref(), Some("SLG"));
        assert_eq!(normalize_dir_prefix("SLG\\ACT").as_deref(), Some("SLG/ACT"));
        // 逃逸 / 绝对路径 / 空段一律拒绝（宁可探整个源，也不探到源外）。
        assert_eq!(normalize_dir_prefix("../etc"), None);
        assert_eq!(normalize_dir_prefix("E:/Games"), None);
        assert_eq!(normalize_dir_prefix("SLG//ACT"), None);
        assert_eq!(normalize_dir_prefix("   "), None);
    }

    /// **观测回调每到一个目录就被调一次**（进度上报与取消检查的挂点）。
    ///
    /// 这条用例钉住"回调拿到的路径是**相对源根**的"——前端要靠它显示"扫到哪儿了"。
    #[test]
    fn the_visit_callback_sees_every_visited_directory() {
        let tmp = tempfile::tempdir().expect("临时目录");
        build_donadonna_tree(tmp.path());
        let mut seen: Vec<String> = Vec::new();
        let mut visit = |rel: &str| {
            seen.push(rel.to_string());
            true
        };
        discover_candidates_with(tmp.path(), None, "s1", &none_registered(), &mut visit);
        // 源根（空串）+ 它下面的每一层都在其中。
        assert!(seen.iter().any(|s| s.is_empty()), "源根本身要被观测到");
        assert!(
            seen.iter().any(|s| s == "SLG/多娜多娜/多娜多娜ver1.1"),
            "最深那一层要被观测到，实际 {seen:?}"
        );
    }

    /// **取消即停止**：回调返回 `false` 之后不再往下走，且**结果为空**。
    ///
    /// "被取消的一轮不作数"是刻意的：候选是"读完即用"的建议，半截的列表会让
    /// 用户以为"扫过了就没有了"（而下一轮完整扫描里它还会再出现）。
    #[test]
    fn cancelling_stops_the_walk_and_discards_the_result() {
        let tmp = tempfile::tempdir().expect("临时目录");
        build_donadonna_tree(tmp.path());
        let mut calls = 0usize;
        let mut visit = |_rel: &str| {
            calls += 1;
            // 第二个目录就喊停。
            calls < 2
        };
        let candidates =
            discover_candidates_with(tmp.path(), None, "s1", &none_registered(), &mut visit);
        assert!(
            candidates.is_empty(),
            "被取消的一轮不该留下候选，实际 {:?}",
            candidates
                .iter()
                .map(|c| &c.dir_relative_path)
                .collect::<Vec<_>>()
        );
        assert!(calls <= 2, "叫停后不该继续下探，实际访问了 {calls} 个目录");
    }
}
