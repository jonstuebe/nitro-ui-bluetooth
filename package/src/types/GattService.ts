import type { GattCharacteristic } from './GattCharacteristic'

/**
 * A GATT service and its characteristics, as {@linkcode Bluetooth.discoverServices} finds them.
 */
export interface GattService {
  /** A full lowercase 128-bit UUID. */
  uuid: string
  isPrimary: boolean
  characteristics: GattCharacteristic[]
}
