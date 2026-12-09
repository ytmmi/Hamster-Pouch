//! 媒体源目录树构建（纯函数，不依赖 serde；序列化由桌面壳完成）。
//!
//! 输入为 `files.relative_path` 列表（相对媒体源根、以 `/` 分隔，
//! 末段为文件名，前缀段为目录链）与**程序根**目录集合。输出目录树：
//! - 每个目录节点的 `file_count` = 该目录直接文件数 + 全部后代文件数；
//! - 子目录按名称升序（`BTreeMap`）；
//! - 没有任何索引文件落在其下的目录不会出现。
//!
//! ## 程序根那一行是**目录**，不是文件（D265 / 2026-12-10 真机实测抓到的缺陷）
//!
//! 程序在方案 C 下是 `files` 里的**一行**，`relative_path` 指向**程序根目录**
//! （`demo\犬公主_alpha2.0_original`）。而本模块的输入约定是"末段为文件名"——
//! 于是这一行被当成"位于 `demo` 下的一个**文件**"，结果是：
//!
//! - 树里**根本没有**这个程序目录的节点（它只是 `demo` 的一个文件计数）；
//! - 源面板的右键菜单**拿不到它** ⇒ 「扫描媒体 / 扫描文档 / 扫描全量 / 取消登记」
//!   这一档菜单**永远不会出现**（实测：`source_tree` 里找不到该程序节点）。
//!
//! 修法：把**已登记程序根**的那一段路径**也建成目录节点**。程序根本身
//! 是目录（它下面确实有子目录），与"文件"不同，因此它的末段要当目录处理。

use std::collections::BTreeMap;

/// 目录树节点（本层无 serde，字段语义见模块文档）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeNode {
    /// 目录名（仅目录名，不含路径）。
    pub name: String,
    /// 相对媒体源根的目录路径（`/` 分隔）。
    pub relative_path: String,
    /// 本目录直接文件数 + 全部后代文件数（递归）。
    pub file_count: i64,
    /// 子目录节点（按名称升序）。
    pub children: Vec<TreeNode>,
}

/// 媒体源根目录树（顶层不含文件名的聚合结果）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceTree {
    /// 全部文件数（根节点递归计数）。
    pub file_count: i64,
    /// 根目录下的一级子目录节点（升序）。
    pub children: Vec<TreeNode>,
}

/// 构建过程中的目录节点（`direct_files` 为直接文件数，`dirs` 为子目录）。
#[derive(Debug, Default)]
struct DirNode {
    direct_files: i64,
    dirs: BTreeMap<String, DirNode>,
}

/// 由文件相对路径列表构建目录树。
///
/// `program_roots` 是该源下**已登记程序根**的相对路径集合：它们的末段是
/// **目录**而不是文件名，因此要建成目录节点（见模块文档）。
pub fn build_source_tree(relative_paths: &[String], program_roots: &[String]) -> SourceTree {
    let mut root = DirNode::default();
    for path in relative_paths {
        insert(&mut root, path, is_program_path(path, program_roots));
    }
    let children = to_tree_nodes("", &root);
    let file_count = root.direct_files + children.iter().map(|c| c.file_count).sum::<i64>();
    SourceTree {
        file_count,
        children,
    }
}

/// 这个路径是不是**已登记的程序根**（它的末段是目录，不是文件名）。
fn is_program_path(path: &str, program_roots: &[String]) -> bool {
    program_roots.iter().any(|root| root == path)
}

/// 将单条相对路径拆成目录链 + 文件名，插入构建树。
fn insert(root: &mut DirNode, path: &str, last_is_dir: bool) {
    let segments: Vec<&str> = path.split('/').collect();
    let Some((&file, dirs)) = segments.split_last() else {
        return; // 空路径，防御性跳过
    };
    if file.is_empty() {
        return; // 以分隔符结尾的异常路径，跳过
    }
    let mut node = root;
    for dir in dirs {
        if dir.is_empty() {
            continue; // 连续分隔符产生的空段，防御性跳过
        }
        node = node.dirs.entry((*dir).to_string()).or_default();
    }
    if last_is_dir {
        // 程序根是**目录**：建成子目录节点（不进 `direct_files`）。
        // 它自己的 `file_count` 由 `to_tree_nodes` 递归汇总（此刻是 0，
        // 因为程序目录内部的行按剪枝约定本就不该有——有的话也会被算进去）。
        node.dirs.entry((*file).to_string()).or_default();
        return;
    }
    node.direct_files += 1;
}

/// 将构建节点递归转换为 `TreeNode`（子目录按 `BTreeMap` 顺序即名称升序）。
fn to_tree_nodes(parent_rel: &str, node: &DirNode) -> Vec<TreeNode> {
    node.dirs
        .iter()
        .map(|(name, child)| {
            let relative_path = if parent_rel.is_empty() {
                name.clone()
            } else {
                format!("{parent_rel}/{name}")
            };
            let children = to_tree_nodes(&relative_path, child);
            let file_count =
                child.direct_files + children.iter().map(|c| c.file_count).sum::<i64>();
            TreeNode {
                name: name.clone(),
                relative_path,
                file_count,
                children,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    /// 无程序根时的建树（绝大多数调用）。
    fn tree_of(list: &[&str]) -> SourceTree {
        build_source_tree(&paths(list), &[])
    }

    /// 递归计数：a.jpg（根直连）、Raw/b.jpg、Raw/Sub/c.jpg
    /// → 根 3，Raw 2，Raw/Sub 1。
    #[test]
    fn recursive_file_counting() {
        let tree = tree_of(&["a.jpg", "Raw/b.jpg", "Raw/Sub/c.jpg"]);
        assert_eq!(tree.file_count, 3);
        assert_eq!(tree.children.len(), 1);

        let raw = &tree.children[0];
        assert_eq!(raw.name, "Raw");
        assert_eq!(raw.relative_path, "Raw");
        assert_eq!(raw.file_count, 2);
        assert_eq!(raw.children.len(), 1);

        let sub = &raw.children[0];
        assert_eq!(sub.name, "Sub");
        assert_eq!(sub.relative_path, "Raw/Sub");
        assert_eq!(sub.file_count, 1);
        assert!(sub.children.is_empty());
    }

    /// 子目录按名称升序；多层嵌套各自累加直接文件数。
    #[test]
    fn children_sorted_ascending_and_direct_counts() {
        let tree = tree_of(&["B/x.jpg", "A/y.jpg", "z.jpg", "A/Deep/w.jpg"]);
        assert_eq!(tree.file_count, 4);

        let names: Vec<&str> = tree.children.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, vec!["A", "B"]);
        assert_eq!(tree.children[0].file_count, 2); // A: y.jpg + Deep/w.jpg
        assert_eq!(tree.children[1].file_count, 1); // B: x.jpg
        assert_eq!(tree.children[0].children[0].name, "Deep");
        assert_eq!(tree.children[0].children[0].file_count, 1);
    }

    /// 空列表 → 空树；空串/异常路径不产生节点也不计入。
    #[test]
    fn empty_and_malformed_paths() {
        let tree = tree_of(&[]);
        assert_eq!(tree.file_count, 0);
        assert!(tree.children.is_empty());

        // ""（无文件名）、"a/"（尾分隔符）、"//x.jpg"（空目录段）：
        // 前两者被跳过；"//x.jpg" 的空目录段被跳过，x.jpg 计入根目录。
        let tree = tree_of(&["", "a/", "//x.jpg"]);
        assert_eq!(tree.file_count, 1);
        assert!(tree.children.is_empty());
    }

    /// **程序根那一行是目录，不是文件**（2026-12-10 真机实测抓到的缺陷的回归防护）。
    ///
    /// 缺陷形状：程序在 `files` 里是**一行**，`relative_path` 指向**程序根目录**
    /// （`demo\犬公主_alpha2.0_original`）。建树函数默认"末段是文件名"，不告诉它
    /// 这一行是程序根，就会把它当成 `demo` 下的一个**文件** ⇒ 树里**没有**这个
    /// 程序目录的节点 ⇒ 源面板的右键菜单那一档（扫描媒体 / 文档 / 全量 / 取消登记）
    /// **永远不会出现**。
    ///
    /// 这条用例钉住"程序根必须是**目录节点**"——它守的正是那个形状。
    #[test]
    fn a_program_root_becomes_a_directory_node_not_a_file() {
        let tree = build_source_tree(
            &paths(&[
                "demo/犬公主_alpha2.0_original",
                "demo/爱丽丝的摇篮/readme.txt",
            ]),
            &paths(&["demo/犬公主_alpha2.0_original"]),
        );
        // `demo` 下必须**有**这个程序目录节点（而不是只有它作为文件计数）。
        let demo = tree
            .children
            .iter()
            .find(|c| c.name == "demo")
            .expect("demo 目录节点应当存在");
        let program = demo
            .children
            .iter()
            .find(|c| c.name == "犬公主_alpha2.0_original")
            .expect("程序根必须是一个**目录节点**——否则右键菜单那一档永远不出现");
        assert_eq!(program.relative_path, "demo/犬公主_alpha2.0_original");
        // 它**不是**文件：程序目录内部的行按剪枝约定本就不该有，
        // 因此它的 `file_count` 是 0（而不是把程序根本身算成一个文件）。
        assert_eq!(program.file_count, 0, "程序根本身不是文件，不该计入文件数");
    }

    /// 程序根的**后代**也在树里（它们是目录，不是文件）。
    #[test]
    fn descendants_of_a_program_root_are_directory_nodes_too() {
        let tree = build_source_tree(&paths(&["demo/Game/Data/x.png"]), &paths(&["demo/Game"]));
        let demo = tree.children.iter().find(|c| c.name == "demo").unwrap();
        let game = demo.children.iter().find(|c| c.name == "Game").unwrap();
        assert_eq!(game.relative_path, "demo/Game");
        assert_eq!(game.children.len(), 1);
        assert_eq!(game.children[0].name, "Data");
        assert_eq!(game.children[0].file_count, 1);
    }
}
