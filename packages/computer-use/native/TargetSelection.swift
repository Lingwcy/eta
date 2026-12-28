import Foundation

enum TargetSelection {
  struct Application {
    let pid: Int32
    let name: String
    let bundleIdentifier: String?
    let path: String?
    let regular: Bool
  }

  static func applications(
    _ name: String, in applications: [Application], installedPath: () -> String?
  ) -> [Int] {
    if name.hasPrefix("pid:") {
      guard let pid = Int32(name.dropFirst(4)), pid > 0 else { return [] }
      return applications.indices.filter { applications[$0].pid == pid }
    }
    let exact = applications.indices.filter {
      let app = applications[$0]
      return app.bundleIdentifier == name || app.path == name
        || app.name.compare(name, options: .caseInsensitive) == .orderedSame
    }
    if !exact.isEmpty { return exact }
    // A listing reports PIDs, so accept one without its prefix once no app has that name.
    if let pid = Int32(name), pid > 0 { return applications.indices.filter { applications[$0].pid == pid } }
    // Resolve the same installed bundle as open before accepting a substring such
    // as SJMCL for MCL. A localized process name need not match its .app filename.
    if let path = installedPath() {
      return applications.indices.filter { applications[$0].path == path }
    }
    return applicationAliases(name, in: applications.map { ($0.name, $0.regular) })
  }

  static func applicationAliases(
    _ name: String, in applications: [(name: String, regular: Bool)]
  ) -> [Int] {
    // Accessory processes can include browser capture helpers with similar names.
    // They remain selectable by an exact name, bundle ID or PID in the caller.
    let exact = applications.indices.filter {
      applications[$0].name.compare(name, options: .caseInsensitive) == .orderedSame
    }
    if !exact.isEmpty { return exact }
    let regular = applications.indices.filter { applications[$0].regular }
    return matching(name, in: regular.map { applications[$0].name }).map { regular[$0] }
  }

  struct NativeSurface {
    let pid: Int32
    let layer: Int
    let size: CGSize
  }
  /// Helper processes are numerous; only those owning a normal window are worth asking over AX.
  static func windowOwners(_ surfaces: [NativeSurface]) -> Set<Int32> {
    Set(surfaces.filter { $0.layer == 0 && $0.size.width >= 100 && $0.size.height >= 100 }.map(\.pid))
  }

  struct OwnedWindow: Equatable {
    let app: String
    let id: Int
    let title: String
  }
  /// A launcher can keep the app's name while an engine process draws its window. The title only
  /// supports a suggestion; it never retargets an observation.
  static func namesake(_ name: String, in windows: [OwnedWindow]) -> [OwnedWindow] {
    guard !name.isEmpty else { return [] }
    return windows.filter { $0.title.compare(name, options: .caseInsensitive) == .orderedSame }
  }

  // App decorations (for example Chrome's Incognito suffix) are often omitted by a user.
  // Exact titles win; a partial title is usable only when it identifies a single window.
  static func matching(_ title: String, in titles: [String]) -> [Int] {
    guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
    let exact = titles.indices.filter { titles[$0] == title }
    if !exact.isEmpty { return exact }
    return titles.indices.filter { titles[$0].localizedCaseInsensitiveContains(title) }
  }
}
