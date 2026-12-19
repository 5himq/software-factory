import Foundation
import Security

/// The app's side of the data it shares with the widget extension. The extension's side is in
/// `targets/widget/_shared/WidgetModels.swift`; a test keeps the names in step.
enum WidgetSharedStorage {
  static let snapshotKey = "agentrail_widget_snapshot_v1"
  static let redactedKey = "agentrail_widget_redacted_v1"
  static let filterKey = "agentrail_widget_filter_v1"
  static let keychainService = "dev.agentrail.factory.widget"
  static let keychainAccount = "widget-token"
  static let widgetKind = "FactoryPulseWidget"
  static let maxSnapshotBytes = 32_768

  struct Failure: Error, CustomStringConvertible {
    let description: String
  }

  private struct Credential: Encodable {
    let token: String
    let serverOrigin: String
    let workspaceId: String
  }

  static func writeSnapshot(json: String, appGroup: String) throws {
    let data = Data(json.utf8)
    guard data.count <= maxSnapshotBytes,
      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      object["v"] as? Int == 1
    else {
      throw Failure(description: "The widget snapshot is not a version 1 snapshot within 32 KB.")
    }
    let defaults = try sharedDefaults(appGroup)
    // The extension redacts what it fetches itself unless this says the user opted in.
    defaults.set(object["privacyRedacted"] as? Bool ?? true, forKey: redactedKey)
    defaults.set(json, forKey: snapshotKey)
  }

  /// Removes the snapshot, the widget's settings and the widget token.
  static func clear(appGroup: String) throws {
    // Token first: the extension drops a fetch whose credential is gone.
    let status = SecItemDelete(tokenQuery(accessGroup: appGroup) as CFDictionary)
    let defaults = try sharedDefaults(appGroup)
    for key in [snapshotKey, redactedKey, filterKey] {
      defaults.removeObject(forKey: key)
    }
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw Failure(description: "Couldn't delete the widget token (\(status)).")
    }
  }

  /// The token lives only in the Keychain, never in UserDefaults.
  static func saveToken(
    token: String, serverOrigin: String, workspaceId: String, accessGroup: String
  ) throws {
    guard !token.isEmpty, !workspaceId.isEmpty, URL(string: serverOrigin)?.scheme == "https" else {
      throw Failure(description: "The widget credential is incomplete or not HTTPS.")
    }
    let data = try JSONEncoder().encode(
      Credential(token: token, serverOrigin: serverOrigin, workspaceId: workspaceId))
    let query = tokenQuery(accessGroup: accessGroup)
    SecItemDelete(query as CFDictionary)
    var item = query
    item[kSecValueData as String] = data
    // Readable while the phone is locked, so the widget can refresh.
    item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(item as CFDictionary, nil)
    guard status == errSecSuccess else {
      throw Failure(description: "Couldn't save the widget token (\(status)).")
    }
  }

  private static func tokenQuery(accessGroup: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: keychainAccount,
      kSecAttrAccessGroup as String: accessGroup,
    ]
  }

  private static func sharedDefaults(_ appGroup: String) throws -> UserDefaults {
    guard appGroup.hasPrefix("group."), let defaults = UserDefaults(suiteName: appGroup) else {
      throw Failure(description: "The App Group is not available.")
    }
    return defaults
  }
}
