/**
 * A device disconnected.
 * @see {@linkcode Bluetooth.addDisconnectListener}
 */
export interface DisconnectEvent {
  deviceId: string
  /**
   * Why, with a `[code]` in front, when the link dropped. Left out when the
   * app disconnected it.
   */
  error?: string
}
