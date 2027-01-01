//! The line format that contact and calendar files share (RFC 5545, section 3.1).

pub fn filled(text: String) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

/// Whole lines: a line that starts with a space goes on with the last one, and so does the line
/// after a quoted-printable one that ends with `=`.
pub fn lines(raw: &[u8]) -> Vec<Vec<u8>> {
    let raw = raw.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(raw);
    let mut lines = Vec::<Vec<u8>>::new();
    for line in raw.split(|&byte| byte == b'\n') {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        match (lines.last_mut(), line.first()) {
            (Some(last), _) if last.ends_with(b"=") && is_quoted(last) => {
                last.pop();
                last.extend(line);
            }
            (Some(last), Some(b' ' | b'\t')) => last.extend(&line[1..]),
            _ => lines.push(line.to_vec()),
        }
    }
    lines
}

/// Asked again for each line that goes on, so it looks only at a head of a usual length.
fn is_quoted(line: &[u8]) -> bool {
    let line = &line[..line.len().min(1000)];
    let head = &line[..value_start(line).unwrap_or(0)];
    let head = String::from_utf8_lossy(head).to_uppercase();
    head.contains("QUOTED-PRINTABLE")
}

/// The colon before the value. A parameter in quotes may hold one as well.
pub fn value_start(line: &[u8]) -> Option<usize> {
    let mut quoted = false;
    line.iter().position(|&byte| {
        quoted ^= byte == b'"';
        byte == b':' && !quoted
    })
}

/// Split at a separator that has no backslash before it, and take the backslashes away.
pub fn split(value: &str, separator: Option<char>) -> Vec<String> {
    let mut parts = vec![String::new()];
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        let c = match c {
            '\\' => match chars.next() {
                Some('n' | 'N') => '\n',
                Some(c) => c,
                None => break,
            },
            c if Some(c) == separator => {
                parts.push(String::new());
                continue;
            }
            c => c,
        };
        if let Some(part) = parts.last_mut() {
            part.push(c);
        }
    }
    parts
}

/// A line has at most 75 bytes. The rest goes on after a space.
pub fn fold(file: &mut String, line: &str) {
    let mut width = 0;
    for c in line.chars() {
        if width + c.len_utf8() > 74 {
            file.push_str("\r\n ");
            width = 1;
        }
        file.push(c);
        width += c.len_utf8();
    }
    file.push_str("\r\n");
}

/// The other way round: text that cannot end its value or its line.
pub fn escape(text: &str) -> String {
    let text = text.replace('\\', "\\\\").replace(',', "\\,");
    let text = text.replace(';', "\\;").replace("\r\n", "\n");
    text.replace(['\r', '\n'], "\\n")
}
