internal import CoreBluetooth

extension CBService {
  func toGattService() -> GattService {
    GattService(
      uuid: uuid.fullString,
      isPrimary: isPrimary,
      characteristics: (characteristics ?? []).map { $0.toGattCharacteristic() }
    )
  }
}
