//! Signed release updates. Feed location is editable; the trust key is compiled in.
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, time::Duration};
use tauri::{Emitter, Manager};
use tauri_plugin_updater::UpdaterExt;
const DEFAULT_FEED: &str = "https://github.com/Atech158/Tony-V2/releases/latest/download/latest.json";
static TOKEN_CACHE: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

#[derive(Default, Deserialize, Serialize)]
struct Feed { endpoint: String }
#[derive(Clone, Default, Serialize)]
pub struct UpdateInfo {
    configured: bool,
    available: bool,
    version: String,
    notes: String,
    endpoint: String,
    message: String,
    private_access: bool,
}
#[derive(Default)]
pub struct UpdateState { operation: tauri::async_runtime::Mutex<()> }

#[cfg(target_os="macos")]
fn github_token(interactive: bool) -> Result<Option<String>,String> {
    if let Some(token)=TOKEN_CACHE.lock().map_err(|_|"Credential cache unavailable")?.clone(){return Ok(Some(token));}
    use security_framework::item::{ItemSearchOptions,ItemClass,SearchResult};
    let result=if interactive {
        security_framework::passwords::get_generic_password("app.tony.v2.github-updates","read-only-token")
    } else {
        let mut search=ItemSearchOptions::new();
        search.class(ItemClass::generic_password()).service("app.tony.v2.github-updates").account("read-only-token").load_data(true).skip_authenticated_items(true);
        search.search().map(|items|items.into_iter().find_map(|item|if let SearchResult::Data(data)=item{Some(data)}else{None}).unwrap_or_default())
    };
    match result {
        Ok(bytes)=>{
            if bytes.is_empty(){return Ok(None);}
            let token=String::from_utf8(bytes).map_err(|_|"Stored GitHub access is invalid")?;
            *TOKEN_CACHE.lock().map_err(|_|"Credential cache unavailable")?=Some(token.clone());Ok(Some(token))
        },
        Err(error) if error.code()==-25300=>Ok(None),
        Err(_)=>Err("GitHub update access could not be read from Keychain".into()),
    }
}
#[cfg(not(target_os="macos"))]
fn github_token(_interactive: bool) -> Result<Option<String>,String> { Ok(None) }

fn private_access_configured() -> bool {
    if TOKEN_CACHE.lock().ok().is_some_and(|cache|cache.is_some()){return true;}
    #[cfg(target_os="macos")]
    {
        use security_framework::item::{ItemSearchOptions,ItemClass};
        let mut search=ItemSearchOptions::new();
        search.class(ItemClass::generic_password()).service("app.tony.v2.github-updates").account("read-only-token").load_attributes(true).skip_authenticated_items(true);
        search.search().is_ok_and(|items|!items.is_empty())
    }
    #[cfg(not(target_os="macos"))]
    {false}
}

#[tauri::command]
pub async fn updates_set_token(app: tauri::AppHandle, state: tauri::State<'_,UpdateState>, token: String) -> Result<UpdateInfo,String> {
    let _operation=state.operation.try_lock().map_err(|_|"An update operation is already running")?;
    if token.len()>1024 || token.contains('\n') || token.contains('\r') { return Err("Invalid GitHub token".into()); }
    tauri::async_runtime::spawn_blocking(move || -> Result<(),String> {
        #[cfg(target_os="macos")]
        {
            use security_framework::passwords::{set_generic_password,delete_generic_password};
            if token.trim().is_empty() {
                if let Err(error)=delete_generic_password("app.tony.v2.github-updates","read-only-token") {
                    if error.code()!=-25300 {return Err("Could not remove GitHub access from Keychain".into());}
                }
            } else {
                set_generic_password("app.tony.v2.github-updates","read-only-token",token.trim().as_bytes()).map_err(|_|"Could not save GitHub access in Keychain")?;
            }
            *TOKEN_CACHE.lock().map_err(|_|"Credential cache unavailable")?=if token.trim().is_empty(){None}else{Some(token.trim().to_string())};
            Ok(())
        }
        #[cfg(not(target_os="macos"))]
        { Err("Private update access is currently supported on macOS".into()) }
    }).await.map_err(|_|"Keychain operation failed")??;
    updates_config(app)
}
fn github_repository(url: &reqwest::Url) -> Option<String> {
    if url.host_str()!=Some("github.com") {return None;}
    let parts:Vec<_>=url.path_segments()?.collect();
    if parts.len()!=6 || parts[2..]!=["releases","latest","download","latest.json"] {return None;}
    if parts[..2].iter().any(|part|part.is_empty()||!part.chars().all(|c|c.is_ascii_alphanumeric()||"_.-".contains(c))) {return None;}
    Some(format!("{}/{}",parts[0],parts[1]))
}
fn github_asset(url: &reqwest::Url,repo: &str) -> bool {
    url.host_str()==Some("api.github.com") && url.path().to_ascii_lowercase().strip_prefix(&format!("/repos/{}/releases/assets/",repo.to_ascii_lowercase())).is_some_and(|id|id.parse::<u64>().is_ok_and(|id|id>0))
}

fn path(app: &tauri::AppHandle) -> Result<PathBuf,String> {
    Ok(app.path().app_config_dir().map_err(|_|"Update configuration is unavailable")?.join("updates.json"))
}
fn read_feed(app: &tauri::AppHandle) -> Result<Feed,String> {
    let path=path(app)?;
    if !path.exists() { return Ok(Feed{endpoint:DEFAULT_FEED.into()}); }
    serde_json::from_slice(&fs::read(path).map_err(|_|"Could not read update configuration")?)
        .map_err(|_|"Update configuration is invalid".into())
}
fn valid_endpoint(value: &str) -> Result<reqwest::Url,String> {
    if value.len()>2048 { return Err("Update feed URL is too long".into()); }
    let url=reqwest::Url::parse(value).map_err(|_|"Enter a valid HTTPS release-feed URL")?;
    if url.scheme()!="https" || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() || url.query().is_some() || url.fragment().is_some() {
        return Err("Use an HTTPS feed URL without embedded credentials, query parameters or fragments".into());
    }
    Ok(url)
}
fn empty_info(feed: Feed) -> UpdateInfo {
    let configured=!feed.endpoint.is_empty();
    UpdateInfo { configured,endpoint:feed.endpoint,message:if configured {"Ready to check for updates"} else {"Set a GitHub Releases feed to enable updates"}.into(),..Default::default() }
}
#[tauri::command]
pub fn updates_config(app: tauri::AppHandle) -> Result<UpdateInfo,String> {
    let mut info=empty_info(read_feed(&app)?);info.private_access=private_access_configured();Ok(info)
}
#[tauri::command]
pub fn updates_set_feed(app: tauri::AppHandle, endpoint: String) -> Result<UpdateInfo,String> {
    let endpoint=endpoint.trim().to_string();
    if !endpoint.is_empty() { valid_endpoint(&endpoint)?; }
    let file=path(&app)?;
    fs::create_dir_all(file.parent().ok_or("Invalid update configuration path")?).map_err(|_|"Could not save update feed")?;
    let temporary=file.with_extension("json.tmp");
    fs::write(&temporary,serde_json::to_vec(&Feed{endpoint:endpoint.clone()}).map_err(|_|"Could not encode update feed")?).map_err(|_|"Could not save update feed")?;
    fs::rename(temporary,file).map_err(|_|"Could not save update feed")?;
    updates_config(app)
}
async fn check(app: &tauri::AppHandle, seconds: u64, interactive: bool) -> Result<(Feed,Option<tauri_plugin_updater::Update>),String> {
    let feed=read_feed(app)?;
    if feed.endpoint.is_empty() { return Ok((feed,None)); }
    let url=valid_endpoint(&feed.endpoint)?;
    let mut builder=app.updater_builder().timeout(Duration::from_secs(seconds));
    let mut authenticated_repo=None;
    if let Some(repo)=github_repository(&url) {
        let token=tauri::async_runtime::spawn_blocking(move||github_token(interactive)).await.map_err(|_|"Keychain operation failed")??;
        let client=reqwest::Client::builder().timeout(Duration::from_secs(20)).user_agent("Tony-Updater").build().map_err(|_|"Could not initialize release access")?;
        let mut request=client.get(format!("https://api.github.com/repos/{repo}/releases/latest"));
        if let Some(ref token)=token {request=request.bearer_auth(token);}
        let response=request.send().await.map_err(|_|"Could not reach GitHub Releases")?;
        if !response.status().is_success() {
            return Err("No accessible published release. For a private repository, configure a read-only GitHub token and publish the first release.".into());
        }
        let release:serde_json::Value=response.json().await.map_err(|_|"Invalid GitHub release metadata")?;
        let asset_url=release.get("assets").and_then(|a|a.as_array()).and_then(|assets|assets.iter().find(|asset|asset.get("name").and_then(|v|v.as_str())==Some("latest.json"))).and_then(|asset|asset.get("url")).and_then(|v|v.as_str()).ok_or("The latest release has no signed update feed yet")?;
        let endpoint=valid_endpoint(asset_url)?;
        if !github_asset(&endpoint,&repo) {return Err("Invalid GitHub release asset URL".into());}
        builder=builder.endpoints(vec![endpoint]).map_err(|_|"Invalid release feed")?.header("Accept","application/octet-stream").map_err(|_|"Invalid release header")?;
        if let Some(token)=token {
            builder=builder.header("Authorization",format!("Bearer {token}")).map_err(|_|"Invalid GitHub access token")?;
            authenticated_repo=Some(repo);
        }
    } else {
        builder=builder.endpoints(vec![url]).map_err(|_|"Invalid release feed")?;
    }
    let updater=builder.build().map_err(|_|"Could not initialize signed updates")?;
    let update=updater.check().await.map_err(|_|"Could not check releases. Check the feed URL and network, then retry.")?;
    if let (Some(repo),Some(update))=(authenticated_repo,update.as_ref()) {
        if !github_asset(&update.download_url,&repo) {return Err("Private update downloads must use this repository's GitHub asset API".into());}
    }
    Ok((feed,update))
}
#[tauri::command]
pub async fn updates_check(app: tauri::AppHandle,state: tauri::State<'_,UpdateState>,interactive: bool) -> Result<UpdateInfo,String> {
    let _operation=state.operation.try_lock().map_err(|_|"An update operation is already running")?;
    let (feed,update)=check(&app,20,interactive).await?;
    let mut info=empty_info(feed);
    info.private_access=private_access_configured();
    if let Some(update)=update {
        valid_endpoint(update.download_url.as_str())?;
        info.available=true;info.version=update.version;info.notes=update.body.unwrap_or_default();
        info.message=format!("Tony {} is available",info.version);
    } else if info.configured { info.message="Tony is up to date".into(); }
    Ok(info)
}
#[tauri::command]
pub async fn updates_install(app: tauri::AppHandle,state: tauri::State<'_,UpdateState>,version: String) -> Result<(),String> {
    let _operation=state.operation.try_lock().map_err(|_|"An update operation is already running")?;
    let (_,update)=check(&app,300,true).await?;
    let update=update.ok_or("No newer update is available")?;
    if update.version!=version { return Err("The available release changed. Check updates again before installing.".into()); }
    valid_endpoint(update.download_url.as_str())?;
    let progress_app=app.clone();let mut received=0usize;
    update.download_and_install(move |chunk,total| {
        received+=chunk;
        let _=progress_app.emit("update-progress",serde_json::json!({"received":received,"total":total}));
    },||{}).await.map_err(|_|"Update could not be verified or installed. Your current app remains installed; retry or use the installer.".to_string())?;
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn update_feed_requires_https_without_secrets() {
        assert!(valid_endpoint("https://github.com/example/tony/releases/latest/download/latest.json").is_ok());
        for value in ["http://example.com/latest.json","file:///tmp/update.json","https://user:password@example.com/a","https://example.com/a?token=secret","https://example.com/a#x"] {
            assert!(valid_endpoint(value).is_err(),"{value}");
        }
    }
    #[test]
    fn unconfigured_feed_does_not_claim_up_to_date() {
        let info=empty_info(Feed::default());assert!(!info.configured && !info.available);
        assert!(info.message.contains("Set a GitHub"));
    }
    #[test]
    fn private_token_stays_scoped_to_the_selected_repository() {
        assert_eq!(github_repository(&valid_endpoint(DEFAULT_FEED).unwrap()).as_deref(),Some("Atech158/Tony-V2"));
        assert!(github_asset(&valid_endpoint("https://api.github.com/repos/Atech158/Tony-V2/releases/assets/42").unwrap(),"Atech158/Tony-V2"));
        for url in ["https://evil.example/repos/Atech158/Tony-V2/releases/assets/42","https://api.github.com/repos/other/repo/releases/assets/42"] {
            assert!(!github_asset(&valid_endpoint(url).unwrap(),"Atech158/Tony-V2"));
        }
    }
    #[test]
    fn release_configuration_requires_signed_versions_and_rejects_downgrades() {
        let config:serde_json::Value=serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(config["plugins"]["updater"]["requireSignedVersion"],true);
        assert_ne!(config["plugins"]["updater"]["allowDowngrades"],true);
        assert_eq!(config["plugins"]["updater"]["pubkey"],include_str!("../updater-public-key.txt").trim());
    }
}
