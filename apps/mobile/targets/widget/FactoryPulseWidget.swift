import AppIntents
import SwiftUI
import UIKit
import WidgetKit

// MARK: - Timeline

struct FactoryEntry: TimelineEntry {
  var date: Date
  /// Nil when signed out, never synced or too old to show.
  var snapshot: WidgetSnapshotV1?
  var isExpired = false
  var filter: WidgetFilterMode = .all

  static func current(at date: Date = Date()) -> FactoryEntry {
    let stored = FactoryWidgetStore.load()
    let expired = stored?.isExpired(at: date) ?? false
    return FactoryEntry(
      date: date, snapshot: expired ? nil : stored, isExpired: expired,
      filter: FactoryWidgetStore.filter)
  }
}

struct FactoryPulseProvider: TimelineProvider {
  func placeholder(in context: Context) -> FactoryEntry {
    FactoryEntry(date: Date(), snapshot: .sample)
  }

  func getSnapshot(in context: Context, completion: @escaping (FactoryEntry) -> Void) {
    completion(context.isPreview ? placeholder(in: context) : .current())
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<FactoryEntry>) -> Void) {
    Task {
      await FactoryWidgetRefresher.refresh()
      let entry = FactoryEntry.current()
      var entries = [entry]
      // Flip to "out of date" on time, even if WidgetKit doesn't reload by then.
      if let expiry = entry.snapshot?.expiryDate, expiry > entry.date {
        entries.append(
          FactoryEntry(date: expiry, snapshot: nil, isExpired: true, filter: entry.filter))
      }
      // A widget gets a few dozen reloads a day, so idle workspaces ask for fewer.
      let busy = (entry.snapshot?.counts.runningSessions ?? 0) > 0
      let next = entry.date.addingTimeInterval((busy ? 15 : 45) * 60)
      completion(Timeline(entries: entries, policy: .after(next)))
    }
  }
}

// MARK: - Widget

struct FactoryPulseWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: FactoryWidgetStore.widgetKind, provider: FactoryPulseProvider()) {
      entry in
      FactoryPulseView(entry: entry)
        .containerBackground(.fill.tertiary, for: .widget)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    }
    .configurationDisplayName("Factory Pulse")
    .description("Approvals that need you and the sessions running now.")
    .supportedFamilies([
      .systemSmall, .systemMedium, .systemLarge,
      .accessoryCircular, .accessoryRectangular, .accessoryInline,
    ])
  }
}

struct FactoryPulseView: View {
  @Environment(\.widgetFamily) private var family
  var entry: FactoryEntry

  var body: some View {
    switch family {
    case .accessoryCircular: CircularAccessory(entry: entry)
    case .accessoryRectangular: RectangularAccessory(entry: entry)
    case .accessoryInline: InlineAccessory(entry: entry)
    default:
      if let snapshot = entry.snapshot {
        switch family {
        case .systemSmall: SmallPulse(snapshot: snapshot)
        case .systemMedium: MediumPulse(snapshot: snapshot)
        default: LargePulse(snapshot: snapshot, filter: entry.filter)
        }
      } else {
        UnavailablePulse(isExpired: entry.isExpired)
      }
    }
  }
}

// MARK: - Style

extension AgentRailTypography.TextStyle {
  /// The brand face at this role's size, scaling with Dynamic Type. While the extension
  /// doesn't bundle the face, the system font at the same size and weight stands in.
  var widgetFont: Font {
    if UIFont(name: fontName, size: size) != nil {
      return Font.custom(fontName, size: size, relativeTo: .body)
    }
    return .system(
      size: UIFontMetrics.default.scaledValue(for: size), weight: weight,
      design: fontName.hasPrefix("JetBrains") ? .monospaced : .default)
  }
}

private func approvalsText(_ count: Int) -> String {
  count == 1 ? "1 approval" : "\(count) approvals"
}

private func countsText(_ counts: WidgetCounts) -> String {
  "\(approvalsText(counts.needsApproval)) · \(counts.runningSessions) running"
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

private struct WorkspacePill: View {
  var label: String

  var body: some View {
    HStack(spacing: 4) {
      Image(systemName: "bolt.shield")
        .widgetAccentable()
        .accessibilityHidden(true)
      Text(label)
        .lineLimit(1)
        .minimumScaleFactor(0.85)
        .privacySensitive()
    }
    .font(AgentRailTypography.label.widgetFont)
    .foregroundStyle(AgentRailColors.ink)
  }
}

/// Approvals and running sessions as two dots with numbers, where words would not fit.
private struct HeaderCounts: View {
  var counts: WidgetCounts

  var body: some View {
    HStack(spacing: 8) {
      count(counts.needsApproval, hue: AgentRailColors.waitingFill)
      count(counts.runningSessions, hue: AgentRailColors.runningFill)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(countsText(counts))
  }

  private func count(_ value: Int, hue: Color) -> some View {
    HStack(spacing: 3) {
      Circle().fill(hue).frame(width: 7, height: 7).widgetAccentable()
      Text("\(value)")
        .font(AgentRailTypography.mono.widgetFont)
        .monospacedDigit()
        .foregroundStyle(AgentRailColors.ink)
        .privacySensitive()
    }
  }
}

private struct KPITile: View {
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

private func approvalsTile(_ counts: WidgetCounts, title: String) -> KPITile {
  KPITile(
    title: title, value: "\(counts.needsApproval)", hue: AgentRailColors.waitingFill,
    background: AgentRailColors.waitingBg)
}

private func runningTile(_ counts: WidgetCounts) -> KPITile {
  KPITile(
    title: "Running", value: "\(counts.runningSessions)", hue: AgentRailColors.runningFill,
    background: AgentRailColors.runningBg)
}

private struct RefreshButton: View {
  var body: some View {
    Button(intent: RefreshFactoryWidgetIntent()) {
      Image(systemName: "arrow.clockwise")
        .font(AgentRailTypography.label.widgetFont)
        .foregroundStyle(AgentRailColors.accent)
        .frame(width: 28, height: 24)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Refresh Factory widget")
  }
}

private struct ApprovalRow: View {
  var item: WidgetApprovalItem
  var link: URL

  var body: some View {
    Link(destination: link) {
      HStack(spacing: 6) {
        riskPill(item.riskTier)
        Text(item.title)
          .font(AgentRailTypography.caption.widgetFont)
          .foregroundStyle(AgentRailColors.ink)
          .lineLimit(1)
          .privacySensitive()
        Spacer(minLength: 4)
        Image(systemName: "chevron.right")
          .font(.caption2)
          .foregroundStyle(AgentRailColors.muted)
          .accessibilityHidden(true)
      }
      .frame(minHeight: 22)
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
        Text(item.title)
          .font(AgentRailTypography.caption.widgetFont)
          .foregroundStyle(AgentRailColors.ink)
          .lineLimit(1)
          .privacySensitive()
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
      .frame(minHeight: 22)
    }
    .accessibilityElement(children: .combine)
    .accessibilityHint("Opens the run")
  }
}

private struct EmptyRow: View {
  var text: String

  var body: some View {
    Label(text, systemImage: "checkmark.circle")
      .font(AgentRailTypography.caption.widgetFont)
      .foregroundStyle(AgentRailColors.muted)
  }
}

// MARK: - Home Screen

private struct SmallPulse: View {
  var snapshot: WidgetSnapshotV1

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      WorkspacePill(label: snapshot.sourceLabel)
      HStack(spacing: 6) {
        approvalsTile(snapshot.counts, title: "Approvals")
        runningTile(snapshot.counts)
      }
      Spacer(minLength: 0)
      if let item = snapshot.approvals.first {
        Text(item.title)
          .font(AgentRailTypography.caption.widgetFont)
          .foregroundStyle(AgentRailColors.ink)
          .lineLimit(2)
          .privacySensitive()
          .accessibilityLabel("Most urgent: \(item.title)")
      } else {
        EmptyRow(text: "All clear")
      }
    }
    .widgetURL(FactoryLinks.inbox)
  }
}

private struct MediumPulse: View {
  var snapshot: WidgetSnapshotV1

  var body: some View {
    // Approvals come first; running sessions take the rows left over.
    let approvals = Array(snapshot.approvals.prefix(3))
    let sessions = Array(snapshot.sessions.prefix(3 - approvals.count))
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 8) {
        WorkspacePill(label: snapshot.sourceLabel)
          .layoutPriority(1)
        Spacer(minLength: 4)
        HeaderCounts(counts: snapshot.counts)
        RefreshButton()
      }
      ForEach(approvals) { item in
        ApprovalRow(item: item, link: snapshot.deepLink(runId: item.runId))
      }
      ForEach(sessions) { item in
        SessionRow(item: item, link: snapshot.deepLink(runId: item.runId))
      }
      if approvals.isEmpty && sessions.isEmpty {
        EmptyRow(text: "All clear")
      }
      Spacer(minLength: 0)
    }
    .widgetURL(FactoryLinks.inbox)
  }
}

private struct LargePulse: View {
  var snapshot: WidgetSnapshotV1
  var filter: WidgetFilterMode

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      WorkspacePill(label: snapshot.sourceLabel)
      HStack(spacing: 6) {
        approvalsTile(snapshot.counts, title: "Needs You")
        runningTile(snapshot.counts)
        KPITile(
          title: "Blocked", value: "\(snapshot.counts.blocked)",
          hue: AgentRailColors.blockedFill, background: AgentRailColors.blockedBg)
        if let spend = snapshot.counts.todaySpendUsd {
          KPITile(
            title: "Spend", value: spend.formatted(
              .currency(code: "USD").precision(.fractionLength(spend < 100 ? 2 : 0))),
            hue: AgentRailColors.neutralFill, background: AgentRailColors.neutralBg)
        }
      }
      filterPills
      // Smaller phones get fewer rows instead of clipped ones.
      ViewThatFits(in: .vertical) {
        sections(rows: filter == .all ? 3 : 5)
        sections(rows: filter == .all ? 2 : 4)
        sections(rows: filter == .all ? 1 : 2)
      }
      Spacer(minLength: 0)
      footer
    }
    .widgetURL(FactoryLinks.inbox)
  }

  private var filterPills: some View {
    HStack(spacing: 6) {
      ForEach(WidgetFilterMode.allCases, id: \.self) { mode in
        let selected = mode == filter
        Button(intent: SetWidgetFilterIntent(filter: mode)) {
          Text(mode.rawValue.capitalized)
            .font(AgentRailTypography.label.widgetFont)
            .foregroundStyle(selected ? AgentRailColors.onPrimary : AgentRailColors.ink)
            .padding(.horizontal, 10)
            .padding(.vertical, 3)
            .background(
              selected ? AgentRailColors.primary : AgentRailColors.neutralBg, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Show \(mode.rawValue)")
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }
  }

  private func sections(rows: Int) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      if filter != .sessions {
        sectionTitle("Approvals")
        ForEach(snapshot.approvals.prefix(rows)) { item in
          ApprovalRow(item: item, link: snapshot.deepLink(runId: item.runId))
        }
        if snapshot.approvals.isEmpty { EmptyRow(text: "All clear") }
      }
      if filter != .approvals {
        sectionTitle("Sessions")
        ForEach(snapshot.sessions.prefix(rows)) { item in
          SessionRow(item: item, link: snapshot.deepLink(runId: item.runId))
        }
        if snapshot.sessions.isEmpty { EmptyRow(text: "Nothing running") }
      }
    }
  }

  private func sectionTitle(_ text: String) -> some View {
    Text(text)
      .font(AgentRailTypography.label.widgetFont)
      .foregroundStyle(AgentRailColors.muted)
      .accessibilityAddTraits(.isHeader)
  }

  private var footer: some View {
    HStack(spacing: 8) {
      RefreshButton()
      if let updated = snapshot.updatedDate {
        Text("Updated \(updated, style: .time)")
          .font(AgentRailTypography.caption.widgetFont)
          .foregroundStyle(AgentRailColors.muted)
          .lineLimit(1)
      }
      Spacer(minLength: 4)
      Link(destination: FactoryLinks.newTask) {
        Label("New Task", systemImage: "plus")
          .font(AgentRailTypography.label.widgetFont)
          .foregroundStyle(AgentRailColors.accent)
          .frame(minHeight: 24)
      }
    }
  }
}

private struct UnavailablePulse: View {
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
    .widgetURL(FactoryLinks.inbox)
  }
}

// MARK: - Lock Screen

private struct CircularAccessory: View {
  var entry: FactoryEntry

  var body: some View {
    ZStack {
      AccessoryWidgetBackground()
      if let counts = entry.snapshot?.counts {
        Gauge(value: Double(min(counts.needsApproval, 5)), in: 0...5) {
          Image(systemName: "bolt.shield")
        } currentValueLabel: {
          Text("\(counts.needsApproval)").privacySensitive()
        }
        .gaugeStyle(.accessoryCircular)
        .widgetAccentable()
      } else {
        Image(systemName: "bolt.shield")
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(
      entry.snapshot.map { approvalsText($0.counts.needsApproval) } ?? "Factory: no data")
    .widgetURL(FactoryLinks.inbox)
  }
}

private struct RectangularAccessory: View {
  var entry: FactoryEntry

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      if let snapshot = entry.snapshot {
        Label(snapshot.sourceLabel, systemImage: "bolt.shield")
          .font(.headline)
          .lineLimit(1)
          .widgetAccentable()
          .privacySensitive()
        Text(countsText(snapshot.counts))
          .lineLimit(1)
          .privacySensitive()
        Text(snapshot.approvals.first?.title ?? "All clear")
          .foregroundStyle(.secondary)
          .lineLimit(1)
          .privacySensitive()
      } else {
        Label("Factory", systemImage: "bolt.shield").font(.headline)
        Text(entry.isExpired ? "Out of date" : "No data yet")
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
    .widgetURL(FactoryLinks.inbox)
  }
}

private struct InlineAccessory: View {
  var entry: FactoryEntry

  var body: some View {
    Label(
      entry.snapshot.map { countsText($0.counts) } ?? "Factory",
      systemImage: "bolt.shield"
    )
    .privacySensitive()
    .widgetURL(FactoryLinks.inbox)
  }
}

#Preview(as: .systemLarge) {
  FactoryPulseWidget()
} timeline: {
  FactoryEntry(date: Date(), snapshot: .sample)
  FactoryEntry(date: Date(), snapshot: nil, isExpired: true)
}
