import AppKit
import ApplicationServices
import Darwin
import Foundation

final class Bridge {
  let events = DirectedEvents()
  var presentation = false
  var presentationPID: pid_t = 0
  init() {
    events.pointer = { [weak self] point, bounds, pid, id, phase in
      self?.presentPointer(point, bounds, pid, id, phase)
    }
  }
  var menuBarTarget: MenuBarTarget?
  var windowID: UInt32 = 0
  var cursor: CGPoint?
  var cleanupFailed = false
  var syntheticTarget: (pid: pid_t, windowID: UInt32)?
  var focusGuard: BackgroundFocusGuard?
  var snapshot = ""
  var observedSnapshot = ""
  var application: NSRunningApplication?
  var window: AXUIElement?
  var regionRoot: AXUIElement?
  var indexed: [Int: AXUIElement] = [:]
  var indexes = StableIndexes()
  var observedRootIndex = 0
  var positions = false
  /// The observed window was on screen, so its later absence from the screen is meaningful.
  var targetOnScreen = false
  var sampledContent: (content: AnyObject, at: TimeInterval)?
  /// The application's own menu bar is selected instead of a window.
  var applicationMenu = false
  var knownWindows = Set<UInt32>()
  /// Value records whether this helper turned web accessibility on and must turn it off again.
  var webAccessibility: [pid_t: Bool] = [:]
  var visibleIndexes = Set<Int>()
}
