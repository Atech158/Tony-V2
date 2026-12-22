import ApplicationServices
import Foundation
import OpenSkydiveClient
import OpenSkydiveCore

@MainActor private var session: ClientSession?
public typealias ConfirmationNotice = @convention(c) (UnsafePointer<CChar>, UnsafePointer<CChar>, Double) -> Void
@MainActor private var pending: (id: String, deadline: Double, reply: (Bool) -> Void)?
@MainActor private var notify: ConfirmationNotice?

@MainActor private func finish(_ id: String, approved: Bool) -> Bool {
    guard let current = pending, current.id == id else { return false }
    pending = nil
    let timely = ProcessInfo.processInfo.systemUptime < current.deadline
    current.reply(approved && timely)
    id.withCString { key in "".withCString { notify?(key, $0, 0) } }
    return timely
}

// Called on TONY's main thread so TCC attributes consent to the TONY app.
@MainActor
@_cdecl("tony_skydive_start")
public func tonySkydiveStart(_ path: UnsafePointer<CChar>, _ notice: ConfirmationNotice?) -> Int32 {
    if !CGPreflightScreenCaptureAccess() {
        _ = CGRequestScreenCaptureAccess()
        return 1
    }
    let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
    guard AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary) else { return 2 }
    if let id = pending?.id { _ = finish(id, approved: false) }
    session?.close()
    notify = notice
    var config = SessionConfig()
    config.brainURL = URL(fileURLWithPath: String(cString: path))
    config.checkSteps = true
    config.confirmations = true
    config.confirmEveryAction = false
    config.nativeConfirmation = { request, reply in
        let seconds = min(request.countdown_s, 45)
        guard seconds > 0, let notice = notify else { reply(false); return }
        if let id = pending?.id { _ = finish(id, approved: false) }
        let id = request.confirm_id
        pending = (id, ProcessInfo.processInfo.systemUptime + seconds, reply)
        id.withCString { key in
            String(request.summary.prefix(600)).withCString { notice(key, $0, seconds) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) {
            _ = finish(id, approved: false)
        }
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
    if let id = pending?.id { _ = finish(id, approved: false) }
    session?.close()
    session = nil
}

@MainActor
@_cdecl("tony_skydive_reply")
public func tonySkydiveReply(_ id: UnsafePointer<CChar>, _ approved: Int32) -> Int32 {
    finish(String(cString: id), approved: approved == 1) ? 1 : 0
}
