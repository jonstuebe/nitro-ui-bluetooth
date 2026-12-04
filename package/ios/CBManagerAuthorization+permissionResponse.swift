internal import CoreBluetooth

extension CBManagerAuthorization {
  /// iOS prompts once: after an answer only Settings changes it.
  var permissionResponse: NativePermissionResponse {
    switch self {
    case .allowedAlways: return NativePermissionResponse(status: .granted, canAskAgain: true)
    case .notDetermined: return NativePermissionResponse(status: .undetermined, canAskAgain: true)
    default: return NativePermissionResponse(status: .denied, canAskAgain: false)
    }
  }
}
