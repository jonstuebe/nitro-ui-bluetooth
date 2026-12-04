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
  writeAsync,
} from 'nitro-ui-bluetooth'
import { ScrollView, TapGestureRecognizer, Text, useColorScheme, useSafeAreaInsets, View } from 'nitro-ui-renderer'

const filters = [
  { label: 'all devices', serviceUUIDs: [] as string[] },
  { label: 'Battery service (180F)', serviceUUIDs: [StandardUUID.BatteryService] },
  { label: 'Heart Rate service (180D)', serviceUUIDs: [StandardUUID.HeartRateService] },
]

// A Battery Level notification needs a device whose battery level notifies; most do.
const battery = { serviceUUID: StandardUUID.BatteryService, characteristicUUID: StandardUUID.BatteryLevelCharacteristic }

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
  const [scan, setScan] = useState('Off.')
  const [devices, setDevices] = useState<ScannedDevice[]>([])
  const [deviceId, setDeviceId] = useState<string | null>(null)
  const [connection, setConnection] = useState('Not connected. Scan, then tap a device.')
  const [services, setServices] = useState('')
  const [read, setRead] = useState('')
  const [isNotifying, setIsNotifying] = useState(false)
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
      setIsNotifying(false)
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
  }, [isScanning, filter])

  // Battery Level notifications while `isNotifying`.
  useEffect(() => {
    if (!isNotifying || deviceId === null) return
    let count = 0
    setNotify('Waiting for a Battery Level notification…')
    return addNotificationListener({
      deviceId,
      ...battery,
      onValue: (value) => {
        count += 1
        setNotify(`${count} notifications. Latest ${describeValue('Battery Level', value)}`)
      },
      onError: (error) => {
        setIsNotifying(false)
        setNotify(describeError(error))
      },
    })
  }, [isNotifying, deviceId])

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
    <ScrollView style={{ background: colors.background }}>
      <View layout={{ padding: 20, paddingTop: 20 + insets.top, paddingBottom: 20 + insets.bottom, gap: 10 }}>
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
              setRead('')
              setLink('')
              connectAsync(device.id, { timeoutMs: 10_000 }).then(
                (d) => {
                  setDeviceId(d.id)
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
              (found) => setServices(describeServices(found)),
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
        <Body text={read} />
        <Body text={`Battery Level notifications: ${notify}`} />
        <Button
          label={isNotifying ? 'Stop Battery Level notifications' : 'Notify Battery Level'}
          onPress={connected(() => setIsNotifying(!isNotifying), setNotify)}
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
          label={'Read characteristic "zz" (fails)'}
          onPress={() =>
            readAsync({ deviceId: deviceId ?? 'not-a-device', serviceUUID: '180f', characteristicUUID: 'zz' }).then(
              () => setFailure('Read characteristic zz?'),
              (error) => setFailure(`Bad UUID: ${describeError(error)}`)
            )
          }
        />
      </View>
    </ScrollView>
  )
}
