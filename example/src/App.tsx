// One screen that calls every function in nitro-ui-bluetooth and shows what
// comes back. The iOS simulator has no Bluetooth: there it shows the state as
// `unsupported`, the permission and the failures. Scanning and connecting
// need a real device near a BLE peripheral (a heart-rate strap, earbuds, a
// watch, or nRF Connect advertising on another phone).
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  addDisconnectListener,
  addNotificationListener,
  addStateListener,
  type BluetoothError,
  connectAsync,
  disconnectAsync,
  discoverServicesAsync,
  type GattCharacteristic,
  type GattService,
  getPermissionsAsync,
  getStateAsync,
  isBluetoothError,
  isConnectedAsync,
  type PermissionResponse,
  readAsync,
  readRssiAsync,
  requestMtuAsync,
  requestPermissionsAsync,
  type ScannedDevice,
  shortUUID,
  StandardUUID,
  startScan,
  toBase64,
  toHex,
  toUtf8,
  fromUtf8,
  fromBase64,
  fromHex,
  fullUUID,
  writeAsync,
} from 'nitro-ui-bluetooth'
import { ScrollView, ScrollViewContent, TapGestureRecognizer, Text, useColorScheme, useSafeAreaInsets, View } from 'nitro-ui-renderer'

const filters = [
  { label: 'all devices', serviceUUIDs: [] as string[] },
  { label: 'Battery service (180F)', serviceUUIDs: [StandardUUID.BatteryService] },
  { label: 'Heart Rate service (180D)', serviceUUIDs: [StandardUUID.HeartRateService] },
  { label: 'NitroBLE-Test service (6E1A0001)', serviceUUIDs: ['6e1a0001-7a3b-4c1d-9e2f-000000000000'] },
]

// The test peripheral in nitro/tools/ble-peripheral.swift: 0002 reads "hello from mac", 0003 reads back what
// was last written, 0004 notifies a little-endian UInt32 counter once a second.
const testService = '6e1a0001-7a3b-4c1d-9e2f-000000000000'
const testCharacteristic = (n: number) => `6e1a000${n}-7a3b-4c1d-9e2f-000000000000`

// A Battery Level notification needs a device whose battery level notifies; most do.
const battery = { serviceUUID: StandardUUID.BatteryService, characteristicUUID: StandardUUID.BatteryLevelCharacteristic }

interface Target {
  label: string
  serviceUUID: string
  characteristicUUID: string
}

/** The first characteristic in `services` that `has`, as a read or notification target. */
const firstCharacteristic = (services: GattService[], has: (c: GattCharacteristic) => boolean): Target | undefined => {
  for (const service of services) {
    const found = service.characteristics.find(has)
    if (found) {
      const label = `${shortUUID(service.uuid)}/${shortUUID(found.uuid)}`
      return { label, serviceUUID: service.uuid, characteristicUUID: found.uuid }
    }
  }
  return undefined
}

/** Runs the byte and UUID helpers on known values; one line per check. */
const checkHelpers = (): string => {
  const checks: [string, () => boolean][] = [
    ['fullUUID("0x2A19")', () => fullUUID('0x2A19') === '00002a19-0000-1000-8000-00805f9b34fb'],
    ['fullUUID("0000180F")', () => fullUUID('0000180F') === '0000180f-0000-1000-8000-00805f9b34fb'],
    ['shortUUID(full 2a19)', () => shortUUID('00002A19-0000-1000-8000-00805F9B34FB') === '2a19'],
    [
      'shortUUID(custom) stays full',
      () => shortUUID('6E400001-B5A3-F393-E0A9-E50E24DCCA9E') === '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
    ],
    ['toHex([0,10,255], ":")', () => toHex(Uint8Array.from([0, 10, 255]), ':') === '00:0a:ff'],
    ['fromHex("0x00 0A-ff") round-trip', () => toHex(fromHex('0x00 0A-ff')) === '000aff'],
    ['fromHex("abc") throws', () => throws(() => fromHex('abc'))],
    ['fromHex("zz") throws', () => throws(() => fromHex('zz'))],
    ['toBase64("hello")', () => toBase64(fromUtf8('hello')) === 'aGVsbG8='],
    ['toBase64 1/2/3 bytes', () => ['AA==', 'AAE=', 'AAEC'].every((b, i) => toBase64(Uint8Array.from([0, 1, 2].slice(0, i + 1))) === b)],
    ['fromBase64("aGVsbG8") unpadded', () => toUtf8(fromBase64('aGVsbG8')) === 'hello'],
    ['fromBase64 URL-safe "-_8="', () => toHex(fromBase64('-_8=')) === 'fbff'],
    ['fromBase64("!!") throws', () => throws(() => fromBase64('!!'))],
    [
      'base64 round-trip 0..255',
      () => {
        const all = Uint8Array.from({ length: 256 }, (_, i) => i)
        return toHex(fromBase64(toBase64(all))) === toHex(all)
      },
    ],
    ['UTF-8 "héllo 🙂" round-trip', () => toUtf8(fromUtf8('héllo 🙂')) === 'héllo 🙂'],
    ['fromUtf8("é") is c3 a9', () => toHex(fromUtf8('é')) === 'c3a9'],
    ['toUtf8 drops trailing NULs', () => toUtf8(Uint8Array.from([0x68, 0x69, 0, 0])) === 'hi'],
    ['toUtf8 bad byte → U+FFFD', () => toUtf8(Uint8Array.from([0x61, 0xff])) === 'a\ufffd'],
  ]
  const lines = checks.map(([name, run]) => {
    let ok = false
    try {
      ok = run()
    } catch {
      ok = false
    }
    return `${ok ? 'pass' : 'FAIL'}: ${name}`
  })
  const failed = lines.filter((line) => line.startsWith('FAIL')).length
  return [`Helpers: ${checks.length - failed}/${checks.length} pass`, ...lines].join('\n')
}

const throws = (run: () => unknown) => {
  try {
    run()
    return false
  } catch {
    return true
  }
}

const describeError = (error: unknown): string =>
  isBluetoothError(error)
    ? `${error.code}${error.status === undefined ? '' : ` (status ${error.status})`}: ${error.message}`
    : String(error)

const describePermission = ({ canAskAgain, status }: PermissionResponse) =>
  `Permission: ${status}, can ask again: ${canAskAgain ? 'yes' : 'no'}`

const describeProperties = ({ properties: p }: GattCharacteristic) =>
  [
    p.isReadable && 'read',
    p.isWritableWithResponse && 'write',
    p.isWritableWithoutResponse && 'write-no-response',
    p.isNotifiable && 'notify',
    p.isIndicatable && 'indicate',
  ]
    .filter(Boolean)
    .join(',')

const describeServices = (services: GattService[]) =>
  services.length === 0
    ? 'No services.'
    : [
        `${services.length} services:`,
        ...services.map(
          (service) =>
            `${shortUUID(service.uuid)}${service.isPrimary ? '' : ' (secondary)'}: ${
              service.characteristics.map((c) => `${shortUUID(c.uuid)} [${describeProperties(c)}]`).join(', ') ||
              'no characteristics'
            }`
        ),
      ].join('\n')

/** Bytes as hex, and as text or a number when they look like one. */
const describeValue = (label: string, value: Uint8Array) => {
  const hex = value.length === 0 ? '(empty)' : toHex(value, ' ')
  if (label === 'Battery Level' && value.length === 1) return `${label}: ${value[0]}% (0x${hex})`
  const text = toUtf8(value)
  const printable = text.length > 0 && /^[\x20-\x7e -￿]*$/.test(text)
  return `${label}: ${printable ? `"${text}" ` : ''}(0x${hex}, base64 ${toBase64(value)}, ${value.length} bytes)`
}

function useColors() {
  const dark = useColorScheme() === 'dark'
  return {
    label: dark ? 'white' : 'black',
    secondary: dark ? 'rgba(235, 235, 245, 0.6)' : 'rgba(60, 60, 67, 0.6)',
    tint: dark ? '#0a84ff' : '#007aff',
    fill: 'rgba(120, 120, 128, 0.16)',
    background: dark ? 'black' : '#f2f2f7',
    card: dark ? '#1c1c1e' : 'white',
  }
}

function useTap(onPress: () => void) {
  const latest = useRef(onPress)
  latest.current = onPress
  return useMemo(() => {
    const gesture = new TapGestureRecognizer()
    gesture.onTap = () => latest.current()
    return [gesture]
  }, [])
}

function Button({ label, onPress }: { label: string; onPress: () => void }) {
  const colors = useColors()
  const tap = useTap(onPress)
  return (
    <View
      layout={{ paddingVertical: 12, paddingHorizontal: 20, alignItems: 'center' }}
      style={{ cornerRadius: 12, background: colors.fill }}
      gestureRecognizers={tap}
    >
      <Text fontSize={17} color={colors.tint}>
        {label}
      </Text>
    </View>
  )
}

function DeviceRow({ device, onPress }: { device: ScannedDevice; onPress: () => void }) {
  const colors = useColors()
  const tap = useTap(onPress)
  const services = device.serviceUUIDs.map(shortUUID).join(', ')
  const extra = [
    services !== '' && `services: ${services}`,
    device.manufacturerData && `manufacturer data: ${toHex(device.manufacturerData, ' ')}`,
    device.isConnectable !== undefined && `connectable: ${device.isConnectable ? 'yes' : 'no'}`,
  ].filter(Boolean)
  return (
    <View
      layout={{ paddingVertical: 10, paddingHorizontal: 16, gap: 2 }}
      style={{ cornerRadius: 12, background: colors.card }}
      gestureRecognizers={tap}
    >
      <Text fontSize={17} color={colors.tint}>{`${device.name ?? '(no name)'} · ${device.rssi} dBm`}</Text>
      <Text fontSize={12} color={colors.secondary}>{[device.id, ...extra].join('\n')}</Text>
    </View>
  )
}

function Section({ title }: { title: string }) {
  const colors = useColors()
  return (
    <Text fontSize={13} color={colors.secondary} layout={{ marginTop: 8 }}>
      {title}
    </Text>
  )
}

function Body({ text }: { text: string }) {
  const colors = useColors()
  if (text === '') return null
  return (
    <Text fontSize={15} color={colors.label}>
      {text}
    </Text>
  )
}

export function App() {
  const colors = useColors()
  const insets = useSafeAreaInsets()

  const [liveState, setLiveState] = useState('…')
  const [state, setState] = useState('')
  const [permission, setPermission] = useState('Checking…')
  const [isScanning, setIsScanning] = useState(false)
  const [filter, setFilter] = useState(0)
  const [allowDuplicates, setAllowDuplicates] = useState(false)
  const [lastDeviceId, setLastDeviceId] = useState<string | null>(null)
  const [scan, setScan] = useState('Off.')
  const [devices, setDevices] = useState<ScannedDevice[]>([])
  const [deviceId, setDeviceId] = useState<string | null>(null)
  const [connection, setConnection] = useState('Not connected. Scan, then tap a device.')
  const [services, setServices] = useState('')
  const [gatt, setGatt] = useState<GattService[]>([])
  const [helpers, setHelpers] = useState('')
  const [read, setRead] = useState('')
  const [notifyTarget, setNotifyTarget] = useState<Target | null>(null)
  const isNotifying = notifyTarget !== null
  const [notify, setNotify] = useState('Off.')
  const [link, setLink] = useState('')
  const [failure, setFailure] = useState('')

  // Adapter state, disconnects and the permission on open.
  useEffect(() => {
    getPermissionsAsync().then(
      (response) => setPermission(describePermission(response)),
      (error) => setPermission(describeError(error))
    )
    const removeState = addStateListener(setLiveState)
    const removeDisconnect = addDisconnectListener(({ deviceId: id, error }) => {
      setDeviceId((current) => (current === id ? null : current))
      setNotifyTarget(null)
      setLink(`Disconnect event: ${id}${error === undefined ? ' (the app asked)' : `, ${describeError(error)}`}`)
    })
    return () => {
      removeState()
      removeDisconnect()
    }
  }, [])

  // The scan runs while `isScanning`; a new filter restarts it.
  useEffect(() => {
    if (!isScanning) return
    setDevices([])
    return startScan({
      serviceUUIDs: filters[filter]!.serviceUUIDs,
      allowDuplicates,
      onDevice: (device) =>
        setDevices((previous) => {
          // Nearest first, at most 20.
          const next = [device, ...previous.filter((d) => d.id !== device.id)].sort((a, b) => b.rssi - a.rssi).slice(0, 20)
          setScan(`Scanning… ${next.length} devices.`)
          return next
        }),
      onError: (error: BluetoothError) => {
        setIsScanning(false)
        setScan(describeError(error))
      },
    })
  }, [isScanning, filter, allowDuplicates])

  // Notifications from `notifyTarget` while it's set.
  useEffect(() => {
    if (notifyTarget === null || deviceId === null) return
    let count = 0
    const { label, serviceUUID, characteristicUUID } = notifyTarget
    setNotify(`Waiting for a ${label} notification…`)
    return addNotificationListener({
      deviceId,
      serviceUUID,
      characteristicUUID,
      onValue: (value) => {
        count += 1
        setNotify(`${count} notifications. Latest ${describeValue(label, value)}`)
      },
      onError: (error) => {
        setNotifyTarget(null)
        setNotify(`${label}: ${describeError(error)}`)
      },
    })
  }, [notifyTarget, deviceId])

  const connected = (then: (id: string) => void, show: (text: string) => void) => () =>
    deviceId === null ? show('Connect to a device first.') : then(deviceId)

  const readCharacteristic = (label: string, serviceUUID: string, characteristicUUID: string) =>
    connected((id) => {
      setRead(`Reading ${label}…`)
      readAsync({ deviceId: id, serviceUUID, characteristicUUID }).then(
        (value) => setRead(describeValue(label, value)),
        (error) => setRead(describeError(error))
      )
    }, setRead)

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: colors.background }}>
      <ScrollViewContent layout={{ padding: 20, paddingTop: 20 + insets.top, paddingBottom: 20 + insets.bottom, gap: 10 }}>
        <Text fontSize={28} color={colors.label}>
          Bluetooth
        </Text>
        <Text fontSize={15} color={colors.secondary}>
          CoreBluetooth on iOS, BluetoothLeScanner and BluetoothGatt on Android. The iOS simulator has no Bluetooth: it
          shows the state, the permission and the failures. Scanning and connecting need a real device near a BLE
          peripheral.
        </Text>

        <Section title="ADAPTER STATE" />
        <Body text={`Live: ${liveState}`} />
        <Body text={state} />
        <Button
          label="Get state"
          onPress={() =>
            getStateAsync().then(
              (s) => setState(`getStateAsync: ${s}`),
              (error) => setState(describeError(error))
            )
          }
        />

        <Section title="PERMISSION" />
        <Body text={permission} />
        <Button
          label="Check permission"
          onPress={() =>
            getPermissionsAsync().then(
              (response) => setPermission(describePermission(response)),
              (error) => setPermission(describeError(error))
            )
          }
        />
        <Button
          label="Request permission"
          onPress={() =>
            requestPermissionsAsync().then(
              (response) => setPermission(`Requested. ${describePermission(response)}`),
              (error) => setPermission(describeError(error))
            )
          }
        />

        <Section title="SCAN" />
        <Body text={scan} />
        <Button
          label={`Filter: ${filters[filter]!.label} (tap to change)`}
          onPress={() => setFilter((f) => (f + 1) % filters.length)}
        />
        <Button
          label={`Allow duplicates: ${allowDuplicates ? 'on' : 'off'} (tap to change)`}
          onPress={() => setAllowDuplicates((on) => !on)}
        />
        <Button
          label={isScanning ? 'Stop scanning' : 'Start scanning'}
          onPress={() => {
            setScan(isScanning ? `Stopped. ${devices.length} devices found.` : 'Scanning…')
            setIsScanning(!isScanning)
          }}
        />
        {devices.map((device) => (
          <DeviceRow
            key={device.id}
            device={device}
            onPress={() => {
              setConnection(`Connecting to ${device.id}…`)
              setServices('')
              setGatt([])
              setRead('')
              setLink('')
              connectAsync(device.id, { timeoutMs: 10_000 }).then(
                (d) => {
                  setDeviceId(d.id)
                  setLastDeviceId(d.id)
                  setConnection(`Connected: ${d.name ?? '(no name)'} (${d.id}), MTU ${d.mtu}`)
                },
                (error) => setConnection(describeError(error))
              )
            }}
          />
        ))}

        <Section title="DEVICE" />
        <Body text={connection} />
        <Button
          label="Is connected?"
          onPress={connected(
            (id) =>
              isConnectedAsync(id).then(
                (yes) => setConnection(`isConnectedAsync(${id}): ${yes}`),
                (error) => setConnection(describeError(error))
              ),
            setConnection
          )}
        />
        <Button
          label="Discover services"
          onPress={connected((id) => {
            setServices('Discovering…')
            discoverServicesAsync(id).then(
              (found) => {
                setGatt(found)
                setServices(describeServices(found))
              },
              (error) => setServices(describeError(error))
            )
          }, setServices)}
        />
        <Body text={services} />
        <Button
          label="Read Device Name (1800/2A00)"
          onPress={readCharacteristic('Device Name', StandardUUID.GenericAccessService, StandardUUID.DeviceNameCharacteristic)}
        />
        <Button
          label="Read Battery Level (180F/2A19)"
          onPress={readCharacteristic('Battery Level', battery.serviceUUID, battery.characteristicUUID)}
        />
        <Button
          label="Read Manufacturer Name (180A/2A29)"
          onPress={readCharacteristic(
            'Manufacturer Name',
            StandardUUID.DeviceInformationService,
            StandardUUID.ManufacturerNameCharacteristic
          )}
        />
        <Button
          label="Read first readable characteristic"
          onPress={() => {
            const target = firstCharacteristic(gatt, (c) => c.properties.isReadable)
            if (target === undefined) return setRead('Discover services first (no readable characteristic found).')
            readCharacteristic(target.label, target.serviceUUID, target.characteristicUUID)()
          }}
        />
        <Button
          label={'Write "hi" to Device Name (1800/2A00)'}
          onPress={connected((id) => {
            setRead('Writing…')
            writeAsync({
              deviceId: id,
              serviceUUID: StandardUUID.GenericAccessService,
              characteristicUUID: StandardUUID.DeviceNameCharacteristic,
              value: fromUtf8('hi'),
            }).then(
              () => setRead('Wrote "hi" to Device Name.'),
              (error) => setRead(`Write: ${describeError(error)}`)
            )
          }, setRead)}
        />
        <Section title="NITROBLE-TEST PERIPHERAL" />
        <Button
          label="Test: read 0002"
          onPress={readCharacteristic('Test 0002', testService, testCharacteristic(2))}
        />
        {([true, false] as const).map((withResponse) => (
          <Button
            key={String(withResponse)}
            label={`Test: write "${withResponse ? 'with-resp' : 'no-resp'}" to 0003 ${withResponse ? 'with' : 'without'} response`}
            onPress={connected((id) => {
              const text = withResponse ? 'with-resp' : 'no-resp'
              setRead('Writing…')
              writeAsync({
                deviceId: id,
                serviceUUID: testService,
                characteristicUUID: testCharacteristic(3),
                value: fromUtf8(text),
                withResponse,
              }).then(
                () => setRead(`Wrote "${text}" to 0003 ${withResponse ? 'with' : 'without'} response.`),
                (error) => setRead(`Write: ${describeError(error)}`)
              )
            }, setRead)}
          />
        ))}
        <Button
          label="Test: read missing characteristic 0005 (fails)"
          onPress={readCharacteristic('Test 0005', testService, testCharacteristic(5))}
        />
        <Button
          label="Test: read 0003"
          onPress={readCharacteristic('Test 0003', testService, testCharacteristic(3))}
        />
        <Button
          label="Test: notify 0004 counter"
          onPress={connected(() => setNotifyTarget({ label: 'Test 0004', serviceUUID: testService, characteristicUUID: testCharacteristic(4) }), setNotify)}
        />
        <Body text={read} />
        <Body text={`Notifications: ${notify}`} />
        <Button
          label={isNotifying ? 'Stop notifications' : 'Notify Battery Level'}
          onPress={connected(() => {
            if (isNotifying) {
              setNotifyTarget(null)
              setNotify('Off.')
            } else setNotifyTarget({ label: 'Battery Level', ...battery })
          }, setNotify)}
        />
        <Button
          label="Notify first notifiable characteristic"
          onPress={connected(() => {
            const target = firstCharacteristic(gatt, (c) => c.properties.isNotifiable || c.properties.isIndicatable)
            if (target === undefined) return setNotify('Discover services first (no notifiable characteristic found).')
            setNotifyTarget(target)
          }, setNotify)}
        />
        <Button
          label="Read RSSI"
          onPress={connected(
            (id) =>
              readRssiAsync(id).then(
                (rssi) => setLink(`RSSI: ${rssi} dBm`),
                (error) => setLink(describeError(error))
              ),
            setLink
          )}
        />
        <Button
          label="Request MTU 185"
          onPress={connected(
            (id) =>
              requestMtuAsync(id, 185).then(
                (mtu) => setLink(`Asked for 185. MTU now: ${mtu}`),
                (error) => setLink(describeError(error))
              ),
            setLink
          )}
        />
        <Body text={link} />
        <Button
          label="Disconnect"
          onPress={connected((id) => {
            setConnection('Disconnecting…')
            disconnectAsync(id).then(
              () => setConnection(`Disconnected from ${id}.`),
              (error) => setConnection(describeError(error))
            )
          }, setConnection)}
        />

        <Button
          label="Is last device connected?"
          onPress={() =>
            lastDeviceId === null
              ? setConnection('No device connected yet.')
              : isConnectedAsync(lastDeviceId).then(
                  (yes) => setConnection(`isConnectedAsync(last ${lastDeviceId}): ${yes}`),
                  (error) => setConnection(describeError(error))
                )
          }
        />

        <Section title="FAILURES" />
        <Body text={failure} />
        <Button
          label={'Connect to "not-a-device" (fails)'}
          onPress={() =>
            connectAsync('not-a-device').then(
              () => setFailure('Connected to not-a-device?'),
              (error) => setFailure(`Connect: ${describeError(error)}`)
            )
          }
        />
        <Button
          label="Read without connecting (fails)"
          onPress={() =>
            readAsync({ deviceId: 'not-a-device', ...battery }).then(
              () => setFailure("Read a device that isn't connected?"),
              (error) => setFailure(`Read: ${describeError(error)}`)
            )
          }
        />
        <Button
          label="Read missing characteristic 180F/FFF1 (fails)"
          onPress={connected(
            (id) =>
              readAsync({ deviceId: id, serviceUUID: '180f', characteristicUUID: 'fff1' }).then(
                () => setFailure('Read 180F/FFF1?'),
                (error) => setFailure(`Missing characteristic: ${describeError(error)}`)
              ),
            setFailure
          )}
        />
        <Button
          label="Read missing service FFF0/FFF1 (fails)"
          onPress={connected(
            (id) =>
              readAsync({ deviceId: id, serviceUUID: 'fff0', characteristicUUID: 'fff1' }).then(
                () => setFailure('Read FFF0/FFF1?'),
                (error) => setFailure(`Missing service: ${describeError(error)}`)
              ),
            setFailure
          )}
        />
        <Button
          label="Notify without connecting (fails)"
          onPress={() => {
            const stop = addNotificationListener({
              deviceId: 'not-a-device',
              ...battery,
              onValue: () => setFailure('Notified from not-a-device?'),
              onError: (error) => {
                stop()
                setFailure(`Notify: ${describeError(error)}`)
              },
            })
          }}
        />
        <Button
          label={'Scan for service "zz" (fails)'}
          onPress={() => {
            setFailure('Scanning for "zz"…')
            const stop = startScan({
              serviceUUIDs: ['zz'],
              onDevice: () => setFailure('Scan for zz found a device?'),
              onError: (error) => setFailure(`Scan: ${describeError(error)}`),
            })
            setTimeout(stop, 3000)
          }}
        />
        <Button
          label="Connect with timeout 0 (fails)"
          onPress={() =>
            connectAsync('not-a-device', { timeoutMs: 0 }).then(
              () => setFailure('Connected with timeout 0?'),
              (error) => setFailure(`Timeout 0: ${describeError(error)}`)
            )
          }
        />
        <Button
          label="Disconnect not-a-device (resolves)"
          onPress={() =>
            disconnectAsync('not-a-device').then(
              () => setFailure('disconnectAsync(not-a-device) resolved.'),
              (error) => setFailure(`Disconnect: ${describeError(error)}`)
            )
          }
        />
        <Button
          label={'Read characteristic "zz" (fails)'}
          onPress={() =>
            readAsync({ deviceId: deviceId ?? 'not-a-device', serviceUUID: '180f', characteristicUUID: 'zz' }).then(
              () => setFailure('Read characteristic zz?'),
              (error) => setFailure(`Bad UUID: ${describeError(error)}`)
            )
          }
        />

        <Section title="HELPERS" />
        <Body text={helpers} />
        <Button label="Check UUID, hex, base64 and UTF-8 helpers" onPress={() => setHelpers(checkHelpers())} />
      </ScrollViewContent>
    </ScrollView>
  )
}
