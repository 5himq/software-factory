// What the macOS widget shows, and where it finds it. The widget reads one file and opens links.
// It makes no network request, holds no token and can't change anything.
import Foundation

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
  /// `WIDGET_MAX_APPROVALS` and `WIDGET_MAX_SESSIONS`.
  static let maxRows = 5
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

  /// Nil for anything but a version 1 snapshot within the contract's limits. One that says it is
  /// redacted is redacted again here, whatever its labels say.
  static func decode(_ data: Data) -> WidgetSnapshotV1? {
    guard data.count <= maxBytes,
      let snapshot = try? JSONDecoder().decode(WidgetSnapshotV1.self, from: data),
      snapshot.v == 1, snapshot.updatedDate != nil,
      snapshot.approvals.count <= maxRows, snapshot.sessions.count <= maxRows,
      snapshot.counts.needsApproval >= 0, snapshot.counts.runningSessions >= 0,
      snapshot.counts.blocked >= 0, (snapshot.counts.todaySpendUsd ?? 0) >= 0
    else { return nil }
    return snapshot.privacyRedacted ? snapshot.redacted() : snapshot
  }

  var updatedDate: Date? { WidgetDates.parse(updatedAt) }

  var expiryDate: Date? { updatedDate?.addingTimeInterval(Self.maxAge) }

  func isExpired(at date: Date) -> Bool {
    guard let expiryDate else { return true }
    return date >= expiryDate
  }

  /// Where a row goes. A hosted run opens in its workspace; a run on this Mac has none.
  func link(runId: String?) -> URL {
    runId.flatMap { MacWidgetLinks.run($0, workspaceId: workspaceId) } ?? MacWidgetLinks.inbox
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
      sourceLabel: "Sample factory",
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
          sessionId: "s_sample3", title: "Fix the flaky upload test", state: "running",
          runId: "r_sample3", lastActivityAt: ago(3)),
        WidgetSessionItem(
          sessionId: "s_sample4", title: "Refresh the changelog", state: "verifying",
          runId: "r_sample4", lastActivityAt: ago(7)),
        WidgetSessionItem(
          sessionId: "s_sample5", title: "Try streaming the export", state: "waiting_input",
          lastActivityAt: ago(9)),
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

/// The links `apps/mac/src/deep-link.ts` accepts. They open a page; none of them decides anything.
enum MacWidgetLinks {
  static let scheme = "agentrail"
  static var inbox: URL { URL(string: "\(scheme)://inbox")! }

  static func run(_ runId: String, workspaceId: String? = nil) -> URL? {
    guard matches(runId, "^r_[A-Za-z0-9]{1,40}$") else { return nil }
    guard let workspaceId else { return URL(string: "\(scheme)://runs/\(runId)") }
    guard matches(workspaceId, "^[A-Za-z0-9_-]{1,128}$") else { return nil }
    return URL(string: "\(scheme)://workspaces/\(workspaceId)/runs/\(runId)")
  }

  private static func matches(_ value: String, _ pattern: String) -> Bool {
    value.range(of: pattern, options: .regularExpression) == value.startIndex..<value.endIndex
  }
}

// MARK: - Shared App Group

/// The desktop app writes the snapshot as a file: its main process can replace a file in the
/// group's container atomically, and has no way to write another process's `UserDefaults`.
enum MacWidgetStore {
  static let appGroup = "group.co.agentrail.factory"
  static let snapshotFile = "widget-snapshot-v1.json"
  static let widgetKind = "FactoryMacWidget"

  static func load() -> WidgetSnapshotV1? {
    FileManager.default
      .containerURL(forSecurityApplicationGroupIdentifier: appGroup)
      .flatMap { load(from: $0.appendingPathComponent(snapshotFile)) }
  }

  static func load(from file: URL) -> WidgetSnapshotV1? {
    guard let handle = try? FileHandle(forReadingFrom: file) else { return nil }
    defer { try? handle.close() }
    // One byte past the limit is enough to refuse the rest
    guard let data = try? handle.read(upToCount: WidgetSnapshotV1.maxBytes + 1) else { return nil }
    return WidgetSnapshotV1.decode(data)
  }
}
