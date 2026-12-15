import AppKit
import ScreenCaptureKit
import ApplicationServices

// A private stdin/stdout worker. The connector owns authentication, sessions and receipts.
typealias JSON = [String: Any]
struct Failure: Error {
    let code: String, message: String
    init(_ message: String, _ code: String = "COMPUTER_MAC_DESKTOP") {
        self.message = message
        self.code = code
    }
}
let changed = Failure("显示器布局已变化，请重新获取画面。", "COMPUTER_DESKTOP_LAYOUT_CHANGED")
let denied = Failure("请在 Mac 系统设置 → 隐私与安全性 → 屏幕与系统录音中允许 「RabiRoute 远程控制」，然后重新连接。", "COMPUTER_MAC_SCREEN_PERMISSION")
let noInput = Failure("请在 Mac 系统设置 → 隐私与安全性 → 辅助功能中允许 「RabiRoute 远程控制」，然后重新连接。", "COMPUTER_MAC_INPUT_PERMISSION")

func send(_ response: JSON) {
    guard var data = try? JSONSerialization.data(withJSONObject: response, options: [.withoutEscapingSlashes]) else { return }
    data.append(10)
    FileHandle.standardOutput.write(data)
}

extension CGRect {
    var json: JSON { ["x": minX, "y": minY, "width": width, "height": height] }
}
struct Display {
    let id: CGDirectDisplayID
    let bounds: CGRect
    var name: String { String(id) }
    var info: JSON {
        DispatchQueue.main.sync {
            let screen = NSScreen.screens.first {
                ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == id
            }
            var work = bounds
            if let screen {
                let area = screen.visibleFrame
                work = CGRect(x: area.minX, y: bounds.minY + screen.frame.maxY - area.maxY,
                              width: area.width, height: area.height).integral
            }
            return ["displayId": name, "primary": id == CGMainDisplayID(), "nativeBounds": bounds.json,
                    "workArea": work.json, "scale": screen?.backingScaleFactor ?? 1, "name": screen?.localizedName ?? "Mac " + name]
        }
    }
}
struct Layout {
    let displays: [Display]
    let revision: String
    init() throws {
        var count: UInt32 = 0
        guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { throw changed }
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        guard CGGetActiveDisplayList(count, &ids, &count) == .success else { throw changed }
        displays = ids.prefix(Int(count)).filter { CGDisplayMirrorsDisplay($0) == kCGNullDirectDisplay }
            .map { Display(id: $0, bounds: CGDisplayBounds($0)) }
        guard !displays.isEmpty else { throw changed }
        revision = displays.map { "\($0.id):\($0.bounds):\(CGDisplayRotation($0.id))" }.joined(separator: "|")
    }
    func rect(_ spec: JSON) throws -> CGRect {
        if let id = spec["layoutRevision"] as? String, id != revision { throw changed }
        let scope = spec["scope"] as? String ?? "virtual"
        if scope == "virtual" { return displays.reduce(CGRect.null) { $0.union($1.bounds) } }
        guard scope == "display" || scope == "region" else { throw Failure("Mac 只支持前台桌面和显示器区域。") }
        guard let display = displays.first(where: { $0.name == spec["displayId"] as? String }) else { throw changed }
        if scope == "display" { return display.bounds }
        guard let r = spec["region"] as? [String: Double], let x = r["x"], let y = r["y"],
              let w = r["width"], let h = r["height"], w > 0, h > 0 else { throw changed }
        let region = CGRect(x: display.bounds.minX + x, y: display.bounds.minY + y, width: w, height: h)
        guard display.bounds.contains(region) else { throw changed }
        return region
    }
}

// SCK callbacks run independently of the serial command queue and AppKit run loop.
func awaitResult<T>(_ start: (@escaping (T?, Error?) -> Void) -> Void) throws -> T {
    let done = DispatchSemaphore(value: 0)
    var value: T?, failure: Error?
    start { item, error in value = item; failure = error; done.signal() }
    guard done.wait(timeout: .now() + 4) == .success else { throw Failure("Mac 屏幕采集超时。") }
    if let failure { throw failure }
    guard let value else { throw changed }
    return value
}

struct Frame {
    let source: JSON, bounds: CGRect, created: TimeInterval
}
var frames = [String: Frame]()
var content: SCShareableContent?
var contentRevision = ""
func capture(_ body: JSON) throws -> JSON {
    guard CGPreflightScreenCaptureAccess() else { throw denied }
    let layout = try Layout()
    let spec = body["captureSpec"] as? JSON ?? ["scope": "virtual"]
    let bounds = try layout.rect(spec)
    let mode = body["agentSampling"] as? String
    let limit = body["maxWidth"] as? Int
    let fit = mode == nil || limit != nil ? 1.0 : min(1600 / bounds.width, 1440 / bounds.height)
    let scale = min(1, fit, Double(limit ?? Int(bounds.width)) / bounds.width)
    let width = max(1, Int(bounds.width * scale)), height = max(1, Int(bounds.height * scale))
    guard width <= 16384, height <= 16384, width * height <= 16777216,
          let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { throw Failure("请降低画面宽度。") }
    if content == nil || contentRevision != layout.revision {
        content = try awaitResult { SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true, completionHandler: $0) }
        contentRevision = layout.revision
    }
    func sample() throws -> CGImage {
        for display in layout.displays {
            let part = bounds.intersection(display.bounds)
            if part.isEmpty { continue }
            guard let screen = content?.displays.first(where: { $0.displayID == display.id }) else { content = nil; throw changed }
            let filter = SCContentFilter(display: screen, excludingWindows: [])
            let config = SCStreamConfiguration()
            config.showsCursor = true
            config.sourceRect = part.offsetBy(dx: -display.bounds.minX, dy: -display.bounds.minY)
            config.width = max(1, Int((part.width * scale).rounded()))
            config.height = max(1, Int((part.height * scale).rounded()))
            let image: CGImage
            do {
                image = try awaitResult { SCScreenshotManager.captureImage(contentFilter: filter, configuration: config, completionHandler: $0) }
            } catch { content = nil; throw error }
            ctx.draw(image, in: CGRect(x: (part.minX - bounds.minX) * scale, y: (bounds.maxY - part.maxY) * scale,
                                       width: part.width * scale, height: part.height * scale))
        }
        guard try Layout().revision == layout.revision, let image = ctx.makeImage() else { throw changed }
        return image
    }
    var image = try sample()
    var at = [0], tiles = [JSON]()
    if mode == "fast" || mode == "standard" {
        let start = ProcessInfo.processInfo.systemUptime
        let factor = min(1.0, 288.0 / Double(width), 162.0 / Double(height))
        let w = max(1, Int(Double(width)*factor)), h = max(1, Int(Double(height)*factor))
        func preview(_ raw: CGImage) -> CGImage? {
            guard let small = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 4*w,
                                        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
            else { return nil }
            small.draw(raw, in: CGRect(x: 0, y: 0, width: w, height: h))
            return small.makeImage()
        }
        var previous = preview(image)
        var earlier = [(Int, CGImage)]()
        for offset in (mode == "fast" ? [48,130] : [85,220]) {
            let wait = start + Double(offset)/1000 - ProcessInfo.processInfo.systemUptime
            if wait > 0 { Thread.sleep(forTimeInterval: wait) }
            guard active == (body["sampleControl"] as? String), let before = previous,
                  let next = try? sample(), let after = preview(next),
                  let a = before.dataProvider?.data, let b = after.dataProvider?.data else { break }
            let different = !CFEqual(a,b)
            if different { earlier.append((at.last ?? 0, before)) }
            image = next
            previous = after
            at.append(Int((ProcessInfo.processInfo.systemUptime-start)*1000))
            if (!different && mode == "fast") || (at.last ?? 0) >= 220 { break }
        }
        if !earlier.isEmpty {
            let tileWidth = min(w,(width-4*(earlier.count+1))/earlier.count)
            let tileHeight = max(1,h*tileWidth/w), strip = tileHeight+8
            if tileWidth >= 24, tileHeight >= 8, let canvas = CGContext(data: nil, width: width, height: height+strip,
                    bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) {
                canvas.setFillColor(CGColor(gray: 0.12, alpha: 1))
                canvas.fill(CGRect(x: 0, y: 0, width: width, height: strip))
                canvas.draw(image, in: CGRect(x: 0, y: strip, width: width, height: height))
                for (i, item) in earlier.enumerated() {
                    let x = 4 + i*(tileWidth+4)
                    canvas.draw(item.1, in: CGRect(x: x, y: 4, width: tileWidth, height: tileHeight))
                    tiles.append(["atMs":item.0, "rect":["x":x,"y":height+4,"width":tileWidth,"height":tileHeight]])
                }
                if let composed = canvas.makeImage() { image = composed } else { tiles.removeAll() }
            }
        }
    }
    let jpeg = mode != nil || body["desktopJpeg"] as? Bool == true
    let bitmap = NSBitmapImageRep(cgImage: image)
    guard let data = bitmap.representation(using: jpeg ? .jpeg : .png, properties: [.compressionFactor: mode == nil ? 0.78 : 0.86]),
          data.count <= 12 * 1024 * 1024 else { throw Failure("请降低画面宽度。") }
    let id = UUID().uuidString
    var source = spec
    source["scope"] = spec["scope"] ?? "virtual"
    source["instanceId"] = body["instanceId"]
    source["kind"] = "desktop"
    source["coordinateSpace"] = "capture"
    source["frameId"] = id
    source["imageItemId"] = UUID().uuidString
    source["layoutRevision"] = layout.revision
    source["bounds"] = bounds.json
    source["width"] = width
    source["height"] = height
    let now = ProcessInfo.processInfo.systemUptime
    frames = frames.filter { now - $0.value.created < 60 }
    if frames.count >= 256, let key = frames.min(by: { $0.value.created < $1.value.created })?.key { frames.removeValue(forKey: key) }
    frames[id] = Frame(source: source, bounds: bounds, created: now)
    var result: JSON = ["source": source, "width": width, "height": image.height, "rawBounds": bounds.json, "bounds": bounds.json, "frameId": id,
            "capturedAt": ISO8601DateFormatter().string(from: Date()), "mimeType": jpeg ? "image/jpeg" : "image/png",
            "data": data.base64EncodedString()]
    if mode == "fast" || mode == "standard" {
        result["samples"] = ["atMs":at, "latest":["x":0,"y":0,"width":width,"height":height],
            "earlier":tiles, "coordinates":"Use capture.source on the latest top image only. Earlier previews are not clickable."] as JSON
    }
    return result
}

let codes: [String: CGKeyCode] = [
    "A":0,"S":1,"D":2,"F":3,"H":4,"G":5,"Z":6,"X":7,"C":8,"V":9,"B":11,"Q":12,"W":13,"E":14,
    "R":15,"Y":16,"T":17,"1":18,"2":19,"3":20,"4":21,"6":22,"5":23,"OEM_PLUS":24,"9":25,
    "7":26,"OEM_MINUS":27,"8":28,"0":29,"OEM6":30,"O":31,"U":32,"OEM4":33,"I":34,"P":35,
    "ENTER":36,"L":37,"J":38,"OEM7":39,"K":40,"OEM1":41,"OEM5":42,"OEM_COMMA":43,"OEM2":44,
    "N":45,"M":46,"OEM_PERIOD":47,"TAB":48,"SPACE":49,"OEM3":50,"BACKSPACE":51,"ESCAPE":53,
    "WIN":55,"COMMAND":55,"CMD":55,"SHIFT":56,"ALT":58,"OPTION":58,"CTRL":59,"CONTROL":59,
    "F17":64,"F18":79,"F19":80,"F20":90,"F5":96,"F6":97,"F7":98,"F3":99,"F8":100,
    "F9":101,"F11":103,"F13":105,"F16":106,"F14":107,"F10":109,"F12":111,"F15":113,
    "HOME":115,"PAGEUP":116,"DELETE":117,"F4":118,"END":119,"F2":120,"PAGEDOWN":121,
    "F1":122,"LEFT":123,"RIGHT":124,"DOWN":125,"UP":126
]
let modifiers: [CGKeyCode: CGEventFlags] = [55:.maskCommand,56:.maskShift,58:.maskAlternate,59:.maskControl]
let buttons: [String: (CGMouseButton, CGEventType, CGEventType, CGEventType)] = [
    "left":(.left,.leftMouseDown,.leftMouseUp,.leftMouseDragged),
    "right":(.right,.rightMouseDown,.rightMouseUp,.rightMouseDragged),
    "middle":(.center,.otherMouseDown,.otherMouseUp,.otherMouseDragged)
]
var heldKeys = [CGKeyCode](), heldButtons = [String]()
var active: String?
var idleTimer: DispatchSourceTimer?
var idleSeconds: Double?
func refreshLease() {
    idleTimer?.cancel()
    guard let id = active, let seconds = idleSeconds else { return }
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + seconds)
    timer.setEventHandler {
        if active == id {
            finish()
            send(["event":"control-ended", "controlSessionId":id, "reason":"idle-timeout"])
        }
    }
    idleTimer = timer
    timer.resume()
}
func applySettings(_ settings: JSON?) {
    if let control = settings?["control"] as? JSON {
        idleSeconds = control["idleExitEnabled"] as? Bool == false ? nil : (control["idleTimeoutSeconds"] as? Double ?? 60)
    }
    refreshLease()
}
let source = CGEventSource(stateID: .privateState)
func post(_ event: CGEvent?) throws {
    guard let event else { throw Failure("无法创建系统输入事件。") }
    event.flags = heldKeys.reduce(CGEventFlags()) { $0.union(modifiers[$1] ?? []) }
    event.post(tap: .cghidEventTap)
}
func key(_ code: CGKeyCode, _ down: Bool) throws {
    if down {
        if !heldKeys.contains(code) { heldKeys.append(code) }
    } else {
        guard heldKeys.contains(code) else { return }
        heldKeys.removeAll { $0 == code }
    }
    try post(CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down))
}
func mouse(_ name: String, _ down: Bool?, _ point: CGPoint, _ count: Int64 = 1) throws {
    guard let b = buttons[name] else { throw Failure("未知鼠标按键。") }
    var kind: CGEventType = heldButtons.isEmpty ? .mouseMoved : b.3
    if let down {
        if down {
            kind = b.1
            if !heldButtons.contains(name) { heldButtons.append(name) }
        } else {
            guard heldButtons.contains(name) else { return }
            heldButtons.removeAll { $0 == name }
            kind = b.2
        }
    }
    let event = CGEvent(mouseEventSource: source, mouseType: kind, mouseCursorPosition: point, mouseButton: b.0)
    if down != nil { event?.setIntegerValueField(.mouseEventClickState, value: count) }
    try post(event)
}
func releaseAll() {
    for button in heldButtons.reversed() { try? mouse(button, false, CGEvent(source: nil)?.location ?? .zero) }
    for code in heldKeys.reversed() { try? key(code, false) }
}

let queue = DispatchQueue(label: "io.rabiroute.desktop")
let interrupted = DispatchSemaphore(value: 0)
func pause(_ ms: Int) throws {
    guard (0...30000).contains(ms) else { throw Failure("无效等待时间。") }
    if interrupted.wait(timeout: .now() + .milliseconds(ms)) == .success { throw Failure("输入已中断。", "COMPUTER_CANCELLED") }
}
func perform(_ a: JSON, _ body: JSON) throws {
    try pause(0)
    let type = a["type"] as? String ?? ""
    let button = a["button"] as? String ?? "left"
    let duration = a["durationMs"] as? Int ?? 0
    func position(_ xKey: String = "x", _ yKey: String = "y") throws -> CGPoint {
        guard let x = a[xKey] as? Double, let y = a[yKey] as? Double,
              let input = body["source"] as? JSON, let id = input["frameId"] as? String, let frame = frames[id],
              input["imageItemId"] as? String == frame.source["imageItemId"] as? String,
              body["instanceId"] as? String == frame.source["instanceId"] as? String,
              ProcessInfo.processInfo.systemUptime - frame.created < 60,
              try Layout().revision == frame.source["layoutRevision"] as? String else { throw changed }
        let size = input["imageView"] as? JSON ?? frame.source
        guard let w = size["width"] as? Int, let h = size["height"] as? Int,
              x >= 0, x < Double(w), y >= 0, y < Double(h) else { throw Failure("输入坐标超出画面。") }
        return CGPoint(x: frame.bounds.minX + x * frame.bounds.width / Double(w),
                       y: frame.bounds.minY + y * frame.bounds.height / Double(h))
    }
    switch type {
    case "wait": try pause(duration)
    case "key", "keyDown", "keyUp":
        let keys = try (a["keys"] as? [String] ?? []).map { name -> CGKeyCode in
            guard let code = codes[name.uppercased()] else { throw Failure("Mac 不支持该按键。") }
            return code
        }
        let previous = heldKeys
        if type != "keyUp" { for code in keys { try key(code, true) } }
        if type != "keyDown" {
            for code in keys.reversed() where type == "keyUp" || !previous.contains(code) { try key(code, false) }
        }
    case "text":
        for character in a["text"] as? String ?? "" {
            try pause(1)
            let units = Array(String(character).utf16)
            for down in [true,false] {
                let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
                event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
                try post(event)
            }
        }
    case "scroll":
        if a["x"] != nil { try mouse("left", nil, position()) }
        func pixels(_ axis: String) -> Int32 { Int32((max(-1000, min(1000, a[axis] as? Double ?? 0)) * 40).rounded()) }
        try post(CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2,
                         wheel1: pixels("deltaY"), wheel2: -pixels("deltaX"), wheel3: 0))
    case "release": try mouse(button, false, CGEvent(source: nil)?.location ?? .zero)
    case "press": try mouse(button, true, position())
    case "click":
        let p = try position()
        for i in 1...(a["count"] as? Int == 2 ? 2 : 1) {
            try mouse(button, true, p, Int64(i))
            try pause(12)
            try mouse(button, false, p, Int64(i))
        }
    case "move", "drag":
        let start = try type == "drag" ? position() : (CGEvent(source: nil)?.location ?? .zero)
        let end = try type == "drag" ? position("toX","toY") : position()
        guard (0...30000).contains(duration) else { throw Failure("无效移动时长。") }
        if type == "drag" { try mouse(button, true, start) }
        let steps = max(1, duration / 12)
        for i in 1...steps {
            try pause(duration / steps)
            let t = CGFloat(i) / CGFloat(steps)
            try mouse(heldButtons.last ?? "left", nil, CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t))
        }
        if type == "drag" { try mouse(button, false, end) }
    default: throw Failure("不支持该输入操作。")
    }
}

final class StopButton: NSObject {
    var item: NSStatusItem?
    func show(_ visible: Bool) {
        if let item { NSStatusBar.system.removeStatusItem(item); self.item = nil }
        if visible {
            let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
            item.button?.title = "Rabi · 停止远程控制"
            item.button?.target = self
            item.button?.action = #selector(stopControl)
            self.item = item
        }
    }
    func showAgents(_ agents: [JSON]) {
        guard let item, !agents.isEmpty else { return }
        let menu = NSMenu()
        for agent in agents {
            guard let id = agent["controlSessionId"] as? String else { continue }
            let source = agent["source"] as? JSON
            let label = source?["label"] as? String ?? "Agent"
            let row = menu.addItem(withTitle: "退出 " + label, action: #selector(leaveAgent(_:)), keyEquivalent: "")
            row.representedObject = id
            row.target = self
        }
        item.button?.title = "Rabi · 设备操控"
        item.menu = menu
    }
    @objc func leaveAgent(_ sender: NSMenuItem) {
        if let id = sender.representedObject as? String {
            send(["event":"control-ended", "controlSessionId":id, "reason":"local-stop"])
        }
    }
    @objc func stopControl() {
        interrupted.signal()
        queue.async {
            if let id = active {
                finish()
                send(["event":"control-ended", "controlSessionId":id, "reason":"local-stop"])
            }
        }
    }
}
let stopButton = StopButton()
func finish() {
    releaseAll()
    idleTimer?.cancel()
    idleTimer = nil
    active = nil
    DispatchQueue.main.async { stopButton.show(false) }
}
func permissions(_ ask: Bool) -> JSON {
    if ask && !CGPreflightScreenCaptureAccess() { _ = CGRequestScreenCaptureAccess() }
    let access = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: ask] as CFDictionary)
    return ["screen":CGPreflightScreenCaptureAccess(), "input":access]
}
func execute(_ action: String, _ body: JSON) throws -> JSON {
    let session = body["controlSessionId"] as? String
    switch action {
    case "permissions": return permissions(false)
    case "displays.list":
        let layout = try Layout()
        return ["displays":layout.displays.map { $0.info }, "layoutRevision":layout.revision, "foregroundDisplayId":String(CGMainDisplayID())]
    case "screen.capture": return try capture(body)
    case "control.begin":
        guard let session, active == nil else { throw Failure("已有控制会话。") }
        let allowed = permissions(true)
        guard allowed["screen"] as? Bool == true else { throw denied }
        guard allowed["input"] as? Bool == true else { throw noInput }
        active = session
        idleSeconds = 60
        applySettings(body["settings"] as? JSON)
        DispatchQueue.main.async { stopButton.show(true) }
        return ["state":"active","webLiveInput":true]
    case "control.end":
        if active == session { finish() }
        return ["state":"ended"]
    case "input.cancel":
        if active == session { releaseAll() }
        return ["state":"cancelled"]
    case "control.activity":
        if active == session { refreshLease() }
        return [:]
    case "settings.patch": applySettings(body["patch"] as? JSON); return [:]
    case "control.presentation.update":
        if active == session, let agents = body["participants"] as? [JSON] {
            DispatchQueue.main.async { stopButton.showAgents(agents) }
        }
        return [:]
    case "input.gamepad.close": return [:]
    case "input.execute":
        guard let session, active == session, let actions = body["actions"] as? [JSON] else { throw Failure("控制会话已结束。") }
        guard CGPreflightScreenCaptureAccess() else { releaseAll(); throw denied }
        guard AXIsProcessTrusted() else { releaseAll(); throw noInput }
        refreshLease()
        var results = [JSON]()
        for a in actions {
            do { try perform(a, body) }
            catch {
                releaseAll()
                let failure = error as? Failure
                return ["state":failure?.code == "COMPUTER_CANCELLED" ? "cancelled" : "failed",
                        "errorCode":failure?.code ?? "COMPUTER_INPUT_FAILED", "reason":failure?.message ?? error.localizedDescription,
                        "completedActions":results.count,"results":results,"releaseState":"released"]
            }
            results.append(["state":"injected","index":results.count])
        }
        var result: JSON = ["state":"injected","completedActions":results.count,"results":results,
                            "releaseState":heldKeys.isEmpty && heldButtons.isEmpty ? "released" : "held"]
        if body["captureAfter"] as? Bool == true {
            do { result["capture"] = try capture(body) }
            catch { result["capture"] = ["state":"unavailable","reason":(error as? Failure)?.message ?? error.localizedDescription] }
        }
        return result
    default: throw Failure("Mac 不支持该桌面操作。", "COMPUTER_UNSUPPORTED")
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
// Launch Services gives the bundle its own privacy identity. Connect only to the
// current user's private connector socket, never to an IP address or stdin.
func connectToAgent(_ path: String) -> Bool {
    guard path.hasPrefix("/tmp/rabi-desktop-"), path.hasSuffix("/agent.sock"),
          path.utf8.count < 104, !path.contains("..") else { return false }
    var info = stat()
    guard lstat((path as NSString).deletingLastPathComponent, &info) == 0,
          info.st_uid == getuid(), info.st_mode & 0o077 == 0 else { return false }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { return false }
    defer { close(fd) }
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
    let connected = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    var uid: uid_t = 0, gid: gid_t = 0
    guard connected == 0, getpeereid(fd, &uid, &gid) == 0, uid == getuid() else { return false }
    var pid: pid_t = 0
    var length = socklen_t(MemoryLayout<pid_t>.size)
    var buffer = [CChar](repeating: 0, count: 4096)
    guard getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &length) == 0,
          proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0,
          (String(cString: buffer) as NSString).lastPathComponent == "node" else { return false }
    return dup2(fd, STDIN_FILENO) >= 0 && dup2(fd, STDOUT_FILENO) >= 0
}

if CommandLine.arguments.count < 2 {
    app.activate(ignoringOtherApps: true)
    let status = permissions(false)
    let panel = NSAlert()
    panel.messageText = "RabiRoute 远程控制"
    let screen = status["screen"] as? Bool == true
    let input = status["input"] as? Bool == true
    panel.informativeText = "屏幕录制　\(screen ? "已允许" : "待授权")\n辅助功能　\(input ? "已允许" : "待授权")\n\n在 RabiRoute 的设备列表中选择本机即可连接。控制期间，点击菜单栏的停止按钮可随时断开。"
    if !screen || !input { panel.addButton(withTitle: "设置权限") }
    panel.addButton(withTitle: "关闭")
    if panel.runModal() == .alertFirstButtonReturn && (!screen || !input) {
        _ = permissions(true)
        let section = screen ? "Accessibility" : "ScreenCapture"
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_" + section) {
            NSWorkspace.shared.open(url)
        }
    }
    exit(0)
}
guard connectToAgent(CommandLine.arguments[1]) else { exit(2) }
DispatchQueue.global().async {
    while let line = readLine() {
        guard let command = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? JSON,
              let id = command["id"] as? Int, let action = command["action"] as? String else { continue }
        if action == "control.end" || action == "input.cancel" { interrupted.signal() }
        queue.async {
            autoreleasepool {
                defer {
                    if action == "control.end" || action == "input.cancel" || action == "control.begin" {
                        while interrupted.wait(timeout: .now()) == .success {}
                    }
                }
                do { send(["id":id,"result":try execute(action, command["body"] as? JSON ?? [:])]) }
                catch { send(["id":id,"code":(error as? Failure)?.code ?? "COMPUTER_MAC_DESKTOP",
                              "error":(error as? Failure)?.message ?? error.localizedDescription]) }
            }
        }
    }
    interrupted.signal()
    queue.async { finish(); exit(0) }
}
app.run()
