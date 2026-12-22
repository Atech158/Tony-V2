#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use rand::{rngs::OsRng, RngCore};
use serde_json::{json, Value};
use std::{io::{BufRead, BufReader, Write}, process::{Child, ChildStdin, Command, Stdio}, sync::Mutex};
use tauri::Manager;
mod microphone;
mod updates;
mod workspace;
mod skydive;
#[tauri::command]
async fn microphone_permission(request: bool) -> Result<String,String> {
 tauri::async_runtime::spawn_blocking(move || microphone::permission(request)).await.map_err(|_|"Microphone permission check failed".to_string())?
}

struct Backend { child: Mutex<Child>, stdin: Mutex<Option<ChildStdin>>, port: u16, skydive_directory: Option<String>, token: String, client: reqwest::Client }
impl Drop for Backend {
 fn drop(&mut self) {
  self.stdin.lock().unwrap().take();
  if let Ok(child)=self.child.get_mut() {
   for _ in 0..20 { if child.try_wait().ok().flatten().is_some() {return;} std::thread::sleep(std::time::Duration::from_millis(100)); }
   let _=child.kill(); let _=child.wait();
  }
 }
}
#[tauri::command]
async fn rpc(request: Value, backend: tauri::State<'_, Backend>) -> Result<Value,String> {
 if !request.is_object() { return Err("Invalid request".into()); }
 let body=backend.client.post(format!("http://127.0.0.1:{}/rpc",backend.port)).bearer_auth(&backend.token).json(&request).send().await.map_err(|_|"Local backend unavailable")?;
 body.json::<Value>().await.map_err(|_|"Invalid local backend response".into())
}
fn start_backend(app: &tauri::App) -> Result<Backend, Box<dyn std::error::Error>> {
 let mut secret=[0u8;32]; OsRng.fill_bytes(&mut secret);let token=secret.iter().map(|b|format!("{:02x}",b)).collect::<String>();
 let mut command;
 if cfg!(debug_assertions) {
   let root=std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
   command=Command::new(root.join(".venv/bin/python"));command.args(["-m","tony.server"]).current_dir(&root);
   command.env("PYTHONPATH", root.join(".jarvis/build/open-skydive/src"));
   let env_file = root.join(".env");
   if env_file.is_file() { command.env("TONY_SKYDIVE_DEV_ENV", env_file); }
 } else {
   command=Command::new(app.path().resource_dir()?.join("binaries/tony-backend/tony-backend"));
 }
 let local=app.path().app_local_data_dir()?.join("assistant");
 command.env("TONY_DATA_DIR",local).env("TONY_WORKSPACE_ENABLED","1");
 let mut child=command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::inherit()).spawn()?;
 let mut stdin=child.stdin.take().ok_or("No private bootstrap pipe")?;
 writeln!(stdin,"{}",json!({"token":token}))?;stdin.flush()?;
 let stdout=child.stdout.take().ok_or("No backend handshake")?;
 let (sender,receiver)=std::sync::mpsc::channel();
 std::thread::spawn(move || {let mut reader=BufReader::new(stdout);let mut line=String::new();let _=reader.read_line(&mut line);let _=sender.send(line);for _ in reader.lines() {}});
 let line=match receiver.recv_timeout(std::time::Duration::from_secs(90)){Ok(line)=>line,Err(e)=>{let _=child.kill();return Err(Box::new(e));}};
 let ready:Value=match serde_json::from_str(&line) {
  Ok(value)=>value,
  Err(_)=>{let _=child.kill();let _=child.wait();return Err("TONY’s local Python backend could not start. Check the backend error above. For source builds, install dependencies in a Python 3.12 .venv.".into());}
 };
 let port=ready["port"].as_u64().ok_or("Backend startup failed")? as u16;
 let skydive_directory = ready["skydive_directory"].as_str().map(str::to_owned);
 Ok(Backend{skydive_directory,child:Mutex::new(child),stdin:Mutex::new(Some(stdin)),port,token,client:reqwest::Client::builder().timeout(std::time::Duration::from_secs(45)).build()?})
}
fn main(){
 tauri::Builder::default()
 .plugin(tauri_plugin_updater::Builder::new().pubkey(include_str!("../updater-public-key.txt").trim()).build())
 .manage(updates::UpdateState::default())
 .manage(workspace::Workspace::default())
 .setup(|app|{let backend=start_backend(app)?;app.manage(backend);Ok(())})
 .invoke_handler(tauri::generate_handler![rpc,skydive::reply_mac_confirmation,workspace::open_workspace,workspace::mac_task_status,workspace::try_open_mac_app,workspace::workspace_set_intelligence,microphone_permission,updates::updates_config,updates::updates_set_feed,updates::updates_set_token,updates::updates_check,updates::updates_install])
 .run(tauri::generate_context!()).expect("TONY failed to launch");
}
