internal import CoreBluetooth
internal import Foundation

/// One `startScan`. Scans share the central's single scan, so each keeps its
/// own filter and, without duplicates, the devices it has already reported.
final class ScanListener {
  let services: Set<String>
  let onDevice: (ScannedDevice) -> Void
  let onError: (String) -> Void
  private var seen: Set<String>?
  /// False until Bluetooth is ready and the scan has started.
  var isActive = false

  init(services: [CBUUID], allowDuplicates: Bool, onDevice: @escaping (ScannedDevice) -> Void, onError: @escaping (String) -> Void) {
    self.services = Set(services.map(\.fullString))
    seen = allowDuplicates ? nil : []
    self.onDevice = onDevice
    self.onError = onError
  }

  var allowsDuplicates: Bool { seen == nil }

  /// Reports a device when it matches the filter and, without duplicates, is new.
  func offer(_ device: ScannedDevice) {
    guard isActive else { return }
    if !services.isEmpty, services.isDisjoint(with: device.serviceUUIDs) { return }
    if seen != nil {
      guard seen?.insert(device.id).inserted == true else { return }
    }
    onDevice(device)
  }
}
