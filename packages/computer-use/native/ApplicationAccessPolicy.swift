import Foundation

// Which applications a request may select. Identity comes from the running process, so a
// localized name, substring or pid selector cannot route around either rule.
enum ApplicationAccess {
  enum Denial: Equatable {
    case host, approval
  }

  /// The host owns permission prompts and settings; an agent must never operate them itself.
  static func denial(
    pid: pid_t, bundleIdentifier: String?, hostPID: pid_t, hostBundleIdentifier: String?,
    presentationPID: pid_t, restricted: Set<String>
  ) -> Denial? {
    if pid == hostPID || (presentationPID > 0 && pid == presentationPID) { return .host }
    guard let bundleIdentifier else { return nil }
    // An unpackaged development host shares Electron's generic identifier with unrelated apps.
    if bundleIdentifier == hostBundleIdentifier, bundleIdentifier != "com.github.Electron" { return .host }
    return restricted.contains(bundleIdentifier.lowercased()) ? .approval : nil
  }

  static func error(_ denial: Denial, _ bundleIdentifier: String?) -> BridgeError {
    switch denial {
    case .host: return BridgeError("不允许操作 Eta 自身的界面；权限和设置只能由用户修改", reason: "target_denied")
    case .approval:
      return BridgeError(
        "此应用需要用户授权；请使用 app:\(quoted(bundleIdentifier ?? "")) 重新调用以请求批准",
        reason: "approval_required")
    }
  }
}
