internal import CoreBluetooth

extension CBCharacteristic {
  func toGattCharacteristic() -> GattCharacteristic {
    GattCharacteristic(
      uuid: uuid.fullString,
      properties: CharacteristicProperties(
        isReadable: properties.contains(.read),
        isWritableWithResponse: properties.contains(.write),
        isWritableWithoutResponse: properties.contains(.writeWithoutResponse),
        isNotifiable: properties.contains(.notify),
        isIndicatable: properties.contains(.indicate)
      )
    )
  }
}
