// Tern (Rust prototype): the same sidebar browser, built on Tauri and the system web view.
// The sidebar is one web view; every tab is its own child web view to the right of it.
// Ad and tracker blocking uses Brave's adblock-rust engine. On Windows it filters every
// request through WebView2; on macOS and Linux only top-level navigations are checked.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, SystemTime};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, WindowEvent,
    webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder},
};

const SIDEBAR: f64 = 260.0;
const HOME: &str = "https://duckduckgo.com/";
const LISTS: [(&str, &str); 2] = [
    ("easylist", "https://easylist.to/easylist/easylist.txt"),
    (
        "easyprivacy",
        "https://easylist.to/easylist/easyprivacy.txt",
    ),
];

#[derive(Clone, Serialize)]
struct Tab {
    id: u32,
    url: String,
    title: String,
    loading: bool,
    blocked: u32,
    private: bool,
}

#[derive(Default)]
struct Browser {
    tabs: Vec<Tab>,
    active: Option<u32>,
    next: u32,
    /// Whether the page area covers the whole window (a video in full screen, or F11).
    fullscreen: bool,
    /// Tabs closed this run, newest last, for Ctrl+Shift+T.
    closed: Vec<(String, bool)>,
}

struct AppState {
    browser: Mutex<Browser>,
    engine: Arc<RwLock<Option<adblock::Engine>>>,
}

#[derive(Clone, Serialize)]
struct Snapshot {
    tabs: Vec<Tab>,
    active: Option<u32>,
    rules: bool,
}

/// What is saved between runs: the open tabs, never private ones.
#[derive(Serialize, Deserialize, Default)]
struct Session {
    urls: Vec<String>,
    active: usize,
}

fn label(id: u32) -> String {
    format!("tab-{id}")
}

fn snapshot(app: &AppHandle) -> Snapshot {
    let st = app.state::<AppState>();
    let b = st.browser.lock().unwrap();
    Snapshot {
        tabs: b.tabs.clone(),
        active: b.active,
        rules: st.engine.read().unwrap().is_some(),
    }
}

fn session_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("session.json"))
}

fn save_session(app: &AppHandle) {
    let session = {
        let st = app.state::<AppState>();
        let b = st.browser.lock().unwrap();
        let open: Vec<&Tab> = b.tabs.iter().filter(|t| !t.private).collect();
        Session {
            urls: open.iter().map(|t| t.url.clone()).collect(),
            active: open
                .iter()
                .position(|t| Some(t.id) == b.active)
                .unwrap_or(0),
        }
    };
    if let (Some(file), Ok(json)) = (session_file(app), serde_json::to_string(&session)) {
        let tmp = file.with_extension("tmp");
        if std::fs::write(&tmp, json).is_ok() {
            let _ = std::fs::rename(tmp, file);
        }
    }
}

fn load_session(app: &AppHandle) -> Session {
    session_file(app)
        .and_then(|f| std::fs::read_to_string(f).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn publish(app: &AppHandle) {
    let _ = app.emit_to("shell", "tabs", snapshot(app));
    save_session(app);
}

fn update_tab(app: &AppHandle, id: u32, f: impl FnOnce(&mut Tab)) {
    {
        let st = app.state::<AppState>();
        let mut b = st.browser.lock().unwrap();
        if let Some(t) = b.tabs.iter_mut().find(|t| t.id == id) {
            f(t);
        }
    }
    publish(app);
}

fn is_local(host: &str) -> bool {
    host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.starts_with("127.")
        || host == "[::1]"
        || host.starts_with("192.168.")
        || host.starts_with("10.")
}

/// Turns what was typed into an address: a URL, a bare domain, or a DuckDuckGo search.
fn resolve(input: &str) -> Url {
    let s = input.trim();
    if let Ok(u) = Url::parse(s) {
        if matches!(u.scheme(), "http" | "https") {
            return u;
        }
    }
    let looks_like_host =
        !s.contains(' ') && (s.contains('.') || s.starts_with("localhost")) && !s.ends_with('.');
    if looks_like_host {
        if let Ok(u) = Url::parse(&format!("https://{s}")) {
            return u;
        }
    }
    let mut u = Url::parse(HOME).unwrap();
    u.query_pairs_mut().append_pair("q", s);
    u
}

fn window_size(app: &AppHandle) -> LogicalSize<f64> {
    let win = app.get_window("main").unwrap();
    let scale = win.scale_factor().unwrap_or(1.0);
    win.inner_size().unwrap().to_logical::<f64>(scale)
}

/// Where a tab sits: right of the sidebar, or the whole window in full screen.
fn page_bounds(app: &AppHandle) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    let size = window_size(app);
    if app.state::<AppState>().browser.lock().unwrap().fullscreen {
        return (LogicalPosition::new(0.0, 0.0), size);
    }
    (
        LogicalPosition::new(SIDEBAR, 0.0),
        LogicalSize::new((size.width - SIDEBAR).max(100.0), size.height),
    )
}

fn layout(app: &AppHandle) {
    let size = window_size(app);
    let full = app.state::<AppState>().browser.lock().unwrap().fullscreen;
    if let Some(shell) = app.get_webview("shell") {
        let _ = if full { shell.hide() } else { shell.show() };
        let _ = shell.set_position(LogicalPosition::new(0.0, 0.0));
        let _ = shell.set_size(LogicalSize::new(SIDEBAR, size.height));
    }
    let (pos, sz) = page_bounds(app);
    for t in app.state::<AppState>().browser.lock().unwrap().tabs.iter() {
        if let Some(w) = app.get_webview(&label(t.id)) {
            let _ = w.set_position(pos);
            let _ = w.set_size(sz);
        }
    }
}

/// Full screen: the window fills the screen and the page fills the window.
fn set_fullscreen(app: &AppHandle, on: bool) {
    {
        let st = app.state::<AppState>();
        let mut b = st.browser.lock().unwrap();
        if b.fullscreen == on {
            return;
        }
        b.fullscreen = on;
    }
    if let Some(win) = app.get_window("main") {
        let _ = win.set_fullscreen(on);
    }
    layout(app);
}

fn open_tab(app: &AppHandle, url: Url, private: bool) -> tauri::Result<u32> {
    let id = {
        let st = app.state::<AppState>();
        let mut b = st.browser.lock().unwrap();
        b.next += 1;
        let id = b.next;
        b.tabs.push(Tab {
            id,
            url: url.to_string(),
            title: url.host_str().unwrap_or("New tab").to_string(),
            loading: true,
            blocked: 0,
            private,
        });
        id
    };
    let (a1, a2, a3, a4) = (app.clone(), app.clone(), app.clone(), app.clone());
    let engine = app.state::<AppState>().engine.clone();
    let builder = WebviewBuilder::new(label(id), WebviewUrl::External(url))
        // Private tabs keep nothing: no cookies, history or cache after they close.
        .incognito(private)
        // HTTPS only: send http:// pages to https://, except for this computer and the local network.
        .on_navigation(move |u| {
            if u.scheme() == "http" && !u.host_str().map(is_local).unwrap_or(false) {
                let mut secure = u.clone();
                if secure.set_scheme("https").is_ok() {
                    let app = a1.clone();
                    std::thread::spawn(move || {
                        if let Some(w) = app.get_webview(&label(id)) {
                            let _ = w.navigate(secure);
                        }
                    });
                }
                return false;
            }
            // Block top-level visits to known ad and tracker hosts (all platforms).
            if let Some(e) = engine.read().unwrap().as_ref() {
                if let Ok(req) = adblock::request::Request::new(u.as_str(), "", "document", "GET") {
                    if e.check_network_request(&req).should_block() {
                        update_tab(&a1, id, |t| t.blocked += 1);
                        return false;
                    }
                }
            }
            true
        })
        .on_page_load(move |_, p| {
            let url = p.url().to_string();
            let loading = matches!(p.event(), PageLoadEvent::Started);
            update_tab(&a2, id, |t| {
                if loading && t.url != url {
                    t.blocked = 0;
                }
                t.url = url;
                t.loading = loading;
            });
        })
        .on_document_title_changed(move |_, title| update_tab(&a3, id, |t| t.title = title))
        // Links that want a new window open as a new tab instead, private if the opener was.
        .on_new_window(move |u, _| {
            let app = a4.clone();
            std::thread::spawn(move || {
                if let Ok(id) = open_tab(&app, u, private) {
                    activate(&app, id);
                }
            });
            NewWindowResponse::Deny
        });
    let (pos, sz) = page_bounds(app);
    let win = app.get_window("main").unwrap();
    let wv = win.add_child(builder, pos, sz)?;
    #[cfg(windows)]
    {
        blocker::attach(app, &wv, id);
        native::attach_fullscreen(app, &wv);
        native::attach_keys(app, &wv);
    }
    let _ = wv;
    publish(app);
    Ok(id)
}

fn activate(app: &AppHandle, id: u32) {
    let ids: Vec<u32> = {
        let st = app.state::<AppState>();
        let mut b = st.browser.lock().unwrap();
        if !b.tabs.iter().any(|t| t.id == id) {
            return;
        }
        b.active = Some(id);
        b.tabs.iter().map(|t| t.id).collect()
    };
    for other in ids {
        if let Some(w) = app.get_webview(&label(other)) {
            let _ = if other == id { w.show() } else { w.hide() };
        }
    }
    publish(app);
}

fn active_id(app: &AppHandle) -> Option<u32> {
    app.state::<AppState>().browser.lock().unwrap().active
}

fn new_tab_with(app: &AppHandle, url: Url, private: bool) {
    if let Ok(id) = open_tab(app, url, private) {
        activate(app, id);
    }
}

fn close(app: &AppHandle, id: u32) {
    let next = {
        let st = app.state::<AppState>();
        let mut b = st.browser.lock().unwrap();
        let Some(i) = b.tabs.iter().position(|t| t.id == id) else {
            return;
        };
        let t = b.tabs.remove(i);
        if !t.private {
            b.closed.push((t.url, false));
        }
        if b.active == Some(id) {
            b.active = None;
            b.tabs
                .get(i)
                .or(b.tabs.get(i.wrapping_sub(1)))
                .map(|t| t.id)
        } else {
            b.active
        }
    };
    if let Some(w) = app.get_webview(&label(id)) {
        let _ = w.close();
    }
    match next {
        Some(n) => activate(app, n),
        None => publish(app),
    }
}

/// Moves to the next or previous tab, wrapping around.
fn cycle(app: &AppHandle, step: isize) {
    let target = {
        let st = app.state::<AppState>();
        let b = st.browser.lock().unwrap();
        let n = b.tabs.len() as isize;
        if n == 0 {
            return;
        }
        let i = b
            .tabs
            .iter()
            .position(|t| Some(t.id) == b.active)
            .unwrap_or(0) as isize;
        b.tabs[((i + step).rem_euclid(n)) as usize].id
    };
    activate(app, target);
}

fn nav_active(app: &AppHandle, action: &str) {
    if let Some(w) = active_id(app).and_then(|id| app.get_webview(&label(id))) {
        let _ = match action {
            "back" => w.eval("history.back()"),
            "forward" => w.eval("history.forward()"),
            "reload" => w.reload(),
            _ => Ok(()),
        };
    }
}

/// Runs a keyboard shortcut, from the sidebar or from inside a page.
fn shortcut(app: &AppHandle, name: &str) {
    match name {
        "new-tab" => new_tab_with(app, resolve(HOME), false),
        "private-tab" => new_tab_with(app, resolve(HOME), true),
        "close-tab" => {
            if let Some(id) = active_id(app) {
                close(app, id)
            }
        }
        "reopen-tab" => {
            let last = app.state::<AppState>().browser.lock().unwrap().closed.pop();
            if let Some((url, private)) = last {
                new_tab_with(app, resolve(&url), private);
            }
        }
        "next-tab" => cycle(app, 1),
        "prev-tab" => cycle(app, -1),
        "reload" => nav_active(app, "reload"),
        "back" => nav_active(app, "back"),
        "forward" => nav_active(app, "forward"),
        "fullscreen" => {
            let on = app.state::<AppState>().browser.lock().unwrap().fullscreen;
            set_fullscreen(app, !on);
        }
        "address" => {
            set_fullscreen(app, false);
            if let Some(shell) = app.get_webview("shell") {
                let _ = shell.set_focus();
                let _ = app.emit_to("shell", "focus-address", ());
            }
        }
        _ => {}
    }
}

// ---------- commands from the sidebar ----------

#[tauri::command]
fn state(app: AppHandle) -> Snapshot {
    snapshot(&app)
}

#[tauri::command]
async fn new_tab(app: AppHandle, input: Option<String>, private: Option<bool>) {
    let url = resolve(input.as_deref().unwrap_or(HOME));
    new_tab_with(&app, url, private.unwrap_or(false));
}

#[tauri::command]
fn select_tab(app: AppHandle, id: u32) {
    activate(&app, id);
}

#[tauri::command]
fn close_tab(app: AppHandle, id: u32) {
    close(&app, id);
}

#[tauri::command]
fn go(app: AppHandle, input: String) {
    match active_id(&app).and_then(|id| app.get_webview(&label(id))) {
        Some(w) => {
            let _ = w.navigate(resolve(&input));
        }
        None => new_tab_with(&app, resolve(&input), false),
    }
}

#[tauri::command]
fn nav(app: AppHandle, action: String) {
    nav_active(&app, &action);
}

#[tauri::command]
async fn run_shortcut(app: AppHandle, name: String) {
    shortcut(&app, &name);
}

// ---------- block lists ----------

/// Loads EasyList and EasyPrivacy from the cache, downloading them when missing or a day old.
fn load_lists(app: &AppHandle) -> Option<adblock::Engine> {
    let dir = app.path().app_data_dir().ok()?.join("lists");
    std::fs::create_dir_all(&dir).ok()?;
    let mut set = adblock::lists::FilterSet::new(false);
    let mut any = false;
    for (name, url) in LISTS {
        let file = dir.join(format!("{name}.txt"));
        let fresh = std::fs::metadata(&file)
            .and_then(|m| m.modified())
            .map(|t| {
                SystemTime::now().duration_since(t).unwrap_or_default()
                    < Duration::from_secs(86_400)
            })
            .unwrap_or(false);
        if !fresh {
            if let Ok(mut res) = ureq::get(url).call() {
                if let Ok(text) = res
                    .body_mut()
                    .with_config()
                    .limit(20 * 1024 * 1024)
                    .read_to_string()
                {
                    let _ = std::fs::write(&file, &text);
                }
            }
        }
        if let Ok(text) = std::fs::read_to_string(&file) {
            set.add_filter_list(text, adblock::lists::ParseOptions::default());
            any = true;
        }
    }
    any.then(|| adblock::Engine::new_with_filter_set(set))
}

fn main() {
    tauri::Builder::default()
        .manage(AppState {
            browser: Mutex::new(Browser::default()),
            engine: Arc::new(RwLock::new(None)),
        })
        .invoke_handler(tauri::generate_handler![
            state,
            new_tab,
            select_tab,
            close_tab,
            go,
            nav,
            run_shortcut
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let win = tauri::window::WindowBuilder::new(app, "main")
                .title("Tern (Rust prototype)")
                .inner_size(1280.0, 820.0)
                .min_inner_size(720.0, 480.0)
                .build()?;
            let shell = win.add_child(
                WebviewBuilder::new("shell", WebviewUrl::App("index.html".into())),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(SIDEBAR, 820.0),
            )?;
            #[cfg(windows)]
            native::attach_keys(&handle, &shell);
            let _ = shell;
            let h = handle.clone();
            win.on_window_event(move |e| {
                if matches!(
                    e,
                    WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }
                ) {
                    layout(&h);
                }
            });
            layout(&handle);
            // A web address given on the command line opens on its own; otherwise last
            // session's tabs come back, as in other browsers.
            let session = load_session(&handle);
            let start: Vec<String> = match std::env::args().nth(1) {
                Some(arg) => vec![arg],
                None if !session.urls.is_empty() => session.urls.clone(),
                None => vec![HOME.into()],
            };
            let mut ids = Vec::new();
            for u in &start {
                ids.push(open_tab(&handle, resolve(u), false)?);
            }
            let pick = if std::env::args().nth(1).is_some() {
                0
            } else {
                session.active
            };
            activate(&handle, ids[pick.min(ids.len() - 1)]);
            // Block lists load in the background so the window opens straight away.
            let h = handle.clone();
            std::thread::spawn(move || {
                let engine = load_lists(&h);
                *h.state::<AppState>().engine.write().unwrap() = engine;
                publish(&h);
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Tern failed to start");
}

/// Windows: full screen for videos, and keyboard shortcuts that work inside pages.
#[cfg(windows)]
mod native {
    use super::*;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{
        AcceleratorKeyPressedEventHandler, ContainsFullScreenElementChangedEventHandler,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::GetKeyState;
    use windows::core::BOOL;

    fn held(vk: i32) -> bool {
        unsafe { GetKeyState(vk) < 0 }
    }

    /// When a page asks for full screen (a video's full-screen button), give it the whole screen.
    pub fn attach_fullscreen(app: &AppHandle, wv: &tauri::Webview) {
        let app = app.clone();
        let _ = wv.with_webview(move |pw| unsafe {
            let Ok(core) = pw.controller().CoreWebView2() else {
                return;
            };
            let handler =
                ContainsFullScreenElementChangedEventHandler::create(Box::new(move |sender, _| {
                    let Some(sender) = sender else { return Ok(()) };
                    let mut on = BOOL::default();
                    sender.ContainsFullScreenElement(&mut on)?;
                    let app = app.clone();
                    let on = on.as_bool();
                    std::thread::spawn(move || set_fullscreen(&app, on));
                    Ok(())
                }));
            let mut token = 0i64;
            let _ = core.add_ContainsFullScreenElementChanged(&handler, &mut token);
        });
    }

    /// Browser shortcuts are caught before the page sees them, so they work wherever the focus is.
    pub fn attach_keys(app: &AppHandle, wv: &tauri::Webview) {
        let app = app.clone();
        let _ = wv.with_webview(move |pw| unsafe {
            let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
                args.KeyEventKind(&mut kind)?;
                if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                    && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN
                {
                    return Ok(());
                }
                let mut vk = 0u32;
                args.VirtualKey(&mut vk)?;
                let (ctrl, shift, alt) = (held(0x11), held(0x10), held(0x12));
                let name = match (vk, ctrl, shift, alt) {
                    (0x54, true, false, false) => "new-tab",    // Ctrl+T
                    (0x4E, true, true, false) => "private-tab", // Ctrl+Shift+N
                    (0x57, true, false, false) => "close-tab",  // Ctrl+W
                    (0x54, true, true, false) => "reopen-tab",  // Ctrl+Shift+T
                    (0x09, true, false, false) => "next-tab",   // Ctrl+Tab
                    (0x09, true, true, false) => "prev-tab",    // Ctrl+Shift+Tab
                    (0x52, true, false, false) | (0x74, false, false, false) => "reload", // Ctrl+R, F5
                    (0x25, false, false, true) => "back", // Alt+Left
                    (0x27, false, false, true) => "forward", // Alt+Right
                    (0x7A, false, false, false) => "fullscreen", // F11
                    (0x4C, true, false, false) => "address", // Ctrl+L
                    _ => return Ok(()),
                };
                args.SetHandled(true)?;
                let app = app.clone();
                std::thread::spawn(move || shortcut(&app, name));
                Ok(())
            }));
            let mut token = 0i64;
            let _ = pw
                .controller()
                .add_AcceleratorKeyPressed(&handler, &mut token);
        });
    }
}

/// Windows: filter every request a tab makes (scripts, images, frames, XHR) through WebView2.
#[cfg(windows)]
mod blocker {
    use super::*;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{CoTaskMemPWSTR, WebResourceRequestedEventHandler};
    use windows::core::{Interface, PWSTR, w};

    fn kind(ctx: COREWEBVIEW2_WEB_RESOURCE_CONTEXT, url: &str, source: &str) -> &'static str {
        match ctx {
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT => {
                if url == source {
                    "document"
                } else {
                    "subdocument"
                }
            }
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_STYLESHEET => "stylesheet",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE => "image",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA => "media",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FONT => "font",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_SCRIPT => "script",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_XML_HTTP_REQUEST => "xhr",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FETCH => "fetch",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_WEBSOCKET => "websocket",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_PING => "ping",
            _ => "other",
        }
    }

    pub fn attach(app: &AppHandle, wv: &tauri::Webview, id: u32) {
        let app = app.clone();
        let engine = app.state::<AppState>().engine.clone();
        let _ = wv.with_webview(move |pw| unsafe {
            let Ok(core) = pw.controller().CoreWebView2() else {
                return;
            };
            let env = pw.environment();
            // Version 22 of the interface also catches requests made inside frames.
            let filtered = match core.cast::<ICoreWebView2_22>() {
                Ok(c22) => c22
                    .AddWebResourceRequestedFilterWithRequestSourceKinds(
                        w!("*"),
                        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                        COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
                    )
                    .is_ok(),
                Err(_) => false,
            };
            if !filtered {
                let _ = core
                    .AddWebResourceRequestedFilter(w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
            }
            let handler =
                WebResourceRequestedEventHandler::create(Box::new(move |sender, args| {
                    let (Some(sender), Some(args)) = (sender, args) else {
                        return Ok(());
                    };
                    let guard = engine.read().unwrap();
                    let Some(e) = guard.as_ref() else {
                        return Ok(());
                    };
                    let request = args.Request()?;
                    let mut uri = PWSTR::null();
                    request.Uri(&mut uri)?;
                    let url = CoTaskMemPWSTR::from(uri).to_string();
                    let mut src = PWSTR::null();
                    sender.Source(&mut src)?;
                    let source = CoTaskMemPWSTR::from(src).to_string();
                    let mut ctx = COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL;
                    args.ResourceContext(&mut ctx)?;
                    let kind = kind(ctx, &url, &source);
                    if kind == "document" {
                        return Ok(()); // top-level pages are checked in on_navigation
                    }
                    if let Ok(req) = adblock::request::Request::new(&url, &source, kind, "GET") {
                        if e.check_network_request(&req).should_block() {
                            let response = env.CreateWebResourceResponse(
                                None,
                                403,
                                w!("Blocked by Tern"),
                                w!(""),
                            )?;
                            args.SetResponse(&response)?;
                            drop(guard);
                            let app = app.clone();
                            std::thread::spawn(move || update_tab(&app, id, |t| t.blocked += 1));
                        }
                    }
                    Ok(())
                }));
            let mut token = 0i64;
            let _ = core.add_WebResourceRequested(&handler, &mut token);
        });
    }
}
