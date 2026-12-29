internal import Foundation
internal import NitroModules

/// Reads the build settings that `ios/ReactNitro/Info.plist` copies into the signed app, so the
/// token never enters the JavaScript bundle.
final class HybridT3PushConfig: HybridT3PushConfigSpec {
  func url() throws -> String { Self.value("T3PushURL") }

  func token() throws -> String { Self.value("T3PushToken") }

  private static func value(_ key: String) -> String {
    Bundle.main.object(forInfoDictionaryKey: key) as? String ?? ""
  }
}
