// Notification Center and desktop widgets: what needs approval and which sessions run.
// Every row is a link into the app. There is no button here, and no way to approve anything:
// a person decides on the run's page, with the change in front of them (ADR-0030, ADR-0031).
import AppKit
import SwiftUI
import WidgetKit

// MARK: - Timeline

struct MacFactoryEntry: TimelineEntry {
  var date: Date
  /// Nil when the app never wrote one, or it is too old to show.
  var snapshot: WidgetSnapshotV1?
  var isExpired = false

  static func current(at date: Date = Date()) -> MacFactoryEntry {
    let stored = MacWidgetStore.load()
    let expired = stored?.isExpired(at: date) ?? false
    return MacFactoryEntry(date: date, snapshot: expired ? nil : stored, isExpired: expired)
  }
}

struct MacFactoryProvider: TimelineProvider {
  func placeholder(in context: Context) -> MacFactoryEntry {
    MacFactoryEntry(date: Date(), snapshot: .sample)
  }

  func getSnapshot(in context: Context, completion: @escaping (MacFactoryEntry) -> Void) {
    completion(context.isPreview ? placeholder(in: context) : .current())
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<MacFactoryEntry>) -> Void) {
    let entry = MacFactoryEntry.current()
    var entries = [entry]
    // Flip to "out of date" on time, even if WidgetKit doesn't reload by then.
    if let expiry = entry.snapshot?.expiryDate, expiry > entry.date {
      entries.append(MacFactoryEntry(date: expiry, snapshot: nil, isExpired: true))
    }
    // A widget gets a few dozen reloads a day, so an idle factory asks for fewer.
    let busy = (entry.snapshot?.counts.runningSessions ?? 0) > 0
    let next = entry.date.addingTimeInterval((busy ? 15 : 45) * 60)
    completion(Timeline(entries: entries, policy: .after(next)))
  }
}

// MARK: - Widget

@main
struct AgentRailMacWidgetBundle: WidgetBundle {
  var body: some Widget {
    FactoryMacWidget()
  }
}

struct FactoryMacWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: MacWidgetStore.widgetKind, provider: MacFactoryProvider()) { entry in
      MacFactoryView(entry: entry)
        .containerBackground(AgentRailColors.surface, for: .widget)
    }
    .configurationDisplayName("AgentRail Factory")
    .description("Approvals that need you and the sessions running now.")
    .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
  }
}

struct MacFactoryView: View {
  @Environment(\.widgetFamily) private var family
  var entry: MacFactoryEntry

  var body: some View {
    Group {
      if let snapshot = entry.snapshot {
        switch family {
        case .systemSmall: SmallFactory(snapshot: snapshot)
        case .systemMedium: MediumFactory(snapshot: snapshot)
        default: LargeFactory(snapshot: snapshot)
        }
      } else {
        UnavailableFactory(isExpired: entry.isExpired)
      }
    }
    // Anything that isn't a row of its own opens the inbox.
    .widgetURL(MacWidgetLinks.inbox)
  }
}

// MARK: - Style

extension AgentRailTypography.TextStyle {
  /// The brand face at this role's size. While the extension doesn't bundle the face, the system
  /// font at the same size and weight stands in.
  var widgetFont: Font {
    if NSFont(name: fontName, size: size) != nil { return font }
    return .system(
      size: size, weight: weight,
      design: fontName.hasPrefix("JetBrains") ? .monospaced : .default)
  }
}

private struct Pill: View {
  var text: String
  var foreground: Color
  var background: Color

  var body: some View {
    Text(text)
      .font(AgentRailTypography.monoSmall.widgetFont)
      .foregroundStyle(foreground)
      .lineLimit(1)
      .padding(.horizontal, 6)
      .padding(.vertical, 1)
      .background(background, in: Capsule())
      .fixedSize()
  }
}

private func riskPill(_ tier: String) -> Pill {
  switch tier {
  case "high":
    Pill(text: "High", foreground: AgentRailColors.failFg, background: AgentRailColors.failBg)
  case "medium":
    Pill(
      text: "Medium", foreground: AgentRailColors.waitingFg,
      background: AgentRailColors.waitingBg)
  case "low":
    Pill(text: "Low", foreground: AgentRailColors.passFg, background: AgentRailColors.passBg)
  default:
    Pill(
      text: "Unrated", foreground: AgentRailColors.neutralFg,
      background: AgentRailColors.neutralBg)
  }
}

private func sessionPill(_ state: String) -> Pill {
  switch state {
  case "running":
    Pill(
      text: "Running", foreground: AgentRailColors.runningFg,
      background: AgentRailColors.runningBg)
  case "verifying":
    Pill(
      text: "Verifying", foreground: AgentRailColors.runningFg,
      background: AgentRailColors.runningBg)
  case "waiting_input":
    Pill(
      text: "Waiting", foreground: AgentRailColors.waitingFg,
      background: AgentRailColors.waitingBg)
  default:
    Pill(
      text: "Idle", foreground: AgentRailColors.neutralFg, background: AgentRailColors.neutralBg)
  }
}

private struct SourceLabel: View {
  var label: String

  var body: some View {
    HStack(spacing: 4) {
      Image(systemName: "bolt.shield")
        .widgetAccentable()
        .accessibilityHidden(true)
      Text(label)
        .lineLimit(1)
        .truncationMode(.middle)
        .privacySensitive()
    }
    .font(AgentRailTypography.label.widgetFont)
    .foregroundStyle(AgentRailColors.ink)
  }
}

private struct CountTile: View {
  var title: String
  var value: String
  var hue: Color
  var background: Color

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      HStack(spacing: 5) {
        Circle().fill(hue).frame(width: 7, height: 7).widgetAccentable()
        Text(value)
          .font(AgentRailTypography.metric.widgetFont)
          .monospacedDigit()
          .foregroundStyle(AgentRailColors.ink)
          .lineLimit(1)
          .minimumScaleFactor(0.5)
          .privacySensitive()
      }
      .frame(height: 28)
      Text(title)
        .font(AgentRailTypography.caption.widgetFont)
        .foregroundStyle(AgentRailColors.muted)
        .lineLimit(1)
        .minimumScaleFactor(0.7)
    }
    .padding(.horizontal, 7)
    .padding(.vertical, 6)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(background, in: RoundedRectangle(cornerRadius: AgentRailRadii.widgetTile))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(title): \(value)")
  }
}

private func approvalsTile(_ counts: WidgetCounts, title: String = "Needs Approval") -> CountTile {
  CountTile(
    title: title, value: "\(counts.needsApproval)", hue: AgentRailColors.waitingFill,
    background: AgentRailColors.waitingBg)
}

private func runningTile(_ counts: WidgetCounts, title: String = "Running Sessions") -> CountTile {
  CountTile(
    title: title, value: "\(counts.runningSessions)", hue: AgentRailColors.runningFill,
    background: AgentRailColors.runningBg)
}

private struct RowTitle: View {
  var text: String

  var body: some View {
    Text(text)
      .font(AgentRailTypography.caption.widgetFont)
      .foregroundStyle(AgentRailColors.ink)
      .lineLimit(1)
      .privacySensitive()
  }
}

private struct ApprovalRow: View {
  var item: WidgetApprovalItem
  var link: URL

  var body: some View {
    Link(destination: link) {
      HStack(spacing: 6) {
        riskPill(item.riskTier)
        RowTitle(text: item.title)
        Spacer(minLength: 4)
        Image(systemName: "chevron.right")
          .font(.caption2)
          .foregroundStyle(AgentRailColors.muted)
          .accessibilityHidden(true)
      }
      .frame(minHeight: 20)
      .contentShape(Rectangle())
    }
    .accessibilityElement(children: .combine)
    .accessibilityHint("Opens the run to review")
  }
}

private struct SessionRow: View {
  var item: WidgetSessionItem
  var link: URL

  var body: some View {
    Link(destination: link) {
      HStack(spacing: 6) {
        sessionPill(item.state)
        RowTitle(text: item.title)
        Spacer(minLength: 4)
        if let since = item.lastActivityAt.flatMap(WidgetDates.parse) {
          // The snapshot carries the last activity time, not the start time.
          Text(since, style: .timer)
            .font(AgentRailTypography.monoSmall.widgetFont)
            .monospacedDigit()
            .multilineTextAlignment(.trailing)
            .foregroundStyle(AgentRailColors.muted)
            .frame(maxWidth: 56, alignment: .trailing)
            .accessibilityLabel(Text("since last activity ") + Text(since, style: .relative))
        }
      }
      .frame(minHeight: 20)
      .contentShape(Rectangle())
    }
    .accessibilityElement(children: .combine)
    .accessibilityHint(item.runId == nil ? "Opens the inbox" : "Opens the run")
  }
}

/// Nothing to list. A count without rows still says there is something to open.
private struct EmptyRow: View {
  var text: String
  var count = 0

  var body: some View {
    Label(
      count == 0 ? text : "\(count) in the app",
      systemImage: count == 0 ? "checkmark.circle" : "arrow.up.forward.app")
      .font(AgentRailTypography.caption.widgetFont)
      .foregroundStyle(AgentRailColors.muted)
  }
}

private struct SectionTitle: View {
  var text: String

  var body: some View {
    Text(text)
      .font(AgentRailTypography.label.widgetFont)
      .foregroundStyle(AgentRailColors.muted)
      .accessibilityAddTraits(.isHeader)
  }
}

// MARK: - Sizes

/// Small widgets have one link, so it is the inbox.
private struct SmallFactory: View {
  var snapshot: WidgetSnapshotV1

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      SourceLabel(label: snapshot.sourceLabel)
      HStack(spacing: 6) {
        approvalsTile(snapshot.counts, title: "Approvals")
        runningTile(snapshot.counts, title: "Running")
      }
      Spacer(minLength: 0)
      if let item = snapshot.approvals.first {
        Text(item.title)
          .font(AgentRailTypography.caption.widgetFont)
          .foregroundStyle(AgentRailColors.ink)
          .lineLimit(2)
          .privacySensitive()
          .accessibilityLabel("Needs approval: \(item.title)")
      } else {
        EmptyRow(text: "All clear", count: snapshot.counts.needsApproval)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

private struct MediumFactory: View {
  var snapshot: WidgetSnapshotV1

  var body: some View {
    // Approvals come first; running sessions take the rows left over.
    let approvals = Array(snapshot.approvals.prefix(3))
    let sessions = Array(snapshot.sessions.prefix(3 - approvals.count))
    HStack(alignment: .top, spacing: 12) {
      VStack(spacing: 6) {
        approvalsTile(snapshot.counts)
        runningTile(snapshot.counts)
      }
      .frame(width: 112)
      VStack(alignment: .leading, spacing: 5) {
        SourceLabel(label: snapshot.sourceLabel)
        ForEach(approvals) { item in
          ApprovalRow(item: item, link: snapshot.link(runId: item.runId))
        }
        ForEach(sessions) { item in
          SessionRow(item: item, link: snapshot.link(runId: item.runId))
        }
        if approvals.isEmpty && sessions.isEmpty {
          EmptyRow(
            text: "All clear",
            count: snapshot.counts.needsApproval + snapshot.counts.runningSessions)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

private struct LargeFactory: View {
  var snapshot: WidgetSnapshotV1

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        SourceLabel(label: snapshot.sourceLabel)
        Spacer(minLength: 4)
        if let updated = snapshot.updatedDate {
          Text("Updated \(updated, style: .time)")
            .font(AgentRailTypography.caption.widgetFont)
            .foregroundStyle(AgentRailColors.muted)
            .lineLimit(1)
        }
      }
      HStack(spacing: 6) {
        approvalsTile(snapshot.counts, title: "Approvals")
        runningTile(snapshot.counts, title: "Running")
        CountTile(
          title: "Blocked", value: "\(snapshot.counts.blocked)",
          hue: AgentRailColors.blockedFill, background: AgentRailColors.blockedBg)
        if let spend = snapshot.counts.todaySpendUsd {
          CountTile(
            title: "Spend", value: spend.formatted(
              .currency(code: "USD").precision(.fractionLength(spend < 100 ? 2 : 0))),
            hue: AgentRailColors.neutralFill, background: AgentRailColors.neutralBg)
        }
      }
      // Fewer rows instead of clipped ones.
      ViewThatFits(in: .vertical) {
        sections(rows: 5)
        sections(rows: 4)
        sections(rows: 3)
        sections(rows: 2)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  private func sections(rows: Int) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      SectionTitle(text: "Needs Approval")
      ForEach(snapshot.approvals.prefix(rows)) { item in
        ApprovalRow(item: item, link: snapshot.link(runId: item.runId))
      }
      if snapshot.approvals.isEmpty {
        EmptyRow(text: "All clear", count: snapshot.counts.needsApproval)
      }
      SectionTitle(text: "Running Sessions")
        .padding(.top, 4)
      ForEach(snapshot.sessions.prefix(rows)) { item in
        SessionRow(item: item, link: snapshot.link(runId: item.runId))
      }
      if snapshot.sessions.isEmpty {
        EmptyRow(text: "Nothing running", count: snapshot.counts.runningSessions)
      }
    }
  }
}

private struct UnavailableFactory: View {
  var isExpired: Bool

  var body: some View {
    VStack(spacing: 6) {
      Image(systemName: "bolt.shield")
        .font(.title2)
        .foregroundStyle(AgentRailColors.accent)
        .widgetAccentable()
        .accessibilityHidden(true)
      Text(isExpired ? "Out of date" : "No data yet")
        .font(AgentRailTypography.label.widgetFont)
        .foregroundStyle(AgentRailColors.ink)
      Text("Open AgentRail Factory")
        .font(AgentRailTypography.caption.widgetFont)
        .foregroundStyle(AgentRailColors.muted)
        .multilineTextAlignment(.center)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .accessibilityElement(children: .combine)
  }
}
