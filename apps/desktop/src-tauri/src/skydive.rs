#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, c_int, c_void, CString};
    use std::{os::unix::ffi::OsStrExt, path::Path};

    #[link(name = "System")]
    extern "C" {
        fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
        fn dlsym(module: *mut c_void, name: *const c_char) -> *mut c_void;
    }

    pub(super) fn start(library: &Path, socket: &str) -> Result<(), String> {
        let name = CString::new(library.as_os_str().as_bytes()).map_err(|_| "Invalid Mac library path")?;
        let socket = CString::new(socket).map_err(|_| "Invalid Mac engine socket")?;
        // The signed library ships with TONY; snapshot/action callbacks remain
        // in TONY's process so permissions belong to the app.
        let handle = unsafe { dlopen(name.as_ptr(), 2) };
        if handle.is_null() { return Err("The embedded Mac library could not load.".into()); }
        let symbol = unsafe { dlsym(handle, c"tony_skydive_start".as_ptr()) };
        if symbol.is_null() { return Err("The embedded Mac library is incompatible.".into()); }
        let launch: unsafe extern "C" fn(*const c_char) -> i32 = unsafe { std::mem::transmute(symbol) };
        match unsafe { launch(socket.as_ptr()) } {
            0 => Ok(()),
            1 => Err("Enable Screen Recording for TONY in System Settings, then reopen Workspace.".into()),
            2 => Err("Enable Accessibility for TONY in System Settings, then reopen Workspace.".into()),
            _ => Err("TONY could not start Mac control.".into()),
        }
    }
}

pub fn start(library: &std::path::Path, socket: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    { mac::start(library, socket) }
    #[cfg(not(target_os = "macos"))]
    { let _ = (library, socket); Err("Mac control requires macOS.".into()) }
}
