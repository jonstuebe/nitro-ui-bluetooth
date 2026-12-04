import type { PermissionStatus } from './PermissionStatus'

/**
 * The Bluetooth permission's state, as {@linkcode Bluetooth.getPermission}
 * reports it. JavaScript adds `granted` to make Expo's `PermissionResponse`.
 */
export interface NativePermissionResponse {
  /** Where the permission stands. */
  status: PermissionStatus
  /** False once the system won't show the prompt again. */
  canAskAgain: boolean
}
