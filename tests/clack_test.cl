// SPDX-License-Identifier: Apache-2.0
// Standalone Clack unit tests for Hornet Nostr helpers.

#[path = "../native/hornet_nostr.cl"]
mod hornet_nostr;

fn main() {
    assert!(hornet_nostr::is_hex("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", 64));
    assert!(!hornet_nostr::is_hex("zzzz", 64));
    assert!(!hornet_nostr::is_hex("0123", 64));

    assert_eq!(hornet_nostr::relay_http_origin("wss://relay.example.com/"), "https://relay.example.com");
    assert_eq!(hornet_nostr::relay_http_origin("relay.example.com/ws"), "https://relay.example.com");
    assert_eq!(hornet_nostr::relay_http_origin("ws://127.0.0.1:3000/"), "http://127.0.0.1:3000");
    assert_eq!(hornet_nostr::relay_ws_url("https://relay.example.com/path"), "wss://relay.example.com");

    assert!(hornet_nostr::is_same_origin("https://relay.example.com/media/abc.png", "wss://relay.example.com"));
    assert!(!hornet_nostr::is_same_origin("https://evil.example.org/media/abc.png", "wss://relay.example.com"));

    // Verify FNV-1a base36 5-char sidebar row code determinism & length
    let code = hornet_nostr::sidebar_row_code("general");
    assert_eq!(code.len(), 5);
    assert_eq!(hornet_nostr::sidebar_row_code("general"), code);
    assert_ne!(hornet_nostr::sidebar_row_code("general"), hornet_nostr::sidebar_row_code("announcements"));

    assert_eq!(hornet_nostr::json_escape("a\"b\nc"), "\"a\\\"b\\nc\"");
    println!("clack_test: ALL PASSED (general={})", code);
}
