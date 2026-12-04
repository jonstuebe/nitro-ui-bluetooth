internal import CoreBluetooth
internal import Foundation
internal import NitroModules

extension ScannedDevice {
  /// A discovery from `centralManager(_:didDiscover:advertisementData:rssi:)`.
  init(peripheral: CBPeripheral, advertisementData: [String: Any], rssi: NSNumber) {
    let services = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? [])
      + (advertisementData[CBAdvertisementDataOverflowServiceUUIDsKey] as? [CBUUID] ?? [])
    let manufacturer = advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data
    self.init(
      id: peripheral.identifier.uuidString.lowercased(),
      name: advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name,
      rssi: rssi.doubleValue,
      serviceUUIDs: services.map(\.fullString),
      manufacturerData: manufacturer.flatMap { try? ArrayBuffer.copy(data: $0) },
      isConnectable: (advertisementData[CBAdvertisementDataIsConnectable] as? NSNumber)?.boolValue
    )
  }
}
