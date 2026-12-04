/** Returned by the `add…Listener` and scan methods of {@linkcode Bluetooth}: owns one listener. */
export interface ListenerSubscription {
  /** Removes the listener. The scan or notification stops once it was the last one. */
  remove: () => void
}
