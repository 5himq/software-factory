import ExpoModulesCore
import WidgetKit

struct LiveActivityStateRecord: Record {
  @Field var stage: String = "code"
  @Field var status: String = "running"
  @Field var gatesPassed: Int = 0
  @Field var gatesTotal: Int = 0
  @Field var needsApproval: Bool = false
  /// Seconds since the Unix epoch.
  @Field var elapsedOrigin: Double = 0
  @Field var updatedAt: Double = 0

  var contentState: FactoryRunActivityAttributes.ContentState {
    .init(
      stage: stage, status: status, gatesPassed: gatesPassed, gatesTotal: gatesTotal,
      needsApproval: needsApproval,
      elapsedOrigin: Date(timeIntervalSince1970: elapsedOrigin),
      updatedAt: Date(timeIntervalSince1970: updatedAt))
  }
}

struct LiveActivityRequestRecord: Record {
  @Field var runId: String = ""
  @Field var workspaceId: String = ""
  @Field var title: String = "Factory run"
  @Field var harness: String = "Agent"
  @Field var riskTier: String = "unclassified"
  /// Redacted unless the caller says otherwise.
  @Field var redacted: Bool = true
  @Field var stage: String = "code"
  @Field var status: String = "running"
  @Field var gatesPassed: Int = 0
  @Field var gatesTotal: Int = 0
  @Field var needsApproval: Bool = false
  @Field var elapsedOrigin: Double = 0
  @Field var updatedAt: Double = 0

  var attributes: FactoryRunActivityAttributes {
    .init(
      runId: runId, workspaceId: workspaceId, title: redacted ? "Factory run" : title,
      harness: harness, riskTier: riskTier, redacted: redacted)
  }

  var contentState: FactoryRunActivityAttributes.ContentState {
    .init(
      stage: stage, status: status, gatesPassed: gatesPassed, gatesTotal: gatesTotal,
      needsApproval: needsApproval,
      elapsedOrigin: Date(timeIntervalSince1970: elapsedOrigin),
      updatedAt: Date(timeIntervalSince1970: updatedAt))
  }
}

public final class AgentRailWidgetBridgeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AgentRailWidgetBridge")

    AsyncFunction("writeSnapshot") { (json: String, appGroup: String) in
      try WidgetSharedStorage.writeSnapshot(json: json, appGroup: appGroup)
      WidgetCenter.shared.reloadTimelines(ofKind: WidgetSharedStorage.widgetKind)
    }

    AsyncFunction("reloadTimelines") {
      WidgetCenter.shared.reloadAllTimelines()
    }

    AsyncFunction("clearSnapshot") { (appGroup: String) in
      // Reload even when part of the wipe failed, so whatever was removed disappears.
      defer { WidgetCenter.shared.reloadAllTimelines() }
      try WidgetSharedStorage.clear(appGroup: appGroup)
    }

    AsyncFunction("setWidgetToken") {
      (token: String, serverOrigin: String, workspaceId: String, accessGroup: String) in
      try WidgetSharedStorage.saveToken(
        token: token, serverOrigin: serverOrigin, workspaceId: workspaceId,
        accessGroup: accessGroup)
    }

    AsyncFunction("startLiveActivity") {
      (request: LiveActivityRequestRecord) async throws -> [String: String]? in
      let handle = try await LiveActivityService.start(
        attributes: request.attributes, state: request.contentState)
      guard let handle else { return nil }
      var result = ["activityId": handle.activityId]
      result["pushTokenHex"] = handle.pushTokenHex
      return result
    }

    AsyncFunction("updateLiveActivity") {
      (activityId: String, state: LiveActivityStateRecord) async in
      await LiveActivityService.update(activityId: activityId, state: state.contentState)
    }

    AsyncFunction("endLiveActivity") { (activityId: String) async in
      await LiveActivityService.end(activityId: activityId)
    }

    AsyncFunction("endAllLiveActivities") { () async in
      await LiveActivityService.endAll()
    }

    AsyncFunction("listLiveActivities") { () -> [[String: String]] in
      LiveActivityService.list().map {
        ["activityId": $0.activityId, "runId": $0.runId, "workspaceId": $0.workspaceId]
      }
    }
  }
}
