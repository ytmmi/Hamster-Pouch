//! 自然数排序（类似 Windows Explorer / 漫画阅读器常规翻页顺序）。
//!
//! 例如：`["1.jpg", "2.jpg", "10.jpg", "02.jpg"]` → `["02.jpg", "1.jpg", "2.jpg", "10.jpg"]`
//! （数值相等时按前导零长度与字典序稳定决胜）。

use std::cmp::Ordering;

/// 对两个字符串进行大小写不敏感的自然排序比较。
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let mut ia = a.chars().peekable();
    let mut ib = b.chars().peekable();

    loop {
        match (ia.peek(), ib.peek()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(&ca), Some(&cb)) => {
                if ca.is_ascii_digit() && cb.is_ascii_digit() {
                    let mut da = String::new();
                    while let Some(&c) = ia.peek() {
                        if c.is_ascii_digit() {
                            da.push(c);
                            ia.next();
                        } else {
                            break;
                        }
                    }
                    let mut db = String::new();
                    while let Some(&c) = ib.peek() {
                        if c.is_ascii_digit() {
                            db.push(c);
                            ib.next();
                        } else {
                            break;
                        }
                    }
                    let ta = da.trim_start_matches('0');
                    let tb = db.trim_start_matches('0');
                    let ord = ta.len().cmp(&tb.len()).then_with(|| ta.cmp(tb));
                    if ord != Ordering::Equal {
                        return ord;
                    }
                    // 数值相同：前导零更多的排在前面（稳定且可预测）。
                    let lead_ord = db.len().cmp(&da.len());
                    if lead_ord != Ordering::Equal {
                        return lead_ord;
                    }
                } else {
                    let la = ca.to_ascii_lowercase();
                    let lb = cb.to_ascii_lowercase();
                    let ord = la.cmp(&lb);
                    if ord != Ordering::Equal {
                        return ord;
                    }
                    ia.next();
                    ib.next();
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sorts_chapter_and_page_numbers_naturally() {
        let mut items = vec![
            "ch10/2.jpg",
            "ch2/10.jpg",
            "ch2/1.jpg",
            "ch1/001.jpg",
            "ch1/2.jpg",
        ];
        items.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(
            items,
            vec![
                "ch1/001.jpg",
                "ch1/2.jpg",
                "ch2/1.jpg",
                "ch2/10.jpg",
                "ch10/2.jpg",
            ]
        );
    }
}
