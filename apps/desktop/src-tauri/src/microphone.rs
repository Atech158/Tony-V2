//! OS permission belongs to the app, not the Python helper. Only an explicit
//! user request may show the OS permission prompt; status queries never prompt.
#[cfg(target_os = "macos")]
pub fn permission(request: bool) -> Result<String, String> {
    use objc2_av_foundation::{AVAuthorizationStatus, AVCaptureDevice, AVMediaTypeAudio};
    let media = unsafe { AVMediaTypeAudio }.ok_or("Microphone media type unavailable")?;
    let status = unsafe { AVCaptureDevice::authorizationStatusForMediaType(media) };
    if status == AVAuthorizationStatus::Authorized { return Ok("granted".into()); }
    if status == AVAuthorizationStatus::Denied { return Ok("denied".into()); }
    if status == AVAuthorizationStatus::Restricted { return Ok("restricted".into()); }
    if !request { return Ok("not_requested".into()); }
    let (sender, receiver) = std::sync::mpsc::channel();
    let handler = block2::RcBlock::new(move |allowed: objc2::runtime::Bool| { let _ = sender.send(allowed.as_bool()); });
    unsafe { AVCaptureDevice::requestAccessForMediaType_completionHandler(media, &handler); }
    receiver.recv_timeout(std::time::Duration::from_secs(120))
        .map(|allowed| if allowed { "granted".into() } else { "denied".into() })
        .map_err(|_| "Microphone permission request timed out. Retry after responding to macOS.".into())
}
#[cfg(not(target_os = "macos"))]
pub fn permission(_request: bool) -> Result<String, String> { Ok("platform_managed".into()) }
