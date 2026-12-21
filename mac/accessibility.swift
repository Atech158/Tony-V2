import Foundation
import AppKit
import ApplicationServices

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

let args = CommandLine.arguments
guard args.count == 4, args[1] == "press" else { fail("Usage: jarvis-ax press BUNDLE_ID BUTTON_TITLE") }
guard AXIsProcessTrusted() else { fail("Grant Accessibility permission to the Jarvis launcher.") }
guard let app = NSWorkspace.shared.frontmostApplication, app.bundleIdentifier == args[2] else {
    fail("The specified Mac app must be frontmost.")
}
let appElement = AXUIElementCreateApplication(app.processIdentifier)
guard let focused = attribute(appElement, kAXFocusedWindowAttribute),
      CFGetTypeID(focused) == AXUIElementGetTypeID() else { fail("The app has no accessible focused window.") }
var pending = [focused as! AXUIElement]
var matches: [AXUIElement] = []
var visited = 0
while let element = pending.popLast() {
    visited += 1
    guard visited <= 600 else { fail("The accessibility tree is too large to search safely.") }
    if attribute(element, kAXRoleAttribute) as? String == kAXButtonRole,
       attribute(element, kAXTitleAttribute) as? String == args[3],
       attribute(element, kAXEnabledAttribute) as? Bool == true {
        matches.append(element)
    }
    if let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] {
        pending.append(contentsOf: children)
    }
}
guard matches.count == 1 else { fail("Expected one enabled button with that exact title.") }
guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier,
      let current = attribute(appElement, kAXFocusedWindowAttribute), CFEqual(focused, current) else {
    fail("The focused window changed.")
}
guard AXUIElementPerformAction(matches[0], kAXPressAction as CFString) == .success else {
    fail("The button did not accept AXPress.")
}
print("Pressed the requested button.")
