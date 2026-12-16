// Data the widget extension reads. Files in `_shared` compile into the app too, so the app's
// shortcuts can use them.
import Foundation
import Security

// MARK: - Snapshot (mirrors `WidgetSnapshotV1` in @agentrail/contracts)

struct WidgetApprovalItem: Codable, Hashable, Identifiable {
  var approvalId: String
  var runId: String
  var title: String
  var riskTier: String
  var branch: String?
  var requestedAt: String?

  var id: String { approvalId }
}

struct WidgetSessionItem: Codable, Hashable, Identifiable {
  var sessionId: String
  var title: String
  var state: String
  var runId: String?
  var branch: String?
  var lastActivityAt: String?

  var id: String { sessionId }
}

struct WidgetCounts: Codable, Hashable {
  var needsApproval: Int
  var runningSessions: Int
  var blocked: Int
  var todaySpendUsd: Double?
}

struct WidgetSnapshotV1: Codable, Hashable {
  static let maxBytes = 32_768
  /// An older snapshot is no longer shown (ADR-0031).
  static let maxAge: TimeInterval = 6 * 60 * 60

  var v: Int
  var updatedAt: String
  var sourceLabel: String
  var workspaceId: String?
  var hostId: String?
  var privacyRedacted: Bool
  var counts: WidgetCounts
  var approvals: [WidgetApprovalItem]
  var sessions: [WidgetSessionItem]

  /// Nil for anything but a version 1 snapshot within the size cap.
  static func decode(_ data: Data) -> WidgetSnapshotV1? {
    guard data.count <= maxBytes,
      let snapshot = try? JSONDecoder().decode(WidgetSnapshotV1.self, from: data),
      snapshot.v == 1
    else { return nil }
    return snapshot
  }

  var updatedDate: Date? { WidgetDates.parse(updatedAt) }

  var expiryDate: Date? { updatedDate?.addingTimeInterval(Self.maxAge) }

  func isExpired(at date: Date) -> Bool {
    guard let expiryDate else { return true }
    return date >= expiryDate
  }

  /// The run's review screen, or the inbox when an id can't go into a URL.
  func deepLink(runId: String?) -> URL {
    guard let runId, let workspaceId,
      let url = FactoryLinks.run(workspaceId: workspaceId, runId: runId)
    else { return FactoryLinks.inbox }
    return url
  }

  /// Keeps routing ids and counts, hides every label. Same rules as `redactWidgetSnapshot`.
  func redacted() -> WidgetSnapshotV1 {
    var copy = self
    copy.sourceLabel = "Factory"
    copy.privacyRedacted = true
    copy.counts.todaySpendUsd = nil
    copy.approvals = approvals.map { item in
      var item = item
      item.title = "Approval requested"
      if item.branch != nil { item.branch = "Hidden" }
      return item
    }
    copy.sessions = sessions.map { item in
      var item = item
      item.title = "Active session"
      if item.branch != nil { item.branch = "Hidden" }
      return item
    }
    return copy
  }

  /// Made-up data for the widget gallery and placeholders.
  static var sample: WidgetSnapshotV1 {
    let now = Date()
    func ago(_ minutes: Double) -> String {
      WidgetDates.string(now.addingTimeInterval(-minutes * 60))
    }
    return WidgetSnapshotV1(
      v: 1,
      updatedAt: WidgetDates.string(now),
      sourceLabel: "Sample workspace",
      workspaceId: "ws_sample",
      privacyRedacted: false,
      counts: WidgetCounts(needsApproval: 2, runningSessions: 3, blocked: 1),
      approvals: [
        WidgetApprovalItem(
          approvalId: "ap_sample1", runId: "r_sample1", title: "Add rate limits to the API",
          riskTier: "medium", requestedAt: ago(12)),
        WidgetApprovalItem(
          approvalId: "ap_sample2", runId: "r_sample2", title: "Update the sign-in copy",
          riskTier: "low", requestedAt: ago(48)),
      ],
      sessions: [
        WidgetSessionItem(
          sessionId: "r_sample3", title: "Fix the flaky upload test", state: "running",
          runId: "r_sample3", lastActivityAt: ago(3)),
        WidgetSessionItem(
          sessionId: "r_sample4", title: "Refresh the changelog", state: "verifying",
          runId: "r_sample4", lastActivityAt: ago(7)),
      ])
  }
}

enum WidgetDates {
  /// ISO 8601 UTC with up to nine fraction digits, as the contract allows.
  static func parse(_ value: String) -> Date? {
    let whole = value.replacingOccurrences(
      of: "\\.[0-9]+", with: "", options: .regularExpression)
    return ISO8601DateFormatter().date(from: whole)
  }

  static func string(_ date: Date) -> String {
    ISO8601DateFormatter().string(from: date)
  }
}

// MARK: - Deep links

enum FactoryLinks {
  static let scheme = "dev.agentrail.factory"
  static var inbox: URL { URL(string: "\(scheme)://inbox")! }
  static var newTask: URL { URL(string: "\(scheme)://new-task")! }

  static func run(workspaceId: String, runId: String) -> URL? {
    guard matches(workspaceId, "^[A-Za-z0-9_-]{1,128}$"), matches(runId, "^r_[A-Za-z0-9]{1,40}$")
    else { return nil }
    return URL(string: "\(scheme)://workspaces/\(workspaceId)/runs/\(runId)")
  }

  private static func matches(_ value: String, _ pattern: String) -> Bool {
    value.range(of: pattern, options: .regularExpression) == value.startIndex..<value.endIndex
  }
}

// MARK: - Shared App Group

enum WidgetFilterMode: String, CaseIterable, Sendable {
  case all, approvals, sessions
}

enum FactoryWidgetStore {
  static let snapshotKey = "agentrail_widget_snapshot_v1"
  static let redactedKey = "agentrail_widget_redacted_v1"
  static let filterKey = "agentrail_widget_filter_v1"
  static let widgetKind = "FactoryPulseWidget"

  /// `group.<app bundle id>`, so staging and preview builds stay apart.
  static var appGroup: String {
    var identifier = Bundle.main.bundleIdentifier ?? FactoryLinks.scheme
    if identifier.hasSuffix(".widget") { identifier.removeLast(".widget".count) }
    return "group.\(identifier)"
  }

  private static var defaults: UserDefaults? { UserDefaults(suiteName: appGroup) }

  static func load() -> WidgetSnapshotV1? {
    guard let json = defaults?.string(forKey: snapshotKey) else { return nil }
    return WidgetSnapshotV1.decode(Data(json.utf8))
  }

  static func save(_ snapshot: WidgetSnapshotV1) {
    guard let data = try? JSONEncoder().encode(snapshot), data.count <= WidgetSnapshotV1.maxBytes
    else { return }
    defaults?.set(String(decoding: data, as: UTF8.self), forKey: snapshotKey)
  }

  static func removeSnapshot() {
    defaults?.removeObject(forKey: snapshotKey)
  }

  /// Hidden unless the app recorded that the user opted in to titles.
  static var isRedacted: Bool { defaults?.object(forKey: redactedKey) as? Bool ?? true }

  static var filter: WidgetFilterMode {
    get { defaults?.string(forKey: filterKey).flatMap(WidgetFilterMode.init(rawValue:)) ?? .all }
    set { defaults?.set(newValue.rawValue, forKey: filterKey) }
  }
}

// MARK: - Read-only widget token

struct WidgetCredential: Codable, Equatable {
  var token: String
  var serverOrigin: String
  var workspaceId: String
}

/// The app writes this item. The token can only fetch the widget snapshot; the app's session
/// tokens are in its private Keychain group, which the extension can't read.
enum FactoryWidgetKeychain {
  static let service = "dev.agentrail.factory.widget"
  static let account = "widget-token"

  private static var query: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecAttrAccessGroup as String: FactoryWidgetStore.appGroup,
    ]
  }

  static func read() -> WidgetCredential? {
    var search = query
    search[kSecReturnData as String] = true
    search[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    guard SecItemCopyMatching(search as CFDictionary, &result) == errSecSuccess,
      let data = result as? Data
    else { return nil }
    return try? JSONDecoder().decode(WidgetCredential.self, from: data)
  }

  static func delete() {
    SecItemDelete(query as CFDictionary)
  }
}

// MARK: - Background refresh

/// Makes the one call the widget token allows. It never changes anything on the server.
enum FactoryWidgetRefresher {
  static let path = "/api/hosted/mobile/widget-snapshot"

  private final class RefuseRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
      _ session: URLSession, task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
      completionHandler: @escaping (URLRequest?) -> Void
    ) {
      completionHandler(nil)
    }
  }

  /// True when a fresh snapshot was stored. Otherwise the last one stays.
  @discardableResult
  static func refresh() async -> Bool {
    guard let credential = FactoryWidgetKeychain.read(),
      let origin = URL(string: credential.serverOrigin), origin.scheme == "https",
      let url = URL(string: path, relativeTo: origin)
    else { return false }

    var request = URLRequest(url: url, timeoutInterval: 10)
    request.setValue("Bearer \(credential.token)", forHTTPHeaderField: "authorization")
    request.setValue(credential.workspaceId, forHTTPHeaderField: "x-factory-workspace")
    request.setValue("application/json", forHTTPHeaderField: "accept")

    let session = URLSession(
      configuration: .ephemeral, delegate: RefuseRedirects(), delegateQueue: nil)
    defer { session.finishTasksAndInvalidate() }
    guard let (data, response) = try? await session.data(for: request),
      let status = (response as? HTTPURLResponse)?.statusCode
    else { return false }

    // The app may have signed out or switched workspace while the request was in flight.
    guard FactoryWidgetKeychain.read() == credential else { return false }

    if status == 401 || status == 403 {
      // Revoked: clear what is on screen.
      FactoryWidgetKeychain.delete()
      FactoryWidgetStore.removeSnapshot()
      return false
    }
    guard status == 200, let snapshot = WidgetSnapshotV1.decode(data),
      snapshot.workspaceId == nil || snapshot.workspaceId == credential.workspaceId
    else { return false }

    var stored = FactoryWidgetStore.isRedacted ? snapshot.redacted() : snapshot
    stored.workspaceId = credential.workspaceId
    FactoryWidgetStore.save(stored)
    return true
  }
}
