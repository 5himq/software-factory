// Refresh, filter and open. There is deliberately no intent that approves anything: an approval
// has to follow a look at the exact artifact (ADR-0031).
import AppIntents
import WidgetKit

@available(iOS 17.0, *)
extension WidgetFilterMode: AppEnum {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Widget filter"
  static let caseDisplayRepresentations: [WidgetFilterMode: DisplayRepresentation] = [
    .all: "All",
    .approvals: "Approvals",
    .sessions: "Sessions",
  ]
}

@available(iOS 17.0, *)
struct RefreshFactoryWidgetIntent: AppIntent {
  static let title: LocalizedStringResource = "Refresh Factory widget"
  static let description = IntentDescription("Fetches the latest counts. It approves nothing.")
  static let isDiscoverable = false

  func perform() async throws -> some IntentResult {
    await FactoryWidgetRefresher.refresh()
    WidgetCenter.shared.reloadTimelines(ofKind: FactoryWidgetStore.widgetKind)
    return .result()
  }
}

@available(iOS 17.0, *)
struct SetWidgetFilterIntent: AppIntent {
  static let title: LocalizedStringResource = "Filter Factory widget"
  static let isDiscoverable = false

  @Parameter(title: "Filter")
  var filter: WidgetFilterMode

  init() {}

  init(filter: WidgetFilterMode) {
    self.filter = filter
  }

  func perform() async throws -> some IntentResult {
    FactoryWidgetStore.filter = filter
    WidgetCenter.shared.reloadTimelines(ofKind: FactoryWidgetStore.widgetKind)
    return .result()
  }
}

/// The latest stored snapshot, refreshed first when the widget token allows it.
@available(iOS 17.0, *)
private func currentSnapshot() async -> WidgetSnapshotV1? {
  await FactoryWidgetRefresher.refresh()
  guard let snapshot = FactoryWidgetStore.load(), !snapshot.isExpired(at: Date()) else {
    return nil
  }
  return snapshot
}

@available(iOS 17.0, *)
struct CheckFactoryApprovalsIntent: AppIntent {
  static let title: LocalizedStringResource = "Check Factory approvals"
  static let description = IntentDescription("Says how many approvals wait, and opens the app.")
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  func perform() async throws -> some IntentResult & ProvidesDialog {
    guard let counts = await currentSnapshot()?.counts else {
      return .result(dialog: "Open AgentRail Factory to update your approvals.")
    }
    switch counts.needsApproval {
    case 0: return .result(dialog: "No approvals are waiting for you.")
    case 1: return .result(dialog: "1 approval is waiting for you.")
    default: return .result(dialog: "\(counts.needsApproval) approvals are waiting for you.")
    }
  }
}

@available(iOS 17.0, *)
struct ShowRunningSessionsIntent: AppIntent {
  static let title: LocalizedStringResource = "Show running Factory sessions"
  static let description = IntentDescription("Says how many sessions run, and opens the app.")
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  func perform() async throws -> some IntentResult & ProvidesDialog {
    guard let counts = await currentSnapshot()?.counts else {
      return .result(dialog: "Open AgentRail Factory to update your sessions.")
    }
    switch counts.runningSessions {
    case 0: return .result(dialog: "No sessions are running.")
    case 1: return .result(dialog: "1 session is running.")
    default: return .result(dialog: "\(counts.runningSessions) sessions are running.")
    }
  }
}

@available(iOS 17.0, *)
struct FactoryAppShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: CheckFactoryApprovalsIntent(),
      phrases: [
        "Check \(.applicationName) approvals",
        "Check approvals in \(.applicationName)",
      ],
      shortTitle: "Check approvals",
      systemImageName: "bolt.shield")
    AppShortcut(
      intent: ShowRunningSessionsIntent(),
      phrases: [
        "Show running \(.applicationName) sessions",
        "Show running sessions in \(.applicationName)",
      ],
      shortTitle: "Running sessions",
      systemImageName: "play.circle")
  }
}
