# nitro-ui-bluetooth

Bluetooth Low Energy for [NitroUI](https://github.com/margelo/nitro-ui) apps on iOS and Android: scan, connect, read, write and notifications.

It works in the central role (the app talks to peripherals such as heart-rate straps, sensors and watches): CoreBluetooth on iOS, `BluetoothLeScanner` and `BluetoothGatt` on Android. The API follows [react-native-ble-plx](https://github.com/dotintent/react-native-ble-plx), trimmed to a core, with Expo-style names.

## Platforms

| Platform | Minimum | Notes |
|---|---|---|
| iOS | 16 | The iOS simulator has no Bluetooth: the state reads `unsupported`. Use a real device. |
| Android | API 26 (8.0) | Android 12+ (API 31) uses the "Nearby devices" permissions; older versions need location to scan. |

Needs NitroUI 0.3 (`nitro-ui-renderer` ≥ 0.3.0) and `nitro-core` 1.x.

## Install

```sh
bun add nitro-ui-bluetooth
bun run nitro-ui prepare
```

or

```sh
npm install nitro-ui-bluetooth
npx nitro-ui prepare
```

Then add the native setup below and rebuild the native app.

## Native setup

### iOS: `ios/<App>/Info.plist`

iOS terminates an app that touches CoreBluetooth without a usage description. Without it, every call fails with `unauthorized` instead of crashing.

```xml
<key>NSBluetoothAlwaysUsageDescription</key>
<string>This app connects to nearby Bluetooth devices.</string>
```

No entitlement is needed. Background modes (`bluetooth-central`) aren't supported yet.

### Android: `android/app/src/main/AndroidManifest.xml`

Inside `<manifest>`:

```xml
<!-- Android 12+: "Nearby devices". neverForLocation means scan results aren't used to find the user. -->
<uses-permission android:name="android.permission.BLUETOOTH_SCAN" android:usesPermissionFlags="neverForLocation" />
<uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
<!-- Android 11 and older: granted at install, and scanning needs fine location. -->
<uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />
<uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />
<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" android:maxSdkVersion="30" />
<!-- Lets the app install on devices without BLE; calls then fail with `unsupported`. -->
<uses-feature android:name="android.hardware.bluetooth_le" android:required="false" />
```

Drop `android:maxSdkVersion="30"` from `ACCESS_FINE_LOCATION` if your app uses location for other reasons. If a permission isn't declared, `requestPermissionsAsync` rejects with `unauthorized` and names it, because Android would deny it without showing anything.

No Gradle changes, app or scene delegate code, or activity initializer are needed. The package adds `androidx.core` to the Android build itself.

## Usage

```ts
import {
  addNotificationListener,
  connectAsync,
  discoverServicesAsync,
  isBluetoothError,
  readAsync,
  requestPermissionsAsync,
  StandardUUID,
  startScan,
} from 'nitro-ui-bluetooth'

const { granted } = await requestPermissionsAsync()
if (!granted) throw new Error('Bluetooth permission denied')

// Scan for heart-rate monitors, and stop at the first one.
const device = await new Promise<string>((resolve, reject) => {
  const stop = startScan({
    serviceUUIDs: [StandardUUID.HeartRateService],
    onDevice: (found) => {
      stop()
      resolve(found.id)
    },
    onError: reject,
  })
})

try {
  const connected = await connectAsync(device, { timeoutMs: 10_000 })
  await discoverServicesAsync(connected.id)

  const battery = await readAsync({
    deviceId: connected.id,
    serviceUUID: StandardUUID.BatteryService,
    characteristicUUID: StandardUUID.BatteryLevelCharacteristic,
  })
  console.log(`Battery: ${battery[0]}%`)

  const remove = addNotificationListener({
    deviceId: connected.id,
    serviceUUID: StandardUUID.HeartRateService,
    characteristicUUID: StandardUUID.HeartRateMeasurementCharacteristic,
    onValue: (value) => console.log('Heart rate', value[1]),
    onError: (error) => console.warn(error.code, error.message),
  })
  // later: remove()
} catch (error) {
  if (isBluetoothError(error, 'timeout')) console.warn('The device did not answer.')
  else throw error
}
```

In React, start listeners and scans in an effect and return the remover:

```tsx
useEffect(() => addStateListener(setAdapterState), [])
```

## API

Devices are addressed by the `id` a scan reports. UUIDs may be passed short (`"180f"`, `"0x2A19"`) or full; they come back as full lowercase 128-bit strings. Values are `Uint8Array`s.

### Adapter and permission

| Function | Returns | |
|---|---|---|
| `getStateAsync()` | `Promise<AdapterState>` | The adapter's state. Never prompts: on iOS it's `unknown` until the permission has been asked for. |
| `addStateListener(listener)` | `Unsubscribe` | Calls `listener` with the state now and each time it changes. |
| `getPermissionsAsync()` | `Promise<PermissionResponse>` | The Bluetooth permission, without prompting. |
| `requestPermissionsAsync()` | `Promise<PermissionResponse>` | Shows the system prompt when it can. iOS: the Bluetooth prompt (once). Android 12+: "Nearby devices" (`BLUETOOTH_SCAN` and `BLUETOOTH_CONNECT`). Android 11 and older: fine location. |

`AdapterState` is `'unknown' | 'unsupported' | 'unauthorized' | 'poweredOff' | 'poweredOn' | 'resetting'`. `unauthorized` is iOS only; Android reports the permission through `getPermissionsAsync`.

`PermissionResponse` is `{ status: 'granted' | 'denied' | 'undetermined', granted: boolean, canAskAgain: boolean, expires: 'never' }`. When `canAskAgain` is false, send the person to Settings.

### Scanning

| Function | Returns | |
|---|---|---|
| `startScan({ serviceUUIDs?, allowDuplicates?, onDevice, onError? })` | `Unsubscribe` | Scans until the returned function is called. With `serviceUUIDs`, only devices advertising one of them are reported. With `allowDuplicates`, a device is reported each time it advertises (to follow its RSSI). `onError` is called once if the scan can't start or stops (Bluetooth off, no permission), and the scan has then ended. |

`ScannedDevice` is `{ id, name?, rssi, serviceUUIDs, manufacturerData?, isConnectable? }`. `id` is the peripheral's UUID on iOS (stable for this app only) and the MAC address on Android. `manufacturerData` starts with the 16-bit company ID, little-endian.

### Connections

| Function | Returns | |
|---|---|---|
| `connectAsync(deviceId, { timeoutMs? })` | `Promise<ConnectedDevice>` | Connects, failing with `timeout` after `timeoutMs` (10 000 by default). Resolves at once when already connected. |
| `disconnectAsync(deviceId)` | `Promise<void>` | Resolves once the link is down, or at once when not connected. |
| `isConnectedAsync(deviceId)` | `Promise<boolean>` | Whether the app has the device connected. |
| `addDisconnectListener(listener)` | `Unsubscribe` | Called with `{ deviceId, error? }` each time a device the app connected disconnects. `error` is left out when the app disconnected it. |
| `discoverServicesAsync(deviceId)` | `Promise<GattService[]>` | Every service and its characteristics. Reads, writes and notifications need this first. |

`ConnectedDevice` is `{ id, name?, mtu }`. `GattService` is `{ uuid, isPrimary, characteristics: GattCharacteristic[] }`, and `GattCharacteristic` is `{ uuid, properties: { isReadable, isWritableWithResponse, isWritableWithoutResponse, isNotifiable, isIndicatable } }`.

### Characteristics

| Function | Returns | |
|---|---|---|
| `readAsync({ deviceId, serviceUUID, characteristicUUID })` | `Promise<Uint8Array>` | Reads a characteristic's value. |
| `writeAsync({ deviceId, serviceUUID, characteristicUUID, value, withResponse? })` | `Promise<void>` | Writes a characteristic. With a response (the default), resolves once the device acknowledges it; without, once it's queued to send. |
| `addNotificationListener({ deviceId, serviceUUID, characteristicUUID, onValue, onError? })` | `Unsubscribe` | Turns on notifications (or indications, when that's all the characteristic offers) and calls `onValue` with each value. Several listeners can share one characteristic; it's turned off with the last. `onError` is called once if they can't be turned on, the device disconnects, or the device changes its services (`characteristic-not-found`: discover them again), and the listener has then ended. |

### Link

| Function | Returns | |
|---|---|---|
| `requestMtuAsync(deviceId, mtu)` | `Promise<number>` | Asks for a larger ATT MTU (23 to 517) and resolves with the one in effect. |
| `readRssiAsync(deviceId)` | `Promise<number>` | The connected device's signal strength in dBm. |

### Errors

Every rejection, and every `onError`, is a `BluetoothError` with a `code` and, when the platform gave one, a numeric `status`:

| `code` | Meaning |
|---|---|
| `unauthorized` | The app may not use Bluetooth (permission denied, or the Info.plist key or manifest permission is missing). |
| `powered-off` | Bluetooth is off or resetting. |
| `unsupported` | No Bluetooth Low Energy (the iOS simulator, or a device without it). |
| `device-not-found` | The id isn't a device the system knows. Scan for it first. |
| `connection-failed` | Connecting failed. `status` is Android's GATT status (133 is its catch-all). |
| `disconnected` | The device isn't connected, or disconnected during the operation. |
| `timeout` | No answer in time: connecting, or a GATT operation (10 s). |
| `characteristic-not-found` | The service or characteristic isn't on the device, or services haven't been discovered. |
| `operation-failed` | Anything else, with the platform's status: an ATT error (5 insufficient authentication, 15 insufficient encryption…), a `CBError` code on iOS, a GATT or scan error code on Android. Also bad arguments, such as a UUID that isn't one. |

`isBluetoothError(error, code?)` narrows an unknown error.

### Helpers

| Function | |
|---|---|
| `fullUUID(uuid)` | The full lowercase 128-bit form. Bluetooth SIG short forms expand onto the base UUID. |
| `shortUUID(uuid)` | The short form of a SIG UUID (`"2a19"`), or the full UUID for any other. |
| `StandardUUID` | A few standard services and characteristics: Generic Access, Device Name, Battery, Device Information, Manufacturer Name, Model Number, Heart Rate. |
| `toHex(bytes, separator?)` / `fromHex(hex)` | Hex. |
| `toBase64(bytes)` / `fromBase64(base64)` | Standard base64, as react-native-ble-plx passes values. `fromBase64` also takes URL-safe and unpadded input. |
| `toUtf8(bytes)` / `fromUtf8(text)` | UTF-8 text. `toUtf8` drops trailing NULs, common in device names. |

### Types

`AdapterState`, `BluetoothError`, `BluetoothErrorCode`, `CharacteristicAddress`, `CharacteristicProperties`, `ConnectOptions`, `ConnectedDevice`, `DisconnectEvent`, `GattCharacteristic`, `GattService`, `NotificationOptions`, `PermissionResponse`, `PermissionStatus`, `ScanOptions`, `ScannedDevice`, `Unsubscribe`, `WriteOptions`.

## Platform differences and known limitations

- **Central role only.** The app can't advertise or act as a peripheral. No L2CAP channels, descriptors (other than the notification one it manages), bonding/pairing calls, or connection priority.
- **iOS simulator:** no Bluetooth. The state is `unsupported` and calls fail with `unsupported`.
- **iOS permission:** the prompt shows when the app first creates the central manager, which `requestPermissionsAsync`, `startScan` and `connectAsync` do. `getStateAsync` and `getPermissionsAsync` never prompt, so the state reads `unknown` until then.
- **Device ids differ:** iOS gives a per-app peripheral UUID, Android the MAC address. Don't share ids between devices or platforms.
- **MTU:** iOS negotiates the MTU itself when connecting, so `requestMtuAsync` there only reports it. That exchange can finish just after the connection, so the `mtu` `connectAsync` resolves with may read 23 on iOS; `requestMtuAsync` reports the current value. On Android it asks for the value. A write without response carries at most MTU − 3 bytes.
- **Android scan throttling:** Android ignores an app that starts more than five scans in 30 seconds. Don't toggle scanning in a loop.
- **Android "can't ask again":** Android doesn't report when a permission is permanently denied. The package infers it from the rationale flag and remembers it in SharedPreferences; clearing app data resets it.
- **Android GATT status 133** is a generic failure, common on some phones. Retry the connection.
- **One GATT operation at a time per device.** Operations queue in order; each fails with `timeout` after 10 s without an answer.
- **No background mode or state restoration** on iOS, and no foreground service on Android: scans and connections are for while the app is in use.
- **Tested on an iPhone 16 Pro** against a test peripheral: scanning, connecting, service discovery, reads, writes with and without response, notifications, MTU, RSSI, disconnects and the typed errors. Android builds but hasn't been run on a device yet. Reports are welcome.

## Expo equivalent

Expo has no Bluetooth package. The closest prior art is [react-native-ble-plx](https://github.com/dotintent/react-native-ble-plx), whose API this package follows: `startDeviceScan` → `startScan`, `connectToDevice` → `connectAsync`, `discoverAllServicesAndCharacteristicsForDevice` → `discoverServicesAsync`, `readCharacteristicForService` → `readAsync`, `writeCharacteristicWithResponseForService` / `…WithoutResponse…` → `writeAsync({ withResponse })`, `monitorCharacteristicForService` → `addNotificationListener`, `onDeviceDisconnected` → `addDisconnectListener`, `onStateChange` → `addStateListener`. Values are bytes instead of base64 strings; `toBase64` and `fromBase64` convert.

## Example

[`example/`](example) is a NitroUI app with one screen that calls every function and shows the results. See [AGENTS.md](AGENTS.md) for how to build it.

## License

MIT © 2026 Jon Stuebe
