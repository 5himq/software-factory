import ActivityKit
import Foundation

/// Starts, updates and ends the Live Activities of followed runs.
enum LiveActivityService {
  typealias Attributes = FactoryRunActivityAttributes

  /// Without a newer update, the system marks the activity stale after this long.
  private static let staleAfter: TimeInterval = 15 * 60
  private static let pushTokenWait: UInt64 = 5_000_000_000

  /// Nil when Live Activities are turned off for the app.
  static func start(
    attributes: Attributes, state: Attributes.ContentState
  ) async throws -> (activityId: String, pushTokenHex: String?)? {
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return nil }
    for activity in Activity<Attributes>.activities where activity.attributes.runId == attributes.runId {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
    let activity: Activity<Attributes>
    do {
      activity = try Activity.request(
        attributes: attributes, content: content(state), pushType: .token)
    } catch {
      // Without push support the app still updates the activity while it runs.
      activity = try Activity.request(attributes: attributes, content: content(state), pushType: nil)
      return (activity.id, nil)
    }
    return (activity.id, await pushToken(of: activity))
  }

  static func update(activityId: String, state: Attributes.ContentState) async {
    for activity in Activity<Attributes>.activities where activity.id == activityId {
      await activity.update(content(state))
    }
  }

  static func end(activityId: String) async {
    for activity in Activity<Attributes>.activities where activity.id == activityId {
      // A finished run stays readable for a while; an unfollowed one goes now.
      let policy: ActivityUIDismissalPolicy =
        activity.content.state.isFinished ? .after(Date().addingTimeInterval(staleAfter)) : .immediate
      await activity.end(nil, dismissalPolicy: policy)
    }
  }

  static func endAll() async {
    for activity in Activity<Attributes>.activities {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
  }

  static func list() -> [(activityId: String, runId: String, workspaceId: String)] {
    Activity<Attributes>.activities
      .filter { $0.activityState == .active || $0.activityState == .stale }
      .map { ($0.id, $0.attributes.runId, $0.attributes.workspaceId) }
  }

  private static func content(
    _ state: Attributes.ContentState
  ) -> ActivityContent<Attributes.ContentState> {
    ActivityContent(state: state, staleDate: Date().addingTimeInterval(staleAfter))
  }

  private static func hex(_ data: Data) -> String {
    data.map { String(format: "%02x", $0) }.joined()
  }

  /// The first push token, or nil if the system gives none in time.
  private static func pushToken(of activity: Activity<Attributes>) async -> String? {
    if let token = activity.pushToken { return hex(token) }
    return await withTaskGroup(of: String?.self) { group in
      group.addTask {
        for await token in activity.pushTokenUpdates {
          return hex(token)
        }
        return nil
      }
      group.addTask {
        try? await Task.sleep(nanoseconds: pushTokenWait)
        return nil
      }
      let first = await group.next() ?? nil
      group.cancelAll()
      return first
    }
  }
}
