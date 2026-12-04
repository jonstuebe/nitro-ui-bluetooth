package com.margelo.nitro.nitroui.bluetooth

import com.margelo.nitro.core.ArrayBuffer
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.Promise
import com.margelo.nitro.core.callAndForget
import com.margelo.nitro.core.resolved
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong

/**
 * Bluetooth Low Energy in the central role: `BluetoothLeScanner` and
 * `BluetoothGatt`, ported from react-native-ble-plx's approach without its
 * RxAndroidBle dependency. Calls arrive on the JavaScript thread and hop
 * once onto the central's handler thread; JavaScript-owned bytes are copied
 * first.
 */
class HybridBluetooth : HybridBluetoothSpec() {
  private val permissions = BluetoothPermissions()
  private val central = BluetoothCentral(permissions)
  private val ids = AtomicLong()

  override fun getState(): Promise<AdapterState> {
    val promise = Promise<AdapterState>()
    post(promise) { promise.resolve(central.state) }
    return promise
  }

  override fun addStateListener(onState: Callback<(state: AdapterState) -> Unit>): ListenerSubscription {
    val id = ids.incrementAndGet()
    central.handler.post { central.addStateListener(id) { onState.callAndForget(it) } }
    return subscription { central.removeStateListener(id) }
  }

  override fun getPermission(): Promise<NativePermissionResponse> = Promise.resolved(permissions.response())

  override fun requestPermission(): Promise<NativePermissionResponse> {
    val promise = Promise<NativePermissionResponse>()
    permissions.request { result -> result.fold(promise::resolve, promise::reject) }
    return promise
  }

  override fun startScan(
    serviceUUIDs: Array<String>,
    allowDuplicates: Boolean,
    onDevice: Callback<(device: ScannedDevice) -> Unit>,
    onError: Callback<(message: String) -> Unit>
  ): ListenerSubscription {
    val services = serviceUUIDs.map { parse(it).toString() }.toSet()
    val id = ids.incrementAndGet()
    val scan = ScanListener(services, allowDuplicates, { onDevice.callAndForget(it) }, { onError.callAndForget(it) })
    central.handler.post { central.startScan(id, scan) }
    return subscription { central.stopScan(id) }
  }

  override fun connect(deviceId: String, timeoutMs: Double): Promise<ConnectedDevice> {
    if (timeoutMs.isNaN() || timeoutMs.isInfinite() || timeoutMs <= 0) {
      return Promise.rejected(BluetoothException(BluetoothException.Code.OPERATION_FAILED, "The timeout must be a positive number of milliseconds."))
    }
    val promise = Promise<ConnectedDevice>()
    post(promise) { central.connect(deviceId.uppercase(), timeoutMs.toLong()) { it.fold(promise::resolve, promise::reject) } }
    return promise
  }

  override fun disconnect(deviceId: String): Promise<Unit> {
    val promise = Promise<Unit>()
    post(promise) { central.disconnect(deviceId.uppercase()) { promise.resolve(Unit) } }
    return promise
  }

  override fun isConnected(deviceId: String): Promise<Boolean> {
    val promise = Promise<Boolean>()
    post(promise) { promise.resolve(central.isConnected(deviceId.uppercase())) }
    return promise
  }

  override fun discoverServices(deviceId: String): Promise<Array<GattService>> {
    val promise = Promise<Array<GattService>>()
    post(promise) { central.link(deviceId.uppercase()).discoverServices { it.fold(promise::resolve, promise::reject) } }
    return promise
  }

  override fun read(deviceId: String, serviceUUID: String, characteristicUUID: String): Promise<ArrayBuffer> {
    val service = parse(serviceUUID)
    val characteristic = parse(characteristicUUID)
    val promise = Promise<ArrayBuffer>()
    post(promise) {
      central.link(deviceId.uppercase()).read(service, characteristic) { result ->
        result.fold({ promise.resolve(ArrayBuffer.copy(it)) }, promise::reject)
      }
    }
    return promise
  }

  override fun write(
    deviceId: String,
    serviceUUID: String,
    characteristicUUID: String,
    value: ArrayBuffer,
    withResponse: Boolean
  ): Promise<Unit> {
    val service = parse(serviceUUID)
    val characteristic = parse(characteristicUUID)
    // The buffer belongs to JavaScript: copy it before leaving this call.
    val bytes = value.toByteArray().copyOf()
    val promise = Promise<Unit>()
    post(promise) {
      central.link(deviceId.uppercase()).write(service, characteristic, bytes, withResponse) { it.fold(promise::resolve, promise::reject) }
    }
    return promise
  }

  override fun addNotificationListener(
    deviceId: String,
    serviceUUID: String,
    characteristicUUID: String,
    onValue: Callback<(value: ArrayBuffer) -> Unit>,
    onError: Callback<(message: String) -> Unit>
  ): ListenerSubscription {
    val address = deviceId.uppercase()
    val service = parse(serviceUUID)
    val characteristic = parse(characteristicUUID)
    val id = ids.incrementAndGet()
    val listener = NotificationListener({ onValue.callAndForget(ArrayBuffer.copy(it)) }, { onError.callAndForget(it) })
    central.handler.post {
      try {
        central.link(address).addListener(service, characteristic, id, listener)
      } catch (error: BluetoothException) {
        listener.onError(error.message ?: "")
      }
    }
    return subscription {
      try {
        central.link(address).removeListener(id)
      } catch (_: BluetoothException) {
        // Disconnected: the listener ended with it.
      }
    }
  }

  override fun requestMtu(deviceId: String, mtu: Double): Promise<Double> {
    // The ATT range: 23 is the minimum, 517 what Android allows.
    if (mtu.isNaN() || mtu < 23 || mtu > 517) {
      return Promise.rejected(BluetoothException(BluetoothException.Code.OPERATION_FAILED, "The MTU must be between 23 and 517."))
    }
    val promise = Promise<Double>()
    post(promise) {
      central.link(deviceId.uppercase()).requestMtu(mtu.toInt()) { result -> result.fold({ promise.resolve(it.toDouble()) }, promise::reject) }
    }
    return promise
  }

  override fun readRssi(deviceId: String): Promise<Double> {
    val promise = Promise<Double>()
    post(promise) {
      central.link(deviceId.uppercase()).readRssi { result -> result.fold({ promise.resolve(it.toDouble()) }, promise::reject) }
    }
    return promise
  }

  override fun addDisconnectListener(onDisconnect: Callback<(event: DisconnectEvent) -> Unit>): ListenerSubscription {
    val id = ids.incrementAndGet()
    central.handler.post { central.addDisconnectListener(id) { onDisconnect.callAndForget(it) } }
    return subscription { central.removeDisconnectListener(id) }
  }

  // Helpers

  /** Runs `body` on the central's thread, rejecting the promise with whatever it throws. */
  private fun <T> post(promise: Promise<T>, body: () -> Unit) {
    central.handler.post {
      try {
        body()
      } catch (error: Exception) {
        promise.reject(error)
      }
    }
  }

  private fun subscription(remove: () -> Unit): ListenerSubscription {
    val callback: Callback<() -> Unit> = Callback.native {
      central.handler.post(remove)
      Unit
    }
    return ListenerSubscription(callback)
  }

  private fun parse(uuid: String): UUID = try {
    UUID.fromString(uuid)
  } catch (error: IllegalArgumentException) {
    throw BluetoothException(BluetoothException.Code.OPERATION_FAILED, "\"$uuid\" isn't a 128-bit UUID.", cause = error)
  }

  companion object : HybridBluetoothSpec.Companion {
    override fun constructor() = HybridBluetooth()
  }
}
