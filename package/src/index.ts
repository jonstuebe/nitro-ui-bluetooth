// Bluetooth Low Energy (central role) for NitroUI: CoreBluetooth on iOS,
// BluetoothLeScanner and BluetoothGatt on Android. The API follows
// react-native-ble-plx, trimmed to a core, with Expo-style names: one-shot
// calls return Promises, and listeners return a function that removes them.
// Devices are addressed by the id a scan reports. Values cross as bytes
// (`Uint8Array`); `toHex`, `toUtf8`, `fromBase64` and friends convert them.
import { Bluetooth as NativeBluetooth } from './Bluetooth.nitro'
import type { AdapterState } from './types/AdapterState'
import type { CharacteristicProperties } from './types/CharacteristicProperties'
import type { ConnectedDevice } from './types/ConnectedDevice'
import type { GattCharacteristic } from './types/GattCharacteristic'
import type { GattService } from './types/GattService'
import type { NativePermissionResponse } from './types/NativePermissionResponse'

export type { AdapterState, CharacteristicProperties, ConnectedDevice, GattCharacteristic, GattService }

// Types

/** Removes a listener or stops a scan. Calling it again does nothing. */
export type Unsubscribe = () => void

/** Where a permission stands, as Expo's `PermissionStatus`. */
export type PermissionStatus = 'granted' | 'denied' | 'undetermined'

/** The Bluetooth permission, shaped like Expo's `PermissionResponse`. */
export interface PermissionResponse {
  status: PermissionStatus
  /** `status === 'granted'`. */
  granted: boolean
  /** False once the system won't show the prompt again: send the person to Settings. */
  canAskAgain: boolean
  /** Bluetooth permissions don't expire. */
  expires: 'never'
}

/** A device a scan heard advertising. */
export interface ScannedDevice {
  /** The peripheral's UUID on iOS (stable for this app only), its MAC address on Android. */
  id: string
  /** The advertised local name, or the name the system has cached. */
  name?: string
  /** Signal strength in dBm. */
  rssi: number
  /** Advertised service UUIDs, as full lowercase 128-bit UUIDs. */
  serviceUUIDs: string[]
  /** Manufacturer data: the 16-bit company ID (little-endian), then the payload. */
  manufacturerData?: Uint8Array
  /** Whether the advertisement accepts connections, when the platform says. */
  isConnectable?: boolean
}

/** A device disconnected. */
export interface DisconnectEvent {
  deviceId: string
  /** Why, when the link dropped. Left out when the app disconnected it. */
  error?: BluetoothError
}

/** Where a characteristic lives. UUIDs may be short (`"2a19"`, `"0x2A19"`) or full. */
export interface CharacteristicAddress {
  deviceId: string
  serviceUUID: string
  characteristicUUID: string
}

export interface ConnectOptions {
  /** Fail with `timeout` after this many milliseconds: 10 000 by default. */
  timeoutMs?: number
}

export interface WriteOptions extends CharacteristicAddress {
  value: Uint8Array
  /**
   * Wait for the device to acknowledge it (true, the default), or only until
   * it's queued to send. Without a response, a value longer than the MTU
   * less 3 is cut short or dropped by the device.
   */
  withResponse?: boolean
}

export interface ScanOptions {
  /** Only devices advertising one of these services (short or full UUIDs). All devices by default. */
  serviceUUIDs?: readonly string[]
  /** Report a device each time it advertises (to follow its RSSI), not only the first time. False by default. */
  allowDuplicates?: boolean
  onDevice: (device: ScannedDevice) => void
  /**
   * Called once when the scan can't start or stops: not permitted
   * (`unauthorized`), off (`powered-off`), no Bluetooth (`unsupported`), or
   * Android refusing it (`operation-failed` with its scan error code). The
   * scan has then ended.
   */
  onError?: (error: BluetoothError) => void
}

export interface NotificationOptions extends CharacteristicAddress {
  onValue: (value: Uint8Array) => void
  /**
   * Called once when notifications can't be turned on (not connected,
   * services not discovered, the characteristic doesn't notify) or end
   * (`disconnected`, or `characteristic-not-found` when the device changes its
   * services). The listener has then ended.
   */
  onError?: (error: BluetoothError) => void
}

// Errors

/**
 * What went wrong:
 *
 * - `unauthorized`: the app may not use Bluetooth. Request the permission, or send the person to Settings.
 * - `powered-off`: Bluetooth is off (or resetting).
 * - `unsupported`: no Bluetooth Low Energy here (the iOS simulator, or a device without it).
 * - `device-not-found`: the id isn't a device the system knows. Scan for it first.
 * - `connection-failed`: connecting failed. `status` is Android's GATT status (133 is its catch-all).
 * - `disconnected`: the device isn't connected, or disconnected during the operation.
 * - `timeout`: no answer in time, connecting or in a GATT operation (10 s).
 * - `characteristic-not-found`: the service or characteristic isn't on the device, or services haven't been discovered.
 * - `operation-failed`: anything else, with the platform's status when it gave one: an ATT error
 *   (5 insufficient authentication, 15 insufficient encryption…), a `CBError` code on iOS, a GATT
 *   or scan error code on Android. Also bad arguments, such as a UUID that isn't one.
 */
export type BluetoothErrorCode =
  | 'unauthorized'
  | 'powered-off'
  | 'unsupported'
  | 'device-not-found'
  | 'connection-failed'
  | 'disconnected'
  | 'timeout'
  | 'characteristic-not-found'
  | 'operation-failed'

const errorCodes: ReadonlySet<string> = new Set<BluetoothErrorCode>([
  'unauthorized',
  'powered-off',
  'unsupported',
  'device-not-found',
  'connection-failed',
  'disconnected',
  'timeout',
  'characteristic-not-found',
  'operation-failed',
])

/** Every failure from this package. Switch on `code`. */
export class BluetoothError extends Error {
  override readonly name = 'BluetoothError'
  readonly code: BluetoothErrorCode
  /** The platform's status code, when it gave one. */
  readonly status?: number

  constructor(code: BluetoothErrorCode, message: string, status?: number) {
    super(message)
    this.code = code
    if (status !== undefined) this.status = status
  }
}

/** Whether `error` is a {@link BluetoothError}, optionally with one `code`. */
export const isBluetoothError = (error: unknown, code?: BluetoothErrorCode): error is BluetoothError =>
  error instanceof BluetoothError && (code === undefined || error.code === code)

/**
 * The native module starts each failure with `[code]` or `[code:status]`.
 * Nitro puts the method in front of it on iOS, and the exception's class
 * name and stack trace around it on Android, so look for it in the first line.
 */
const fromNative = (error: unknown): BluetoothError => {
  if (error instanceof BluetoothError) return error
  const firstLine = (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? ''
  const match = /\[([a-z-]+)(?::(-?\d+))?\]\s*(.*)$/.exec(firstLine)
  const message = match?.[3] ?? firstLine
  const status = match?.[2] === undefined ? undefined : Number(match[2])
  const code =
    match?.[1] !== undefined && errorCodes.has(match[1]) ? (match[1] as BluetoothErrorCode) : 'operation-failed'
  return new BluetoothError(code, message, status)
}

// UUIDs

const baseSuffix = '-0000-1000-8000-00805f9b34fb'

/**
 * The full lowercase 128-bit form of a UUID: Bluetooth SIG short forms such
 * as `"180F"`, `"0x2a19"` or `"0000180f"` expand onto the Bluetooth base
 * UUID. Anything else is lowercased as is; the native module rejects what
 * isn't a UUID with `operation-failed`.
 */
export const fullUUID = (uuid: string): string => {
  const value = uuid.trim().toLowerCase().replace(/^0x/, '')
  if (/^[0-9a-f]{4}$/.test(value)) return `0000${value}${baseSuffix}`
  if (/^[0-9a-f]{8}$/.test(value)) return `${value}${baseSuffix}`
  return value
}

/** The short form of a Bluetooth SIG UUID (`"2a19"`), or the full UUID for any other. */
export const shortUUID = (uuid: string): string => {
  const full = fullUUID(uuid)
  return full.startsWith('0000') && full.endsWith(baseSuffix) ? full.slice(4, 8) : full
}

/** A few standard services and characteristics, as short UUIDs. */
export const StandardUUID = {
  GenericAccessService: '1800',
  DeviceNameCharacteristic: '2a00',
  BatteryService: '180f',
  BatteryLevelCharacteristic: '2a19',
  DeviceInformationService: '180a',
  ManufacturerNameCharacteristic: '2a29',
  ModelNumberCharacteristic: '2a24',
  HeartRateService: '180d',
  HeartRateMeasurementCharacteristic: '2a37',
} as const

// Bytes

/** `"0aff"` style lowercase hex, two digits per byte, with an optional separator. */
export const toHex = (bytes: Uint8Array, separator = ''): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(separator)

/** Bytes from hex, ignoring spaces, colons, dashes and a `0x` prefix. Throws on an odd count or a non-hex digit. */
export const fromHex = (hex: string): Uint8Array => {
  const digits = hex.replace(/^0x/i, '').replace(/[\s:-]/g, '')
  if (digits.length % 2 !== 0 || /[^0-9a-f]/i.test(digits)) throw new TypeError(`"${hex}" isn't hex.`)
  const bytes = new Uint8Array(digits.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(digits.slice(i * 2, i * 2 + 2), 16)
  return bytes
}

const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

// Written out: the JavaScript runtime may have no btoa/atob or TextEncoder.
/** Standard base64 with padding, as react-native-ble-plx passes values. */
export const toBase64 = (bytes: Uint8Array): string => {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    out += base64Alphabet[a >> 2]! + base64Alphabet[((a & 3) << 4) | ((b ?? 0) >> 4)]!
    out += b === undefined ? '=' : base64Alphabet[((b & 15) << 2) | ((c ?? 0) >> 6)]!
    out += c === undefined ? '=' : base64Alphabet[c & 63]!
  }
  return out
}

/** Bytes from standard or URL-safe base64, padded or not. Throws on other characters. */
export const fromBase64 = (base64: string): Uint8Array => {
  const clean = base64.replace(/\s/g, '').replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/')
  const out: number[] = []
  let buffer = 0
  let bits = 0
  for (const char of clean) {
    const value = base64Alphabet.indexOf(char)
    if (value < 0) throw new TypeError(`"${base64}" isn't base64.`)
    buffer = ((buffer << 6) | value) & 0xffffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((buffer >> bits) & 0xff)
    }
  }
  return Uint8Array.from(out)
}

/** UTF-8 bytes from a string. */
export const fromUtf8 = (text: string): Uint8Array => {
  const out: number[] = []
  for (const char of text) {
    const code = char.codePointAt(0)!
    if (code < 0x80) out.push(code)
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63))
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
  }
  return Uint8Array.from(out)
}

/** A string from UTF-8 bytes; malformed sequences become U+FFFD. Trailing NULs, common in device names, are dropped. */
export const toUtf8 = (bytes: Uint8Array): string => {
  let out = ''
  for (let i = 0; i < bytes.length; ) {
    const a = bytes[i]!
    const need = a < 0x80 ? 0 : a >> 5 === 6 ? 1 : a >> 4 === 14 ? 2 : a >> 3 === 30 ? 3 : -1
    const tail = bytes.subarray(i + 1, i + 1 + Math.max(need, 0))
    if (need < 0 || tail.length < need || tail.some((byte) => byte >> 6 !== 2)) {
      out += '�'
      i += 1
      continue
    }
    let code = need === 0 ? a : a & (0x3f >> need)
    for (const byte of tail) code = (code << 6) | (byte & 63)
    out += String.fromCodePoint(code)
    i += need + 1
  }
  return out.replace(/\0+$/, '')
}

/** A copy of a native buffer, so the bytes stay valid after the callback. */
const toBytes = (buffer: ArrayBuffer): Uint8Array => new Uint8Array(buffer.slice(0))

/** A fresh ArrayBuffer holding exactly a view's bytes. */
const toBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

// Native

let native: NativeBluetooth | undefined
const getNative = (): NativeBluetooth => (native ??= new NativeBluetooth())

const call = async <A>(run: (bluetooth: NativeBluetooth) => Promise<A>): Promise<A> => {
  try {
    return await run(getNative())
  } catch (error) {
    throw fromNative(error)
  }
}

const toPermissionResponse = ({ canAskAgain, status }: NativePermissionResponse): PermissionResponse => {
  const granted = status === 'granted' || status === 'limited'
  return {
    status: granted ? 'granted' : status === 'denied' ? 'denied' : 'undetermined',
    granted,
    canAskAgain,
    expires: 'never',
  }
}

/**
 * Starts a native listener and returns an idempotent remover. A synchronous
 * failure reaches `onError` on the next tick, so callers see one shape.
 */
const listen = (
  add: (bluetooth: NativeBluetooth) => { remove: () => void },
  onError: ((error: BluetoothError) => void) | undefined
): Unsubscribe => {
  let subscription: { remove: () => void } | undefined
  try {
    subscription = add(getNative())
  } catch (error) {
    const failure = fromNative(error)
    void Promise.resolve().then(() => onError?.(failure))
  }
  return () => {
    const current = subscription
    subscription = undefined
    current?.remove()
  }
}

// Adapter and permission

/** The adapter's state. Never prompts: on iOS it's `unknown` until the permission's been asked for. */
export const getStateAsync = (): Promise<AdapterState> => call((b) => b.getState())

/**
 * Calls `listener` with the adapter's state now and each time it changes,
 * such as when the person turns Bluetooth off or answers the permission
 * prompt. Repeats of the same state are skipped.
 */
export const addStateListener = (listener: (state: AdapterState) => void): Unsubscribe => {
  let last: AdapterState | undefined
  return listen(
    (b) =>
      b.addStateListener((state) => {
        if (state === last) return
        last = state
        listener(state)
      }),
    undefined
  )
}

/** The Bluetooth permission, without prompting. */
export const getPermissionsAsync = (): Promise<PermissionResponse> =>
  call((b) => b.getPermission()).then(toPermissionResponse)

/**
 * Asks for Bluetooth. iOS shows its prompt once, when the app first makes a
 * central manager; Android 12+ asks for "Nearby devices" (scan and
 * connect), and older Android for location, which scanning needs there.
 */
export const requestPermissionsAsync = (): Promise<PermissionResponse> =>
  call((b) => b.requestPermission()).then(toPermissionResponse)

// Scanning

/**
 * Scans until the returned function is called. On iOS the first scan shows
 * the permission prompt if it hasn't been answered. Android ignores an app
 * that starts more than five scans in 30 seconds, so don't toggle it in a loop.
 *
 * ```ts
 * const stop = startScan({
 *   serviceUUIDs: [StandardUUID.HeartRateService],
 *   onDevice: (device) => console.log(device.name, device.rssi),
 *   onError: (error) => console.warn(error.code, error.message),
 * })
 * ```
 */
export const startScan = ({ allowDuplicates = false, onDevice, onError, serviceUUIDs = [] }: ScanOptions): Unsubscribe => {
  const services = serviceUUIDs.map(fullUUID)
  return listen(
    (b) =>
      b.startScan(
        services,
        allowDuplicates,
        ({ manufacturerData, ...device }) =>
          onDevice(manufacturerData === undefined ? device : { ...device, manufacturerData: toBytes(manufacturerData) }),
        (message) => onError?.(fromNative(message))
      ),
    onError
  )
}

// Connections

/** Connects to a device a scan found. Resolves at once when it's already connected. */
export const connectAsync = (deviceId: string, { timeoutMs = 10_000 }: ConnectOptions = {}): Promise<ConnectedDevice> =>
  call((b) => b.connect(deviceId, timeoutMs))

/** Disconnects, and resolves once the link is down. Resolves at once when it wasn't connected. */
export const disconnectAsync = (deviceId: string): Promise<void> => call((b) => b.disconnect(deviceId))

/** Whether the app has the device connected. */
export const isConnectedAsync = (deviceId: string): Promise<boolean> => call((b) => b.isConnected(deviceId))

/** Each time a device the app connected disconnects, whether the app asked or the link dropped. */
export const addDisconnectListener = (listener: (event: DisconnectEvent) => void): Unsubscribe =>
  listen(
    (b) =>
      b.addDisconnectListener(({ deviceId, error }) =>
        listener(error === undefined ? { deviceId } : { deviceId, error: fromNative(error) })
      ),
    undefined
  )

/** Every service and its characteristics. Reads, writes and notifications need this first. */
export const discoverServicesAsync = (deviceId: string): Promise<GattService[]> =>
  call((b) => b.discoverServices(deviceId))

// Characteristics

/** Reads a characteristic's value. */
export const readAsync = ({ characteristicUUID, deviceId, serviceUUID }: CharacteristicAddress): Promise<Uint8Array> =>
  call((b) => b.read(deviceId, fullUUID(serviceUUID), fullUUID(characteristicUUID))).then(toBytes)

/** Writes a characteristic. */
export const writeAsync = ({
  characteristicUUID,
  deviceId,
  serviceUUID,
  value,
  withResponse = true,
}: WriteOptions): Promise<void> =>
  call((b) => b.write(deviceId, fullUUID(serviceUUID), fullUUID(characteristicUUID), toBuffer(value), withResponse))

/**
 * A characteristic's notifications (or indications, when that's all it
 * offers) until the returned function is called. Turned on with the first
 * listener for the characteristic and off with the last. Connect and
 * discover services first.
 */
export const addNotificationListener = ({
  characteristicUUID,
  deviceId,
  onError,
  onValue,
  serviceUUID,
}: NotificationOptions): Unsubscribe =>
  listen(
    (b) =>
      b.addNotificationListener(
        deviceId,
        fullUUID(serviceUUID),
        fullUUID(characteristicUUID),
        (buffer) => onValue(toBytes(buffer)),
        (message) => onError?.(fromNative(message))
      ),
    onError
  )

// Link

/**
 * Asks for a larger MTU (23 to 517) and resolves with the one in effect.
 * iOS negotiates it by itself when connecting, so there it only reports it.
 */
export const requestMtuAsync = (deviceId: string, mtu: number): Promise<number> =>
  call((b) => b.requestMtu(deviceId, mtu))

/** The connected device's signal strength in dBm. */
export const readRssiAsync = (deviceId: string): Promise<number> => call((b) => b.readRssi(deviceId))
