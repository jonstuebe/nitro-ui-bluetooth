internal import CoreBluetooth
internal import Foundation

/// One queued GATT request on a peripheral. CoreBluetooth queues requests
/// itself, but its delegate callbacks don't say which request they answer
/// (a read and a notification both arrive as `didUpdateValueFor`), so the
/// link runs one at a time and matches each callback to the current one.
final class GattOperation {
  enum Kind {
    case discover
    case read(CBCharacteristic)
    case write(CBCharacteristic, Data, CBCharacteristicWriteType)
    case setNotify(CBCharacteristic, Bool)
    case readRssi
  }

  enum Output {
    case none
    case value(Data)
    case services([GattService])
    case rssi(Double)
  }

  let kind: Kind
  let label: String
  let complete: (Result<Output, any Error>) -> Void
  var timeout: DispatchWorkItem?

  init(_ kind: Kind, label: String, complete: @escaping (Result<Output, any Error>) -> Void) {
    self.kind = kind
    self.label = label
    self.complete = complete
  }

  /// Whether a characteristic callback belongs to this operation.
  func isOn(_ characteristic: CBCharacteristic) -> Bool {
    switch kind {
    case .read(let c), .write(let c, _, _), .setNotify(let c, _): return c === characteristic
    default: return false
    }
  }
}
