/**
 * The Bluetooth adapter's state, as CoreBluetooth's `CBManagerState`.
 *
 * - `unknown`: not known yet. On iOS, also before the permission has been
 *   asked for, since reading the state is what shows the prompt.
 * - `unsupported`: no Bluetooth Low Energy (the iOS simulator).
 * - `unauthorized`: the app may not use Bluetooth (iOS only; Android reports
 *   the permission through {@linkcode Bluetooth.getPermission}).
 * - `poweredOff`, `poweredOn`: the radio is off or on.
 * - `resetting`: turning on or off.
 * @see {@linkcode Bluetooth.getState}
 */
export type AdapterState = 'unknown' | 'unsupported' | 'unauthorized' | 'poweredOff' | 'poweredOn' | 'resetting'
