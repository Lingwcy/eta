import ApplicationServices
import Foundation

// Keep AX transport failures intact at the traversal boundary. The same reader
// contract lets native controls exercise partial reads and graphs deterministically.
struct ObservationReader {
  var attribute: (AXUIElement, String) -> (AXError, CFTypeRef?) = { element, name in
    var value: CFTypeRef?
    let result = AXUIElementCopyAttributeValue(element, name as CFString, &value)
    return (result, value)
  }
  var actions: (AXUIElement) -> (AXError, [String]?) = { element in
    var value: CFArray?
    let result = AXUIElementCopyActionNames(element, &value)
    return (result, value as? [String])
  }
  var writable: (AXUIElement) -> (AXError, Bool) = { element in
    var value = DarwinBoolean(false)
    let result = AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &value)
    return (result, value.boolValue)
  }
  var count: (AXUIElement) -> (AXError, Int) = { element in
    var value: CFIndex = 0
    let result = AXUIElementGetAttributeValueCount(element, kAXChildrenAttribute as CFString, &value)
    return (result, value)
  }
  var children: (AXUIElement, Int) -> (AXError, [AXUIElement]?) = { element, maximum in
    var value: CFArray?
    let result = AXUIElementCopyAttributeValues(
      element, kAXChildrenAttribute as CFString, 0, maximum, &value)
    return (result, value as? [AXUIElement])
  }
  var timeout: (AXUIElement, Float) -> Void = { element, timeout in
    AXUIElementSetMessagingTimeout(element, timeout)
  }
  // One round trip for a node's plain attributes. Fixtures leave this unset and are read one by one.
  var batch: ((AXUIElement, [String]) -> (AXError, [(AXError, CFTypeRef?)]))?

  static let live: ObservationReader = {
    var reader = ObservationReader()
    reader.batch = { element, names in
      var values: CFArray?
      let status = AXUIElementCopyMultipleAttributeValues(
        element, names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &values)
      guard status == .success else { return (status, []) }
      guard let raw = values as? [AnyObject], raw.count == names.count else { return (.failure, []) }
      return (.success, raw.map { value in
        if CFGetTypeID(value) == CFNullGetTypeID() { return (.noValue, nil) }
        if CFGetTypeID(value) == AXValueGetTypeID(), AXValueGetType(value as! AXValue) == .axError {
          var error = AXError.failure
          AXValueGetValue(value as! AXValue, .axError, &error)
          return (error, nil)
        }
        return (.success, value)
      })
    }
    return reader
  }()
}

// A control keeps its number while the same AX handle survives, so inserting one row does not
// renumber (and resend) the rest. A number is never reused within this helper's lifetime.
final class StableIndexes {
  static let retained = 4_000
  private var buckets: [CFHashCode: [(element: AXUIElement, index: Int)]] = [:]
  private var next = 0
  private var count = 0

  func index(for element: AXUIElement) -> Int {
    let hash = CFHash(element)
    if let known = buckets[hash]?.first(where: { CFEqual($0.element, element) }) { return known.index }
    let index = next
    next += 1
    count += 1
    buckets[hash, default: []].append((element, index))
    return index
  }

  /// Drop handles that left the published tree once enough of them accumulated.
  func prune(keeping live: Set<Int>) {
    guard count > Self.retained else { return }
    buckets = buckets.compactMapValues { entries in
      let kept = entries.filter { live.contains($0.index) }
      return kept.isEmpty ? nil : kept
    }
    count = live.count
  }
}

// Candidate records and handles are private until WindowObservation publishes the
// completed response. Rendering never reads AX or changes the index map.
final class ObservationTree {
  struct Node {
    let element: AXUIElement
    let index: Int
    let depth: Int
    let role: ObservationEvidence<String>
    let fields: [(String, ObservationEvidence<String>)]
    let available: ObservationEvidence<[String]>
    let writable: ObservationEvidence<Bool>
    let transparent: Bool
    var root = false
    var flags: [String] = []
    /// Window-relative logical points, only when positions were requested.
    var frame: CGRect?

    func render(_ projection: String) -> String {
      var parts = ["\(String(repeating: "  ", count: depth))[\(index)] \(role.value ?? "AXUnknown")"]
      for (name, value) in fields {
        if projection != "full"
          && ["AXRoleDescription", "AXHelp", "AXSubrole"].contains(name) { continue }
        if name == kAXEnabledAttribute {
          if value.value == "0" { parts.append("disabled") }
        } else if let value = value.value, !value.isEmpty {
          parts.append("\(name)=\(quoted(value))")
        }
      }
      parts += flags
      if writable.value == true { parts.append("settable") }
      if let actions = available.value, !actions.isEmpty {
        parts.append("actions=\(actions.joined(separator: ","))")
      }
      if let frame {
        parts.append(
          "@\(Int(frame.minX.rounded())),\(Int(frame.minY.rounded())),\(Int(frame.width.rounded())),\(Int(frame.height.rounded()))")
      }
      return parts.joined(separator: " ")
    }
  }

  var budget = ObservationBudget()
  var nodes: [Node] = []
  var boundaries: [ObservationBoundary] = []
  var unknown: [[String: Any]] = []
  var buckets: [CFHashCode: [AXUIElement]] = [:]
  var textBytes = 0
  var textLimitReached = false
  var visitedNodes = 0
  var projection: String
  let cancel: () throws -> Void
  let reader: ObservationReader
  let indexes: StableIndexes
  /// Set to the window origin to report control positions.
  var origin: CGPoint?
  var rootIndex: Int { nodes.first?.index ?? 0 }

  init(
    projection: String, reader: ObservationReader = .live, indexes: StableIndexes = StableIndexes(),
    cancel: @escaping () throws -> Void
  ) {
    self.projection = projection
    self.reader = reader
    self.indexes = indexes
    self.cancel = cancel
  }

  func prepare(_ element: AXUIElement, count: Bool = false) throws -> Bool {
    try cancel()
    guard let timeout = budget.admitRead(count: count) else { return false }
    reader.timeout(element, timeout)
    return true
  }

  func read(_ element: AXUIElement, _ name: String) throws -> ObservationEvidence<String> {
    guard try prepare(element) else { return .unknown }
    let (result, raw) = reader.attribute(element, name)
    return decode(result, raw)
  }

  private func decode(_ result: AXError, _ raw: CFTypeRef?) -> ObservationEvidence<String> {
    if result == .attributeUnsupported || result == .noValue { return .absent }
    guard result == .success, let raw else { return .unknown }
    if let value = raw as? String { return .known(String(value.prefix(1201))) }
    if let value = raw as? NSNumber { return .known(value.stringValue) }
    return .unknown
  }

  /// Raw values keyed by name; a missing key means the read was not admitted or the element failed.
  private func readRaw(
    _ element: AXUIElement, _ names: [String]
  ) throws -> [String: (AXError, CFTypeRef?)] {
    if let batch = reader.batch {
      guard try prepare(element) else { return [:] }
      let (status, values) = batch(element, names)
      if status == .success { return Dictionary(uniqueKeysWithValues: zip(names, values)) }
      // A dead or busy element would only repeat the same failure once per attribute.
      if [.cannotComplete, .invalidUIElement, .apiDisabled].contains(status) { return [:] }
    }
    var result: [String: (AXError, CFTypeRef?)] = [:]
    for name in names {
      guard try prepare(element) else { break }
      result[name] = reader.attribute(element, name)
    }
    return result
  }

  func readActions(_ element: AXUIElement) throws -> ObservationEvidence<[String]> {
    guard try prepare(element) else { return .unknown }
    let (result, raw) = reader.actions(element)
    if result == .notImplemented || result == .attributeUnsupported { return .absent }
    guard result == .success, let values = raw, values.count <= 128,
      values.allSatisfy({ $0.utf8.count <= 128 })
    else { return .unknown }
    return .known(values)
  }

  func readDisclosure(_ element: AXUIElement, role: String) throws -> (String, ObservationEvidence<String>) {
    let value = try read(element, kAXExpandedAttribute)
    guard case .absent = value, role != "AXButton" else { return (kAXExpandedAttribute, value) }
    let disclosing = try read(element, "AXDisclosing")
    // AppKit disclosure triangles can expose their 0/1 disclosure state as AXValue.
    if case .absent = disclosing, role == "AXDisclosureTriangle" {
      return (kAXValueAttribute, try read(element, kAXValueAttribute))
    }
    return ("AXDisclosing", disclosing)
  }

  func readWritable(_ element: AXUIElement) throws -> ObservationEvidence<Bool> {
    guard try prepare(element) else { return .unknown }
    let (result, writable) = reader.writable(element)
    if result == .attributeUnsupported || result == .noValue { return .absent }
    return result == .success ? .known(writable) : .unknown
  }

  func boundary(_ index: Int, _ reason: String, omitted: Int? = nil) {
    boundaries.append(.init(index: index, reason: reason, omittedChildren: omitted))
  }

  func resetCandidate() {
    nodes = []
    boundaries = []
    unknown = []
    buckets = [:]
    textBytes = 0
    textLimitReached = false
  }

  func belongs(_ element: AXUIElement, to window: AXUIElement) throws -> Bool {
    var current = element
    var visited: [AXUIElement] = []
    for _ in 0...ObservationBudget.rawDepth {
      guard let role = try read(current, kAXRoleAttribute).value, !role.isEmpty else { return false }
      if CFEqual(current, window) { return true }
      if visited.contains(where: { CFEqual($0, current) }) { return false }
      visited.append(current)
      guard try prepare(current) else { return false }
      let (result, raw) = reader.attribute(current, kAXParentAttribute)
      guard result == .success, let raw, CFGetTypeID(raw) == AXUIElementGetTypeID() else {
        return false
      }
      current = raw as! AXUIElement
    }
    return false
  }

  func walk(_ element: AXUIElement, rawDepth: Int = 0, depth: Int = 0, parent: Int? = nil) throws {
    try cancel()
    let parent = parent ?? rootIndex
    if let reason = budget.exhausted { boundary(parent, reason); return }
    if textLimitReached { boundary(parent, "text_bytes"); return }
    guard rawDepth <= ObservationBudget.rawDepth else {
      boundary(parent, "raw_depth"); return
    }
    guard nodes.count < ObservationBudget.nodes else { boundary(parent, "nodes"); return }
    let hash = CFHash(element)
    if buckets[hash]?.contains(where: { CFEqual($0, element) }) == true {
      boundary(parent, "cycle"); return
    }
    buckets[hash, default: []].append(element)
    visitedNodes += 1
    let index = indexes.index(for: element)
    let isRoot = nodes.isEmpty
    var names = [
      kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
      kAXIdentifierAttribute, "AXPlaceholderValue", kAXEnabledAttribute, kAXFocusedAttribute,
      kAXSelectedAttribute,
    ]
    if projection == "full" { names += [kAXRoleDescriptionAttribute, kAXHelpAttribute] }
    if origin != nil { names += [kAXPositionAttribute, kAXSizeAttribute] }
    let raw = try readRaw(element, names)
    func field(_ name: String) -> ObservationEvidence<String> {
      raw[name].map { decode($0.0, $0.1) } ?? .unknown
    }
    let role = field(kAXRoleAttribute)
    var fields: [(String, ObservationEvidence<String>)] = []
    for name in [
      kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
      kAXIdentifierAttribute, "AXPlaceholderValue", kAXEnabledAttribute,
    ] {
      fields.append((name, field(name)))
    }
    // Focus and selection are hints: an app that cannot report them does not make the tree incomplete.
    var flags: [String] = []
    if field(kAXFocusedAttribute).value == "1" { flags.append("focused") }
    if field(kAXSelectedAttribute).value == "1" { flags.append("selected") }
    let subrole = fields[0].1
    if let name = role.value, ControlState.expanded.supports(name) {
      fields.append(("expanded", try readDisclosure(element, role: name).1))
    }
    // Unknown subrole cannot prove this is safe to expose.
    if !subrole.isUnknown && subrole.value != kAXSecureTextFieldSubrole {
      let content = try readRaw(element, [kAXValueAttribute, kAXSelectedTextAttribute])
      for (label, name) in [("value", kAXValueAttribute), ("selectedText", kAXSelectedTextAttribute)] {
        fields.append((label, content[name].map { decode($0.0, $0.1) } ?? .unknown))
      }
    }
    if projection == "full" {
      fields.append((kAXRoleDescriptionAttribute, field(kAXRoleDescriptionAttribute)))
      fields.append((kAXHelpAttribute, field(kAXHelpAttribute)))
    }
    let available = try readActions(element)
    let writable = try readWritable(element)
    let enabled = fields.first { $0.0 == kAXEnabledAttribute }!.1
    let transparent = flags.isEmpty && !enabled.isUnknown && enabled.value != "0" && ObservationBudget.transparent(
      role: role.value ?? "",
      fields: fields.filter { $0.0 != kAXEnabledAttribute }.map(\.1),
      actions: available, writable: writable)
    let node = Node(
      element: element, index: index, depth: depth, role: role, fields: fields,
      available: available, writable: writable, transparent: transparent, root: isRoot, flags: flags,
      frame: origin.flatMap { Self.frame(raw, relativeTo: $0) })
    // Always expose the root and every boundary handle. Transparent wrappers
    // still consume raw traversal and index budgets.
    let visible = projection == "full" || !transparent || isRoot
    let size = visible ? node.render(projection).utf8.count + 1 : 0
    guard textBytes + size <= ObservationBudget.textBytes else {
      textLimitReached = true
      boundary(parent, "text_bytes"); return
    }
    textBytes += size
    nodes.append(node)
    if fields.contains(where: { ($0.1.value?.count ?? 0) > 1200 }) {
      boundary(index, "field_truncated")
    }
    var unread = fields.filter { $0.1.isUnknown }.map(\.0)
    if role.isUnknown { unread.append("role") }
    if available.isUnknown { unread.append("actions") }
    if writable.isUnknown { unread.append("settable") }
    if !unread.isEmpty { unknown.append(["index": index, "fields": unread]) }

    let nextDepth = depth + (projection != "full" && transparent ? 0 : 1)
    let namedRegion = !isRoot
      && ["AXGroup", "AXScrollArea", "AXWebArea", "AXSplitGroup", "AXOutline", "AXTable"]
        .contains(role.value ?? "")
      && fields.contains { [kAXTitleAttribute, kAXDescriptionAttribute, kAXIdentifierAttribute]
        .contains($0.0) && $0.1.value?.isEmpty == false }
    if projection == "overview" && (nextDepth > 3 || namedRegion) {
      // Do not count children merely to decorate an intentional shallow boundary.
      boundary(index, "projection"); return
    }
    if projection == "full" && nextDepth > 24 { boundary(index, "depth"); return }
    if let reason = budget.exhausted { boundary(index, reason); return }
    guard try prepare(element, count: true) else {
      boundary(index, budget.exhausted ?? "deadline"); return
    }
    let (result, count) = reader.count(element)
    // The timeout belongs to this handle and outlives the walk. Leaving the short counting
    // budget on a leaf made later actions on that control report failure after 25 ms.
    reader.timeout(element, ObservationBudget.readTimeout)
    if result == .attributeUnsupported || result == .noValue { return }
    guard result == .success, count >= 0 else { boundary(index, "children_unknown"); return }
    guard count > 0 else { return }
    let maximum = min(count, ObservationBudget.nodes - nodes.count)
    guard maximum > 0 else { boundary(index, "nodes", omitted: count); return }
    guard try prepare(element) else {
      boundary(index, budget.exhausted ?? "deadline", omitted: count); return
    }
    let (childResult, values) = reader.children(element, maximum)
    guard childResult == .success, let children = values, children.count == maximum
    else { boundary(index, "children_unknown"); return }
    for (offset, child) in children.enumerated() {
      if let reason = budget.exhausted {
        boundary(index, reason, omitted: count - offset); return
      }
      if nodes.count >= ObservationBudget.nodes || textLimitReached {
        boundary(index, nodes.count >= ObservationBudget.nodes ? "nodes" : "text_bytes",
          omitted: count - offset)
        return
      }
      try walk(child, rawDepth: rawDepth + 1, depth: nextDepth, parent: index)
    }
    if count > maximum { boundary(index, "child_list", omitted: count - maximum) }
  }

  private static func frame(
    _ raw: [String: (AXError, CFTypeRef?)], relativeTo origin: CGPoint
  ) -> CGRect? {
    guard let p = raw[kAXPositionAttribute]?.1, let s = raw[kAXSizeAttribute]?.1,
      CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID()
    else { return nil }
    var point = CGPoint.zero
    var size = CGSize.zero
    guard AXValueGetValue(p as! AXValue, .cgPoint, &point),
      AXValueGetValue(s as! AXValue, .cgSize, &size),
      [point.x, point.y, size.width, size.height].allSatisfy({ $0.isFinite && abs($0) < 1_000_000 })
    else { return nil }
    return CGRect(origin: point, size: size).offsetBy(dx: -origin.x, dy: -origin.y)
  }

  var visibleNodes: [Node] {
    let boundaryIndexes = Set(boundaries.map(\.index))
    return nodes.filter { projection == "full" || !$0.transparent || $0.root
      || boundaryIndexes.contains($0.index) }
  }

  var text: String { visibleNodes.map { $0.render(projection) }.joined(separator: "\n") }

  func response(_ base: [String: Any], scope: String, fallback: String?) throws -> [String: Any] {
    var result = base
    while true {
      try cancel()
      let text = self.text
      result["text"] = text
      result["observation"] = evidence(scope: scope, fallback: fallback)
      let data = try JSONSerialization.data(withJSONObject: result)
      let textOversized = text.utf8.count > ObservationBudget.textBytes
      if data.count <= ObservationBudget.responseBytes - 64 && !textOversized { return result }
      guard nodes.count > 1 else { throw BridgeError("观察响应超出编码大小限制") }
      nodes.removeLast(max(1, nodes.count / 4))
      let kept = Set(nodes.map(\.index))
      unknown.removeAll { !kept.contains($0["index"] as? Int ?? -1) }
      boundaries.removeAll { !kept.contains($0.index)
        || $0.reason == "response_bytes" || $0.reason == "text_bytes" }
      boundary(rootIndex, textOversized ? "text_bytes" : "response_bytes")
    }
  }

  func evidence(scope: String, fallback: String?) -> [String: Any] {
    var result: [String: Any] = [
      "scope": scope, "projection": projection,
      "complete": boundaries.allSatisfy { $0.reason == "projection" } && unknown.isEmpty,
      "exhaustive": boundaries.isEmpty && unknown.isEmpty,
      "boundaries": boundaries.map(\.json), "unknown": unknown,
      "rootIndex": rootIndex, "visitedNodes": visitedNodes, "axReads": budget.readCount,
    ]
    if let fallback { result["fallback"] = fallback }
    return result
  }
}
