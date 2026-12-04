internal import CoreBluetooth
internal import Foundation
internal import NitroModules

/// The app's one `CBCentralManager`, on its own queue so Bluetooth callbacks
/// never wait for the main thread. Every method here runs on `queue`.
///
/// The manager is made lazily: making it is what shows the permission prompt,
/// so reading the state or the permission doesn't, until the person has
/// answered once.
final class BluetoothCentral: NSObject, CBCentralManagerDelegate {
  let queue = DispatchQueue(label: "nitroui.bluetooth.central")

  private var manager: CBCentralManager?
  private var lastState: AdapterState?
  private var readyWaiters: [(CBManagerState) -> Void] = []
  private var permissionWaiters: [(NativePermissionResponse) -> Void] = []
  private var stateListeners: [UUID: (AdapterState) -> Void] = [:]
  private var disconnectListeners: [UUID: (DisconnectEvent) -> Void] = [:]
  private var scans: [UUID: ScanListener] = [:]
  private var runningScan: (services: Set<String>?, allowDuplicates: Bool)?
  /// Discovered peripherals: CoreBluetooth only connects ones it has handed out.
  private var discovered: [UUID: CBPeripheral] = [:]
  private var links: [UUID: PeripheralLink] = [:]

  // MARK: State and permission

  /// The state without prompting: `unknown` before the permission's been asked for.
  func state(_ completion: @escaping (AdapterState) -> Void) {
    if manager == nil {
      switch CBManager.authorization {
      case .notDetermined: return completion(.unknown)
      case .denied, .restricted: return completion(.unauthorized)
      default: break
      }
    }
    whenReady { result in
      switch result {
      case .success(let state): completion(state.adapterState)
      case .failure: completion(.unauthorized)
      }
    }
  }

  func addStateListener(id: UUID, _ listener: @escaping (AdapterState) -> Void) {
    stateListeners[id] = listener
    state(listener)
  }

  func removeStateListener(id: UUID) {
    stateListeners.removeValue(forKey: id)
  }

  func permission() -> NativePermissionResponse {
    CBManager.authorization.permissionResponse
  }

  func requestPermission(_ completion: @escaping (Result<NativePermissionResponse, any Error>) -> Void) {
    guard CBManager.authorization == .notDetermined else { return completion(.success(permission())) }
    do {
      try makeManager()
      permissionWaiters.append { completion(.success($0)) }
    } catch {
      completion(.failure(error))
    }
  }

  // MARK: Scanning

  func startScan(id: UUID, scan: ScanListener) {
    scans[id] = scan
    whenPoweredOn { [weak self] error in
      guard let self, self.scans[id] === scan else { return }
      if let error {
        self.scans.removeValue(forKey: id)
        return scan.onError(error.localizedDescription)
      }
      scan.isActive = true
      self.updateScan()
    }
  }

  func stopScan(id: UUID) {
    guard scans.removeValue(forKey: id) != nil else { return }
    updateScan()
  }

  /// Runs one system scan for every listener: no service filter when any
  /// listener wants every device, else the union of theirs. Restarted only
  /// when that changes; each listener filters what it gets.
  private func updateScan() {
    guard let manager, manager.state == .poweredOn else { return }
    let active = scans.values.filter(\.isActive)
    guard !active.isEmpty else {
      if runningScan != nil { manager.stopScan() }
      runningScan = nil
      return
    }
    let services: Set<String>? = active.contains { $0.services.isEmpty } ? nil : active.reduce(into: Set()) { $0.formUnion($1.services) }
    let allowDuplicates = active.contains(where: \.allowsDuplicates)
    if let runningScan, runningScan.services == services, runningScan.allowDuplicates == allowDuplicates { return }
    runningScan = (services, allowDuplicates)
    manager.scanForPeripherals(
      withServices: services.map { $0.compactMap { try? CBUUID.parse($0) } },
      options: [CBCentralManagerScanOptionAllowDuplicatesKey: allowDuplicates]
    )
  }

  // MARK: Connections

  func connect(deviceId: String, timeoutMs: Double, _ completion: @escaping (Result<ConnectedDevice, any Error>) -> Void) {
    whenPoweredOn { [weak self] error in
      guard let self else { return }
      if let error { return completion(.failure(error)) }
      guard let manager = self.manager, let uuid = UUID(uuidString: deviceId),
        let peripheral = self.discovered[uuid] ?? manager.retrievePeripherals(withIdentifiers: [uuid]).first
      else {
        return completion(.failure(BluetoothFailure.deviceNotFound.error("No device \(deviceId) has been seen. Scan for it first.")))
      }
      if let link = self.links[uuid] {
        switch link.phase {
        case .connected: return completion(.success(link.connectedDevice))
        case .connecting: return link.connectWaiters.append(completion)
        case .disconnecting:
          return completion(.failure(BluetoothFailure.connectionFailed.error("The device is disconnecting. Try again once it has.")))
        }
      }
      let link = PeripheralLink(peripheral: peripheral, queue: self.queue)
      link.connectWaiters.append(completion)
      self.links[uuid] = link
      // CoreBluetooth never gives up on a connection by itself.
      let timeout = DispatchWorkItem { [weak self, weak link] in
        guard let self, let link, link.phase == .connecting, self.links[uuid] === link else { return }
        self.links.removeValue(forKey: uuid)
        manager.cancelPeripheralConnection(peripheral)
        self.finishConnecting(link, .failure(BluetoothFailure.timeout.error("The device didn't connect within \(Int(timeoutMs)) ms.")))
      }
      link.connectTimeout = timeout
      self.queue.asyncAfter(deadline: .now() + timeoutMs / 1000, execute: timeout)
      manager.connect(peripheral)
    }
  }

  func disconnect(deviceId: String, _ completion: @escaping () -> Void) {
    guard let uuid = UUID(uuidString: deviceId), let link = links[uuid], let manager else { return completion() }
    if link.phase == .connecting {
      links.removeValue(forKey: uuid)
      manager.cancelPeripheralConnection(link.peripheral)
      finishConnecting(link, .failure(BluetoothFailure.connectionFailed.error("Disconnected before the connection finished.")))
      return completion()
    }
    link.disconnectWaiters.append(completion)
    link.phase = .disconnecting
    manager.cancelPeripheralConnection(link.peripheral)
  }

  func isConnected(deviceId: String) -> Bool {
    guard let uuid = UUID(uuidString: deviceId) else { return false }
    return links[uuid]?.phase == .connected
  }

  /// The connected link for a device, or the failure an operation on it meets.
  func link(_ deviceId: String) throws -> PeripheralLink {
    guard let uuid = UUID(uuidString: deviceId), let link = links[uuid], link.phase == .connected else {
      throw BluetoothFailure.disconnected.error("Device \(deviceId) isn't connected. Connect to it first.")
    }
    return link
  }

  func addDisconnectListener(id: UUID, _ listener: @escaping (DisconnectEvent) -> Void) {
    disconnectListeners[id] = listener
  }

  func removeDisconnectListener(id: UUID) {
    disconnectListeners.removeValue(forKey: id)
  }

  private func finishConnecting(_ link: PeripheralLink, _ result: Result<ConnectedDevice, any Error>) {
    link.connectTimeout?.cancel()
    let waiters = link.connectWaiters
    link.connectWaiters = []
    for waiter in waiters { waiter(result) }
  }

  /// A link went down: fail its work, answer `disconnect`, tell the listeners.
  private func drop(_ link: PeripheralLink, error: String?) {
    links.removeValue(forKey: link.peripheral.identifier)
    let requested = link.phase == .disconnecting
    link.invalidate(error ?? BluetoothFailure.disconnected.message("The device disconnected."))
    let waiters = link.disconnectWaiters
    link.disconnectWaiters = []
    for waiter in waiters { waiter() }
    let event = DisconnectEvent(deviceId: link.id, error: requested ? nil : error ?? BluetoothFailure.disconnected.message("The device disconnected."))
    for listener in disconnectListeners.values.map({ $0 }) { listener(event) }
  }

  // MARK: Readiness

  private func makeManager() throws {
    guard manager == nil else { return }
    guard Bundle.main.hasBluetoothUsageDescription else {
      throw BluetoothFailure.unauthorized.error("Info.plist has no NSBluetoothAlwaysUsageDescription, which iOS requires before using Bluetooth.")
    }
    // No power alert: the app shows the state itself.
    manager = CBCentralManager(delegate: self, queue: queue, options: [CBCentralManagerOptionShowPowerAlertKey: false])
  }

  /// Calls back once the manager knows its state, after the prompt when it shows one.
  private func whenReady(_ completion: @escaping (Result<CBManagerState, any Error>) -> Void) {
    do {
      try makeManager()
    } catch {
      return completion(.failure(error))
    }
    guard let manager, manager.state != .unknown else {
      readyWaiters.append { completion(.success($0)) }
      return
    }
    completion(.success(manager.state))
  }

  private func whenPoweredOn(_ completion: @escaping ((any Error)?) -> Void) {
    whenReady { result in
      switch result {
      case .success(.poweredOn): completion(nil)
      case .success(let state): completion(BluetoothFailure.from(state))
      case .failure(let error): completion(error)
      }
    }
  }

  // MARK: CBCentralManagerDelegate

  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    let state = central.state
    if state != .unknown {
      let waiters = readyWaiters
      readyWaiters = []
      for waiter in waiters { waiter(state) }
    }
    if CBManager.authorization != .notDetermined {
      let waiters = permissionWaiters
      permissionWaiters = []
      for waiter in waiters { waiter(permission()) }
    }
    if state != .poweredOn {
      // The scan and every connection end with the radio.
      runningScan = nil
      let message = BluetoothFailure.from(state).message
      let ended = scans.values.filter(\.isActive)
      scans = scans.filter { !$0.value.isActive }
      for scan in ended { scan.onError(message) }
      for link in links.values.map({ $0 }) {
        if link.phase == .connecting {
          links.removeValue(forKey: link.peripheral.identifier)
          finishConnecting(link, .failure(BluetoothFailure.from(state)))
        } else {
          drop(link, error: message)
        }
      }
    }
    if state.adapterState != lastState {
      lastState = state.adapterState
      for listener in stateListeners.values.map({ $0 }) { listener(state.adapterState) }
    }
  }

  func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
    discovered[peripheral.identifier] = peripheral
    let device = ScannedDevice(peripheral: peripheral, advertisementData: advertisementData, rssi: RSSI)
    for scan in scans.values.map({ $0 }) { scan.offer(device) }
  }

  func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
    guard let link = links[peripheral.identifier], link.phase == .connecting else { return }
    link.phase = .connected
    peripheral.delegate = link
    finishConnecting(link, .success(link.connectedDevice))
  }

  func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: (any Error)?) {
    guard let link = links[peripheral.identifier], link.phase == .connecting else { return }
    links.removeValue(forKey: peripheral.identifier)
    let reason = error?.localizedDescription ?? "CoreBluetooth gave no reason."
    finishConnecting(link, .failure(BluetoothFailure.connectionFailed.error("The device didn't connect: \(reason)")))
  }

  func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: (any Error)?) {
    guard let link = links[peripheral.identifier], link.phase != .connecting else { return }
    drop(link, error: error.map { BluetoothFailure.disconnected.message("The link dropped: \($0.localizedDescription)") })
  }
}
