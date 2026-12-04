/**
 * A device a scan heard advertising.
 * @see {@linkcode Bluetooth.startScan}
 */
export interface ScannedDevice {
  /** The peripheral's UUID on iOS (stable per app), its MAC address on Android. */
  id: string
  /** The advertised local name, or the name the system has cached. */
  name?: string
  /** Signal strength in dBm. */
  rssi: number
  /** Advertised service UUIDs, as full lowercase 128-bit UUIDs. */
  serviceUUIDs: string[]
  /** Manufacturer data, starting with the 16-bit company ID (little-endian). */
  manufacturerData?: ArrayBuffer
  /** Whether the advertisement accepts connections, when the platform says. */
  isConnectable?: boolean
}
