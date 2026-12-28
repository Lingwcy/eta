import ApplicationServices
import Foundation

// AXPress returns before many apps update their controls. Watch the target's own change
// notifications so the next tree is read after a short quiet period, never after a fixed guess.
final class InterfaceSettle {
  private static let notifications = [
    kAXFocusedUIElementChangedNotification, kAXFocusedWindowChangedNotification,
    kAXWindowCreatedNotification, kAXSheetCreatedNotification, kAXUIElementDestroyedNotification,
    kAXCreatedNotification, kAXValueChangedNotification, kAXTitleChangedNotification,
    kAXSelectedChildrenChangedNotification, kAXSelectedRowsChangedNotification,
    kAXRowCountChangedNotification, kAXLayoutChangedNotification, kAXMenuOpenedNotification,
    kAXMenuClosedNotification,
  ]
  private var observer: AXObserver?
  private var latest = ProcessInfo.processInfo.systemUptime

  init(_ pid: pid_t) {
    let callback: AXObserverCallback = { _, _, _, context in
      guard let context else { return }
      Unmanaged<InterfaceSettle>.fromOpaque(context).takeUnretainedValue().latest =
        ProcessInfo.processInfo.systemUptime
    }
    var created: AXObserver?
    guard AXObserverCreate(pid, callback, &created) == .success, let created else { return }
    let root = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(root, 0.2)
    let context = Unmanaged.passUnretained(self).toOpaque()
    for name in Self.notifications {
      // A busy app would cost the timeout once per name; observe what was registered so far.
      if AXObserverAddNotification(created, root, name as CFString, context) == .cannotComplete { break }
    }
    CFRunLoopAddSource(CFRunLoopGetCurrent(), AXObserverGetRunLoopSource(created), .defaultMode)
    observer = created
  }

  func wait() throws {
    let started = ProcessInfo.processInfo.systemUptime
    while !InterfaceTiming.finished(
      now: ProcessInfo.processInfo.systemUptime, started: started, latest: latest)
    {
      try checkCancellation()
      RunLoop.current.run(until: Date().addingTimeInterval(0.02))
    }
  }

  /// Must run before release: the observer holds an unretained reference to this object.
  func stop() {
    guard let observer else { return }
    CFRunLoopRemoveSource(CFRunLoopGetCurrent(), AXObserverGetRunLoopSource(observer), .defaultMode)
    self.observer = nil
  }
}
