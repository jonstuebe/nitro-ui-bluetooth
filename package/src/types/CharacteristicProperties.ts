/**
 * What a {@linkcode GattCharacteristic} allows.
 */
export interface CharacteristicProperties {
  isReadable: boolean
  isWritableWithResponse: boolean
  isWritableWithoutResponse: boolean
  isNotifiable: boolean
  isIndicatable: boolean
}
