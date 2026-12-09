//! 媒体源内相对路径的规则：前缀排除判定与可见性过滤（D187 从 `hp-repo` 摘出）。
//!
//! 为什么单独成 crate：这套判定是**纯函数**，与 SQLite、与仓库库的表结构毫无关系，
//! 却被 `hp-album`（媒体库视图）与 `hp-scanner`（扫描时逐个文件判定）跨 crate 直接引用。
//! 挂在 `hp-repo` 上时，调用方要为了一个 `&str` 比较而依赖整个仓库库仓储层。
//!
//! 语义是**路径前缀**：`a/b` 命中 `a/b` 自己与 `a/b/...` 全部后代，但不命中 `a/bc`。
//! SQL 侧的同口径谓词仍是 `substr(...) = e.relative_path || '/'`（见 `hp-repo` 的
//! `source_exclusion_repo.rs`），两侧必须逐字一致——`check:db-boundary` 之外由本文件单测钉住。

/// 判断相对路径是否被**某一个**排除前缀命中（`a/b` 命中 `a/b` 自己与 `a/b/...` 全部后代）。
///
/// 与 [`is_excluded_path`] 是同一条判据（后者是"命中任意一个前缀"）。
/// 单列一个**单前缀**版本是因为调用方有时需要"最长的那个命中前缀"
/// （扫描器的程序子树范围映射就是这种需求：`a/b` 与 `a/b/c` 同时存在时，
/// 要取**更具体**的那个），把这条判据复制一遍必然漂移。
pub fn is_under_prefix(relative_path: &str, prefix: &str) -> bool {
    relative_path == prefix
        || (relative_path.len() > prefix.len()
            && relative_path.starts_with(prefix)
            && relative_path.as_bytes()[prefix.len()] == b'/')
}

/// 判断相对路径是否被某个排除前缀命中（`a/b` 命中 `a/b` 自己与 `a/b/...` 全部后代）。
pub fn is_excluded_path(relative_path: &str, prefixes: &[String]) -> bool {
    prefixes
        .iter()
        .any(|prefix| is_under_prefix(relative_path, prefix))
}

/// 判断相对路径是否落在**任意一个**前缀之下（`a/b` 命中 `a/b` 自己与 `a/b/...` 全部后代）。
///
/// **为什么另起一个名字而不复用 [`is_excluded_path`]**：那条判据的**语义**确实一样，
/// 但**名字**说的是"被排除"——而本函数的调用方问的是"是不是某个已登记程序根的
/// 子路径"（源目录树的 `is_program` 标记、D264）。复用会让两处读起来像同一件事，
/// 而它们分属不同的域（排除是**视图级软隐藏**，程序根是**身份**）。
///
/// 语义相同这件事由单测**逐条钉住**（`single_and_multi_prefix_agree`），
/// 因此两份函数不会漂移。
pub fn is_under_any_prefix(relative_path: &str, prefixes: &[String]) -> bool {
    prefixes
        .iter()
        .any(|prefix| is_under_prefix(relative_path, prefix))
}

/// 过滤掉被排除的相对路径（目录树构建前使用；纯函数，便于单测）。
pub fn retain_visible_paths(paths: Vec<String>, prefixes: &[String]) -> Vec<String> {
    if prefixes.is_empty() {
        return paths;
    }
    paths
        .into_iter()
        .filter(|p| !is_excluded_path(p, prefixes))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefix_match_covers_self_and_descendants_only() {
        let prefixes = vec!["a/b".to_string()];
        assert!(is_excluded_path("a/b", &prefixes));
        assert!(is_excluded_path("a/b/c.jpg", &prefixes));
        assert!(is_excluded_path("a/b/c/d.jpg", &prefixes));
        // 同前缀但不同层级：`a/bc` 不是 `a/b` 的后代（这正是必须比对分隔符的原因）
        assert!(!is_excluded_path("a/bc", &prefixes));
        assert!(!is_excluded_path("a", &prefixes));
        assert!(!is_excluded_path("ab", &prefixes));
    }

    #[test]
    fn wildcard_characters_are_literal() {
        // 相对路径里的 `%`/`_` 是普通字符，不是通配符（SQL 侧用 substr 比对，Rust 侧同理）
        let prefixes = vec!["a%_b".to_string()];
        assert!(is_excluded_path("a%_b/x.jpg", &prefixes));
        assert!(!is_excluded_path("aXb/x.jpg", &prefixes));
    }

    #[test]
    fn retain_filters_descendants_and_keeps_siblings() {
        let paths = vec![
            "a/b/x.jpg".to_string(),
            "a/bc/y.jpg".to_string(),
            "a/b".to_string(),
            "z.jpg".to_string(),
        ];
        let kept = retain_visible_paths(paths, &["a/b".to_string()]);
        assert_eq!(kept, vec!["a/bc/y.jpg".to_string(), "z.jpg".to_string()]);
    }

    #[test]
    fn retain_without_exclusions_is_identity() {
        let paths = vec!["a/b/x.jpg".to_string(), "z.jpg".to_string()];
        assert_eq!(retain_visible_paths(paths.clone(), &[]), paths);
    }

    /// 单前缀版本与多前缀版本必须**逐条一致**（否则两处会漂移）。
    #[test]
    fn single_prefix_judgement_matches_the_multi_prefix_one() {
        let prefixes = vec!["a/b".to_string(), "c".to_string()];
        for path in ["a/b", "a/b/c", "a/bc", "c", "c/d", "d", ""] {
            let multi = is_excluded_path(path, &prefixes);
            let single = prefixes.iter().any(|p| is_under_prefix(path, p));
            assert_eq!(multi, single, "{path} 的两种判据必须一致");
        }
        // 直接钉住单前缀的边界语义。
        assert!(is_under_prefix("a/b", "a/b"));
        assert!(is_under_prefix("a/b/c", "a/b"));
        assert!(!is_under_prefix("a/bc", "a/b"));
    }

    /// **程序根**那条判据（`is_under_any_prefix`）与**排除**那条（`is_excluded_path`）
    /// 必须逐条一致——它们是**同一条前缀语义**，只是分属不同的域。
    #[test]
    fn single_and_multi_prefix_agree() {
        let prefixes = vec!["a/b".to_string(), "c".to_string()];
        for path in ["a/b", "a/b/c", "a/b/c/d", "a/bc", "c", "c/d", "d", ""] {
            assert_eq!(
                is_under_any_prefix(path, &prefixes),
                is_excluded_path(path, &prefixes),
                "{path} 的两条判据必须一致"
            );
        }
        // 空前缀集 = 一律不命中。
        assert!(!is_under_any_prefix("a/b", &[]));
    }
}
