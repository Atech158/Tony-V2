use std::{
    fs,
    io::{BufRead, BufReader},
    path::PathBuf,
    process::{Child, ChildStdin, Command, Stdio},
    sync::Mutex,
    time::Duration,
};
use rand::{rngs::OsRng, RngCore};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

struct Launcher {
    child: Child,
    stdin: Option<ChildStdin>,
    origin: tauri::Url,
    native: Option<(PathBuf, String)>,
    native_started: bool,
    web_session: String,
}

impl Drop for Launcher {
    fn drop(&mut self) {
        self.stdin.take();
        // Jarvis owns the worker subprocesses and Compose teardown. Wait off
        // the UI thread where possible, with a bound for a broken launcher.
        for _ in 0..350 {
            if self.child.try_wait().ok().flatten().is_some() {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct Workspace(Mutex<Option<Launcher>>);

const SERVICE: &str = "app.tony.assistant.v2";

#[cfg(target_os = "macos")]
fn credential(name: &str) -> Option<String> {
    security_framework::passwords::get_generic_password(SERVICE, name).ok()
        .and_then(|value| String::from_utf8(value).ok())
}

#[cfg(not(target_os = "macos"))]
fn credential(_name: &str) -> Option<String> { None }

#[tauri::command]
pub async fn workspace_set_intelligence(key: String) -> Result<(), String> {
    if !(10..=1024).contains(&key.len()) || key.chars().any(char::is_control) {
        return Err("Invalid Intelligence project key.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            security_framework::passwords::set_generic_password(SERVICE, "intelligence", key.trim().as_bytes())
                .map_err(|_| "Could not save the Intelligence key in Keychain.".into())
        }
        #[cfg(not(target_os = "macos"))]
        { let _ = key; Err("Workspace credentials require macOS Keychain.".into()) }
    }).await.map_err(|_| "Keychain unavailable".to_string())?
}

fn start(app: &tauri::AppHandle) -> Result<Launcher, String> {
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    let (root, node, embedded) = if cfg!(debug_assertions) {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
        let embedded = root.join("apps/desktop/src-tauri/binaries/tony-workspace/skydive");
        (root, PathBuf::from("node"), embedded)
    } else {
        let root = app.path().resource_dir().map_err(|e| e.to_string())?.join("binaries/tony-workspace");
        (root.clone(), root.join("node"), root.join("skydive"))
    };
    let intelligence = credential("intelligence");
    let config = root.join(".env");
    let mut command = Command::new(node);
    if cfg!(debug_assertions) && config.is_file() {
        command.arg(format!("--env-file={}", config.display()));
    }
    if let Some(key) = intelligence { command.env("CPK_INTELLIGENCE_API_KEY", key); }
    if let Some(key) = credential("gemini") { command.env("GEMINI_API_KEY", key); }
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let web_session: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    let mut child = command
        .arg(root.join("scripts/launch.js"))
        .current_dir(&root)
        .env("PORT", "0")
        .env("JARVIS_DESKTOP_SESSION", &web_session)
        .env("JARVIS_SKYDIVE_DIR", &embedded)
        .env("JARVIS_RUNTIME_DIR", data.join("runtime"))
        .env("JARVIS_HISTORY_DIR", data.join("file-history"))
        .env("JARVIS_PARENT_PIPE", "1")
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().map_err(|e| format!("Cannot start Jarvis: {e}"))?;
    let stdin = child.stdin.take().ok_or("Missing Jarvis control pipe")?;
    let stdout = child.stdout.take().ok_or("Missing Jarvis readiness pipe")?;
    let stderr = child.stderr.take().ok_or("Missing Jarvis diagnostic pipe")?;
    let (sender, receiver) = std::sync::mpsc::channel();
    let (diagnostic_sender, diagnostic_receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut last = String::new();
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if let Some(message) = line.strip_prefix("TONY startup: ") {
                last = message.chars().take(300).collect();
            }
        }
        let _ = diagnostic_sender.send(last);
    });
    std::thread::spawn(move || {
        let mut socket = None;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(path) = line.strip_prefix("TONY native session ") {
                if path.starts_with("/tmp/tony-v2-") && path.ends_with("/s") { socket = Some(path.to_owned()); }
            }
            if let Some(raw) = line.strip_prefix("Jarvis listening at http://127.0.0.1:") {
                if let Ok(port) = raw.parse::<u16>() {
                    if port != 0 { let _ = sender.send((port, socket.take())); }
                }
            }
        }
    });
    let mut launcher = Launcher {
        child, stdin: Some(stdin),
        origin: tauri::Url::parse("http://127.0.0.1").expect("literal loopback URL"),
        native: None, native_started: false, web_session,
    };
    let (port, socket) = receiver.recv_timeout(Duration::from_secs(600)).map_err(|_| {
        let reason = diagnostic_receiver.try_recv().unwrap_or_default();
        if reason.is_empty() { "Jarvis did not become ready. Check Docker and TONY’s workspace setup.".to_string() }
        else { format!("Jarvis could not start. {reason}") }
    })?;
    launcher.origin.set_port(Some(port)).map_err(|_| "Invalid Jarvis port")?;
    launcher.native = socket.map(|path| (embedded.join("libTonySkydive.dylib"), path));
    Ok(launcher)
}

#[tauri::command]
pub async fn try_open_mac_app(text: String) -> Result<bool, String> {
    if !cfg!(target_os = "macos") || text.chars().any(char::is_control) { return Ok(false); }
    let text = text.trim().trim_end_matches(['.', '!']).to_ascii_lowercase();
    let (verb, name) = match text.split_once(' ') {
        Some(("open", name)) => ("open", name),
        Some(("show", name)) => ("show", name),
        _ => return Ok(false),
    };
    let name = name.strip_prefix("the ").unwrap_or(name);
    let app_name = name.strip_suffix(" app").unwrap_or(name);
    let folder_name = name.strip_suffix(" in finder").unwrap_or(name);
    let folder_name = folder_name.strip_suffix(" folder").unwrap_or(folder_name);
    let apps: serde_json::Value = serde_json::from_str(include_str!("../../../../src/safe-mac-apps.json"))
        .map_err(|_| "Mac app policy is unavailable.")?;
    let folders: serde_json::Value = serde_json::from_str(include_str!("../../../../src/safe-mac-folders.json"))
        .map_err(|_| "Mac folder policy is unavailable.")?;
    let direct_app = (verb == "open").then(|| apps.get(app_name).and_then(serde_json::Value::as_str)).flatten();
    let (bundle, directory) = if let Some(bundle) = direct_app {
        (bundle.to_owned(), None)
    } else if let Some(folder) = folders.get(folder_name).and_then(serde_json::Value::as_str) {
        let home = std::env::var_os("HOME").ok_or("Could not find the Mac home folder.")?;
        ("com.apple.finder".to_owned(), Some(PathBuf::from(home).join(folder)))
    } else {
        return Ok(false);
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut command = Command::new("/usr/bin/open");
        command.args(["-b", bundle.as_str()]);
        if let Some(path) = directory {
            if !path.is_dir() { return Err("The Finder folder is unavailable.".into()); }
            command.arg(path);
        }
        let result = command.stdout(Stdio::null()).stderr(Stdio::null()).status();
        match result {
            Ok(status) if status.success() => Ok(true),
            _ => Err("macOS could not open the requested app.".into()),
        }
    }).await.map_err(|_| "Mac app launch failed".to_string())?
}

#[tauri::command]
pub async fn open_workspace(app: tauri::AppHandle, task: Option<String>, quiet: Option<bool>) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let shared = app.state::<Workspace>();
        let mut managed = shared.0.lock().map_err(|_| "Workspace state unavailable")?;
        let alive = managed.as_mut().is_some_and(|runtime| matches!(runtime.child.try_wait(), Ok(None)));
        if !alive {
            if let Some(window) = app.get_webview_window("workspace") {
                window.close().map_err(|e| e.to_string())?;
            }
            *managed = Some(start(&app)?);
        }
        let runtime = managed.as_mut().ok_or("Workspace runtime missing")?;
        let mut permission = None;
        if !runtime.native_started {
            if let Some((library, socket)) = runtime.native.clone() {
                let (send, receive) = std::sync::mpsc::channel();
                let handle = app.clone();
                app.run_on_main_thread(move || { let _ = send.send(crate::skydive::start(handle, &library, &socket)); })
                    .map_err(|e| e.to_string())?;
                match receive.recv_timeout(Duration::from_secs(60)).map_err(|_| "Mac permissions check timed out.")? {
                    Ok(()) => runtime.native_started = true,
                    Err(message) => permission = Some(message),
                }
            }
        }
        if quiet.unwrap_or(false) && permission.is_some() { return Ok(serde_json::json!({"permission": permission})); }
        if quiet.unwrap_or(false) && task.is_some() && !runtime.native_started {
            return Err("The embedded Mac worker is unavailable in this build.".into());
        }
        if let Some(text) = task.filter(|_| permission.is_none()) {
            let url = runtime.origin.join("/api/mac/request").map_err(|e| e.to_string())?;
            let client = reqwest::Client::builder().timeout(Duration::from_secs(15))
                .redirect(reqwest::redirect::Policy::none()).no_proxy().build().map_err(|e| e.to_string())?;
            let origin = runtime.origin.origin().ascii_serialization();
            let mut submitted = None;
            for attempt in 0..6 {
                let result = tauri::async_runtime::block_on(async {
                    let response = client.post(url.clone()).header("Origin", origin.as_str())
                        .header("X-Tony-Workspace-Session", runtime.web_session.as_str())
                        .json(&serde_json::json!({"text": &text})).send().await
                        .map_err(|_| "Could not submit the task to Workspace.".to_string())?;
                    if response.status() == reqwest::StatusCode::SERVICE_UNAVAILABLE && attempt < 5 {
                        return Ok(None);
                    }
                    if response.status().is_success() {
                        let data: serde_json::Value = response.json().await.map_err(|_| "Workspace returned an invalid task receipt.".to_string())?;
                        return Ok(Some(data["task"].clone()));
                    }
                    let body: serde_json::Value = response.json().await.unwrap_or_default();
                    Err(body["error"].as_str().unwrap_or("Workspace could not accept the task.").to_string())
                })?;
                if result.is_some() { submitted = result; break; }
                std::thread::sleep(Duration::from_millis(350));
            }
            let task = submitted.ok_or("Mac control did not become ready.")?;
            if quiet.unwrap_or(false) { return Ok(serde_json::json!({"task": task})); }
        }
        if let Some(window) = app.get_webview_window("workspace") {
            window.show().and_then(|_| window.set_focus()).map_err(|e| e.to_string())?;
            return Ok(serde_json::json!({"permission": permission}));
        }
        let url = runtime.origin.clone();
        let session_script = format!("Object.defineProperty(window, '__TONY_WORKSPACE_SESSION', {{value: '{}'}});", runtime.web_session);
        let origin = url.origin();
        WebviewWindowBuilder::new(&app, "workspace", WebviewUrl::External(url))
            .title("TONY · WORKSPACE")
            .inner_size(1180.0, 800.0)
            .min_inner_size(820.0, 600.0)
            .initialization_script(&session_script)
            .on_navigation(move |next| next.origin() == origin)
            .build().map_err(|e| e.to_string())?;
        Ok(serde_json::json!({"permission": permission}))
    }).await.map_err(|_| "Workspace startup failed".to_string())?
}

#[tauri::command]
pub async fn mac_task_status(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let (url, token) = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        let shared = app.state::<Workspace>();
        let managed = shared.0.lock().map_err(|_| "Workspace state unavailable")?;
        let runtime = managed.as_ref().ok_or("Workspace is not running.")?;
        Ok((runtime.origin.join("/api/mac/task").map_err(|e| e.to_string())?, runtime.web_session.clone()))
    }).await.map_err(|_| "Could not access Workspace.".to_string())??;
    reqwest::Client::builder().timeout(Duration::from_secs(15)).no_proxy()
        .redirect(reqwest::redirect::Policy::none()).build().map_err(|e| e.to_string())?
        .get(url).header("X-Tony-Workspace-Session", token).send().await
        .map_err(|_| "Could not check Mac task status.".to_string())?.error_for_status()
        .map_err(|_| "Mac task status is unavailable.".to_string())?
        .json().await.map_err(|_| "Workspace returned an invalid task status.".to_string())
}
