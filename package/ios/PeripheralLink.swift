internal import CoreBluetooth
internal import Foundation
internal import NitroModules

/// A peripheral the app connects to: its connection waiters, its GATT
/// operation queue and its notification listeners. Lives on the central's
/// queue, which CoreBluetooth also calls the delegate on.
final class PeripheralLink: NSObject, CBPeripheralDelegate {
  enum Phase { case connecting, connected, disconnecting }

  /// Long enough for a slow device, short enough that a lost answer doesn't stall the queue.
  private static let operationTimeout: TimeInterval = 10

  let peripheral: CBPeripheral
  var phase: Phase = .connecting
  var connectWaiters: [(Result<ConnectedDevice, any Error>) -> Void] = []
  var disconnectWaiters: [() -> Void] = []
  var connectTimeout: DispatchWorkItem?

  private let queue: DispatchQueue
  private var operations: [GattOperation] = []
  private var current: GattOperation?
  private var pendingCharacteristicDiscoveries = 0
  private var listeners: [String: [UUID: NotificationListener]] = [:]

  init(peripheral: CBPeripheral, queue: DispatchQueue) {
    self.peripheral = peripheral
    self.queue = queue
    super.init()
  }

  var id: String { peripheral.identifier.uuidString.lowercased() }

  var connectedDevice: ConnectedDevice {
    // iOS negotiates the MTU itself; the write length without response is it less the 3-byte header.
    ConnectedDevice(id: id, name: peripheral.name, mtu: Double(peripheral.maximumWriteValueLength(for: .withoutResponse) + 3))
  }

  // MARK: Operations

  func discoverServices(_ completion: @escaping (Result<[GattService], any Error>) -> Void) {
    enqueue(.discover, label: "Discovering services") { result in
      completion(result.map { if case .services(let services) = $0 { return services } else { return [] } })
    }
  }

  func read(service: CBUUID, characteristic: CBUUID, _ completion: @escaping (Result<Data, any Error>) -> Void) {
    do {
      let found = try find(service: service, characteristic: characteristic)
      enqueue(.read(found), label: "Reading \(characteristic.fullString)") { result in
        completion(result.map { if case .value(let data) = $0 { return data } else { return Data() } })
      }
    } catch {
      completion(.failure(error))
    }
  }

  func write(
    service: CBUUID,
    characteristic: CBUUID,
    value: Data,
    withResponse: Bool,
    _ completion: @escaping (Result<Void, any Error>) -> Void
  ) {
    do {
      let found = try find(service: service, characteristic: characteristic)
      let type: CBCharacteristicWriteType = withResponse ? .withResponse : .withoutResponse
      enqueue(.write(found, value, type), label: "Writing \(characteristic.fullString)") { completion($0.map { _ in }) }
    } catch {
      completion(.failure(error))
    }
  }

  func readRssi(_ completion: @escaping (Result<Double, any Error>) -> Void) {
    enqueue(.readRssi, label: "Reading RSSI") { result in
      completion(result.map { if case .rssi(let rssi) = $0 { return rssi } else { return 0 } })
    }
  }

  /// Adds a listener, turning notifications on for the first one.
  func addListener(service: CBUUID, characteristic: CBUUID, id: UUID, listener: NotificationListener) {
    let found: CBCharacteristic
    do {
      found = try find(service: service, characteristic: characteristic)
    } catch {
      listener.onError(error.localizedDescription)
      return
    }
    guard found.properties.contains(.notify) || found.properties.contains(.indicate) else {
      listener.onError(BluetoothFailure.operationFailed.message("\(characteristic.fullString) doesn't notify or indicate."))
      return
    }
    let key = Self.key(found)
    let isFirst = listeners[key]?.isEmpty ?? true
    listeners[key, default: [:]][id] = listener
    guard isFirst else { return }
    enqueue(.setNotify(found, true), label: "Turning on notifications for \(characteristic.fullString)") { [weak self] result in
      guard case .failure(let error) = result, let self else { return }
      let failed = self.listeners.removeValue(forKey: key) ?? [:]
      for listener in failed.values { listener.onError(error.localizedDescription) }
    }
  }

  /// Removes a listener, turning notifications off after the last one.
  func removeListener(id: UUID) {
    for (key, var byId) in listeners where byId.removeValue(forKey: id) != nil {
      listeners[key] = byId.isEmpty ? nil : byId
      guard byId.isEmpty, phase == .connected,
        let characteristic = characteristic(forKey: key)
      else { return }
      // Best effort: the device may already be gone.
      enqueue(.setNotify(characteristic, false), label: "Turning off notifications") { _ in }
      return
    }
  }

  /// The link is gone: every waiting operation and listener fails with `message`.
  func invalidate(_ message: String) {
    let error = RuntimeError(message)
    connectTimeout?.cancel()
    let pending = (current.map { [$0] } ?? []) + operations
    current = nil
    operations = []
    for operation in pending {
      operation.timeout?.cancel()
      operation.complete(.failure(error))
    }
    let ended = listeners.values.flatMap(\.values)
    listeners = [:]
    for listener in ended { listener.onError(message) }
    peripheral.delegate = nil
  }

  // MARK: Queue

  private func enqueue(_ kind: GattOperation.Kind, label: String, complete: @escaping (Result<GattOperation.Output, any Error>) -> Void) {
    guard phase == .connected else {
      complete(.failure(BluetoothFailure.disconnected.error("The device isn't connected.")))
      return
    }
    operations.append(GattOperation(kind, label: label, complete: complete))
    startNext()
  }

  private func startNext() {
    guard current == nil, !operations.isEmpty else { return }
    let operation = operations.removeFirst()
    current = operation
    let timeout = DispatchWorkItem { [weak self, weak operation] in
      guard let self, let operation, self.current === operation else { return }
      self.finish(.failure(BluetoothFailure.timeout.error("\(operation.label) got no answer within \(Int(Self.operationTimeout * 1000)) ms.")))
    }
    operation.timeout = timeout
    queue.asyncAfter(deadline: .now() + Self.operationTimeout, execute: timeout)
    switch operation.kind {
    case .discover:
      peripheral.discoverServices(nil)
    case .read(let characteristic):
      peripheral.readValue(for: characteristic)
    case .write(let characteristic, let data, .withResponse):
      peripheral.writeValue(data, for: characteristic, type: .withResponse)
    case .write:
      sendWithoutResponse()
    case .setNotify(let characteristic, let enabled):
      peripheral.setNotifyValue(enabled, for: characteristic)
    case .readRssi:
      peripheral.readRSSI()
    }
  }

  /// No callback confirms a write without response: it's done once queued.
  /// When CoreBluetooth's buffer is full, wait for `peripheralIsReady`.
  private func sendWithoutResponse() {
    guard case .write(let characteristic, let data, .withoutResponse)? = current?.kind else { return }
    guard peripheral.canSendWriteWithoutResponse else { return }
    peripheral.writeValue(data, for: characteristic, type: .withoutResponse)
    finish(.success(.none))
  }

  private func finish(_ result: Result<GattOperation.Output, any Error>) {
    guard let operation = current else { return }
    current = nil
    operation.timeout?.cancel()
    operation.complete(result)
    startNext()
  }

  private func find(service: CBUUID, characteristic: CBUUID) throws -> CBCharacteristic {
    guard phase == .connected else { throw BluetoothFailure.disconnected.error("The device isn't connected.") }
    guard let services = peripheral.services else {
      throw BluetoothFailure.characteristicNotFound.error("Services haven't been discovered. Call discoverServices first.")
    }
    guard let found = services.first(where: { $0.uuid.fullString == service.fullString }) else {
      throw BluetoothFailure.characteristicNotFound.error("The device has no service \(service.fullString).")
    }
    guard let result = found.characteristics?.first(where: { $0.uuid.fullString == characteristic.fullString }) else {
      throw BluetoothFailure.characteristicNotFound.error("Service \(service.fullString) has no characteristic \(characteristic.fullString).")
    }
    return result
  }

  private static func key(_ characteristic: CBCharacteristic) -> String {
    "\(characteristic.service?.uuid.fullString ?? "")/\(characteristic.uuid.fullString)"
  }

  private func characteristic(forKey key: String) -> CBCharacteristic? {
    peripheral.services?.lazy.flatMap { $0.characteristics ?? [] }.first { Self.key($0) == key }
  }

  // MARK: CBPeripheralDelegate

  func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: (any Error)?) {
    guard case .discover? = current?.kind else { return }
    if let error { return finish(.failure(BluetoothFailure.operation("Discovering services", error))) }
    let services = peripheral.services ?? []
    pendingCharacteristicDiscoveries = services.count
    if services.isEmpty { return finish(.success(.services([]))) }
    for service in services { peripheral.discoverCharacteristics(nil, for: service) }
  }

  func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: (any Error)?) {
    guard case .discover? = current?.kind else { return }
    if let error { return finish(.failure(BluetoothFailure.operation("Discovering characteristics", error))) }
    pendingCharacteristicDiscoveries -= 1
    guard pendingCharacteristicDiscoveries == 0 else { return }
    finish(.success(.services((peripheral.services ?? []).map { $0.toGattService() })))
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: (any Error)?) {
    if case .read? = current?.kind, current?.isOn(characteristic) == true {
      if let error { return finish(.failure(BluetoothFailure.operation("Reading \(characteristic.uuid.fullString)", error))) }
      return finish(.success(.value(characteristic.value ?? Data())))
    }
    // Not a read: a notification or indication.
    guard error == nil, let value = characteristic.value else { return }
    for listener in listeners[Self.key(characteristic)]?.values.map({ $0 }) ?? [] { listener.onValue(value) }
  }

  func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: (any Error)?) {
    guard case .write? = current?.kind, current?.isOn(characteristic) == true else { return }
    if let error { return finish(.failure(BluetoothFailure.operation("Writing \(characteristic.uuid.fullString)", error))) }
    finish(.success(.none))
  }

  func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: (any Error)?) {
    guard case .setNotify? = current?.kind, current?.isOn(characteristic) == true else { return }
    if let error { return finish(.failure(BluetoothFailure.operation("Turning notifications on or off", error))) }
    finish(.success(.none))
  }

  func peripheral(_ peripheral: CBPeripheral, didModifyServices invalidatedServices: [CBService]) {
    // The device removed or changed these services, so their characteristics are gone: end their listeners.
    let prefixes = invalidatedServices.map { "\($0.uuid.fullString)/" }
    for (key, byId) in listeners where prefixes.contains(where: { key.hasPrefix($0) }) {
      listeners[key] = nil
      let message = BluetoothFailure.characteristicNotFound.message("The device changed its services, so \(key) is gone. Discover services again.")
      for listener in byId.values { listener.onError(message) }
    }
  }

  func peripheral(_ peripheral: CBPeripheral, didReadRSSI RSSI: NSNumber, error: (any Error)?) {
    guard case .readRssi? = current?.kind else { return }
    if let error { return finish(.failure(BluetoothFailure.operation("Reading RSSI", error))) }
    finish(.success(.rssi(RSSI.doubleValue)))
  }

  func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
    sendWithoutResponse()
  }
}
