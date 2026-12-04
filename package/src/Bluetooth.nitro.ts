import { Android, iOS, type HybridObject } from 'nitro-core'
import type { AdapterState } from './types/AdapterState'
import type { ConnectedDevice } from './types/ConnectedDevice'
import type { DisconnectEvent } from './types/DisconnectEvent'
import type { GattService } from './types/GattService'
import type { ListenerSubscription } from './types/ListenerSubscription'
import type { NativePermissionResponse } from './types/NativePermissionResponse'
import type { ScannedDevice } from './types/ScannedDevice'

export * from '#nitro/Bluetooth'

/**
 * Bluetooth Low Energy in the central role: CoreBluetooth on iOS,
 * `BluetoothLeScanner` and `BluetoothGatt` on Android. nitro-ui 0.3.0 has no
 * Bluetooth API and Expo has no package for it; the API follows
 * react-native-ble-plx. Devices are addressed by the `id` a scan reports.
 *
 * UUIDs go in and come out as full lowercase 128-bit strings. Failures start
 * with a code in brackets, which JavaScript turns into a typed error:
 * `[unauthorized]`, `[powered-off]`, `[unsupported]`, `[device-not-found]`,
 * `[connection-failed]`, `[disconnected]`, `[timeout]`,
 * `[characteristic-not-found]`, `[operation-failed]` or
 * `[operation-failed:<status>]` with the platform's status code.
 */
@iOS({ language: 'swift', implementation: { className: 'HybridBluetooth' } })
@Android({ language: 'kotlin', implementation: { className: 'HybridBluetooth' } })
export declare class Bluetooth extends HybridObject {
  public constructor()

  /**
   * The adapter's state. On iOS it's `unknown` until the permission has been
   * asked for, so reading it never shows the prompt.
   */
  getState(): Promise<AdapterState>
  /** Calls `onState` with the state now, then each time it changes. */
  addStateListener(onState: (state: AdapterState) => void): ListenerSubscription

  /** The Bluetooth permission, without prompting. */
  getPermission(): Promise<NativePermissionResponse>
  /**
   * Shows the system prompt when it can. iOS: `CBManager.authorization`,
   * prompted by the first central manager. Android 12+: `BLUETOOTH_SCAN` and
   * `BLUETOOTH_CONNECT`; before that, fine location, which scanning needs.
   */
  requestPermission(): Promise<NativePermissionResponse>

  /**
   * Scans for advertising devices until the subscription is removed. With
   * service UUIDs, only devices advertising one of them are reported.
   * Failures, at the start or later (Bluetooth turned off), arrive on
   * `onError` and end the scan.
   */
  startScan(
    serviceUUIDs: string[],
    allowDuplicates: boolean,
    onDevice: (device: ScannedDevice) => void,
    onError: (message: string) => void
  ): ListenerSubscription

  /** Connects, failing with `[timeout]` after `timeoutMs`. Resolves at once when already connected. */
  connect(deviceId: string, timeoutMs: number): Promise<ConnectedDevice>
  /** Disconnects, and resolves once the link is down. Resolves at once when not connected. */
  disconnect(deviceId: string): Promise<void>
  /** Whether the app has the device connected. */
  isConnected(deviceId: string): Promise<boolean>
  /** Finds every service and its characteristics. Reads and writes need this first. */
  discoverServices(deviceId: string): Promise<GattService[]>

  /** Reads a characteristic's value. */
  read(deviceId: string, serviceUUID: string, characteristicUUID: string): Promise<ArrayBuffer>
  /**
   * Writes a characteristic. With a response, resolves once the device
   * acknowledges it; without, once it's queued to send.
   */
  write(
    deviceId: string,
    serviceUUID: string,
    characteristicUUID: string,
    value: ArrayBuffer,
    withResponse: boolean
  ): Promise<void>
  /**
   * Turns on notifications (or indications, when that's all the
   * characteristic offers) and calls `onValue` with each value. Failures
   * turning them on, or the device disconnecting, arrive on `onError` and end
   * the listener.
   */
  addNotificationListener(
    deviceId: string,
    serviceUUID: string,
    characteristicUUID: string,
    onValue: (value: ArrayBuffer) => void,
    onError: (message: string) => void
  ): ListenerSubscription

  /**
   * Asks for a larger ATT MTU and resolves with the one in effect. iOS
   * negotiates it by itself, so there this only reports it.
   */
  requestMtu(deviceId: string, mtu: number): Promise<number>
  /** The connected device's signal strength in dBm. */
  readRssi(deviceId: string): Promise<number>

  /** Calls `onDisconnect` each time a device the app connected disconnects. */
  addDisconnectListener(onDisconnect: (event: DisconnectEvent) => void): ListenerSubscription
}
