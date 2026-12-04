internal import CoreBluetooth
internal import Foundation
internal import NitroModules

/// The codes JavaScript turns into typed errors. A rejection's message starts
/// with one in brackets: `[timeout] No answer within 10000 ms.`
enum BluetoothFailure: String {
  case unauthorized
  case poweredOff = "powered-off"
  case unsupported
  case deviceNotFound = "device-not-found"
  case connectionFailed = "connection-failed"
  case disconnected
  case timeout
  case characteristicNotFound = "characteristic-not-found"
  case operationFailed = "operation-failed"

  func error(_ message: String) -> RuntimeError {
    RuntimeError(self.message(message))
  }

  func message(_ message: String) -> String {
    "[\(rawValue)] \(message)"
  }

  /// An error CoreBluetooth reported for a GATT operation, with its status
  /// code (an ATT error, or a `CBError` code) so JavaScript can read it.
  static func operation(_ what: String, _ error: any Error) -> RuntimeError {
    let nsError = error as NSError
    if nsError.domain == CBErrorDomain, nsError.code == CBError.Code.peripheralDisconnected.rawValue {
      return disconnected.error("The device disconnected during \(what).")
    }
    return RuntimeError("[operation-failed:\(nsError.code)] \(what) failed: \(nsError.localizedDescription)")
  }

  /// The failure an operation meets when the adapter isn't powered on.
  static func from(_ state: CBManagerState) -> RuntimeError {
    switch state {
    case .unauthorized:
      return unauthorized.error("Bluetooth access is denied. Turn it on in Settings › Privacy & Security › Bluetooth.")
    case .unsupported:
      return unsupported.error("This device has no Bluetooth Low Energy (the iOS simulator has none).")
    case .resetting:
      return poweredOff.error("Bluetooth is resetting.")
    default:
      return poweredOff.error("Bluetooth is off. Turn it on in Settings or Control Center.")
    }
  }
}
