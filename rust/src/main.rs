// Tern (Rust prototype): the same sidebar browser, built on Tauri and the system web view.
// The sidebar is one web view; every tab is its own child web view to the right of it.
// Ad and tracker blocking uses Brave's adblock-rust engine. On Windows it filters every
// request through WebView2; on macOS and Linux only top-level navigations are checked.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, SystemTime};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, WindowEvent,
    webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder},
};

const SIDEBAR: f64 = 260.0;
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
}

#[derive(Default)]
struct Browser {
    tabs: Vec<Tab>,
    active: Option<u32>,
    next: u32,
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

fn publish(app: &AppHandle) {
    let _ = app.emit_to("shell", "tabs", snapshot(app));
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
    let mut u = Url::parse("https://duckduckgo.com/").unwrap();
    u.query_pairs_mut().append_pair("q", s);
    u
}

/// Where a tab sits: right of the sidebar, filling the rest of the window.
fn page_bounds(app: &AppHandle) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    let win = app.get_window("main").unwrap();
    let scale = win.scale_factor().unwrap_or(1.0);
    let size = win.inner_size().unwrap().to_logical::<f64>(scale);
    (
        LogicalPosition::new(SIDEBAR, 0.0),
        LogicalSize::new((size.width - SIDEBAR).max(100.0), size.height),
    )
}

fn layout(app: &AppHandle) {
    let win = app.get_window("main").unwrap();
    let scale = win.scale_factor().unwrap_or(1.0);
    let size = win.inner_size().unwrap().to_logical::<f64>(scale);
    if let Some(shell) = app.get_webview("shell") {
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

fn open_tab(app: &AppHandle, url: Url) -> tauri::Result<u32> {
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
        });
        id
    };
    let (a1, a2, a3, a4) = (app.clone(), app.clone(), app.clone(), app.clone());
    let engine = app.state::<AppState>().engine.clone();
    let builder = WebviewBuilder::new(label(id), WebviewUrl::External(url))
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
        .on_page_load(move |w, p| {
            let url = p.url().to_string();
            let loading = matches!(p.event(), PageLoadEvent::Started);
            update_tab(&a2, id, |t| {
                if loading && t.url != url {
                    t.blocked = 0;
                }
                t.url = url;
                t.loading = loading;
            });
            let _ = w;
        })
        .on_document_title_changed(move |_, title| update_tab(&a3, id, |t| t.title = title))
        // Links that want a new window open as a new tab instead.
        .on_new_window(move |u, _| {
            let app = a4.clone();
            std::thread::spawn(move || {
                if let Ok(id) = open_tab(&app, u) {
                    activate(&app, id);
                }
            });
            NewWindowResponse::Deny
        });
    let (pos, sz) = page_bounds(app);
    let win = app.get_window("main").unwrap();
    let wv = win.add_child(builder, pos, sz)?;
    #[cfg(windows)]
    blocker::attach(app, &wv, id);
    let _ = wv;
    publish(app);
    Ok(id)
}

fn activate(app: &AppHandle, id: u32) {
    let ids: Vec<u32> = {
        let st = app.state::<AppState>();
        let mut b = st.browser.lock().unwrap();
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

// ---------- commands from the sidebar ----------

#[tauri::command]
fn state(app: AppHandle) -> Snapshot {
    snapshot(&app)
}

#[tauri::command]
async fn new_tab(app: AppHandle, input: Option<String>) -> Result<(), String> {
    let url = resolve(input.as_deref().unwrap_or("https://duckduckgo.com/"));
    let id = open_tab(&app, url).map_err(|e| e.to_string())?;
    activate(&app, id);
    Ok(())
}

#[tauri::command]
fn select_tab(app: AppHandle, id: u32) {
    activate(&app, id);
}

#[tauri::command]
fn close_tab(app: AppHandle, id: u32) {
    let next = {
        let st = app.state::<AppState>();
        let mut b = st.browser.lock().unwrap();
        let Some(i) = b.tabs.iter().position(|t| t.id == id) else {
            return;
        };
        b.tabs.remove(i);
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
        Some(n) => activate(&app, n),
        None => publish(&app),
    }
}

#[tauri::command]
fn go(app: AppHandle, input: String) {
    let active = app.state::<AppState>().browser.lock().unwrap().active;
    match active.and_then(|id| app.get_webview(&label(id))) {
        Some(w) => {
            let _ = w.navigate(resolve(&input));
        }
        None => {
            if let Ok(id) = open_tab(&app, resolve(&input)) {
                activate(&app, id);
            }
        }
    }
}

#[tauri::command]
fn nav(app: AppHandle, action: String) {
    let active = app.state::<AppState>().browser.lock().unwrap().active;
    if let Some(w) = active.and_then(|id| app.get_webview(&label(id))) {
        let _ = match action.as_str() {
            "back" => w.eval("history.back()"),
            "forward" => w.eval("history.forward()"),
            "reload" => w.reload(),
            _ => Ok(()),
        };
    }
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
            state, new_tab, select_tab, close_tab, go, nav
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let win = tauri::window::WindowBuilder::new(app, "main")
                .title("Tern (Rust prototype)")
                .inner_size(1280.0, 820.0)
                .min_inner_size(720.0, 480.0)
                .build()?;
            win.add_child(
                WebviewBuilder::new("shell", WebviewUrl::App("index.html".into())),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(SIDEBAR, 820.0),
            )?;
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
            // A web address given on the command line opens first, as in other browsers.
            let start = std::env::args()
                .nth(1)
                .unwrap_or_else(|| "https://duckduckgo.com/".into());
            let first = open_tab(&handle, resolve(&start))?;
            activate(&handle, first);
            // Block lists load in the background so the window opens straight away.
            let h = handle.clone();
            std::thread::spawn(move || {
                let started = std::time::Instant::now();
                let engine = load_lists(&h);
                let ok = engine.is_some();
                *h.state::<AppState>().engine.write().unwrap() = engine;
                eprintln!(
                    "block lists: {} in {:?}",
                    if ok { "ready" } else { "unavailable" },
                    started.elapsed()
                );
                publish(&h);
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Tern failed to start");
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
