import AppKit
import ApplicationServices
import Foundation
import OpenSkydiveClient
import OpenSkydiveCore

@MainActor private var session: ClientSession?

// Called on TONY's main thread so TCC attributes consent to the TONY app.
@MainActor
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
    config.confirmEveryAction = false
    config.nativeConfirmation = { request in
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Approve sensitive Mac action?"
        alert.informativeText = String(request.summary.prefix(600))
        alert.addButton(withTitle: "Deny").keyEquivalent = "\u{1b}"
        alert.addButton(withTitle: "Approve once").keyEquivalent = ""
        let deadline = min(request.countdown_s, 45)
        guard deadline > 0 else { return false }
        let expires = ProcessInfo.processInfo.systemUptime + deadline
        let timeout = Timer(timeInterval: deadline, repeats: false) { _ in MainActor.assumeIsolated { NSApp.abortModal() } }
        RunLoop.main.add(timeout, forMode: .modalPanel)
        defer { timeout.invalidate() }
        NSApp.activate(ignoringOtherApps: true)
        return alert.runModal() == .alertSecondButtonReturn &&
            ProcessInfo.processInfo.systemUptime < expires
    }
    config.flyToTargets = false
    let client = ClientSession(config: config)
    session = client
    client.start()
    return 0
}

@MainActor
@_cdecl("tony_skydive_stop")
public func tonySkydiveStop() {
    session?.close()
    session = nil
}
