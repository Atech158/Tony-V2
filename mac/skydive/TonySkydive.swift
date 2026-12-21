import ApplicationServices
import Foundation
import OpenSkydiveClient

private var session: ClientSession?

// Called on TONY's main thread so TCC attributes consent to the TONY app.
@_cdecl("tony_skydive_start")
public func tonySkydiveStart(_ path: UnsafePointer<CChar>) -> Int32 {
    if !CGPreflightScreenCaptureAccess() {
        _ = CGRequestScreenCaptureAccess()
        return 1
    }
    let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
    guard AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary) else { return 2 }
    session?.close()
    var config = SessionConfig()
    config.brainURL = URL(fileURLWithPath: String(cString: path))
    config.checkSteps = true
    config.confirmations = true
    config.autoConfirm = false
    config.flyToTargets = false
    let client = ClientSession(config: config)
    session = client
    client.start()
    return 0
}

@_cdecl("tony_skydive_stop")
public func tonySkydiveStop() {
    session?.close()
    session = nil
}
