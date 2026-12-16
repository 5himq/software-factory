import SwiftUI
import WidgetKit

@main
struct AgentRailWidgetBundle: WidgetBundle {
  var body: some Widget {
    FactoryPulseWidget()
    FactoryRunLiveActivity()
  }
}
