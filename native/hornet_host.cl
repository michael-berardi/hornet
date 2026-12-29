// SPDX-License-Identifier: Apache-2.0
// Clack native host for Hornet: Bezel lifecycle, local state store, and plugin registry.

#[axiom] extern "C" fn hornet_tighten_perms();

fn hornet_data_dir() -> String {
    let home = std::env::home_dir();
    if home == "" { return ""; }
    if std::env::os() == "macos" {
        return home + "/Library/Application Support/Hornet";
    }
    home + "/.local/share/hornet"
}

fn state_path() -> String { hornet_data_dir() + "/state.json" }
fn plugins_dir() -> String { hornet_data_dir() + "/plugins" }
fn plugins_registry_path() -> String { plugins_dir() + "/registry.json" }

fn buzz_registry_path() -> String {
    let home = std::env::home_dir();
    if home == "" { return ""; }
    if std::env::os() == "macos" {
        return home + "/Library/Application Support/xyz.block.buzz.desktop/profiles/default/registry.json";
    }
    home + "/.local/share/xyz.block.buzz.desktop/profiles/default/registry.json"
}

fn buzz_artifacts_dir() -> String {
    let home = std::env::home_dir();
    if home == "" { return ""; }
    if std::env::os() == "macos" {
        return home + "/Library/Application Support/xyz.block.buzz.desktop/profiles/default/artifacts";
    }
    home + "/.local/share/xyz.block.buzz.desktop/profiles/default/artifacts"
}

fn ensure_dirs() {
    let d = hornet_data_dir();
    if d != "" {
        let _ = std::fs::create_dir_all(d.clone());
        let _ = std::fs::create_dir_all(plugins_dir());
        unsafe { hornet_tighten_perms(); }
    }
}

fn write_atomic(path: String, content: String) -> bool {
    ensure_dirs();
    let tmp = path.clone() + ".tmp";
    if std::fs::write(tmp.clone(), content).is_err() {
        return false;
    }
    if std::fs::rename(tmp.clone(), path).is_err() {
        let _ = std::fs::remove_file(tmp);
        return false;
    }
    unsafe { hornet_tighten_perms(); }
    true
}

fn jstr(s: String) -> Json {
    std::json::parse(crate::hornet_nostr::json_escape(s)).unwrap()
}

fn jint(n: i64) -> Json {
    std::json::parse(format!("{}", n)).unwrap()
}

fn jbool(b: bool) -> Json {
    std::json::parse(if b { "true" } else { "false" }).unwrap()
}

fn json_str_field(obj: Json, key: String) -> String {
    let item = obj.get(key);
    if item.is_none() { return ""; }
    item.unwrap().as_str().unwrap_or("")
}

fn json_bool_field(obj: Json, key: String, fallback: bool) -> bool {
    let item = obj.get(key);
    if item.is_none() { return fallback; }
    item.unwrap().as_bool().unwrap_or(fallback)
}

fn json_i64_field(obj: Json, key: String, fallback: i64) -> i64 {
    let item = obj.get(key);
    if item.is_none() { return fallback; }
    item.unwrap().as_i64().unwrap_or(fallback)
}

fn default_state_json() -> String {
    "{\"communities\":[],\"activeCommunityId\":null,\"drafts\":{},\"settings\":{\"theme\":\"system\",\"accent\":\"amber\",\"density\":\"comfortable\",\"notifications\":true,\"sounds\":true,\"language\":\"auto\"},\"seen\":{}}"
}

fn read_state_json() -> Json {
    let raw = std::fs::read_to_string(state_path()).unwrap_or(default_state_json());
    let parsed = std::json::parse(raw);
    if parsed.is_ok() { return parsed.unwrap(); }
    std::json::parse(default_state_json()).unwrap()
}

fn save_state_json(val: Json) -> bool {
    write_atomic(state_path(), std::json::stringify(val))
}

fn handle_store(payload: String) -> String {
    let parsed = std::json::parse(payload);
    if parsed.is_err() { return "!invalid store payload"; }
    let req = parsed.unwrap();
    let action = json_str_field(req.clone(), "action");

    if action == "load" {
        let state = read_state_json();
        return std::json::stringify(state);
    }

    if action == "saveCommunities" {
        let mut state = read_state_json();
        let comms = req.get("communities");
        if comms.is_some() {
            state.set("communities", comms.unwrap());
        }
        let active = req.get("activeCommunityId");
        if active.is_some() {
            state.set("activeCommunityId", active.unwrap());
        }
        if !save_state_json(state) { return "!failed to persist communities"; }
        return "{\"ok\":true}";
    }

    if action == "saveSettings" {
        let mut state = read_state_json();
        let settings = req.get("settings");
        if settings.is_some() {
            state.set("settings", settings.unwrap());
        }
        if !save_state_json(state) { return "!failed to persist settings"; }
        return "{\"ok\":true}";
    }

    if action == "saveDraft" {
        let key = json_str_field(req.clone(), "key");
        let text = json_str_field(req.clone(), "text");
        if key == "" { return "!missing draft key"; }
        let mut state = read_state_json();
        let mut drafts = state.get("drafts").unwrap_or(std::json::parse("{}").unwrap());
        if text == "" {
            drafts.remove(key);
        } else {
            drafts.set(key, jstr(text));
        }
        state.set("drafts", drafts);
        if !save_state_json(state) { return "!failed to persist draft"; }
        return "{\"ok\":true}";
    }

    if action == "mergeSeen" {
        let community = json_str_field(req.clone(), "community");
        let entries_opt = req.get("entries");
        if community == "" || entries_opt.is_none() { return "!missing seen merge fields"; }
        let entries = entries_opt.unwrap();
        let mut state = read_state_json();
        let mut seen = state.get("seen").unwrap_or(std::json::parse("{}").unwrap());
        let mut comm_seen = seen.get(community.clone()).unwrap_or(std::json::parse("{}").unwrap());
        for k in entries.keys() {
            let incoming = json_i64_field(entries.clone(), k.clone(), 0);
            let existing = json_i64_field(comm_seen.clone(), k.clone(), 0);
            if incoming > existing {
                comm_seen.set(k, jint(incoming));
            }
        }
        seen.set(community, comm_seen.clone());
        state.set("seen", seen);
        let _ = save_state_json(state);
        return "{\"merged\":" + std::json::stringify(comm_seen) + "}";
    }

    "!unknown store action"
}

fn default_plugins_json() -> String {
    "{\"version\":1,\"installed\":{}}"
}

fn read_plugins_registry() -> Json {
    let raw = std::fs::read_to_string(plugins_registry_path()).unwrap_or(default_plugins_json());
    let parsed = std::json::parse(raw);
    if parsed.is_ok() { return parsed.unwrap(); }
    std::json::parse(default_plugins_json()).unwrap()
}

fn save_plugins_registry(reg: Json) -> bool {
    write_atomic(plugins_registry_path(), std::json::stringify(reg))
}

fn build_plugin_list_json() -> String {
    let reg = read_plugins_registry();
    let installed = reg.get("installed").unwrap_or(std::json::parse("{}").unwrap());
    let mut items = String::new();
    items.push_str("{\"plugins\":[");
    items.push_str("{\"id\":\"hornet.sidebar-order\",\"name\":\"Sidebar drag-and-drop order\",\"version\":\"1.0.0\",\"description\":\"Drag channels and direct messages in the sidebar to arrange them in your own order, synced across devices.\",\"source\":\"bundled\",\"builtin\":true,\"enabled\":true,\"apiVersion\":1}");
    for id in installed.keys() {
        let entry = installed.get(id.clone()).unwrap();
        let manifest = entry.get("manifest").unwrap_or(std::json::parse("{}").unwrap());
        let name = json_str_field(manifest.clone(), "name");
        let desc = json_str_field(manifest.clone(), "description");
        let enabled = json_bool_field(entry.clone(), "enabled", true);
        let sha = json_str_field(entry.clone(), "sha256");
        let source_url = json_str_field(entry.clone(), "sourceUrl");
        items.push_str(",{\"id\":");
        items.push_str(crate::hornet_nostr::json_escape(id.clone()));
        items.push_str(",\"name\":");
        items.push_str(crate::hornet_nostr::json_escape(if name == "" { id.clone() } else { name }));
        items.push_str(",\"version\":\"1.0.0\",\"description\":");
        items.push_str(crate::hornet_nostr::json_escape(desc));
        items.push_str(",\"source\":\"installed\",\"enabled\":");
        items.push_str(if enabled { "true" } else { "false" });
        items.push_str(",\"apiVersion\":1,\"sha256\":");
        items.push_str(crate::hornet_nostr::json_escape(sha));
        items.push_str(",\"sourceUrl\":");
        items.push_str(crate::hornet_nostr::json_escape(source_url));
        items.push_str("}");
    }
    items.push_str("]}");
    items
}

fn safe_plugin_id(id: String) -> bool {
    if id == "" || id.len() > 128 { return false; }
    if id.contains("..") || id.contains("/") || id.contains("\\") { return false; }
    true
}

fn handle_plugins(payload: String) -> String {
    let parsed = std::json::parse(payload);
    if parsed.is_err() { return "!invalid plugins payload"; }
    let req = parsed.unwrap();
    let action = json_str_field(req.clone(), "action");

    if action == "list" {
        return build_plugin_list_json();
    }

    if action == "setEnabled" {
        let id = json_str_field(req.clone(), "id");
        if !safe_plugin_id(id.clone()) { return "!invalid plugin id"; }
        if id == "hornet.sidebar-order" { return "{\"ok\":true}"; }
        let enabled = json_bool_field(req.clone(), "enabled", true);
        let mut reg = read_plugins_registry();
        let mut installed = reg.get("installed").unwrap_or(std::json::parse("{}").unwrap());
        let existing = installed.get(id.clone());
        if existing.is_none() { return "!plugin not found"; }
        let mut entry = existing.unwrap();
        entry.set("enabled", jbool(enabled));
        installed.set(id, entry);
        reg.set("installed", installed);
        if !save_plugins_registry(reg) { return "!failed to save plugin registry"; }
        return "{\"ok\":true}";
    }

    if action == "remove" {
        let id = json_str_field(req.clone(), "id");
        if !safe_plugin_id(id.clone()) { return "!invalid plugin id"; }
        let mut reg = read_plugins_registry();
        let mut installed = reg.get("installed").unwrap_or(std::json::parse("{}").unwrap());
        installed.remove(id.clone());
        reg.set("installed", installed);
        let _ = save_plugins_registry(reg);
        let _ = std::fs::remove_file(plugins_dir() + "/" + id + ".js");
        return "{\"ok\":true}";
    }

    if action == "readSource" {
        let id = json_str_field(req.clone(), "id");
        if !safe_plugin_id(id.clone()) { return "!invalid plugin id"; }
        let src = std::fs::read_to_string(plugins_dir() + "/" + id + ".js");
        if src.is_err() { return "!plugin source not found"; }
        return "{\"source\":" + crate::hornet_nostr::json_escape(src.unwrap()) + "}";
    }

    if action == "importFromBuzz" {
        let raw = std::fs::read_to_string(buzz_registry_path());
        if raw.is_err() {
            return "{\"imported\":[]}";
        }
        let parsed_buzz = std::json::parse(raw.unwrap());
        if parsed_buzz.is_err() { return "{\"imported\":[]}"; }
        let buzz_reg = parsed_buzz.unwrap();
        let buzz_installed_opt = buzz_reg.get("installed");
        if buzz_installed_opt.is_none() { return "{\"imported\":[]}"; }
        let buzz_installed = buzz_installed_opt.unwrap();

        let mut reg = read_plugins_registry();
        let mut installed = reg.get("installed").unwrap_or(std::json::parse("{}").unwrap());
        let mut imported_ids = String::new();
        imported_ids.push_str("{\"imported\":[");
        let mut first = true;

        for id in buzz_installed.keys() {
            if !safe_plugin_id(id.clone()) { continue; }
            let item = buzz_installed.get(id.clone()).unwrap();
            let sha = json_str_field(item.clone(), "current");
            if sha == "" { continue; }
            let candidate_base = buzz_artifacts_dir() + "/" + id.clone() + "/" + sha.clone();
            let mut code = String::new();
            let json_bundle = std::fs::read_to_string(candidate_base.clone() + ".json");
            if json_bundle.is_ok() {
                let parsed_bundle = std::json::parse(json_bundle.unwrap());
                if parsed_bundle.is_ok() {
                    let b = parsed_bundle.unwrap();
                    code = json_str_field(b.clone(), "code");
                    if code == "" { code = json_str_field(b.clone(), "source"); }
                    if code == "" {
                        let files_opt = b.get("files");
                        if files_opt.is_some() {
                            let f = files_opt.unwrap();
                            code = json_str_field(f.clone(), "plugin.js");
                            if code == "" { code = json_str_field(f, "index.js"); }
                        }
                    }
                }
            }
            if code == "" {
                let code_a = std::fs::read_to_string(candidate_base.clone() + "/plugin.js");
                if code_a.is_ok() { code = code_a.unwrap(); }
            }
            if code == "" {
                let code_b = std::fs::read_to_string(candidate_base + "/index.js");
                if code_b.is_ok() { code = code_b.unwrap(); }
            }
            if code == "" { continue; }
            ensure_dirs();
            let dest = plugins_dir() + "/" + id.clone() + ".js";
            if std::fs::write(dest, code).is_err() { continue; }

            let manifest = item.get("manifest").unwrap_or(std::json::parse("{}").unwrap());
            let enabled = json_bool_field(item.clone(), "enabled", true);
            let mut entry = std::json::parse("{}").unwrap();
            entry.set("manifest", manifest);
            entry.set("sha256", jstr(sha));
            entry.set("enabled", jbool(enabled));
            let src_obj = item.get("currentSource");
            if src_obj.is_some() {
                let url = json_str_field(src_obj.unwrap(), "url");
                entry.set("sourceUrl", jstr(url));
            }
            installed.set(id.clone(), entry);
            if !first { imported_ids.push_str(","); }
            first = false;
            imported_ids.push_str(crate::hornet_nostr::json_escape(id));
        }

        reg.set("installed", installed);
        let _ = save_plugins_registry(reg);
        imported_ids.push_str("]}");
        return imported_ids;
    }

    ""
}

#[no_mangle]
pub extern "C" fn bezel_clack_start() -> i64 {
    ensure_dirs();
    if !crate::desktop::headless() && !crate::desktop::mirror() {
        let _ = crate::desktop::menu("File", "hornet.quick-switcher", "Quick Switcher…", "Cmd+K");
        let _ = crate::desktop::menu("File", "hornet.new-channel", "New Channel…", "Cmd+N");
        let _ = crate::desktop::menu("File", "hornet.add-community", "Add Community…", "Cmd+Shift+A");
        let _ = crate::desktop::menu("Edit", "hornet.search", "Search Messages…", "Cmd+F");
        let _ = crate::desktop::menu("Hornet", "hornet.settings", "Settings…", "Cmd+,");
    }
    0
}

#[no_mangle]
pub extern "C" fn bezel_clack_ipc(cmd: String, payload: String) -> String {
    if cmd == "native.store" {
        return handle_store(payload);
    }
    if cmd == "native.plugins" {
        return handle_plugins(payload);
    }
    ""
}

#[no_mangle]
pub extern "C" fn bezel_clack_stop() {}
