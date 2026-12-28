import AppKit

// A dedicated target for the benchmark. It records what its controls actually received, so a
// scenario passes on the application's state rather than on the tool's own report.
final class Fixture: NSObject, NSApplicationDelegate, NSTableViewDataSource, NSTableViewDelegate {
  let output = URL(fileURLWithPath: CommandLine.arguments[1])
  var state: [String: Any] = [:]
  var rows = (0..<300).map { "Row \($0)" }
  let field = NSTextField(string: "Initial name")
  let status = NSTextField(labelWithString: "Idle")
  let table = NSTableView()
  var window: NSWindow!
  var dialog: NSWindow?

  func record(_ key: String, _ value: Any) {
    state[key] = value
    try? JSONSerialization.data(withJSONObject: state, options: .sortedKeys).write(to: output, options: .atomic)
  }
  func count(_ key: String) { record(key, (state[key] as? Int ?? 0) + 1) }

  func applicationDidFinishLaunching(_: Notification) {
    let menu = NSMenu()
    for title in ["Fixture", "File"] {
      let item = NSMenuItem()
      let submenu = NSMenu(title: title)
      item.submenu = submenu
      menu.addItem(item)
      if title == "File" {
        submenu.addItem(withTitle: "Record Command", action: #selector(command), keyEquivalent: "").target = self
      }
    }
    NSApp.mainMenu = menu
    NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
      if event.modifierFlags.contains(.command), event.charactersIgnoringModifiers == "," {
        self?.count("comma")
        return nil
      }
      return event
    }
    let buttons = [
      ("Slow Save", #selector(slow)), ("Insert Row", #selector(insert)),
      ("Open Dialog", #selector(openDialog)), ("Start Job", #selector(job)),
      ("Modifier Target", #selector(modifier)),
    ].map { NSButton(title: $0.0, target: self, action: $0.1) }
    field.setAccessibilityLabel("Name")
    table.addTableColumn(NSTableColumn(identifier: .init("name")))
    table.headerView = nil
    table.dataSource = self
    table.delegate = self
    let scroll = NSScrollView()
    scroll.documentView = table
    scroll.hasVerticalScroller = true
    let stack = NSStackView(views: [field, status] + buttons + [scroll])
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.edgeInsets = NSEdgeInsets(top: 16, left: 16, bottom: 16, right: 16)
    field.widthAnchor.constraint(equalToConstant: 260).isActive = true
    scroll.widthAnchor.constraint(equalToConstant: 360).isActive = true
    scroll.heightAnchor.constraint(equalToConstant: 180).isActive = true
    window = NSWindow(
      contentRect: NSRect(x: 80, y: 80, width: 420, height: 480),
      styleMask: [.titled, .closable], backing: .buffered, defer: false)
    window.title = "Eta Benchmark"
    window.isReleasedWhenClosed = false
    window.contentView = stack
    // Never activate: background delivery is part of what the scenarios verify.
    window.orderFrontRegardless()
    record("ready", true)
  }

  @objc func command() { count("command") }
  @objc func slow() {
    // Longer than the old 25 ms leaf timeout, shorter than the delivery timeout.
    Thread.sleep(forTimeInterval: 0.3)
    record("saved", field.stringValue)
    count("slow")
  }
  @objc func insert() {
    rows.insert("Inserted", at: 0)
    table.reloadData()
    count("inserted")
  }
  @objc func openDialog() {
    let button = NSButton(title: "Confirm", target: self, action: #selector(confirm))
    let next = NSWindow(
      contentRect: NSRect(x: 160, y: 220, width: 240, height: 100), styleMask: [.titled],
      backing: .buffered, defer: false)
    next.title = "Benchmark Dialog"
    next.isReleasedWhenClosed = false
    next.contentView = NSStackView(views: [button])
    next.orderFrontRegardless()
    dialog = next
    count("dialog")
  }
  @objc func confirm() {
    dialog?.close()
    dialog = nil
    count("confirmed")
  }
  @objc func job() {
    status.stringValue = "Working"
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { self.status.stringValue = "Saved 3 files" }
  }
  @objc func modifier() {
    record("shift", NSApp.currentEvent?.modifierFlags.contains(.shift) == true)
  }
  func numberOfRows(in _: NSTableView) -> Int { rows.count }
  func tableView(_: NSTableView, viewFor _: NSTableColumn?, row: Int) -> NSView? {
    NSTextField(labelWithString: rows[row])
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let fixture = Fixture()
app.delegate = fixture
app.run()
