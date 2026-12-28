import ApplicationServices
import CoreGraphics
import Foundation
import ImageIO

func testReliability() throws {
  let handles = (0..<8).map { AXUIElementCreateApplication(pid_t(200_000 + $0)) }
  func id(_ element: AXUIElement) -> Int {
    var pid: pid_t = 0
    assert(AXUIElementGetPid(element, &pid) == .success)
    return Int(pid) - 200_000
  }

  // Later actions reuse these handles, so a leaf must not keep the 25 ms counting timeout.
  var timeouts: [Int: Float] = [:]
  var children = [0: [1, 2], 1: [], 2: [3]]
  var singleReads = 0
  var batches = 0
  var reader = ObservationReader(
    attribute: { _, _ in singleReads += 1; return (.attributeUnsupported, nil) },
    actions: { _ in (.success, ["AXPress"]) },
    writable: { _ in (.success, false) },
    count: { element in
      children[id(element)].map { (.success, $0.count) } ?? (.attributeUnsupported, 0)
    },
    children: { element, _ in (.success, children[id(element)]!.map { handles[$0] }) },
    timeout: { element, timeout in timeouts[id(element)] = timeout })
  reader.batch = { element, names in
    batches += 1
    return (.success, names.map { name in
      switch name {
      case kAXRoleAttribute: return (.success, "AXButton" as CFString)
      case kAXTitleAttribute: return (.success, "Item \(id(element))" as CFString)
      case kAXFocusedAttribute: return (.success, NSNumber(value: id(element) == 1))
      case kAXSelectedAttribute: return (.cannotComplete, nil)
      default: return (.attributeUnsupported, nil)
      }
    })
  }
  let indexes = StableIndexes()
  let first = ObservationTree(projection: "compact", reader: reader, indexes: indexes, cancel: {})
  try first.walk(handles[0])
  assert(first.nodes.count == 4)
  for node in 0...3 { assert(timeouts[node] == ObservationBudget.readTimeout) }
  assert(first.nodes.first { id($0.element) == 1 }!.render("compact").contains(" focused"))
  // An unreadable selection hint is not missing evidence about the interface.
  assert(first.unknown.isEmpty && first.evidence(scope: "window", fallback: nil)["complete"] as? Bool == true)
  assert(batches == 8)

  // Inserting a control must leave every surviving line byte-identical.
  children[0] = [4, 1, 2]
  let second = ObservationTree(projection: "compact", reader: reader, indexes: indexes, cancel: {})
  try second.walk(handles[0])
  let before = Set(first.text.split(separator: "\n")), after = Set(second.text.split(separator: "\n"))
  assert(before.isSubset(of: after) && after.count == before.count + 1)
  assert(second.nodes.first { id($0.element) == 4 }!.index == 4)
  // A region root keeps its number instead of becoming zero.
  let region = ObservationTree(projection: "compact", reader: reader, indexes: indexes, cancel: {})
  try region.walk(handles[2])
  assert(region.rootIndex == 2 && region.evidence(scope: "region", fallback: nil)["rootIndex"] as? Int == 2)

  // A busy element fails once instead of once per attribute.
  singleReads = 0
  reader.batch = { _, _ in (.cannotComplete, []) }
  children = [:]
  let busy = ObservationTree(projection: "compact", reader: reader, cancel: {})
  try busy.walk(handles[0])
  assert(!busy.unknown.isEmpty)
  assert(singleReads == 0)

  let partial = WaitCondition.presence(text: "item", role: nil, gone: false, contains: true)
  let several = partial.evaluate(second)
  assert(several.matches > 1 && partial.result(several) == "satisfied")
  let exact = WaitCondition.presence(text: "item", role: nil, gone: false)
  assert(exact.result(exact.evaluate(second)) == "unsatisfied")
  assert(WaitCondition.presence(text: "ITEM", role: nil, gone: true, contains: true).result(several) == "unsatisfied")

  // Swapped letters follow the user's layout; missing characters keep a usable fallback.
  let layout = KeyboardLayout.keys { code, shift in
    switch (code, shift) {
    case (12, false): return "a"
    case (0, false): return "q"
    case (18, true): return "1"
    default: return nil
    }
  }
  assert(layout["a"] == .init(code: 12, shift: false) && layout["q"] == .init(code: 0, shift: false))
  assert(layout["1"] == .init(code: 18, shift: true))
  assert(layout[","] == .init(code: 43, shift: false))
  assert(KeyboardLayout.characters.allSatisfy { KeyboardLayout.current()[$0] != nil })

  assert(!InterfaceTiming.finished(now: 1.1, started: 1, latest: 0))
  assert(InterfaceTiming.finished(now: 1.13, started: 1, latest: 0))
  assert(!InterfaceTiming.finished(now: 1.5, started: 1, latest: 1.45))
  assert(InterfaceTiming.finished(now: 1.81, started: 1, latest: 1.8))

  func closed(invalid: Bool = false, listed: Bool = false, was: Bool = true, now: Bool = false) -> Bool {
    WindowClosure.confirmed(handleInvalid: invalid, listed: listed, wasOnScreen: was, isOnScreen: now)
  }
  assert(closed() && closed(invalid: true, was: false, now: true))
  // A failed list read, another Space, and a still-visible window are not closure.
  assert(!closed(now: true) && !closed(was: false) && !closed(listed: true))

  func denial(_ pid: pid_t, _ bundle: String?, host: String? = "app.eta.desktop") -> ApplicationAccess.Denial? {
    ApplicationAccess.denial(
      pid: pid, bundleIdentifier: bundle, hostPID: 10, hostBundleIdentifier: host,
      presentationPID: 11, restricted: ["com.apple.terminal"])
  }
  assert(denial(10, nil) == .host && denial(11, nil) == .host)
  assert(denial(99, "app.eta.desktop") == .host)
  assert(denial(99, "com.github.Electron", host: "com.github.Electron") == nil)
  assert(denial(99, "com.apple.Terminal") == .approval)
  assert(denial(99, "com.apple.TextEdit") == nil && denial(99, nil, host: nil) == nil)

  // Noise defeats PNG, forcing both the same-size JPEG and the halving path.
  let width = 321, height = 200
  var pixels = [UInt8](repeating: 255, count: width * height * 4)
  var seed: UInt32 = 7
  for index in pixels.indices where index % 4 != 3 {
    seed = seed &* 1_664_525 &+ 1_013_904_223
    pixels[index] = UInt8(truncatingIfNeeded: seed >> 24)
  }
  let context = CGContext(
    data: &pixels, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
  let image = context.makeImage()!
  for (budget, mime) in [(3_000_000, "image/png"), (120_000, "image/jpeg"), (20_000, "image/jpeg")] {
    let result = try ScreenshotEncoding.encode(image, budget: budget, quality: 0.8)
    let source = CGImageSourceCreateWithData(Data(base64Encoded: result.base64)! as CFData, nil)!
    let decoded = CGImageSourceCreateImageAtIndex(source, 0, nil)!
    assert(result.mime == mime && result.base64.count <= budget)
    assert(decoded.width == result.width && decoded.height == result.height)
  }
  do {
    _ = try ScreenshotEncoding.encode(image, budget: 10, quality: 0.8)
    assertionFailure("An impossible budget must be reported")
  } catch is BridgeError {}
  print("Handle timeouts, stable indexes, layouts, access, settling and exact image sizes passed")
}
