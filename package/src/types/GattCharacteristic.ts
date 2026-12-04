import type { CharacteristicProperties } from './CharacteristicProperties'

/**
 * One characteristic of a {@linkcode GattService}.
 */
export interface GattCharacteristic {
  /** A full lowercase 128-bit UUID. */
  uuid: string
  properties: CharacteristicProperties
}
