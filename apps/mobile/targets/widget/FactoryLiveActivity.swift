import ActivityKit
import SwiftUI
import WidgetKit

/// The followed run on the Lock Screen and in the Dynamic Island. It links to the review
/// screen and has no approve button.
struct FactoryRunLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: FactoryRunActivityAttributes.self) { context in
      LockScreenRun(context: context)
        .activityBackgroundTint(AgentRailColors.surface)
        .activitySystemActionForegroundColor(AgentRailColors.ink)
        .widgetURL(context.attributes.deepLink)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          HarnessMark(harness: context.attributes.harness)
        }
        DynamicIslandExpandedRegion(.trailing) {
          RunIndicator(state: context.state)
        }
        DynamicIslandExpandedRegion(.center) {
          RunTitle(title: context.attributes.title)
        }
        DynamicIslandExpandedRegion(.bottom) {
          VStack(spacing: 6) {
            StageRail(stage: context.state.stage)
            HStack {
              RunStatusLine(state: context.state, isStale: context.isStale)
              Spacer(minLength: 8)
              OpenRunLink(attributes: context.attributes, state: context.state)
            }
          }
        }
      } compactLeading: {
        HStack(spacing: 2) {
          Image(systemName: "bolt.shield")
            .foregroundStyle(AgentRailColors.accent)
          Text(context.attributes.harness.prefix(1).uppercased())
            .font(AgentRailTypography.monoSmall.widgetFont)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("AgentRail, \(context.attributes.harness)")
      } compactTrailing: {
        RunIndicator(state: context.state)
      } minimal: {
        if context.state.needsApproval {
          RunIndicator(state: context.state)
        } else {
          Image(systemName: "bolt.shield")
            .foregroundStyle(AgentRailColors.accent)
            .accessibilityLabel("Factory run, \(statusText(context.state.status))")
        }
      }
      .widgetURL(context.attributes.deepLink)
      .keylineTint(
        context.state.needsApproval ? AgentRailColors.waitingFill : AgentRailColors.runningFill)
    }
  }
}

extension FactoryRunActivityAttributes {
  var deepLink: URL {
    FactoryLinks.run(workspaceId: workspaceId, runId: runId) ?? FactoryLinks.inbox
  }
}

private func statusText(_ status: String) -> String {
  switch status {
  case "queued", "provisioning": "Starting"
  case "running": "Running"
  case "verifying", "verifying_live": "Verifying"
  case "awaiting_approval": "Waiting for you"
  case "awaiting_input": "Has a question"
  case "approved", "applying": "Applying"
  case "paused": "Paused"
  case "stalled": "Stalled"
  case "blocked": "Blocked"
  case "rolling_back": "Rolling back"
  case "succeeded", "no_op": "Done"
  case "rejected": "Rejected"
  case "failed": "Failed"
  case "expired": "Expired"
  case "canceled": "Canceled"
  case "rolled_back": "Rolled back"
  default: "Updating"
  }
}

private struct HarnessMark: View {
  var harness: String

  var body: some View {
    Label(harness, systemImage: "bolt.shield")
      .font(AgentRailTypography.label.widgetFont)
      .lineLimit(1)
  }
}

private struct RunTitle: View {
  var title: String

  var body: some View {
    Text(title)
      .font(AgentRailTypography.label.widgetFont)
      .lineLimit(1)
      .privacySensitive()
  }
}

/// Amber "!" when an approval is ready, the gate fraction while verifying, else elapsed time.
private struct RunIndicator: View {
  var state: FactoryRunActivityAttributes.ContentState

  var body: some View {
    if state.needsApproval {
      Image(systemName: "exclamationmark.circle.fill")
        .foregroundStyle(AgentRailColors.waitingFill)
        .accessibilityLabel("Approval needed")
    } else if state.isFinished {
      let passed = state.status == "succeeded" || state.status == "no_op"
      Image(systemName: passed ? "checkmark.circle.fill" : "xmark.circle.fill")
        .foregroundStyle(passed ? AgentRailColors.passFill : AgentRailColors.failFill)
        .accessibilityLabel(statusText(state.status))
    } else if state.stage == "verify" && state.gatesTotal > 0 {
      Text("\(state.gatesPassed)/\(state.gatesTotal)")
        .font(AgentRailTypography.mono.widgetFont)
        .monospacedDigit()
        .accessibilityLabel("\(state.gatesPassed) of \(state.gatesTotal) gates passed")
    } else {
      Text(state.elapsedOrigin, style: .timer)
        .font(AgentRailTypography.mono.widgetFont)
        .monospacedDigit()
        .multilineTextAlignment(.trailing)
        .frame(maxWidth: 56, alignment: .trailing)
    }
  }
}

private struct StageRail: View {
  private static let stages = ["plan", "code", "verify", "approve"]
  var stage: String

  var body: some View {
    let current = Self.stages.firstIndex(of: stage) ?? 0
    HStack(spacing: 4) {
      ForEach(Array(Self.stages.enumerated()), id: \.offset) { index, name in
        VStack(spacing: 2) {
          Capsule()
            .fill(index <= current ? AgentRailColors.runningFill : AgentRailColors.borderStrong)
            .frame(height: 4)
          Text(name.capitalized)
            .font(AgentRailTypography.caption.widgetFont)
            .fontWeight(index == current ? .bold : .regular)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
        }
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(
      "Stage \(current + 1) of \(Self.stages.count): \(Self.stages[current])")
  }
}

private struct RunStatusLine: View {
  var state: FactoryRunActivityAttributes.ContentState
  var isStale: Bool

  var body: some View {
    let gates = state.gatesTotal > 0 ? " · \(state.gatesPassed)/\(state.gatesTotal) gates" : ""
    Text(isStale && !state.isFinished ? "Updates paused" : statusText(state.status) + gates)
      .font(AgentRailTypography.caption.widgetFont)
      .lineLimit(1)
  }
}

private struct OpenRunLink: View {
  var attributes: FactoryRunActivityAttributes
  var state: FactoryRunActivityAttributes.ContentState

  var body: some View {
    Link(destination: attributes.deepLink) {
      Text(state.needsApproval ? "Review" : "Open")
        .font(AgentRailTypography.label.widgetFont)
        .foregroundStyle(AgentRailColors.onPrimary)
        .padding(.horizontal, 14)
        .padding(.vertical, 5)
        .background(AgentRailColors.primary, in: Capsule())
    }
    .accessibilityHint("Opens the run in AgentRail Factory")
  }
}

private struct LockScreenRun: View {
  var context: ActivityViewContext<FactoryRunActivityAttributes>

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        HarnessMark(harness: context.attributes.harness)
        Spacer(minLength: 8)
        RunIndicator(state: context.state)
      }
      RunTitle(title: context.attributes.title)
      StageRail(stage: context.state.stage)
      HStack {
        RunStatusLine(state: context.state, isStale: context.isStale)
        Spacer(minLength: 8)
        OpenRunLink(attributes: context.attributes, state: context.state)
      }
    }
    .foregroundStyle(AgentRailColors.ink)
    .padding(14)
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
  }
}
