#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, c_int, c_void, CStr, CString};
    use std::{os::unix::ffi::OsStrExt, path::Path, sync::OnceLock};
    use tauri::{Emitter, Manager};

    type Reply = unsafe extern "C" fn(*const c_char, i32) -> i32;
    type Notice = extern "C" fn(*const c_char, *const c_char, f64);
    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
    static REPLY: OnceLock<Reply> = OnceLock::new();

    #[link(name = "System")]
    extern "C" {
        fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
        fn dlsym(module: *mut c_void, name: *const c_char) -> *mut c_void;
    }

    extern "C" fn notice(id: *const c_char, summary: *const c_char, seconds: f64) {
        if id.is_null() || summary.is_null() { return; }
        let Some(app) = APP.get() else { return; };
        let id = unsafe { CStr::from_ptr(id) }.to_string_lossy();
        let summary = unsafe { CStr::from_ptr(summary) }.to_string_lossy();
        let _ = app.emit_to("main", "mac-confirmation",
            serde_json::json!({"id": id, "summary": summary, "seconds": seconds}));
        if seconds > 0.0 {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
    }

    pub(super) fn start(app: tauri::AppHandle, library: &Path, socket: &str) -> Result<(), String> {
        let name = CString::new(library.as_os_str().as_bytes()).map_err(|_| "Invalid Mac library path")?;
        let socket = CString::new(socket).map_err(|_| "Invalid Mac engine socket")?;
        let handle = unsafe { dlopen(name.as_ptr(), 2) };
        if handle.is_null() { return Err("The embedded Mac library could not load.".into()); }
        let start = unsafe { dlsym(handle, c"tony_skydive_start".as_ptr()) };
        let reply = unsafe { dlsym(handle, c"tony_skydive_reply".as_ptr()) };
        if start.is_null() || reply.is_null() { return Err("The embedded Mac library is incompatible.".into()); }
        let launch: unsafe extern "C" fn(*const c_char, Notice) -> i32 = unsafe { std::mem::transmute(start) };
        let _ = APP.set(app);
        let _ = REPLY.set(unsafe { std::mem::transmute::<*mut c_void, Reply>(reply) });
        match unsafe { launch(socket.as_ptr(), notice) } {
            0 => Ok(()),
            1 => Err("Enable Screen Recording for TONY in System Settings, then reopen Workspace.".into()),
            2 => Err("Enable Accessibility for TONY in System Settings, then reopen Workspace.".into()),
            _ => Err("TONY could not start Mac control.".into()),
        }
    }

    pub(super) fn reply(id: String, approved: bool) -> bool {
        let Ok(id) = CString::new(id) else { return false; };
        REPLY.get().is_some_and(|reply| unsafe { reply(id.as_ptr(), i32::from(approved)) == 1 })
    }
}

pub fn start(app: tauri::AppHandle, library: &std::path::Path, socket: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    { mac::start(app, library, socket) }
    #[cfg(not(target_os = "macos"))]
    { let _ = (app, library, socket); Err("Mac control requires macOS.".into()) }
}

#[tauri::command]
pub async fn reply_mac_confirmation(window: tauri::WebviewWindow, id: String, approved: bool) -> Result<bool, String> {
    if window.label() != "main" { return Err("Approve from TONY’s main window.".into()); }
    #[cfg(target_os = "macos")]
    {
        let (send, receive) = std::sync::mpsc::channel();
        window.run_on_main_thread(move || { let _ = send.send(mac::reply(id, approved)); })
            .map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || receive.recv().unwrap_or(false))
            .await.map_err(|_| "Could not send approval.".into())
    }
    #[cfg(not(target_os = "macos"))]
    { let _ = (id, approved); Ok(false) }
}
