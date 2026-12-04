/**
 * A device {@linkcode Bluetooth.connect} connected to.
 */
export interface ConnectedDevice {
  /** The same id the scan reported. */
  id: string
  /** The device's name, when the system knows it. */
  name?: string
  /** The ATT MTU in bytes: 23 until it's negotiated. */
  mtu: number
}
