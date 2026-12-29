// SPDX-License-Identifier: Apache-2.0
// Pure Clack Nostr & Buzz protocol helpers for Hornet.

pub fn is_hex(s: String, expected_len: i64) -> bool {
    if (s.len() as i64) != expected_len { return false; }
    for ch in s.chars() {
        let ok = (ch >= '0' && ch <= '9')
            || (ch >= 'a' && ch <= 'f')
            || (ch >= 'A' && ch <= 'F');
        if !ok { return false; }
    }
    true
}

// Normalize a relay URL to its HTTPS origin for NIP-11 / HTTP / Blossom requests.
pub fn relay_http_origin(raw: String) -> String {
    let trimmed = raw.trim();
    if trimmed == "" { return ""; }
    let mut url = trimmed;
    if url.starts_with("wss://") {
        url = "https://" + url.slice(6, url.len());
    } else if url.starts_with("ws://") {
        url = "http://" + url.slice(5, url.len());
    } else if !url.starts_with("https://") && !url.starts_with("http://") {
        url = "https://" + url;
    }
    while url.ends_with("/") {
        url = url.slice(0, url.len() - 1);
    }
    // Strip path/query if present after scheme://host[:port]
    let scheme_end = if url.starts_with("https://") { 8 } else { 7 };
    let rest = url.slice(scheme_end, url.len());
    let mut slash: i64 = -1;
    let mut i: i64 = 0;
    for ch in rest.chars() {
        if ch == '/' || ch == '?' || ch == '#' {
            slash = i;
            break;
        }
        i = i + 1;
    }
    if slash >= 0 {
        return url.slice(0, (scheme_end as usize) + (slash as usize));
    }
    url
}

pub fn relay_ws_url(raw: String) -> String {
    let origin = relay_http_origin(raw);
    if origin.starts_with("https://") {
        return "wss://" + origin.slice(8, origin.len());
    }
    if origin.starts_with("http://") {
        return "ws://" + origin.slice(7, origin.len());
    }
    ""
}

pub fn is_same_origin(target: String, relay_http: String) -> bool {
    let a = relay_http_origin(target).to_lowercase();
    let b = relay_http_origin(relay_http).to_lowercase();
    a != "" && a == b
}

// Wire-compatible FNV-1a 32-bit -> 5-char base36 sidebar row code
// (matches Buzz Desktop sidebar-order plugin and web clients).
pub fn sidebar_row_code(key: String) -> String {
    let mut hash: u64 = 2166136261;
    for b in key.bytes() {
        hash = (hash ^ (b as u64)) & 4294967295;
        hash = (hash * 16777619) & 4294967295;
    }
    let modulo: u64 = 60466176; // 36^5
    let mut n: u64 = hash % modulo;
    let alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
    let mut digits: Vec<String> = Vec::new();
    let mut count: i64 = 0;
    while count < 5 {
        let d = (n % 36) as usize;
        digits.push(alphabet.slice(d, d + 1));
        n = n / 36;
        count = count + 1;
    }
    let mut out = String::new();
    let mut idx: i64 = 4;
    while idx >= 0 {
        out.push_str(digits[idx as usize].clone());
        idx = idx - 1;
    }
    out
}

pub fn json_escape(s: String) -> String {
    let mut out = String::new();
    out.push_str("\"");
    for ch in s.chars() {
        if ch == '"' { out.push_str("\\\""); }
        else if ch == '\\' { out.push_str("\\\\"); }
        else if ch == '\n' { out.push_str("\\n"); }
        else if ch == '\r' { out.push_str("\\r"); }
        else if ch == '\t' { out.push_str("\\t"); }
        else {
            let code = ch as i64;
            if code >= 0 && code < 32 {
                out.push_str(format!("\\u{:04x}", code));
            } else {
                out.push_str(format!("{}", ch));
            }
        }
    }
    out.push_str("\"");
    out
}
