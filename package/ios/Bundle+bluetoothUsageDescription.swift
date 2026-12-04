internal import Foundation

extension Bundle {
  /// iOS kills an app that touches CoreBluetooth without this string, so check it first.
  var hasBluetoothUsageDescription: Bool {
    object(forInfoDictionaryKey: "NSBluetoothAlwaysUsageDescription") != nil
  }
}
