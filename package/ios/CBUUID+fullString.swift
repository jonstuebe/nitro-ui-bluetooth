internal import CoreBluetooth
internal import Foundation

extension CBUUID {
  private static let baseSuffix = "-0000-1000-8000-00805f9b34fb"

  /// The full lowercase 128-bit form, as Android reports UUIDs: CoreBluetooth
  /// shortens Bluetooth SIG UUIDs to 4 or 8 hex digits.
  var fullString: String {
    let short = uuidString.lowercased()
    switch short.count {
    case 4: return "0000\(short)\(Self.baseSuffix)"
    case 8: return "\(short)\(Self.baseSuffix)"
    default: return short
    }
  }

  /// Parses a full 128-bit UUID string. `CBUUID(string:)` raises an
  /// Objective-C exception on bad input, which Swift can't catch, so this
  /// validates first.
  static func parse(_ string: String) throws -> CBUUID {
    guard let uuid = UUID(uuidString: string) else {
      throw BluetoothFailure.operationFailed.error("\"\(string)\" isn't a 128-bit UUID.")
    }
    return CBUUID(nsuuid: uuid)
  }
}
