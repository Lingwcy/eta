import Foundation

/// Quietness is a bounded heuristic. A continuously changing interface stops at the limit.
enum InterfaceTiming {
  static let quiet: TimeInterval = 0.12
  static let limit: TimeInterval = 0.8

  static func finished(now: TimeInterval, started: TimeInterval, latest: TimeInterval) -> Bool {
    now - max(started, latest) >= quiet || now - started >= limit
  }
}

/// A busy app can return an empty window list, and a window on another Space is missing from it.
/// Neither is closure, so an absent window needs positive evidence before it is reported closed.
enum WindowClosure {
  static func confirmed(
    handleInvalid: Bool, listed: Bool, wasOnScreen: Bool, isOnScreen: Bool
  ) -> Bool {
    handleInvalid || (!listed && wasOnScreen && !isOnScreen)
  }
}
