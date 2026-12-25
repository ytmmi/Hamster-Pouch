//! 图书阅读器：**全书关键词检索**（`book.search`）。
//!
//! 游标口径与 `book.content` / `book.toc` 完全一致：
//! - `txt`：字符偏移（流式按窗口扫描，绝不整本进内存）；
//! - `md` / `markdown`：顶层块序号；
//! - `epub`：spine 章节序号；
//! - `pdf`：版式位图无文字流，优雅返回空数组。

use super::prelude::*;
use super::source::{BookSource, resolve_book_source, run_book_io};

const DEFAULT_LIMIT: usize = 50;
const MAX_LIMIT: usize = 200;
const EXCERPT_RADIUS_CHARS: usize = 28;
const MAX_TEXT_WINDOWS: usize = 512;

fn make_excerpt(haystack: &str, match_start_byte: usize, match_end_byte: usize) -> String {
    let prefix_chars: Vec<char> = haystack[..match_start_byte].chars().collect();
    let matched: String = haystack[match_start_byte..match_end_byte].to_string();
    let suffix_chars: Vec<char> = haystack[match_end_byte..].chars().collect();

    let p_start = prefix_chars.len().saturating_sub(EXCERPT_RADIUS_CHARS);
    let s_end = suffix_chars.len().min(EXCERPT_RADIUS_CHARS);

    let mut out = String::new();
    if p_start > 0 {
        out.push('…');
    }
    for ch in &prefix_chars[p_start..] {
        out.push(if *ch == '\n' || *ch == '\r' { ' ' } else { *ch });
    }
    out.push_str(&matched);
    for ch in &suffix_chars[..s_end] {
        out.push(if *ch == '\n' || *ch == '\r' { ' ' } else { *ch });
    }
    if s_end < suffix_chars.len() {
        out.push('…');
    }
    out
}

fn find_chapter_title(toc: &[hp_book::TocEntry], cursor_val: usize) -> Option<String> {
    let mut best: Option<&str> = None;
    for entry in toc {
        if let Ok(c) = entry.cursor.parse::<usize>()
            && c <= cursor_val
            && !entry.title.trim().is_empty()
        {
            best = Some(entry.title.as_str());
        }
    }
    best.map(str::to_string)
}

fn collect_block_plain(block: &hp_book::BookBlock, out: &mut String) {
    match block {
        hp_book::BookBlock::Heading { spans, .. } | hp_book::BookBlock::Paragraph { spans } => {
            for s in spans {
                out.push_str(&s.text);
            }
        }
        hp_book::BookBlock::CodeBlock { text, .. } => {
            out.push_str(text);
        }
        hp_book::BookBlock::BlockQuote { blocks, .. }
        | hp_book::BookBlock::Footnote { blocks, .. }
        | hp_book::BookBlock::Comment { blocks, .. } => {
            for b in blocks {
                collect_block_plain(b, out);
                out.push(' ');
            }
        }
        hp_book::BookBlock::List { items, .. } => {
            for item in items {
                for b in &item.blocks {
                    collect_block_plain(b, out);
                    out.push(' ');
                }
            }
        }
        hp_book::BookBlock::Table { head, rows, .. } => {
            for cell in head {
                for s in cell {
                    out.push_str(&s.text);
                }
                out.push(' ');
            }
            for row in rows {
                for cell in row {
                    for s in cell {
                        out.push_str(&s.text);
                    }
                    out.push(' ');
                }
            }
        }
        hp_book::BookBlock::DefinitionList { items } => {
            for def in items {
                for s in &def.term {
                    out.push_str(&s.text);
                }
                out.push(' ');
                for group in &def.definitions {
                    for b in group {
                        collect_block_plain(b, out);
                        out.push(' ');
                    }
                }
            }
        }
        hp_book::BookBlock::Figure { caption, .. } => {
            for s in caption {
                out.push_str(&s.text);
            }
        }
        hp_book::BookBlock::Image { .. }
        | hp_book::BookBlock::Rule
        | hp_book::BookBlock::PageBreak => {}
    }
}

fn collect_all_blocks_plain(blocks: &[hp_book::BookBlock]) -> String {
    let mut out = String::new();
    for b in blocks {
        collect_block_plain(b, &mut out);
        out.push('\n');
    }
    out
}

fn search_in_text(
    text: &str,
    query_lower: &str,
    base_char_offset: usize,
    toc: &[hp_book::TocEntry],
    limit: usize,
    hits: &mut Vec<BookSearchHit>,
) {
    if query_lower.is_empty() || hits.len() >= limit {
        return;
    }
    let lowered = text.to_lowercase();
    let mut pos = 0usize;
    while hits.len() < limit && pos <= lowered.len() {
        let Some(rel) = lowered[pos..].find(query_lower) else {
            break;
        };
        let byte_start = pos + rel;
        let byte_end = (byte_start + query_lower.len()).min(lowered.len());
        let char_offset = base_char_offset + lowered[..byte_start].chars().count();
        let excerpt = if lowered.len() == text.len()
            && text.is_char_boundary(byte_start)
            && text.is_char_boundary(byte_end)
        {
            make_excerpt(text, byte_start, byte_end)
        } else {
            make_excerpt(&lowered, byte_start, byte_end)
        };
        hits.push(BookSearchHit {
            cursor: char_offset.to_string(),
            excerpt,
            chapter_title: find_chapter_title(toc, char_offset),
        });
        pos = byte_end.max(pos + 1);
    }
}

pub(crate) fn search_book_by_media_type(
    media_type: MediaType,
    src_path: &Path,
    ext: &str,
    hash: &str,
    query: &str,
    limit: usize,
) -> HpResult<Vec<BookSearchHit>> {
    let trimmed = query.trim();
    if trimmed.is_empty() || media_type == MediaType::Pdf {
        return Ok(Vec::new());
    }
    let cap = limit.clamp(1, MAX_LIMIT);
    let query_lower = trimmed.to_lowercase();
    let mut hits = Vec::new();

    match ext {
        "epub" => {
            let toc = hp_book::read_epub_toc(src_path).unwrap_or_default();
            let first = match hp_book::read_epub_section(src_path, 0) {
                Ok(r) => r,
                Err(_) => return Ok(Vec::new()),
            };
            let section_total = first.section_count;
            for sec_idx in 0..section_total {
                if hits.len() >= cap {
                    break;
                }
                let read = if sec_idx == 0 {
                    first.clone()
                } else {
                    match hp_book::read_epub_section(src_path, sec_idx) {
                        Ok(r) => r,
                        Err(_) => continue,
                    }
                };
                let plain = collect_all_blocks_plain(&read.blocks);
                let lowered = plain.to_lowercase();
                if let Some(byte_start) = lowered.find(&query_lower) {
                    let byte_end = (byte_start + query_lower.len()).min(lowered.len());
                    let excerpt = if lowered.len() == plain.len()
                        && plain.is_char_boundary(byte_start)
                        && plain.is_char_boundary(byte_end)
                    {
                        make_excerpt(&plain, byte_start, byte_end)
                    } else {
                        make_excerpt(&lowered, byte_start, byte_end)
                    };
                    let chapter_title = find_chapter_title(&toc, sec_idx as usize).or_else(|| {
                        if read.title.trim().is_empty() {
                            None
                        } else {
                            Some(read.title.clone())
                        }
                    });
                    hits.push(BookSearchHit {
                        cursor: sec_idx.to_string(),
                        excerpt,
                        chapter_title,
                    });
                }
            }
        }
        "md" | "markdown" => {
            let decoded = hp_book::decode_file_head(src_path, usize::MAX)?;
            let read = hp_book::blocks_from_markdown(&decoded.text, src_path.parent());
            let toc = hp_book::markdown_toc(&read.blocks);
            for (idx, block) in read.blocks.iter().enumerate() {
                if hits.len() >= cap {
                    break;
                }
                let mut plain = String::new();
                collect_block_plain(block, &mut plain);
                let lowered = plain.to_lowercase();
                if let Some(byte_start) = lowered.find(&query_lower) {
                    let byte_end = (byte_start + query_lower.len()).min(lowered.len());
                    let excerpt = if lowered.len() == plain.len()
                        && plain.is_char_boundary(byte_start)
                        && plain.is_char_boundary(byte_end)
                    {
                        make_excerpt(&plain, byte_start, byte_end)
                    } else {
                        make_excerpt(&lowered, byte_start, byte_end)
                    };
                    hits.push(BookSearchHit {
                        cursor: idx.to_string(),
                        excerpt,
                        chapter_title: find_chapter_title(&toc, idx),
                    });
                }
            }
        }
        _ => {
            let mut toc = Vec::new();
            let _ = hp_book::text_toc_stream(src_path, |e| toc.push(e));
            let mut offset = 0u32;
            for _ in 0..MAX_TEXT_WINDOWS {
                if hits.len() >= cap {
                    break;
                }
                let page = hp_book::read_text_page_window(
                    src_path,
                    offset,
                    hp_book::TEXT_PAGE_CHARS,
                    Some(hash),
                )?;
                if page.text.is_empty() {
                    break;
                }
                search_in_text(
                    &page.text,
                    &query_lower,
                    offset as usize,
                    &toc,
                    cap,
                    &mut hits,
                );
                match page.next_offset {
                    Some(next) if next > offset => offset = next,
                    _ => break,
                }
            }
        }
    }

    Ok(hits)
}

/// `book.search`：全书关键词检索（支持 txt / md / epub；pdf 优雅返回空数组）。
#[tauri::command]
pub(crate) async fn book_search(
    repo_id: String,
    file_id: String,
    query: String,
    limit: Option<u32>,
    state: State<'_, AppState>,
) -> ApiAsync<Vec<BookSearchHit>> {
    let outcome = async {
        if query.trim().is_empty() {
            return Ok(Vec::new());
        }
        let Some(source) = resolve_book_source(&state, &repo_id, &file_id)? else {
            return Ok(Vec::new());
        };
        let BookSource {
            src_path,
            media_type,
            hash,
            ext,
            ..
        } = source;
        let max_hits = limit.map_or(DEFAULT_LIMIT, |v| v as usize);
        run_book_io("全书检索", move || {
            search_book_by_media_type(media_type, &src_path, &ext, &hash, &query, max_hits)
        })
        .await
    }
    .await;
    api_async(api_from_hp(outcome))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp_file(name: &str, content: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "hp_book_search_{}_{}_{name}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        let mut f = std::fs::File::create(&path).expect("create temp file");
        f.write_all(content.as_bytes()).expect("write temp file");
        path
    }

    #[test]
    fn empty_query_returns_empty() {
        let path = temp_file("empty.txt", "Hello world");
        let hits = search_book_by_media_type(MediaType::Text, &path, "txt", "h1", "   ", 10)
            .expect("search");
        let _ = std::fs::remove_file(&path);
        assert!(hits.is_empty());
    }

    #[test]
    fn text_search_is_case_insensitive_and_respects_limit() {
        let path = temp_file(
            "novel.txt",
            "第一章 启程\nThe Hero arrived.\nAnother hero appeared.\nThird HERO left.\n",
        );
        let hits = search_book_by_media_type(MediaType::Text, &path, "txt", "h2", "hero", 2)
            .expect("search");
        let _ = std::fs::remove_file(&path);
        assert_eq!(hits.len(), 2);
        assert!(hits[0].excerpt.to_lowercase().contains("hero"));
        assert!(hits[1].excerpt.to_lowercase().contains("hero"));
    }

    #[test]
    fn markdown_search_returns_block_cursor_and_heading() {
        let path = temp_file(
            "doc.md",
            "# Chapter One\n\nSome intro paragraph.\n\nA needle in this block.\n",
        );
        let hits = search_book_by_media_type(MediaType::Text, &path, "md", "h3", "needle", 10)
            .expect("search");
        let _ = std::fs::remove_file(&path);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].chapter_title.as_deref(), Some("Chapter One"));
        assert!(hits[0].excerpt.contains("needle"));
    }
}
