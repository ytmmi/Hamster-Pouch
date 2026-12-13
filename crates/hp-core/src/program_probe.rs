//! 程序候选探测的**纯逻辑**：exe 优先发现 + 程序根边界判定（D262 / 规划 §3.2 / §4.3）。
//!
//! ## 为什么把这套判定从命令层挪到这里
//!
//! 候选探测有两件性质完全不同的东西：
//!
//! - **判据**："什么算 exe"、"什么算引擎指纹"、"程序根是哪一层"；
//! - **取材**：怎么把磁盘上的事实搬进来（`read_dir` 一次枚举）。
//!
//! 判据必须**逐条用例钉死**（尤其规划 §3.2 ① 那个反例：`多娜多娜ver1.1\` 里才有 exe，
//! 而用户心里的程序是 `多娜多娜`），因此它必须是**纯函数**——不碰文件系统、能在
//! 没有真实磁盘的测试里跑。取材那一侧一换平台就变，不该混进判据里。
//!
//! 本模块因此**完全不访问文件系统**：输入是"某目录的一次枚举结果"
//! （[`DirListing`]），输出是"这个目录像不像程序"与"程序根是哪一层"
//! （[`DirIndex::resolve_program_root`]）。命令层只负责把 `read_dir` 采到的事实喂进来。
//!
//! ## 为什么从"每个目录都探测一遍"改成"先找 exe"
//!
//! 旧实现对**每一个目录**都跑一遍"10 个指纹 `exists()` + 一次 `read_dir` + 每个条目一次
//! `metadata()`"，大游戏库上是 10^5 量级的系统调用，而且**同步跑在 UI 线程**——
//! 表现就是打开「添加程序」面板时界面冻住。
//!
//! 新口径是 **exe 优先**：一次 `read_dir` 采到的名字**同时**用来判指纹、判 exe、
//! 判"这个目录像不像程序"，于是每个目录只有一次枚举；**既没有 exe 也没有指纹**的
//! 目录直接出局，不再做任何额外探测。

use std::collections::BTreeMap;

/// 主 exe 的**黑名单**：这些名字的可执行文件几乎从不代表"启动这个程序"。
///
/// 全部来自规划 §3.2 ② 的实测语料（`F:\YX` 上真实出现过的那批）。
/// 它们是**排除项**而不是"白名单之外的都排除"——反例太多，白名单必错。
pub const EXE_BLACKLIST: &[&str] = &[
    "unitycrashhandler64.exe",
    "unitycrashhandler32.exe",
    "notification_helper.exe",
    "chromedriver.exe",
    "patchinstaller.exe",
    "补丁安装程序.exe",
    "resetconfig.exe",
    "opensavefolder.exe",
    "config.exe",
    "configtool.exe",
    "エンジン設定.exe",
    "setup.exe",
    "uninst.exe",
    "uninstall.exe",
    "vcredist_x64.exe",
    "vcredist_x86.exe",
    "dxsetup.exe",
    "dotnetfx.exe",
    // Ren'Py
    "python.exe",
    "pythonw.exe",
    "zsync.exe",
    "zsyncmake.exe",
    // Kirikiri / KRKR2
    "krkrconf.exe",
    "cfgedit.exe",
    "envinit.exe",
    "krmovie.exe",
    "option.exe",
    // Installers / Prerequisites
    "unins000.exe",
    "dxwebsetup.exe",
    "ue4prereqsetup_x64.exe",
];

/// 引擎指纹（规划 §3.2 ③）：命中任意一条即认为"这个目录里像是个程序"。
///
/// **只是建议，不能当事实**：这些指纹在实测语料里很整齐，但它们只用于给候选排优先级，
/// 用户仍要勾选确认。证据字符串是**给人看的**（面板上显示"命中了什么"），所以顺序
/// 与文案都是稳定的契约的一部分——改动会让同一批候选每次显示得不一样。
///
/// 键是**小写**后的名字（Windows 上 `exists()` 大小写不敏感，这里保持同一口径）；
/// 值是证据文案。旧实现对每个名字发一次 `exists()`，这里改为在**已采到的名字**里比对。
const ENGINE_FINGERPRINTS: &[(&str, &str)] = &[
    // Unity
    ("unityplayer.dll", "UnityPlayer.dll"),
    ("gameassembly.dll", "GameAssembly.dll"),
    ("monobleedingedge", "MonoBleedingEdge/"),
    // NW.js（RPG Maker MV/MZ 等）
    ("nw.dll", "nw.dll"),
    ("package.json", "package.json"),
    ("nw_100_percent.pak", "nw_100_percent.pak"),
    // Unreal
    ("manifest_ufsfiles_win64.txt", "Manifest_UFSFiles_Win64.txt"),
    // Electron / Chromium 内核
    ("icudtl.dat", "icudtl.dat"),
    ("resources.pak", "resources.pak"),
    // Ren'Py
    ("renpy", "renpy/"),
    // Kirikiri / KRKR2（无 .xp3 封包的散包形式）
    ("krmovie.dll", "krmovie.dll"),
    ("krdevui.dll", "krdevui.dll"),
    ("krflash.dll", "krflash.dll"),
    ("startup.tjs", "startup.tjs"),
    // Godot
    ("project.godot", "project.godot"),
    // Tyrano / Wolf RPG
    ("tyrano", "tyrano/"),
    ("data.wolf", "data.wolf"),
];

/// "看起来像启动器"的**名字关键词**。
///
/// 命中即在 exe 排序里**靠前**（主 exe 建议值优先给它）。
const LAUNCHER_KEYWORDS: &[&str] = &["game", "launcher", "start", "开始游戏", "启动"];

/// 候选探测的**深度预算**：从源根往下最多走这么多层。
///
/// ## 为什么这个数是 **6** 而不是更小
///
/// 真机实测（`F:\YX`，2026-12-10，`dev-20261210-030239`）统计了**全部含 exe 的目录**
/// 相对源根的深度：
///
/// ```text
/// 深度分布: {2: 55, 3: 45, 4: 18, 5: 19, 6: 20, 7: 4}   共 161 个
/// ```
///
/// 也就是说**最深的 exe 落在第 7 层**（`MTool_\MTool\Tool\loaders\Wolf\Wolfexe300p`
/// 那种工具内部的工具目录），而**第 4 层及以下就有 61 个**。
///
/// 原来的预算（3 层）因此漏掉了两类东西：
///
/// 1. **候选漏报**：`demo\爱丽丝的摇篮\AliceInCradle Win ver028\AliceInCradle_ver028\`
///    里的 exe 在**第 4 层** ⇒ 程序根本没进候选列表；
/// 2. **索引垃圾**（更严重）：扫描器的剪枝判据用的是**同一个预算**，于是这些目录
///    按普通目录处理，其内部的素材图被**逐张索引**——`demo\爱丽丝的摇篮` 一处就
///    建了 **752 行**垃圾（实测库内行数），`demo\棘罪修女` 218 行。
///
/// 也就是说：**预算太浅不只是"少报几个候选"，而是让剪枝失效**——那正是本轮
/// 要消灭的"先写几千行再删几千行"。
///
/// ## 为什么取 6 而不是"不设上限"
///
/// 不设上限在 GB 级目录树上走太久（`F:\YX` 有 **318 503** 个文件）。6 层覆盖了
/// 实测语料的**全部** exe 目录（最深的在第 7 层，但那是"工具里的工具"——
/// 第 7 层往上的目录本身已被第 6 层的候选规则剪掉，不会再展开）。
///
/// ## 为什么这个常量**只有一份**
///
/// 候选面板（`commands/program/candidates.rs`）与扫描器剪枝（`hp-scanner` 的
/// `scan_strategy.rs`）**必须**用同一个数：面板说"这是程序"而扫描不剪它，
/// 就会出现"面板说这是程序、扫描把内部全索引了"——用户登记后又要清一遍。
/// 两个地方各写一个数字，迟早漂移；因此它住在**判据 crate** 里，两边都引用。
pub const CANDIDATE_MAX_DEPTH: usize = 6;

/// **噪声目录**：别处程序的依赖 / 版本库 / 构建缓存，不是"能作为程序的目录"。
///
/// ## 为什么要有这份否决表（2026-12-12 真机实测）
///
/// 候选判据是"有引擎指纹，或有非黑名单 exe"。它遇到 `Tool\node_modules\*\` 会疯：
/// npm 包目录个个带 `package.json`（指纹），于是 `F:\YX\新建文件夹\SLG` 这个只有
/// **4 个游戏**的源里冒出 **95 条** npm 包候选，4 个游戏被压在列表底下——用户看到
/// 的就是"选择列表也太多了，4 个游戏没有显示"。
///
/// 这类目录**从来不是程序**：它们是某个程序的依赖。候选发现（`commands/program/
/// candidates.rs`）**不枚举**它们，扫描器的候选档也**不把它们的内部当候选**
/// （`hp-scanner` 直接整支跳过，既不递归也不建行）——两边的否决口径必须是同一份。
///
/// 只比**目录名**（大小写不敏感），不否决文件名；源根自身叫什么由用户决定，
/// 不在这里否决（源根不是"某段相对路径里的一段"）。
pub const VENDORED_DIR_NAMES: &[&str] = &[
    "node_modules",
    ".git",
    ".svn",
    ".hg",
    "__pycache__",
    ".venv",
    "venv",
    "site-packages",
    ".tox",
    ".cache",
    "bower_components",
];

/// 目录名是不是噪声目录（[`VENDORED_DIR_NAMES`]，大小写不敏感）。
pub fn is_vendored_dir_name(dir_name: &str) -> bool {
    let lower = dir_name.to_lowercase();
    VENDORED_DIR_NAMES.iter().any(|name| *name == lower)
}

/// **相对路径**里有没有一段是噪声目录（`Ikenai_Life/Tool/node_modules/x` ⇒ `true`）。
///
/// 候选发现与扫描器剪枝都用它，保证"候选面板不列它"与"扫描器不索引它"同时成立。
pub fn path_hits_vendored_dir(relative_path: &str) -> bool {
    relative_path
        .split('/')
        .any(|segment| !segment.is_empty() && is_vendored_dir_name(segment))
}

/// 判断一个 exe 文件名是否在**主 exe 黑名单**里（大小写不敏感）。
///
/// 黑名单是"排除项"而不是白名单：实测语料里的干扰 exe 太多（规划 §3.2 ②），
/// 白名单必错，而黑名单只要覆盖住"几乎从不代表启动"的那批就够了。
pub fn is_blacklisted_exe(file_name: &str) -> bool {
    let lower = file_name.to_lowercase();
    if EXE_BLACKLIST.iter().any(|b| *b == lower) {
        return true;
    }
    // Godot 4 附带的控制台包装启动器
    if lower.ends_with(".console.exe") {
        return true;
    }
    // Inno Setup 卸载程序（unins000.exe / unins001.exe ...）
    if lower.starts_with("unins") && lower.ends_with(".exe") {
        return true;
    }
    false
}

/// 判断一个 exe 的名字**看起来像启动器**（含 `Game` / `Launcher` / `开始游戏` …）。
///
/// 这只是**排序偏好**，不是判定：同一个目录里可能有 `Game.exe` 与 `Game_CN.exe`
/// 两个同名不同用途的主程序（规划 §3.2 ② 的实测），用户仍可下拉改选。
pub fn looks_like_launcher(file_name: &str) -> bool {
    let lower = file_name.to_lowercase();
    LAUNCHER_KEYWORDS.iter().any(|kw| lower.contains(kw))
}

/// 判断一个文件名是否**值得留在内存里**（其余条目连名字都不留）。
///
/// 留下来的只有三类：`.exe`（候选与"程序性"判定要用）、`*.xp3`（Kirikiri 指纹）、
/// 引擎指纹文件本身。大游戏库里的目录动辄几千个文件，全留会让索引本身变成内存问题。
pub fn is_relevant_file(file_name: &str) -> bool {
    let lower = file_name.to_lowercase();
    if lower.ends_with(".exe")
        || lower.ends_with(".xp3")
        || lower.ends_with(".pck")
        || lower.ends_with(".rpa")
        || lower.ends_with(".rgss3a")
        || lower.ends_with(".rgss2a")
        || lower.ends_with(".rgssad")
        || (lower.starts_with("rgss") && lower.ends_with(".dll"))
        || (lower.starts_with("godot") && lower.ends_with(".dll"))
    {
        return true;
    }
    ENGINE_FINGERPRINTS.iter().any(|(key, _)| *key == lower)
}

/// 判断一个目录**本身**是不是"像程序"（**只看它自己这一次枚举**）。
///
/// 与 [`DirIndex::is_program_candidate`] 的区别只有一点：**不需要 `DirIndex`**——
/// 它拿一个目录的 [`DirListing`] 直接判，判据逐字相同（有引擎指纹，或有非黑名单的 exe）。
///
/// ## 为什么单列一个"裸 listing"版本
///
/// [`DirIndex::is_program_candidate`] 是"候选发现"那条路的入口：那里要判定
/// **程序根在哪一层**，因此需要 `DirIndex` 里的**整棵子树**（看兄弟目录）。
///
/// 扫描器要的是另一件事：**进入一个目录之前**先判"这个目录像不像程序"，
/// 好决定**要不要递归进去**。那条路上只有**当前目录**这一次枚举可用
/// （还没进目录，看不到子目录），也不需要"程序根在哪一层"——
/// 扫描器只需要"像不像程序"这一个布尔。
///
/// **判据必须与候选发现逐字一致**，否则同一个目录在两处会得到相反的答案
/// （候选面板说"这是程序"，扫描器却把它的内部全索引了）。因此这里的实现
/// **直接复用** [`DirIndex`] 的两个判据函数，而不是另写一遍。
///
/// 代价是构造一个"只有一个目录"的 `DirIndex`——那是一次 `BTreeMap` 插入，
/// 与"每个目录 10 次 `exists()`"（Stage 1 之前的旧实现）完全不是一回事。
pub fn listing_is_program_candidate(listing: &DirListing) -> bool {
    let mut index = DirIndex::new();
    index.insert("", listing.clone());
    index.is_program_candidate("")
}

/// 从单个目录的枚举结果中推荐一个主 exe 相对路径（无候选则返回 `None`）。
///
/// 全自动识别入库时与 [`listing_is_program_candidate`] 共用同一份 `DirListing`，
/// 避免对同一个目录再做第二次 `read_dir`。
pub fn listing_suggested_exe(listing: &DirListing) -> Option<String> {
    let mut index = DirIndex::new();
    index.insert("", listing.clone());
    index.exe_candidates("").into_iter().next().map(|c| c.name)
}

/// 目录里的一个文件条目（**只记必要的事实**：名字 + 字节数）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileEntry {
    /// 文件名（不含目录）。
    pub name: String,
    /// 字节数（用于"体积大的优先"排序：Unity 的 stub 只有几百 KB，主程序通常更大）。
    pub size: u64,
}

/// 一个目录的**一次枚举**结果（命令层从 `read_dir` 采到的事实）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DirListing {
    /// **相关**文件（只保留 [`is_relevant_file`] 命中的那些）。
    pub files: Vec<FileEntry>,
    /// 直接子目录名（**全部**：遍历、指纹（`MonoBleedingEdge/`）与"程序性"判定都要用）。
    pub subdirs: Vec<String>,
}

impl DirListing {
    /// 从 `read_dir` 的迭代器**一次枚举**采成一份清单（只读目录项，**不读文件内容**）。
    ///
    /// ## 为什么这个函数放在 `hp-core`（判据 crate）里
    ///
    /// 判据与取材本来是分开的（模块文档里写明"判据必须是纯函数、取材不混进判据"）。
    /// 但**取材本身也有"采哪些"的口径**：只留 `.exe` / `*.xp3` / 引擎指纹名
    /// （[`is_relevant_file`]），其余文件的名字连留都不留——大目录动辄几千个文件，
    /// 全留会让"枚举结果"本身变成内存问题。
    ///
    /// 这个口径**必须只有一处**：`program.candidates`（桥接层）与扫描器
    /// （`hp-scanner`）都要采同一份枚举结果，两处各写一遍必然漂移
    /// （一处多留了 `package.json`、另一处没留 ⇒ 同一个目录两处判定相反）。
    /// 因此把"采哪些"的口径收进判据 crate，**两边共用**。
    ///
    /// 参数是**迭代器**而不是路径：调用方决定怎么打开目录
    /// （桥接层用 `std::fs::read_dir`，扫描器用 `walkdir` 的目录项），
    /// 而"采哪些"的口径在这里统一。
    ///
    /// `metadata` 取不到（权限不足等）时字节数记 `0`——它只用于"体积大的优先"排序，
    /// 取不到不影响判定。
    pub fn from_entries<I>(entries: I) -> Self
    where
        I: IntoIterator<Item = std::io::Result<(String, bool, u64)>>,
    {
        let mut listing = DirListing::default();
        for entry in entries.into_iter().flatten() {
            let (name, is_dir, size) = entry;
            if is_dir {
                listing.subdirs.push(name);
                continue;
            }
            if !is_relevant_file(&name) {
                continue;
            }
            listing.files.push(FileEntry { name, size });
        }
        listing
    }
}

/// 一个 exe 候选（已去黑名单、已排序）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExeCandidate {
    /// 文件名（相对**所在目录**；要变成相对程序根的路径由调用方拼）。
    pub name: String,
    /// 字节数。
    pub size: u64,
}

/// 程序根的**判定依据**（面板要能说清"为什么是这一层"）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProgramRootKind {
    /// exe 所在目录自带引擎指纹 —— **指纹自带边界**，不需要猜。
    Fingerprint,
    /// exe 所在目录**就是**程序根（父目录是程序集合，或父目录是探查根本身）。
    DirectExe,
    /// 父目录只包了这一个程序 —— **程序根是父目录**，exe 那层是"引擎层"。
    Wrapped,
}

impl ProgramRootKind {
    /// 稳定的字面量（前端按它分档显示；**不要**随手改字符串）。
    pub fn as_str(&self) -> &'static str {
        match self {
            ProgramRootKind::Fingerprint => "fingerprint",
            ProgramRootKind::DirectExe => "direct",
            ProgramRootKind::Wrapped => "wrapped",
        }
    }
}

/// 程序根的判定结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramRoot {
    /// 程序根的相对路径（`/` 分隔，相对**源根**）。
    pub root: String,
    /// 判定依据。
    pub kind: ProgramRootKind,
    /// 真正含 exe 的那一层（当它**不是**程序根时）——面板的"下移"提示。
    pub nested_dir: Option<String>,
}

/// 被扫描子树的目录清单：键 = 相对**源根**的路径（`/` 分隔；源根本身是空串）。
///
/// 之所以是"整棵子树的清单"而不是"一个目录的快照"：程序根的判定要看**兄弟目录**
/// （"父目录是不是程序集合"），只看单个目录判不出来。
#[derive(Debug, Clone, Default)]
pub struct DirIndex {
    dirs: BTreeMap<String, DirListing>,
}

impl DirIndex {
    /// 空清单。
    pub fn new() -> Self {
        Self::default()
    }

    /// 记一个目录的枚举结果（**同名覆盖**，后写的赢）。
    ///
    /// 子目录名与文件名都**排序后**存放：`read_dir` 的顺序不保证，不排序会让
    /// 同一批候选每次列出来的顺序抖一下（稳定性契约）。
    pub fn insert(&mut self, relative_path: &str, mut listing: DirListing) {
        listing.subdirs.sort();
        listing.subdirs.dedup();
        listing.files.sort_by(|a, b| a.name.cmp(&b.name));
        self.dirs.insert(relative_path.to_string(), listing);
    }

    /// 取某个目录的枚举结果（`None` = 没枚举到：超出深度预算或读不到）。
    pub fn get(&self, relative_path: &str) -> Option<&DirListing> {
        self.dirs.get(relative_path)
    }

    /// 已枚举到的全部目录（按路径排序，保证遍历顺序稳定）。
    pub fn keys(&self) -> impl Iterator<Item = &str> {
        self.dirs.keys().map(String::as_str)
    }

    /// 目录的**引擎指纹证据**（规划 §3.2 ③ 的语料）。
    ///
    /// **只是建议，不能当事实**（规划 §4.3）：用户确认后才落库。
    ///
    /// 证据顺序是**契约的一部分**（面板直接 `join(" · ")` 显示），因此按
    /// [`ENGINE_FINGERPRINTS`] 的固定顺序产出；`*.xp3` 永远排在最后。
    pub fn engine_evidence(&self, relative_path: &str) -> Vec<String> {
        let Some(listing) = self.get(relative_path) else {
            return Vec::new();
        };
        let mut evidence = Vec::new();
        for (key, label) in ENGINE_FINGERPRINTS {
            // 旧实现是 `dir.join(name).exists()`——文件**或目录**都算命中，
            // 这里保持同一口径（`MonoBleedingEdge` 本身就是目录）。
            let hit = listing.files.iter().any(|f| f.name.to_lowercase() == *key)
                || listing.subdirs.iter().any(|d| d.to_lowercase() == *key);
            if hit {
                evidence.push((*label).to_string());
            }
        }
        // Ren'Py 封包（`*.rpa`）
        let mut rpa: Vec<&str> = listing
            .files
            .iter()
            .filter(|f| f.name.to_lowercase().ends_with(".rpa"))
            .map(|f| f.name.as_str())
            .collect();
        rpa.sort_unstable();
        if let Some(first) = rpa.first() {
            evidence.push(format!("{first}（Ren'Py）"));
        }
        // Godot 封包（`*.pck`）：仅在同目录有 `.exe` 或 `project.godot` 时作为引擎证据。
        let has_exe = listing
            .files
            .iter()
            .any(|f| f.name.to_lowercase().ends_with(".exe"));
        let has_project_godot = listing
            .files
            .iter()
            .any(|f| f.name.eq_ignore_ascii_case("project.godot"));
        if has_exe || has_project_godot {
            let mut pck: Vec<&str> = listing
                .files
                .iter()
                .filter(|f| f.name.to_lowercase().ends_with(".pck"))
                .map(|f| f.name.as_str())
                .collect();
            pck.sort_unstable();
            if let Some(first) = pck.first() {
                evidence.push(format!("{first}（Godot）"));
            }
        }
        // RPG Maker 封包（`*.rgss3a` / `*.rgss2a` / `*.rgssad`）
        let mut rgss: Vec<&str> = listing
            .files
            .iter()
            .filter(|f| {
                let l = f.name.to_lowercase();
                l.ends_with(".rgss3a") || l.ends_with(".rgss2a") || l.ends_with(".rgssad")
            })
            .map(|f| f.name.as_str())
            .collect();
        rgss.sort_unstable();
        if let Some(first) = rgss.first() {
            evidence.push(format!("{first}（RPG Maker）"));
        }
        // Kirikiri（KAG）：`*.xp3` 是**目录项后缀**，只需列出目录项，不读文件内容。
        // 旧实现取的是 `read_dir` 顺序里的"第一个"——那是不稳定的，这里取**字典序最小**。
        let mut xp3: Vec<&str> = listing
            .files
            .iter()
            .filter(|f| f.name.to_lowercase().ends_with(".xp3"))
            .map(|f| f.name.as_str())
            .collect();
        xp3.sort_unstable();
        if let Some(first) = xp3.first() {
            evidence.push(format!("{first}（Kirikiri）"));
        }
        evidence
    }

    /// 目录**直接子项**里的候选 exe（已去黑名单、已排序）。
    ///
    /// **只看直接子项**，不下探：程序根的"哪一层"由
    /// [`DirIndex::resolve_program_root`] 判定，而不是在这里猜。
    ///
    /// 排序口径（P0 只要求"能把干扰项排除、能给出主 exe 候选"，精排留 P2）：
    /// 1. 名字里含启动器主干（`Game` / `Launcher` / `开始游戏` …）的优先；
    /// 2. 体积大的优先（Unity 的 stub 只有几百 KB，真实主程序通常更大）；
    /// 3. 字母序兜底，保证同一目录多次调用的顺序**稳定**。
    pub fn exe_candidates(&self, relative_path: &str) -> Vec<ExeCandidate> {
        let Some(listing) = self.get(relative_path) else {
            return Vec::new();
        };
        let mut scored: Vec<(u8, u64, String)> = Vec::new();
        for file in &listing.files {
            if !file.name.to_lowercase().ends_with(".exe") {
                continue;
            }
            if is_blacklisted_exe(&file.name) {
                continue;
            }
            let rank = u8::from(!looks_like_launcher(&file.name));
            scored.push((rank, file.size, file.name.clone()));
        }
        scored.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)).then(a.2.cmp(&b.2)));
        scored
            .into_iter()
            .map(|(_, size, name)| ExeCandidate { name, size })
            .collect()
    }

    /// 这个目录本身是不是**值得列成候选**：有引擎指纹，或有非黑名单的 exe。
    ///
    /// **空目录、只有压缩包的目录、不是程序的目录一律不给候选**（规划 §3.2 ⑥）：
    /// `新建文件夹\ATC\` 是空目录、`GalGema\` 里 20 个压缩包与 2 个目录平级——
    /// 前者不该冒出来，后者只该冒出目录那一半。
    pub fn is_program_candidate(&self, relative_path: &str) -> bool {
        !self.engine_evidence(relative_path).is_empty()
            || !self.exe_candidates(relative_path).is_empty()
    }

    /// 判定**程序根在哪一层**（规划 §4.3 的核心开放点）。
    ///
    /// `exe_dir_relative_path` 是**直接含 exe 的那一层**，`probe_root_relative_path`
    /// 是本次探查的**范围根**（源根或用户指定的 `dirPrefix`；程序根不会比它更高）。
    ///
    /// 三条规则，按顺序：
    ///
    /// 1. **引擎指纹自带边界**：exe 所在目录带指纹（`UnityPlayer.dll` / `*.xp3` …）
    ///    ⇒ 它就是程序根，不需要猜（规划 §4.3 的"指纹自带边界"口径）。
    /// 2. **父目录是程序集合**：父目录下面有**≥2 个**"像程序"的子目录 ⇒ 这一层
    ///    是"一堆程序里的一件"，exe 所在的那一个就是程序根。
    /// 3. **父目录只包了这一个程序** ⇒ 程序根是**父目录**，exe 那层是"引擎层"，
    ///    把它作为 `nested_dir` 提示给用户（规划 §3.2 ① 的反例：
    ///    `多娜多娜ver1.1\` 有 exe、用户心里的程序是 `多娜多娜`）。
    ///
    /// 边界之外的兜底：父目录是**源根**（空串）或**越出探查范围**时，
    /// exe 所在目录即程序根（程序根不会比用户给的范围更高，也登记不了空串）。
    pub fn resolve_program_root(
        &self,
        exe_dir_relative_path: &str,
        probe_root_relative_path: &str,
    ) -> ProgramRoot {
        // ① 指纹自带边界。
        if !self.engine_evidence(exe_dir_relative_path).is_empty() {
            return ProgramRoot {
                root: exe_dir_relative_path.to_string(),
                kind: ProgramRootKind::Fingerprint,
                nested_dir: None,
            };
        }
        let Some(parent) = parent_of(exe_dir_relative_path) else {
            // exe 就在源根这一层（探查根本身就是程序）。
            return ProgramRoot {
                root: exe_dir_relative_path.to_string(),
                kind: ProgramRootKind::DirectExe,
                nested_dir: None,
            };
        };
        // ② 父目录是程序集合 ⇒ 这一层就是程序根。
        if self.count_program_like_children(&parent) >= 2 {
            return ProgramRoot {
                root: exe_dir_relative_path.to_string(),
                kind: ProgramRootKind::DirectExe,
                nested_dir: None,
            };
        }
        // ③ 父目录只包了这一个程序 ⇒ 程序根是父目录。
        //    但父目录必须**能当程序根**：空串（源根）登记不了，越出范围也不推荐。
        if parent.is_empty() || !is_within_scope(&parent, probe_root_relative_path) {
            return ProgramRoot {
                root: exe_dir_relative_path.to_string(),
                kind: ProgramRootKind::DirectExe,
                nested_dir: None,
            };
        }
        let nested = self.nested_hint(&parent, exe_dir_relative_path);
        ProgramRoot {
            root: parent,
            kind: ProgramRootKind::Wrapped,
            nested_dir: nested,
        }
    }

    /// 引擎层的提示名：**程序根的直接子目录**里那个装着 exe 的那一层。
    ///
    /// 取"相对程序根的路径的第一段"，而不是 exe 所在目录的末段——后者在
    /// `X\Y\Z\Game.exe`（程序根 = `X`）时会报出 `Z`，而用户认的是**引擎层**
    /// `Y`（旧实现的 `nested_program_hint` 看的也是根的直接子目录）。
    fn nested_hint(&self, root_rel: &str, exe_dir_relative_path: &str) -> Option<String> {
        let prefix = format!("{root_rel}/");
        let relative = exe_dir_relative_path.strip_prefix(&prefix)?;
        relative.split('/').next().map(str::to_string)
    }

    /// 某个目录下面有几个"像程序"的子目录。
    ///
    /// "像程序"的口径：**它自己**或**它的子目录**里有非黑名单 exe。
    /// 更深（孙孙目录）不算——那已经超出一次 `read_dir` 能便宜判定的范围，
    /// 宁可少算也不要猜错（少算的后果是"程序根取高一层"，多算的后果是"取低一层"，
    /// 前者更接近用户心智）。
    fn count_program_like_children(&self, parent_relative_path: &str) -> usize {
        let Some(listing) = self.get(parent_relative_path) else {
            return 0;
        };
        listing
            .subdirs
            .iter()
            .filter(|child| {
                let child_rel = join_relative(parent_relative_path, child);
                self.is_program_like(&child_rel)
            })
            .count()
    }

    /// 这个目录**像不像一个程序**（用于判定父目录是不是"程序集合"）。
    fn is_program_like(&self, relative_path: &str) -> bool {
        if !self.exe_candidates(relative_path).is_empty() {
            return true;
        }
        let Some(listing) = self.get(relative_path) else {
            return false;
        };
        listing.subdirs.iter().any(|child| {
            let child_rel = join_relative(relative_path, child);
            !self.exe_candidates(&child_rel).is_empty()
        })
    }
}

/// 相对路径的**父目录**（`None` = 已是顶层）。
///
/// 空串是**源根本身**：`parent_of("")` 为 `None`，`parent_of("a")` 为 `Some("")`。
pub fn parent_of(relative_path: &str) -> Option<String> {
    if relative_path.is_empty() {
        return None;
    }
    match relative_path.rfind('/') {
        Some(idx) => Some(relative_path[..idx].to_string()),
        None => Some(String::new()),
    }
}

/// 拼一个相对路径（父目录为空串时**不**带前导斜杠）。
pub fn join_relative(parent_relative_path: &str, child: &str) -> String {
    if parent_relative_path.is_empty() {
        child.to_string()
    } else {
        format!("{parent_relative_path}/{child}")
    }
}

/// 相对路径的**最后一段**（目录名）。
pub fn path_tail(relative_path: &str) -> Option<&str> {
    if relative_path.is_empty() {
        return None;
    }
    Some(match relative_path.rfind('/') {
        Some(idx) => &relative_path[idx + 1..],
        None => relative_path,
    })
}

/// 相对路径是否**落在探查范围内**。
///
/// 范围根是**前缀**语义：`a/b` 命中 `a/b` 自己与 `a/b/...` 全部后代，
/// 但**不**命中 `a/bc`（与 `hp-pathrule` 的排除前缀同口径——两处必须一致，
/// 否则"探查范围"与"排除范围"会在同一个界面上给出相反的答案）。
pub fn is_within_scope(relative_path: &str, scope_root_relative_path: &str) -> bool {
    if scope_root_relative_path.is_empty() {
        return true;
    }
    relative_path == scope_root_relative_path
        || (relative_path.len() > scope_root_relative_path.len()
            && relative_path.starts_with(scope_root_relative_path)
            && relative_path.as_bytes()[scope_root_relative_path.len()] == b'/')
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 造一个目录的枚举结果：`files` = (名字, 字节数)，`subdirs` = 子目录名。
    fn listing(files: &[(&str, u64)], subdirs: &[&str]) -> DirListing {
        DirListing {
            files: files
                .iter()
                .map(|(name, size)| FileEntry {
                    name: (*name).to_string(),
                    size: *size,
                })
                .collect(),
            subdirs: subdirs.iter().map(|s| (*s).to_string()).collect(),
        }
    }

    /// 造一个 exe（字节数固定，便于断言排序）。
    fn exe(name: &str) -> (&str, u64) {
        (name, 4096)
    }

    // ───────────── 噪声目录（依赖 / 版本库 / 构建缓存） ─────────────

    /// **噪声目录名否决**：大小写不敏感，只看目录名不看文件名。
    #[test]
    fn vendored_directory_names_are_vetoed_case_insensitively() {
        assert!(is_vendored_dir_name("node_modules"));
        assert!(is_vendored_dir_name("Node_Modules"));
        assert!(is_vendored_dir_name(".git"));
        assert!(is_vendored_dir_name("venv"));
        // 普通目录名（哪怕像依赖）不否决。
        assert!(!is_vendored_dir_name("Games"));
        assert!(!is_vendored_dir_name("node_modules_backup"));
        assert!(!is_vendored_dir_name(""));
    }

    /// **相对路径任意一段命中就否决**：`Ikenai_Life/Tool/node_modules/acorn` 命中。
    #[test]
    fn relative_paths_hitting_a_vendored_segment_are_vetoed() {
        assert!(path_hits_vendored_dir("node_modules"));
        assert!(path_hits_vendored_dir(
            "Ikenai_Life/Tool/node_modules/acorn"
        ));
        assert!(path_hits_vendored_dir("Tool/node_modules/x"));
        // 名字里带 `node_modules` 但不是独立一段 → 不否决（是用户真实的目录名）。
        assert!(!path_hits_vendored_dir("node_modules_backup/x"));
        assert!(!path_hits_vendored_dir("Games/Alice"));
        // 源根（空串）不是噪声目录。
        assert!(!path_hits_vendored_dir(""));
    }

    // ───────────── 黑名单与排序 ─────────────

    #[test]
    fn blacklist_filters_noise_exes_case_insensitively() {
        // 规划 §3.2 ② 的实测语料。
        assert!(is_blacklisted_exe("UnityCrashHandler64.exe"));
        assert!(is_blacklisted_exe("unitycrashhandler64.exe"));
        assert!(!is_blacklisted_exe("通知_helper.exe"));
        assert!(is_blacklisted_exe("Config.exe"));
        assert!(is_blacklisted_exe("补丁安装程序.exe"));
        // 不在黑名单里的不算被排除。
        assert!(!is_blacklisted_exe("Game.exe"));
        assert!(!is_blacklisted_exe("Game_CN.exe"));
    }

    #[test]
    fn exe_candidates_are_blacklist_filtered_and_stably_ordered() {
        let mut index = DirIndex::new();
        index.insert(
            "",
            listing(
                &[
                    exe("UnityCrashHandler64.exe"),
                    exe("notification_helper.exe"),
                    exe("Game.exe"),
                    exe("zzz_helper.exe"),
                    exe("setup.exe"),
                ],
                &[],
            ),
        );
        let got = index.exe_candidates("");
        let names: Vec<&str> = got.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(
            names,
            vec!["Game.exe", "zzz_helper.exe"],
            "黑名单外的干扰项必须排除，且像启动器的 Game 在前"
        );
    }

    #[test]
    fn exe_order_is_launcher_first_then_bigger_then_lexicographic() {
        let mut index = DirIndex::new();
        index.insert(
            "",
            listing(
                &[
                    ("plain.exe", 100),
                    ("Game.exe", 10),
                    ("launcher.exe", 10),
                    ("aaa.exe", 9999),
                ],
                &[],
            ),
        );
        let candidates = index.exe_candidates("");
        let names: Vec<&str> = candidates.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(
            names,
            vec!["Game.exe", "launcher.exe", "aaa.exe", "plain.exe"],
            "先按像启动器、再按体积降序、最后按字典序"
        );
    }

    #[test]
    fn engine_evidence_reads_collected_names_only() {
        let mut index = DirIndex::new();
        index.insert(
            "",
            listing(
                &[("UnityPlayer.dll", 1), ("data.xp3", 1)],
                &["MonoBleedingEdge"],
            ),
        );
        let evidence = index.engine_evidence("");
        assert!(evidence.iter().any(|e| e == "UnityPlayer.dll"));
        assert!(evidence.iter().any(|e| e == "MonoBleedingEdge/"));
        assert!(evidence.iter().any(|e| e.contains("Kirikiri")));
        // 证据顺序是契约（面板直接 join 显示）：Unity 在前、xp3 在后。
        assert_eq!(
            evidence.first().map(String::as_str),
            Some("UnityPlayer.dll")
        );
        assert_eq!(
            evidence.last().map(String::as_str).unwrap_or(""),
            "data.xp3（Kirikiri）"
        );
    }

    #[test]
    fn directories_without_exe_or_fingerprint_are_not_candidates() {
        // 规划 §3.2 ⑥：`新建文件夹\ATC\` 是空目录，不该冒出来当候选。
        let mut index = DirIndex::new();
        index.insert("", listing(&[], &[]));
        index.insert("新建文件夹/ATC", listing(&[], &[]));
        assert!(!index.is_program_candidate(""));
        assert!(!index.is_program_candidate("新建文件夹/ATC"));
        // 只有压缩包的目录也不是候选（`.xp3` 才是 Kirikiri 指纹，`.zip` 不是）。
        index.insert("GalGema", listing(&[("pack.7z", 1)], &[]));
        assert!(!index.is_program_candidate("GalGema"));
    }

    // ───────────── 边界判定 ─────────────

    /// 规划 §3.2 ① 的反例：`多娜多娜ver1.1\` 里有 exe，用户心里的程序是 `多娜多娜`。
    ///
    /// `多娜多娜ver1.1` **没有引擎指纹**（实测它只有 `Version.txt`），
    /// 而 `多娜多娜` 底下**只有它一个**程序 ⇒ 程序根是 `多娜多娜`。
    ///
    /// 这条用例是"扫到含 exe 的目录就登记"这条错误路线的**变异防护**：
    /// 一旦有人把程序根判成 exe 所在的那层，它立刻红。
    #[test]
    fn nested_engine_folder_without_fingerprint_yields_the_outer_program_root() {
        let mut index = DirIndex::new();
        index.insert("SLG", listing(&[], &["多娜多娜"]));
        index.insert("SLG/多娜多娜", listing(&[], &["多娜多娜ver1.1"]));
        index.insert(
            "SLG/多娜多娜/多娜多娜ver1.1",
            listing(&[("Game.exe", 4096), ("Version.txt", 4)], &[]),
        );
        let root = index.resolve_program_root("SLG/多娜多娜/多娜多娜ver1.1", "");
        assert_eq!(root.root, "SLG/多娜多娜", "程序根必须是用户心智里的那一层");
        assert_ne!(root.root, "SLG/多娜多娜/多娜多娜ver1.1");
        assert_eq!(root.kind, ProgramRootKind::Wrapped);
        assert_eq!(
            root.nested_dir.as_deref(),
            Some("多娜多娜ver1.1"),
            "引擎层要作为提示下沉（不自动下移）"
        );
    }

    #[test]
    fn engine_fingerprint_wins_over_the_ancestor_walk() {
        // 指纹自带边界：exe 所在目录带 `UnityPlayer.dll` ⇒ 它就是程序根。
        let mut index = DirIndex::new();
        index.insert("SLG/多娜多娜", listing(&[], &["ver1.1"]));
        index.insert(
            "SLG/多娜多娜/ver1.1",
            listing(&[("Game.exe", 4096), ("UnityPlayer.dll", 1)], &[]),
        );
        let root = index.resolve_program_root("SLG/多娜多娜/ver1.1", "");
        assert_eq!(root.root, "SLG/多娜多娜/ver1.1");
        assert_eq!(root.kind, ProgramRootKind::Fingerprint);
        assert_eq!(root.nested_dir, None);
    }

    #[test]
    fn sibling_grouping_keeps_the_exe_directory_as_the_program_root() {
        // 规划 §3.1 的 `ACT\`：12 个游戏目录平级。用户在这一层就看到每个游戏，
        // 因此"含 exe 的那一层"就是程序根，**不能**上移到 `ACT`。
        let mut index = DirIndex::new();
        index.insert("ACT", listing(&[], &["LostLife", "SiNiSistar"]));
        index.insert("ACT/LostLife", listing(&[("LostLife.exe", 4096)], &[]));
        index.insert("ACT/SiNiSistar", listing(&[], &["win"]));
        index.insert("ACT/SiNiSistar/win", listing(&[("Game.exe", 4096)], &[]));
        let root = index.resolve_program_root("ACT/LostLife", "");
        assert_eq!(root.root, "ACT/LostLife");
        assert_eq!(root.kind, ProgramRootKind::DirectExe);
        assert_eq!(root.nested_dir, None);
    }

    #[test]
    fn a_lone_program_under_a_collection_keeps_its_own_root() {
        // `ACT` 下只有一个像程序的目录时，`ACT` 不是"程序集合"，
        // 而是"包了这一个程序"的目录 ⇒ 程序根是 `ACT`。
        let mut index = DirIndex::new();
        index.insert("ACT", listing(&[], &["OnlyGame"]));
        index.insert("ACT/OnlyGame", listing(&[("OnlyGame.exe", 4096)], &[]));
        let root = index.resolve_program_root("ACT/OnlyGame", "");
        assert_eq!(root.root, "ACT");
        assert_eq!(root.kind, ProgramRootKind::Wrapped);
        assert_eq!(root.nested_dir.as_deref(), Some("OnlyGame"));
    }

    /// **程序根是"最近的包住它的边界"**，而不是"探查范围根"。
    ///
    /// `SLG/多娜多娜` 底下只有 `ver1.1` 一个像程序的目录 ⇒ 程序根是
    /// `SLG/多娜多娜`（用户心智里的那一层），`ver1.1` 是引擎层。
    /// 限定范围（`dirPrefix`）是"探到哪里"，**不是**"程序必须正好等于这一层"。
    #[test]
    fn program_root_never_goes_above_the_probe_root() {
        let mut index = DirIndex::new();
        index.insert("SLG/多娜多娜", listing(&[], &["ver1.1"]));
        index.insert("SLG/多娜多娜/ver1.1", listing(&[("Game.exe", 4096)], &[]));
        let root = index.resolve_program_root("SLG/多娜多娜/ver1.1", "SLG/多娜多娜");
        assert_eq!(root.root, "SLG/多娜多娜");
        assert_eq!(root.kind, ProgramRootKind::Wrapped);
        assert_eq!(root.nested_dir.as_deref(), Some("ver1.1"));
    }

    /// **探查范围根之外不会被推荐成程序根**：范围是"探到哪里"的上界，
    /// 程序根必须在范围之内（否则用户登记的路径会跑到范围外）。
    #[test]
    fn the_program_root_never_escapes_the_probe_scope() {
        let mut index = DirIndex::new();
        index.insert("SLG", listing(&[], &["多娜多娜"]));
        index.insert("SLG/多娜多娜", listing(&[], &["ver1.1"]));
        index.insert("SLG/多娜多娜/ver1.1", listing(&[("Game.exe", 4096)], &[]));
        // 范围是 `SLG` → 父目录 `SLG/多娜多娜` 在范围**之内**，可以当程序根。
        let root = index.resolve_program_root("SLG/多娜多娜/ver1.1", "SLG");
        assert_eq!(root.root, "SLG/多娜多娜");
        assert_eq!(root.kind, ProgramRootKind::Wrapped);
        // 范围就是 exe 所在那层 → 它的父目录**在范围之外**，不能当程序根。
        let root = index.resolve_program_root("SLG/多娜多娜/ver1.1", "SLG/多娜多娜/ver1.1");
        assert_eq!(
            root.root, "SLG/多娜多娜/ver1.1",
            "程序根不得越出用户给的范围"
        );
        assert_eq!(root.kind, ProgramRootKind::DirectExe);
    }

    /// **深度预算必须覆盖实测语料里 exe 的深度**（2026-12-10 真机实测）。
    ///
    /// `F:\YX` 的实测数据：含 exe 的目录深度分布 `{2:55, 3:45, 4:18, 5:19, 6:20, 7:4}`，
    /// 共 161 个——**第 4 层及以下就有 61 个**被原来的 3 层预算漏掉。
    ///
    /// 漏掉的后果**不只是少报几个候选**：扫描器的剪枝判据用的是**同一个预算**，
    /// 于是那些目录被当成普通目录，其内部的素材图被**逐张索引**
    /// （实测 `demo\爱丽丝的摇篮` 一处 752 行、`demo\棘罪修女` 218 行垃圾）。
    ///
    /// 这条用例钉住"预算不能被调回一个浅值"——它守的正是那次实测修掉的缺陷。
    #[test]
    fn the_depth_budget_covers_the_measured_exe_depths_of_the_real_material() {
        // 用一个**运行期**读到的值参与比较：写成 `assert!(CANDIDATE_MAX_DEPTH >= 6)`
        // 会被 clippy 判成"常量断言"（它在编译期已知），而这条用例的价值恰恰是
        // **盯着那个常量别被调浅**——编译期已知不代表它不会被改。
        let budget = std::hint::black_box(CANDIDATE_MAX_DEPTH);
        assert!(
            budget >= 6,
            "候选深度预算（{budget}）浅于实测语料的 exe 深度（最深 7 层）——\
             剪枝会失效，程序目录的内部素材会被逐张索引"
        );
    }

    /// **源根登记不了**：空相对路径会被 `program.register` 的 `normalize_rel` 拒绝，
    /// 因此程序根**不能**是空串——那等于把用户指向一个登记不了的目录。
    #[test]
    fn the_source_root_itself_is_never_the_program_root() {
        let mut index = DirIndex::new();
        index.insert("", listing(&[], &["Game"]));
        index.insert("Game", listing(&[("Game.exe", 4096)], &[]));
        let root = index.resolve_program_root("Game", "");
        assert_eq!(root.root, "Game", "程序根不能是空串（登记不了）");
        assert_eq!(root.kind, ProgramRootKind::DirectExe);
    }

    /// **引擎层提示指的是程序根的直接子目录**（旧实现的口径）：
    /// 程序根 = `X\Y`、exe 在 `X\Y\Z\` 时，报出的是 `Z`（根的直接子目录），
    /// 而不是 exe 所在目录的末段在更深一层时的别的东西。
    #[test]
    fn nested_hint_names_the_layer_directly_under_the_program_root() {
        let mut index = DirIndex::new();
        index.insert("X", listing(&[], &["Y"]));
        index.insert("X/Y", listing(&[], &["Z"]));
        index.insert("X/Y/Z", listing(&[("Game.exe", 4096)], &[]));
        let root = index.resolve_program_root("X/Y/Z", "");
        // `X/Y` 只包了这一个程序 ⇒ 程序根是 `X/Y`（"最近的包住它的边界"）。
        assert_eq!(root.root, "X/Y");
        assert_eq!(root.nested_dir.as_deref(), Some("Z"));
    }

    #[test]
    fn scope_matching_is_prefix_semantics() {
        // 与 `hp-pathrule` 的排除前缀同口径：`a/b` 命中 `a/b` 与 `a/b/...`，
        // 但**不**命中 `a/bc`。
        assert!(is_within_scope("a/b", "a/b"));
        assert!(is_within_scope("a/b/c", "a/b"));
        assert!(!is_within_scope("a/bc", "a/b"));
        assert!(!is_within_scope("a", "a/b"));
        // 空范围根 = 整个源根，命中一切。
        assert!(is_within_scope("", ""));
        assert!(is_within_scope("anything/deep", ""));
    }

    #[test]
    fn parent_and_join_helpers_handle_the_source_root() {
        assert_eq!(parent_of(""), None);
        assert_eq!(parent_of("a").as_deref(), Some(""));
        assert_eq!(parent_of("a/b").as_deref(), Some("a"));
        assert_eq!(join_relative("", "a"), "a");
        assert_eq!(join_relative("a", "b"), "a/b");
        assert_eq!(path_tail("a/b"), Some("b"));
        assert_eq!(path_tail("a"), Some("a"));
        assert_eq!(path_tail(""), None);
    }

    // ───────────── 单目录判定（扫描器用） ─────────────

    /// 扫描器用的"裸 listing"判定必须与 `DirIndex` 的判定**逐条一致**。
    ///
    /// 这是本轮新增的那条线的核心不变量：同一个目录，
    /// 候选面板（`DirIndex` 口径）与扫描器（`listing` 口径）必须给出**同一个**答案。
    /// 两处若漂移，后果是"候选面板说这是程序、扫描器却把它的内部全索引了"。
    #[test]
    fn listing_judgement_matches_the_dir_index_judgement() {
        /// 一条用例：`(标签, 文件名与字节数, 子目录名)`。
        type Case = (&'static str, Vec<(&'static str, u64)>, Vec<&'static str>);
        let cases: Vec<Case> = vec![
            ("空目录", vec![], vec![]),
            ("只有压缩包", vec![("pack.7z", 1)], vec![]),
            ("有 exe", vec![("Game.exe", 4096)], vec![]),
            (
                "有黑名单 exe",
                vec![("UnityCrashHandler64.exe", 10)],
                vec![],
            ),
            ("有指纹文件", vec![("UnityPlayer.dll", 1)], vec![]),
            ("有指纹目录", vec![], vec!["MonoBleedingEdge"]),
            ("有 xp3", vec![("data.xp3", 1)], vec![]),
            ("普通图片目录", vec![("a.jpg", 1), ("b.png", 2)], vec![]),
        ];
        for (label, files, subdirs) in cases {
            let listing = listing(&files, &subdirs);
            let mut index = DirIndex::new();
            index.insert("", listing.clone());
            assert_eq!(
                listing_is_program_candidate(&listing),
                index.is_program_candidate(""),
                "{label} 的两种判据必须一致"
            );
        }
    }

    /// 普通图片目录**不得**被误判成程序候选——这是"第三档不得误伤普通目录"的根。
    #[test]
    fn ordinary_media_directories_are_not_program_candidates() {
        let listing = listing(&[("a.jpg", 1), ("b.png", 2), ("c.mp4", 3)], &["sub"]);
        assert!(!listing_is_program_candidate(&listing));
    }

    /// 枚举采样的口径：只留 `.exe` / `*.xp3` / 引擎指纹名，其余**连名字都不留**。
    #[test]
    fn listing_from_entries_keeps_only_relevant_names() {
        let entries = vec![
            Ok(("Game.exe".to_string(), false, 4096)),
            Ok(("UnityPlayer.dll".to_string(), false, 1)),
            Ok(("data.xp3".to_string(), false, 2)),
            Ok(("photo.jpg".to_string(), false, 3)),
            Ok(("subdir".to_string(), true, 0)),
        ];
        let listing = DirListing::from_entries(entries);
        let mut names: Vec<&str> = listing.files.iter().map(|f| f.name.as_str()).collect();
        names.sort_unstable();
        assert_eq!(
            names,
            vec!["Game.exe", "UnityPlayer.dll", "data.xp3"],
            "只留相关名字（其余不留，避免大目录把枚举结果变成内存问题）"
        );
        assert_eq!(listing.subdirs, vec!["subdir".to_string()]);
    }

    /// 枚举失败（`read_dir` 报错）不该让整次扫描崩掉：那些条目**直接略过**。
    #[test]
    fn listing_from_entries_skips_failed_entries() {
        let entries = vec![
            Err(std::io::Error::other("boom")),
            Ok(("Game.exe".to_string(), false, 4096)),
        ];
        let listing = DirListing::from_entries(entries);
        assert_eq!(listing.files.len(), 1);
        assert_eq!(listing.files[0].name, "Game.exe");
    }
}
