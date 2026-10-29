mod vault;

use aes_gcm::aead::{rand_core::RngCore, OsRng};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{collections::HashMap, io::Write, path::PathBuf, sync::Mutex};
use tauri::{
    menu::{MenuBuilder, MenuItem, SubmenuBuilder},
    Emitter, Manager, State, WebviewWindow,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_dialog::DialogExt;
use vault::{EncryptedVault, Result};

struct VaultState {
    store: Mutex<Option<EncryptedVault>>,
    path: PathBuf,
    credential: String,
}
struct PrintState(Mutex<HashMap<String, String>>);

fn test_profile() -> Option<PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let path = PathBuf::from(std::env::var_os("LIFE_SCRIBE_TEST_PROFILE")?);
    let name = path.file_name()?.to_str()?;
    if path.is_absolute()
        && name.starts_with("profile-")
        && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        Some(path)
    } else {
        None
    }
}

#[tauri::command]
async fn desktop_test_cleanup(window: WebviewWindow, state: State<'_, VaultState>) -> Result<()> {
    main_window(&window)?;
    if test_profile().is_none() || !state.credential.starts_with("test-profile-") {
        return Err("TEST_PROFILE_REQUIRED".into());
    }
    let mut guard = state.store.lock().map_err(|_| "LOCAL_STORAGE_FAILED")?;
    *guard = None;
    let entry = keyring::Entry::new("app.lifescribe.privatebook.desktop", &state.credential)
        .map_err(|_| "SYSTEM_KEYSTORE_UNAVAILABLE")?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("SYSTEM_KEYSTORE_UNAVAILABLE".into()),
    }
}

fn trusted_url(url: &tauri::Url) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    (url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none())
        || (url.scheme() == "http"
            && url.host_str() == Some("tauri.localhost")
            && url.port().is_none())
        || (cfg!(debug_assertions)
            && url.scheme() == "http"
            && [Some("localhost"), Some("127.0.0.1")].contains(&url.host_str())
            && url.port() == Some(8081))
}
fn main_window(window: &WebviewWindow) -> Result<()> {
    if window.label() != "main" || !trusted_url(&window.url().map_err(|_| "INVALID_WINDOW")?) {
        return Err("INVALID_WINDOW".into());
    }
    Ok(())
}
fn with_vault<T>(
    state: &VaultState,
    action: impl FnOnce(&mut EncryptedVault) -> Result<T>,
) -> Result<T> {
    let mut guard = state.store.lock().map_err(|_| "LOCAL_STORAGE_FAILED")?;
    if guard.is_none() {
        *guard = Some(EncryptedVault::open(&state.path, &state.credential)?);
    }
    action(guard.as_mut().unwrap())
}

#[tauri::command]
async fn vault_get(
    window: WebviewWindow,
    state: State<'_, VaultState>,
    namespace: String,
    id: String,
) -> Result<Option<String>> {
    main_window(&window)?;
    with_vault(&state, |store| store.get(&namespace, &id))
}
#[tauri::command]
async fn vault_commit(
    window: WebviewWindow,
    state: State<'_, VaultState>,
    namespace: String,
    entries: Vec<(String, String)>,
    removed: Vec<String>,
    check_library: Option<bool>,
    expected_library: Option<String>,
) -> Result<()> {
    main_window(&window)?;
    if entries.iter().any(|(id, _)| id == "library") && check_library != Some(true) {
        return Err("VAULT_CHECK_REQUIRED".into());
    }
    let expected = if check_library == Some(true) {
        Some(expected_library.as_deref())
    } else {
        None
    };
    with_vault(&state, |store| {
        store.commit_checked(&namespace, entries, removed, expected)
    })
}
#[tauri::command]
async fn vault_secret_if_absent(
    window: WebviewWindow,
    state: State<'_, VaultState>,
    namespace: String,
    id: String,
    proposed: String,
) -> Result<String> {
    main_window(&window)?;
    with_vault(&state, |store| {
        store.secret_if_absent(&namespace, &id, &proposed)
    })
}
#[tauri::command]
async fn vault_clear(
    window: WebviewWindow,
    state: State<'_, VaultState>,
    namespace: String,
) -> Result<()> {
    main_window(&window)?;
    with_vault(&state, |store| store.clear(&namespace))
}

#[tauri::command]
async fn export_file(
    window: WebviewWindow,
    app: tauri::AppHandle,
    name: String,
    encoded: String,
) -> Result<bool> {
    main_window(&window)?;
    if name.contains(['/', '\\']) || name.len() > 100 || encoded.len() > 140000000 {
        return Err("INVALID_EXPORT".into());
    }
    let extension = name.rsplit('.').next().unwrap_or("");
    if !["json", "md", "png", "epub"].contains(&extension) {
        return Err("INVALID_EXPORT".into());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| "INVALID_EXPORT")?;
    let extension = extension.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let chosen = app
            .dialog()
            .file()
            .set_file_name(&name)
            .add_filter("Life Scribe", &[&extension])
            .blocking_save_file();
        let Some(chosen) = chosen else {
            return Ok(false);
        };
        let path = chosen.into_path().map_err(|_| "EXPORT_FAILED")?;
        let parent = path.parent().ok_or("EXPORT_FAILED")?;
        let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(|_| "EXPORT_FAILED")?;
        temporary.write_all(&bytes).map_err(|_| "EXPORT_FAILED")?;
        temporary
            .as_file()
            .sync_all()
            .map_err(|_| "EXPORT_FAILED")?;
        temporary.persist(&path).map_err(|_| "EXPORT_FAILED")?;
        Ok(true)
    })
    .await
    .map_err(|_| "EXPORT_FAILED")?
}
#[tauri::command]
async fn pick_backup_file(window: WebviewWindow, app: tauri::AppHandle) -> Result<Option<String>> {
    main_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let selected = app
            .dialog()
            .file()
            .add_filter("Life Scribe backup", &["json"])
            .blocking_pick_file();
        let Some(selected) = selected else {
            return Ok(None);
        };
        let path = selected.into_path().map_err(|_| "BACKUP_READ_FAILED")?;
        if std::fs::metadata(&path)
            .map_err(|_| "BACKUP_READ_FAILED")?
            .len()
            > 100000000
        {
            return Err("BACKUP_TOO_LARGE".into());
        }
        std::fs::read_to_string(path)
            .map(Some)
            .map_err(|_| "BACKUP_READ_FAILED".into())
    })
    .await
    .map_err(|_| "BACKUP_READ_FAILED")?
}

#[tauri::command]
async fn print_book(window: WebviewWindow, app: tauri::AppHandle, html: String) -> Result<()> {
    main_window(&window)?;
    if html.len() > 60000000 {
        return Err("BOOK_TOO_LARGE".into());
    }
    let mut random = [0u8; 16];
    OsRng.fill_bytes(&mut random);
    let id = random
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    app.state::<PrintState>()
        .0
        .lock()
        .map_err(|_| "PRINT_UNAVAILABLE")?
        .insert(id.clone(), html);
    let content_id = id.clone();
    let label = format!("print-{id}");
    let url = if cfg!(windows) {
        format!("http://bookprint.localhost/{id}")
    } else {
        format!("bookprint://localhost/{id}")
    };
    let mut preview_builder = tauri::WebviewWindowBuilder::new(
        &app,
        &label,
        tauri::WebviewUrl::External(url.parse().map_err(|_| "PRINT_UNAVAILABLE")?),
    )
    .title("私书 · 打印 / 存为 PDF")
    .inner_size(900.0, 900.0)
    .on_navigation(move |url| {
        url.path().trim_start_matches('/') == content_id
            && ((url.scheme() == "bookprint" && url.host_str() == Some("localhost"))
                || (url.scheme() == "http" && url.host_str() == Some("bookprint.localhost")))
    });
    if let Some(profile) = test_profile() {
        preview_builder = preview_builder
            .data_directory(profile.join("webview"))
            .visible(false);
    }
    let preview = preview_builder.build().map_err(|_| "PRINT_UNAVAILABLE")?;
    let cleanup_app = app.clone();
    preview.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            if let Ok(mut documents) = cleanup_app.state::<PrintState>().0.lock() {
                documents.remove(&id);
            }
        }
    });
    // The preview stays open for reading. The system Print menu (Ctrl/Cmd+P) opens its print dialog.
    Ok(())
}

fn valid_open_link(url: &tauri::Url) -> bool {
    url.scheme() == "life-scribe"
        && url.host_str() == Some("open")
        && ["", "/"].contains(&url.path())
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
}
fn focus_book(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = window.emit("life-scribe:action", "book");
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| focus_book(app)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_window_state::Builder::default().with_filter(|label| label == "main" && test_profile().is_none()).build())
        .manage(PrintState(Mutex::new(HashMap::new())))
        .register_uri_scheme_protocol("bookprint", |context, request| {
            let id = request.uri().path().trim_start_matches('/');
            let document = context.app_handle().state::<PrintState>().0.lock().ok().and_then(|documents| documents.get(id).cloned());
            tauri::http::Response::builder().status(if document.is_some() { 200 } else { 404 })
                .header("Content-Type", "text/html; charset=utf-8")
                .header("Cache-Control", "no-store")
                .header("Content-Security-Policy", "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'")
                .body(document.unwrap_or_else(|| "Book preview unavailable".into()).into_bytes()).unwrap()
        })
        .setup(|app| {
            let profile = test_profile();
            let mut builder = tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?.on_navigation(trusted_url);
            if let Some(path) = &profile { builder = builder.data_directory(path.join("webview")).visible(false); }
            builder.build()?;
            let directory = profile.clone().unwrap_or(app.path().app_data_dir()?);
            std::fs::create_dir_all(&directory)?;
            let credential = profile.map(|path| format!("test-{}", path.file_name().unwrap().to_string_lossy())).unwrap_or("private-vault-v1".into());
            app.manage(VaultState { store: Mutex::new(None), path: directory.join("private-v1.sqlite"), credential });
            let print = MenuItem::with_id(app, "print", "打印当前书稿", true, Some("CmdOrCtrl+P"))?;
            let book = SubmenuBuilder::new(app, "私书")
                .text("book", "回到私书").text("capture", "记下一刻").text("export", "制作 PDF / EPUB")
                .text("settings", "偏好设置").separator().item(&print).separator().quit().build()?;
            let edit = SubmenuBuilder::new(app, "编辑").undo().redo().separator().cut().copy().paste().select_all().build()?;
            app.set_menu(MenuBuilder::new(app).items(&[&book, &edit]).build()?)?;
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| { if event.urls().iter().any(valid_open_link) { focus_book(&handle); } });
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if ["book", "capture", "export", "settings"].contains(&id) {
                if let Some(window) = app.get_webview_window("main") { let _ = window.emit("life-scribe:action", id); }
            } else if id == "print" {
                for window in app.webview_windows().values() {
                    if window.label().starts_with("print-") && window.is_focused().unwrap_or(false) { let _ = window.print(); }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![vault_get, vault_commit, vault_secret_if_absent, vault_clear, export_file, pick_backup_file, print_book, desktop_test_cleanup])
        .run(tauri::generate_context!())
        .expect("life_scribe_desktop_start_failed");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_privilege_requires_the_exact_app_origin() {
        assert!(trusted_url(
            &"http://tauri.localhost/index.html".parse().unwrap()
        ));
        assert!(trusted_url(
            &"tauri://localhost/index.html".parse().unwrap()
        ));
        for raw in [
            "http://tauri.localhost:9999",
            "http://user@tauri.localhost",
            "https://tauri.localhost",
            "https://outside.invalid",
        ] {
            assert!(!trusted_url(&raw.parse().unwrap()));
        }
    }
    #[test]
    fn only_product_open_link_is_actionable() {
        assert!(valid_open_link(&"life-scribe://open".parse().unwrap()));
        for raw in [
            "life-scribe://open/private",
            "life-scribe://open?url=https://outside.invalid",
            "life-scribe://open#token",
            "life-scribe://other",
            "https://open",
            "life-scribe://user@open",
        ] {
            assert!(!valid_open_link(&raw.parse().unwrap()));
        }
    }
}
