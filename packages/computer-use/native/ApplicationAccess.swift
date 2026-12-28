import AppKit
import ApplicationServices
import Foundation

extension Bridge {
  func assertAccess(_ args: [String: Any], pid: pid_t, bundleIdentifier: String?) throws {
    let restricted = Set((args["restrictedApps"] as? [String] ?? []).map { $0.lowercased() })
    if let denial = ApplicationAccess.denial(
      pid: pid, bundleIdentifier: bundleIdentifier, hostPID: ownerPID,
      hostBundleIdentifier: NSRunningApplication(processIdentifier: ownerPID)?.bundleIdentifier,
      presentationPID: presentationPID, restricted: restricted)
    {
      throw ApplicationAccess.error(denial, bundleIdentifier)
    }
  }

  func resolveApplication(_ args: [String: Any]) throws -> NSRunningApplication {
    guard let name = args["app"] as? String, !name.isEmpty else {
      throw BridgeError("observe requires app", reason: "invalid_input")
    }
    let running: [NSRunningApplication]
    if name.hasPrefix("pid:") {
      guard let pid = Int32(name.dropFirst(4)), pid > 0 else {
        throw BridgeError("Invalid process selector", reason: "invalid_input")
      }
      // A launch receipt already identifies the process. Do not require the
      // notification-driven NSWorkspace list to have published it as well.
      running = NSRunningApplication(processIdentifier: pid).map { $0.isTerminated ? [] : [$0] } ?? []
    } else {
      running = runningApplications()
    }
    var candidates = TargetSelection.applications(
      name,
      in: running.map {
        .init(pid: $0.processIdentifier, name: $0.localizedName ?? "",
          bundleIdentifier: $0.bundleIdentifier, path: $0.bundleURL?.path,
          regular: $0.activationPolicy == .regular)
      },
      installedPath: { installedApplicationURL(name)?.path }
    ).map { running[$0] }
    if let previousId = args["previousId"] as? String {
      guard previousId == observedSnapshot, let previousApp = application else {
        throw BridgeError("原观察应用已失效；请重新 observe", reason: "stale_frame")
      }
      guard !previousApp.isTerminated else {
        throw BridgeError("原观察应用已退出", reason: "target_closed")
      }
      candidates = [previousApp]
    }
    guard !candidates.isEmpty else {
      throw BridgeError(
        "未找到运行中的应用 \(quoted(name))；若已 open，请使用 open 返回的 app 选择器；否则请先 open，或用 list 查看运行中的应用",
        reason: "target_not_found")
    }
    guard candidates.count == 1, let app = candidates.first else {
      let choices = candidates.map {
        "pid:\($0.processIdentifier) \(quoted($0.localizedName ?? ""))"
      }.joined(separator: ", ")
      throw BridgeError(
        "运行中的应用匹配不唯一 \(quoted(name))；请指定实例：\(choices)", reason: "ambiguous_target")
    }
    try assertAccess(args, pid: app.processIdentifier, bundleIdentifier: app.bundleIdentifier)
    return app
  }

  /// Electron publishes only a skeleton tree until an assistive client asks for web content.
  func enableWebAccessibility(_ app: NSRunningApplication, _ root: AXUIElement) throws {
    let pid = app.processIdentifier
    guard webAccessibility[pid] == nil, let bundle = app.bundleURL,
      FileManager.default.fileExists(
        atPath: bundle.appendingPathComponent("Contents/Frameworks/Electron Framework.framework").path)
    else { return }
    let name = "AXManualAccessibility"
    if (attribute(root, name) as? NSNumber)?.boolValue == true {
      webAccessibility[pid] = false
      return
    }
    // Some Electron versions apply this and still answer attributeUnsupported.
    _ = AXUIElementSetAttributeValue(root, name as CFString, kCFBooleanTrue)
    webAccessibility[pid] = true
    let ready = ProcessInfo.processInfo.systemUptime + 0.6
    while ProcessInfo.processInfo.systemUptime < ready {
      try checkCancellation()
      RunLoop.current.run(until: Date().addingTimeInterval(0.02))
    }
  }

  /// Leave each app as it was found; maintaining a web accessibility tree has a cost.
  func restoreWebAccessibility() {
    for (pid, changed) in webAccessibility where changed {
      guard NSRunningApplication(processIdentifier: pid)?.isTerminated == false else { continue }
      let root = AXUIElementCreateApplication(pid)
      AXUIElementSetMessagingTimeout(root, 0.2)
      _ = AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanFalse)
    }
    webAccessibility = [:]
  }

  func list(_ args: [String: Any]) throws -> [String: Any] {
    if let issue = DesktopSession.issue { throw BridgeError(issue, reason: "session_unavailable") }
    guard args["app"] != nil else {
      let apps = runningApplications().filter {
        $0.activationPolicy == .regular
          && allowed([:], pid: $0.processIdentifier, bundleIdentifier: $0.bundleIdentifier)
      }
      func entry(_ app: NSRunningApplication) -> [String: Any] {
        ["app": selector(app), "name": app.localizedName ?? "", "pid": Int(app.processIdentifier),
          "hidden": app.isHidden]
      }
      return ["applications": apps.prefix(100).map(entry)
        + (try accessoryWindows([:])).map { app, windows in
          entry(app).merging(["windowTitles": windows.prefix(8).map(\.title)]) { $1 }
        }]
    }
    let app = try resolveApplication(args)
    let root = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 0.4)
    let focused = axNode(root, kAXFocusedWindowAttribute)
    let windows = windowSummaries(app, root, focused: focused)
    var result: [String: Any] = ["app": selector(app), "windows": windows]
    if windows.isEmpty, let hint = try windowOwnerHint(app, args) { result["hint"] = hint }
    return result
  }

  private func selector(_ app: NSRunningApplication) -> String {
    app.bundleIdentifier ?? "pid:\(app.processIdentifier)"
  }

  private func allowed(_ args: [String: Any], pid: pid_t, bundleIdentifier: String?) -> Bool {
    (try? assertAccess(args, pid: pid, bundleIdentifier: bundleIdentifier)) != nil
  }

  /// Apps without a Dock icon that still show a real window, such as an emulator or game engine.
  private func accessoryWindows(
    _ args: [String: Any]
  ) throws -> [(app: NSRunningApplication, windows: [TargetSelection.OwnedWindow])] {
    let records = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []
    let owners = TargetSelection.windowOwners(records.compactMap { row in
      guard let pid = row[kCGWindowOwnerPID as String] as? pid_t,
        let layer = row[kCGWindowLayer as String] as? Int,
        let raw = row[kCGWindowBounds as String] as? NSDictionary,
        let bounds = CGRect(dictionaryRepresentation: raw)
      else { return nil }
      return .init(pid: pid, layer: layer, size: bounds.size)
    })
    let ready = ProcessInfo.processInfo.systemUptime + 2
    var result: [(app: NSRunningApplication, windows: [TargetSelection.OwnedWindow])] = []
    for app in runningApplications()
    where app.activationPolicy == .accessory && owners.contains(app.processIdentifier)
      && allowed(args, pid: app.processIdentifier, bundleIdentifier: app.bundleIdentifier)
    {
      try checkCancellation()
      guard ProcessInfo.processInfo.systemUptime < ready else { break }
      let root = AXUIElementCreateApplication(app.processIdentifier)
      AXUIElementSetMessagingTimeout(root, 0.2)
      let windows = appWindows(root).compactMap { window -> TargetSelection.OwnedWindow? in
        AXUIElementSetMessagingTimeout(window, 0.2)
        guard validWindowSurface(window, app.processIdentifier),
          let id = NativeWindowIdentity.windowID(window)
        else { return nil }
        return .init(
          app: selector(app), id: Int(id),
          title: String(string(window, kAXTitleAttribute).prefix(512)))
      }
      if !windows.isEmpty { result.append((app, windows)) }
    }
    return result
  }

  /// Names the process that really owns the app's window; the caller must select it explicitly.
  func windowOwnerHint(_ app: NSRunningApplication, _ args: [String: Any]) throws -> String? {
    let windows = try accessoryWindows(args)
      .filter { $0.app.processIdentifier != app.processIdentifier }.flatMap(\.windows)
    let matches = TargetSelection.namesake(app.localizedName ?? "", in: windows).prefix(4)
    guard !matches.isEmpty else { return nil }
    let choices = matches.map { "observe(app:\(quoted($0.app)), windowId:\($0.id))" }
      .joined(separator: " / ")
    return "同名窗口 \(quoted(app.localizedName ?? "")) 属于另一个进程，请改用 \(choices)"
  }

  func windowSummaries(
    _ app: NSRunningApplication, _ root: AXUIElement, focused: AXUIElement?
  ) -> [[String: Any]] {
    appWindows(root).compactMap { window in
      AXUIElementSetMessagingTimeout(window, 0.4)
      guard validWindowSurface(window, app.processIdentifier),
        let id = NativeWindowIdentity.windowID(window)
      else { return nil }
      return [
        "windowId": Int(id), "title": String(string(window, kAXTitleAttribute).prefix(512)),
        "focused": focused.map { CFEqual($0, window) } ?? false,
        "minimized": string(window, kAXMinimizedAttribute) == "1",
      ]
    }
  }
}
