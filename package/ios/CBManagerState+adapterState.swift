internal import CoreBluetooth

extension CBManagerState {
  var adapterState: AdapterState {
    switch self {
    case .unsupported: return .unsupported
    case .unauthorized: return .unauthorized
    case .poweredOff: return .poweredoff
    case .poweredOn: return .poweredon
    case .resetting: return .resetting
    default: return .unknown
    }
  }
}
