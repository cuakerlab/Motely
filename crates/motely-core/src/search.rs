/// CJK 字符判断：覆盖常用中日韩统一表意文字与扩展区
fn is_cjk(c: char) -> bool {
    matches!(
        c as u32,
        0x4E00..=0x9FFF
            | 0x3400..=0x4DBF
            | 0x20000..=0x2A6DF
            | 0xF900..=0xFAFF
            | 0x3040..=0x30FF
            | 0xAC00..=0xD7AF
    )
}

/// 将文本做 CJK 单字空格化，方便 SQLite FTS5 `unicode61` 对 1~N 字中文实现零词典子串命中
pub fn tokenize_cjk(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    let mut prev_space = true;
    for ch in input.chars() {
        if is_cjk(ch) {
            if !prev_space {
                out.push(' ');
            }
            out.push(ch);
            out.push(' ');
            prev_space = true;
        } else {
            out.push(ch);
            prev_space = ch.is_whitespace();
        }
    }
    out.trim().to_string()
}

/// 解析后的检索语法结构
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ParsedSearchQuery {
    pub tags: Vec<String>,
    pub notebook: Option<String>,
    pub has_image: bool,
    pub has_file: bool,
    pub pinned_only: bool,
    pub text: String,
}

impl ParsedSearchQuery {
    pub fn has_filters(&self) -> bool {
        !self.tags.is_empty()
            || self.notebook.is_some()
            || self.has_image
            || self.has_file
            || self.pinned_only
    }
}

/// 解析过滤语法：`#标签`、`in:笔记本`、`has:image`、`has:file`、`is:pinned`
pub fn parse_search_query(raw: &str) -> ParsedSearchQuery {
    let mut out = ParsedSearchQuery::default();
    let mut text_parts = Vec::new();

    for tok in raw.split_whitespace() {
        if let Some(tag) = tok.strip_prefix('#') {
            if !tag.is_empty() {
                out.tags.push(tag.to_string());
                continue;
            }
        }
        if let Some(nb) = tok.strip_prefix("in:") {
            if !nb.is_empty() {
                out.notebook = Some(nb.to_string());
                continue;
            }
        }
        match tok {
            "has:image" => {
                out.has_image = true;
                continue;
            }
            "has:file" => {
                out.has_file = true;
                continue;
            }
            "is:pinned" => {
                out.pinned_only = true;
                continue;
            }
            _ => {}
        }
        let cleaned = tok.replace('"', "");
        if !cleaned.is_empty() {
            text_parts.push(cleaned);
        }
    }

    out.text = text_parts.join(" ");
    out
}

/// 构建 FTS5 查询串：连续中文转短语匹配 `"密 码"`，英文/数字保留词项
pub fn build_fts_query(raw: &str) -> String {
    let mut terms: Vec<String> = Vec::new();
    for token in raw.split_whitespace() {
        let mut cjk_buf: Vec<char> = Vec::new();
        let mut ascii_buf = String::new();

        let flush_cjk = |buf: &mut Vec<char>, out: &mut Vec<String>| {
            if !buf.is_empty() {
                let spaced: Vec<String> = buf.iter().map(|c| c.to_string()).collect();
                if spaced.len() == 1 {
                    out.push(spaced[0].clone());
                } else {
                    out.push(format!("\"{}\"", spaced.join(" ")));
                }
                buf.clear();
            }
        };
        let flush_ascii = |buf: &mut String, out: &mut Vec<String>| {
            if !buf.is_empty() {
                let cleaned: String = buf
                    .chars()
                    .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
                    .collect();
                if !cleaned.is_empty() {
                    out.push(format!("\"{cleaned}\"*"));
                }
                buf.clear();
            }
        };

        for ch in token.chars() {
            if is_cjk(ch) {
                flush_ascii(&mut ascii_buf, &mut terms);
                cjk_buf.push(ch);
            } else {
                flush_cjk(&mut cjk_buf, &mut terms);
                ascii_buf.push(ch);
            }
        }
        flush_cjk(&mut cjk_buf, &mut terms);
        flush_ascii(&mut ascii_buf, &mut terms);
    }
    terms.join(" ")
}

/// 按段落/标题切块并记录 1-based 起始行号，自动跳过 ```secret:...``` 保险库引用块
pub fn split_blocks(body_md: &str) -> Vec<(i64, String, String)> {
    let mut blocks = Vec::new();
    let mut current_heading = String::new();
    let mut buf: Vec<&str> = Vec::new();
    let mut start_line: i64 = 1;
    let mut in_secret = false;
    let mut in_fence = false;

    let flush = |blocks: &mut Vec<(i64, String, String)>,
                 buf: &mut Vec<&str>,
                 start_line: i64,
                 heading: &str| {
        if !buf.is_empty() {
            let text = buf.join("\n").trim().to_string();
            if !text.is_empty() {
                blocks.push((start_line, heading.to_string(), text));
            }
            buf.clear();
        }
    };

    for (idx, line) in body_md.lines().enumerate() {
        let line_no = (idx as i64) + 1;
        let trimmed = line.trim();

        if trimmed.starts_with("```") {
            if !in_fence {
                in_fence = true;
                in_secret = trimmed.starts_with("```secret:");
                if !in_secret && buf.is_empty() {
                    start_line = line_no;
                }
                if !in_secret {
                    buf.push(line);
                }
            } else {
                if !in_secret {
                    buf.push(line);
                    flush(&mut blocks, &mut buf, start_line, &current_heading);
                }
                in_fence = false;
                in_secret = false;
            }
            continue;
        }

        if in_secret {
            continue;
        }
        if in_fence {
            buf.push(line);
            continue;
        }

        if trimmed.is_empty() {
            flush(&mut blocks, &mut buf, start_line, &current_heading);
            continue;
        }

        if trimmed.starts_with('#') && trimmed.chars().take_while(|c| *c == '#').count() <= 6 {
            let after_hashes = trimmed.trim_start_matches('#');
            if after_hashes.starts_with(' ') || after_hashes.is_empty() {
                flush(&mut blocks, &mut buf, start_line, &current_heading);
                current_heading = after_hashes.trim().to_string();
                blocks.push((line_no, current_heading.clone(), current_heading.clone()));
                continue;
            }
        }

        if buf.is_empty() {
            start_line = line_no;
        }
        buf.push(line);
    }

    flush(&mut blocks, &mut buf, start_line, &current_heading);
    blocks
}

/// 从未上锁的 Markdown 正文中提取 `#标签`（跳过代码块）
pub fn extract_tags(body_md: &str) -> Vec<String> {
    let mut tags = std::collections::BTreeSet::new();
    let mut in_fence = false;

    for line in body_md.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let chars: Vec<char> = line.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            if chars[i] == '#' && (i == 0 || chars[i - 1].is_whitespace()) {
                let mut j = i + 1;
                while j < chars.len()
                    && (chars[j].is_alphanumeric() || chars[j] == '_' || chars[j] == '-')
                {
                    j += 1;
                }
                if j > i + 1 {
                    let tag: String = chars[i + 1..j].iter().collect();
                    tags.insert(tag);
                    i = j;
                    continue;
                }
            }
            i += 1;
        }
    }

    tags.into_iter().collect()
}
