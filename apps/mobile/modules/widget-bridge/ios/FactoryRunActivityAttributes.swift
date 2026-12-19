import ActivityKit
import Foundation

// This file exists twice, byte for byte: in the app's bridge module and in the widget target.
// ActivityKit pairs the two by type name and Codable shape. A test compares the copies.

struct FactoryRunActivityAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    /// "plan", "code", "verify" or "approve".
    var stage: String
    var status: String
    var gatesPassed: Int
    var gatesTotal: Int
    var needsApproval: Bool
    var elapsedOrigin: Date
    var updatedAt: Date

    var isFinished: Bool {
      ["succeeded", "no_op", "rejected", "failed", "expired", "canceled", "rolled_back"]
        .contains(status)
    }
  }

  var runId: String
  var workspaceId: String
  /// A generic label when redacted: the real title is never stored then.
  var title: String
  var harness: String
  var riskTier: String
  var redacted: Bool
}
