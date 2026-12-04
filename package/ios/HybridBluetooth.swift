internal import CoreBluetooth
internal import Foundation
internal import NitroModules

/// Bluetooth Low Energy in the central role, through CoreBluetooth. Calls
/// arrive on the JavaScript thread and hop once onto the central's queue,
/// where all Bluetooth state lives; JavaScript-owned bytes are copied first.
final class HybridBluetooth: HybridBluetoothSpec {
  private let central = BluetoothCentral()
  private var queue: DispatchQueue { central.queue }

  func getState() throws -> any Promise<AdapterState> {
    let promise = Promise___NitroBluetooth__AdapterState.pending()
    queue.async { self.central.state { promise.resolve(result: $0) } }
    return promise
  }

  func addStateListener(onState: any Callback<AdapterState, Void>) throws -> ListenerSubscription {
    let id = UUID()
    queue.async { self.central.addStateListener(id: id) { onState.callAndForget($0) } }
    return ListenerSubscription(remove: .native { [weak self] in
      self?.queue.async { self?.central.removeStateListener(id: id) }
    })
  }

  func getPermission() throws -> any Promise<NativePermissionResponse> {
    .resolved(with: central.permission())
  }

  func requestPermission() throws -> any Promise<NativePermissionResponse> {
    let promise = Promise___NitroBluetooth__NativePermissionResponse.pending()
    queue.async { self.central.requestPermission(promise.settle) }
    return promise
  }

  func startScan(
    serviceUUIDs: [String],
    allowDuplicates: Bool,
    onDevice: any Callback<ScannedDevice, Void>,
    onError: any Callback<String, Void>
  ) throws -> ListenerSubscription {
    let services = try serviceUUIDs.map(CBUUID.parse)
    let id = UUID()
    let scan = ScanListener(
      services: services,
      allowDuplicates: allowDuplicates,
      onDevice: { onDevice.callAndForget($0) },
      onError: { onError.callAndForget($0) }
    )
    queue.async { self.central.startScan(id: id, scan: scan) }
    return ListenerSubscription(remove: .native { [weak self] in
      self?.queue.async { self?.central.stopScan(id: id) }
    })
  }

  func connect(deviceId: String, timeoutMs: Double) throws -> any Promise<ConnectedDevice> {
    guard timeoutMs.isFinite, timeoutMs > 0 else {
      throw BluetoothFailure.operationFailed.error("The timeout must be a positive number of milliseconds.")
    }
    let promise = Promise___NitroBluetooth__ConnectedDevice.pending()
    queue.async { self.central.connect(deviceId: deviceId, timeoutMs: timeoutMs, promise.settle) }
    return promise
  }

  func disconnect(deviceId: String) throws -> any Promise<Void> {
    let promise = Promise_void.pending()
    queue.async { self.central.disconnect(deviceId: deviceId) { promise.resolve() } }
    return promise
  }

  func isConnected(deviceId: String) throws -> any Promise<Bool> {
    let promise = Promise_bool.pending()
    queue.async { promise.resolve(result: self.central.isConnected(deviceId: deviceId)) }
    return promise
  }

  func discoverServices(deviceId: String) throws -> any Promise<[GattService]> {
    let promise = Promise___NitroBluetooth__SwiftContainer_swift__Array___NitroBluetooth__GattService_.pending()
    onLink(deviceId, promise) { link in link.discoverServices(promise.settle) }
    return promise
  }

  func read(deviceId: String, serviceUUID: String, characteristicUUID: String) throws -> any Promise<ArrayBuffer> {
    let service = try CBUUID.parse(serviceUUID)
    let characteristic = try CBUUID.parse(characteristicUUID)
    let promise = Promise_ArrayBuffer.pending()
    onLink(deviceId, promise) { link in
      link.read(service: service, characteristic: characteristic) { result in
        promise.settle(result.flatMap { data in Result { try ArrayBuffer.copy(data: data) } })
      }
    }
    return promise
  }

  func write(
    deviceId: String,
    serviceUUID: String,
    characteristicUUID: String,
    value: ArrayBuffer,
    withResponse: Bool
  ) throws -> any Promise<Void> {
    let service = try CBUUID.parse(serviceUUID)
    let characteristic = try CBUUID.parse(characteristicUUID)
    // The buffer belongs to JavaScript: copy it before leaving this call.
    let data = value.toData(copyIfNeeded: true)
    let promise = Promise_void.pending()
    onLink(deviceId, promise) { link in
      link.write(service: service, characteristic: characteristic, value: data, withResponse: withResponse, promise.settle)
    }
    return promise
  }

  func addNotificationListener(
    deviceId: String,
    serviceUUID: String,
    characteristicUUID: String,
    onValue: any Callback<ArrayBuffer, Void>,
    onError: any Callback<String, Void>
  ) throws -> ListenerSubscription {
    let service = try CBUUID.parse(serviceUUID)
    let characteristic = try CBUUID.parse(characteristicUUID)
    let id = UUID()
    let listener = NotificationListener(
      onValue: { data in
        if let buffer = try? ArrayBuffer.copy(data: data) { onValue.callAndForget(buffer) }
      },
      onError: { onError.callAndForget($0) }
    )
    queue.async {
      do {
        try self.central.link(deviceId).addListener(service: service, characteristic: characteristic, id: id, listener: listener)
      } catch {
        listener.onError(error.localizedDescription)
      }
    }
    return ListenerSubscription(remove: .native { [weak self] in
      self?.queue.async { try? self?.central.link(deviceId).removeListener(id: id) }
    })
  }

  func requestMtu(deviceId: String, mtu: Double) throws -> any Promise<Double> {
    // iOS picks the MTU itself and offers no way to ask: report the one in effect.
    let promise = Promise_double.pending()
    onLink(deviceId, promise) { link in promise.resolve(result: link.connectedDevice.mtu) }
    return promise
  }

  func readRssi(deviceId: String) throws -> any Promise<Double> {
    let promise = Promise_double.pending()
    onLink(deviceId, promise) { link in link.readRssi(promise.settle) }
    return promise
  }

  func addDisconnectListener(onDisconnect: any Callback<DisconnectEvent, Void>) throws -> ListenerSubscription {
    let id = UUID()
    queue.async { self.central.addDisconnectListener(id: id) { onDisconnect.callAndForget($0) } }
    return ListenerSubscription(remove: .native { [weak self] in
      self?.queue.async { self?.central.removeDisconnectListener(id: id) }
    })
  }

  /// Runs `body` on the queue with the device's connected link, or rejects.
  private func onLink<P: Promise>(_ deviceId: String, _ promise: P, _ body: @escaping (PeripheralLink) -> Void) {
    queue.async {
      do {
        body(try self.central.link(deviceId))
      } catch {
        promise.reject(error: error)
      }
    }
  }
}
