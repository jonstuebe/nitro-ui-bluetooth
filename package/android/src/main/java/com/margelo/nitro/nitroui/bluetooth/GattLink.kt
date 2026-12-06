package com.margelo.nitro.nitroui.bluetooth

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.content.Context
import android.os.Build
import android.os.Handler
import java.util.UUID

/**
 * A device the app connects to: its `BluetoothGatt`, a serialized operation
 * queue, and its notification listeners. Everything runs on the central's
 * handler thread, which `connectGatt` also delivers callbacks on.
 */
@SuppressLint("MissingPermission")
internal class GattLink(
  val device: BluetoothDevice,
  private val handler: Handler,
  /** The connection is gone, after it was up: `error` is null when the app asked. */
  private val onClosed: (GattLink, String?) -> Unit
) {
  enum class Phase { CONNECTING, CONNECTED, DISCONNECTING, CLOSED }

  var phase = Phase.CONNECTING
    private set
  private var gatt: BluetoothGatt? = null
  private var mtu = DEFAULT_MTU
  private val connectWaiters = mutableListOf<(Result<ConnectedDevice>) -> Unit>()
  private val disconnectWaiters = mutableListOf<() -> Unit>()
  private var connectTimeout: Runnable? = null
  private val operations = ArrayDeque<GattOperation>()
  private var current: GattOperation? = null
  private val listeners = mutableMapOf<String, MutableMap<Long, NotificationListener>>()

  val id: String get() = device.address

  val connectedDevice: ConnectedDevice
    get() = ConnectedDevice(id, try { device.name } catch (_: SecurityException) { null }, mtu.toDouble())

  // Connection

  fun connect(context: Context, timeoutMs: Long, completion: (Result<ConnectedDevice>) -> Unit) {
    connectWaiters.add(completion)
    // autoConnect false: connect now or fail, rather than wait in the background indefinitely.
    gatt = device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE, BluetoothDevice.PHY_LE_1M_MASK, handler)
    if (gatt == null) {
      close()
      finishConnecting(Result.failure(BluetoothException(BluetoothException.Code.CONNECTION_FAILED, "Android couldn't start the connection.")))
      return
    }
    // Android gives up by itself after about 30 s, with status 133; this is usually sooner.
    connectTimeout = Runnable {
      if (phase != Phase.CONNECTING) return@Runnable
      close()
      finishConnecting(Result.failure(BluetoothException(BluetoothException.Code.TIMEOUT, "The device didn't connect within $timeoutMs ms.")))
    }.also { handler.postDelayed(it, timeoutMs) }
  }

  fun addConnectWaiter(completion: (Result<ConnectedDevice>) -> Unit) {
    connectWaiters.add(completion)
  }

  fun disconnect(completion: () -> Unit) {
    when (phase) {
      Phase.CLOSED -> return completion()
      Phase.CONNECTING -> {
        close()
        finishConnecting(Result.failure(BluetoothException(BluetoothException.Code.CONNECTION_FAILED, "Disconnected before the connection finished.")))
        return completion()
      }
      else -> {}
    }
    disconnectWaiters.add(completion)
    if (phase == Phase.DISCONNECTING) return
    phase = Phase.DISCONNECTING
    gatt?.disconnect()
    // Some stacks never report a disconnect they didn't need: close anyway.
    handler.postDelayed({ if (phase == Phase.DISCONNECTING) closeAfterDisconnect(null) }, DISCONNECT_GRACE_MS)
  }

  /** Ends the link at once, as when the adapter turns off. */
  fun drop(message: String) {
    when (phase) {
      Phase.CLOSED -> {}
      Phase.CONNECTING -> {
        close()
        finishConnecting(Result.failure(BluetoothException(BluetoothException.Code.CONNECTION_FAILED, message.substringAfter("] "))))
      }
      else -> closeAfterDisconnect(message)
    }
  }

  private fun finishConnecting(result: Result<ConnectedDevice>) {
    connectTimeout?.let(handler::removeCallbacks)
    connectTimeout = null
    val waiters = connectWaiters.toList()
    connectWaiters.clear()
    waiters.forEach { it(result) }
  }

  private fun close() {
    phase = Phase.CLOSED
    // Always close: an unclosed BluetoothGatt holds one of the stack's few client slots.
    gatt?.close()
    gatt = null
  }

  private fun closeAfterDisconnect(error: String?) {
    val requested = phase == Phase.DISCONNECTING
    close()
    val message = error ?: "[${BluetoothException.Code.DISCONNECTED.value}] The device disconnected."
    failAll(message)
    val waiters = disconnectWaiters.toList()
    disconnectWaiters.clear()
    waiters.forEach { it() }
    onClosed(this, if (requested) null else message)
  }

  private fun failAll(message: String) {
    val error = Exception(message)
    val pending = listOfNotNull(current) + operations
    current = null
    operations.clear()
    for (operation in pending) {
      operation.timeout?.let(handler::removeCallbacks)
      operation.complete(Result.failure(error))
    }
    val ended = listeners.values.flatMap { it.values }
    listeners.clear()
    ended.forEach { it.onError(message) }
  }

  // Operations

  fun discoverServices(completion: (Result<Array<GattService>>) -> Unit) {
    enqueue(GattOperation(GattOperation.Kind.DISCOVER, "Discovering services", null, { gatt ->
      if (gatt.discoverServices()) GattOperation.Start.STARTED else GattOperation.Start.REFUSED
    }) { result ->
      @Suppress("UNCHECKED_CAST")
      completion(result.map { it as Array<GattService> })
    })
  }

  fun read(service: UUID, characteristic: UUID, completion: (Result<ByteArray>) -> Unit) {
    val found = try {
      find(service, characteristic)
    } catch (error: BluetoothException) {
      return completion(Result.failure(error))
    }
    enqueue(GattOperation(GattOperation.Kind.READ, "Reading $characteristic", found, { gatt ->
      if (gatt.readCharacteristic(found)) GattOperation.Start.STARTED else GattOperation.Start.REFUSED
    }) { result -> completion(result.map { it as ByteArray }) })
  }

  fun write(service: UUID, characteristic: UUID, value: ByteArray, withResponse: Boolean, completion: (Result<Unit>) -> Unit) {
    val found = try {
      find(service, characteristic)
    } catch (error: BluetoothException) {
      return completion(Result.failure(error))
    }
    val type = if (withResponse) BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT else BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
    // Android calls onCharacteristicWrite for both types: without a response, once the packet is queued.
    enqueue(GattOperation(GattOperation.Kind.WRITE, "Writing $characteristic", found, { gatt ->
      val started = if (Build.VERSION.SDK_INT >= 33) {
        gatt.writeCharacteristic(found, value, type) == BluetoothStatusCodes.SUCCESS
      } else {
        @Suppress("DEPRECATION")
        found.writeType = type
        @Suppress("DEPRECATION")
        found.value = value
        @Suppress("DEPRECATION")
        gatt.writeCharacteristic(found)
      }
      if (started) GattOperation.Start.STARTED else GattOperation.Start.REFUSED
    }) { result -> completion(result.map {}) })
  }

  fun requestMtu(mtu: Int, completion: (Result<Int>) -> Unit) {
    enqueue(GattOperation(GattOperation.Kind.MTU, "Requesting an MTU of $mtu", null, { gatt ->
      if (gatt.requestMtu(mtu)) GattOperation.Start.STARTED else GattOperation.Start.REFUSED
    }) { result -> completion(result.map { it as Int }) })
  }

  fun readRssi(completion: (Result<Int>) -> Unit) {
    enqueue(GattOperation(GattOperation.Kind.RSSI, "Reading RSSI", null, { gatt ->
      if (gatt.readRemoteRssi()) GattOperation.Start.STARTED else GattOperation.Start.REFUSED
    }) { result -> completion(result.map { it as Int }) })
  }

  /** Adds a listener, turning notifications on for the first one. */
  fun addListener(service: UUID, characteristic: UUID, id: Long, listener: NotificationListener) {
    val found = try {
      find(service, characteristic)
    } catch (error: BluetoothException) {
      return listener.onError(error.message ?: "")
    }
    val notifies = found.properties and BluetoothGattCharacteristic.PROPERTY_NOTIFY != 0
    val indicates = found.properties and BluetoothGattCharacteristic.PROPERTY_INDICATE != 0
    if (!notifies && !indicates) {
      return listener.onError("[${BluetoothException.Code.OPERATION_FAILED.value}] $characteristic doesn't notify or indicate.")
    }
    val key = key(found)
    val byId = listeners.getOrPut(key) { mutableMapOf() }
    val isFirst = byId.isEmpty()
    byId[id] = listener
    if (!isFirst) return
    val value = if (notifies) BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE else BluetoothGattDescriptor.ENABLE_INDICATION_VALUE
    enqueue(setNotification(found, true, value)) { result ->
      val error = result.exceptionOrNull() ?: return@enqueue
      listeners.remove(key)?.values?.forEach { it.onError(error.message ?: "") }
    }
  }

  /** Removes a listener, turning notifications off after the last one. */
  fun removeListener(id: Long) {
    val entry = listeners.entries.firstOrNull { it.value.containsKey(id) } ?: return
    entry.value.remove(id)
    if (entry.value.isNotEmpty()) return
    listeners.remove(entry.key)
    val characteristic = characteristic(entry.key) ?: return
    if (phase != Phase.CONNECTED) return
    // Best effort: the device may already be gone.
    enqueue(setNotification(characteristic, false, BluetoothGattDescriptor.DISABLE_NOTIFICATION_VALUE)) {}
  }

  /**
   * Turning notifications on is two steps: tell Android to pass them on, and
   * write the device's Client Characteristic Configuration descriptor so it
   * sends them. The descriptor write is the queued request.
   */
  private fun setNotification(found: BluetoothGattCharacteristic, enable: Boolean, value: ByteArray) =
    GattOperation(GattOperation.Kind.DESCRIPTOR_WRITE, "Turning notifications ${if (enable) "on" else "off"}", found, { gatt ->
      if (!gatt.setCharacteristicNotification(found, enable)) return@GattOperation GattOperation.Start.REFUSED
      // A few devices have no descriptor and notify regardless.
      val descriptor = found.getDescriptor(CLIENT_CONFIGURATION) ?: return@GattOperation GattOperation.Start.DONE
      val started = if (Build.VERSION.SDK_INT >= 33) {
        gatt.writeDescriptor(descriptor, value) == BluetoothStatusCodes.SUCCESS
      } else {
        @Suppress("DEPRECATION")
        descriptor.value = value
        @Suppress("DEPRECATION")
        gatt.writeDescriptor(descriptor)
      }
      if (started) GattOperation.Start.STARTED else GattOperation.Start.REFUSED
    }) {}

  private fun enqueue(operation: GattOperation, complete: (Result<Any?>) -> Unit) {
    enqueue(GattOperation(operation.kind, operation.label, operation.characteristic, operation.start, complete))
  }

  private fun enqueue(operation: GattOperation) {
    if (phase != Phase.CONNECTED) {
      operation.complete(Result.failure(BluetoothException(BluetoothException.Code.DISCONNECTED, "The device isn't connected.")))
      return
    }
    operations.addLast(operation)
    startNext()
  }

  private fun startNext() {
    if (current != null) return
    val operation = operations.removeFirstOrNull() ?: return
    val gatt = gatt ?: return operation.complete(Result.failure(BluetoothException(BluetoothException.Code.DISCONNECTED, "The device isn't connected.")))
    current = operation
    val timeout = Runnable {
      if (current === operation) {
        finish(Result.failure(BluetoothException(BluetoothException.Code.TIMEOUT, "${operation.label} got no answer within $OPERATION_TIMEOUT_MS ms.")))
      }
    }
    operation.timeout = timeout
    handler.postDelayed(timeout, OPERATION_TIMEOUT_MS)
    val start = try {
      operation.start(gatt)
    } catch (error: SecurityException) {
      return finish(Result.failure(BluetoothException(BluetoothException.Code.UNAUTHORIZED, "Bluetooth permission was revoked.", cause = error)))
    }
    when (start) {
      GattOperation.Start.STARTED -> {}
      // Finish on a later turn, so a completion that queues more work doesn't recurse.
      GattOperation.Start.DONE -> handler.post { if (current === operation) finish(Result.success(null)) }
      GattOperation.Start.REFUSED -> finish(
        Result.failure(BluetoothException(BluetoothException.Code.OPERATION_FAILED, "Android refused to start ${operation.label.replaceFirstChar(Char::lowercase)}."))
      )
    }
  }

  private fun finish(result: Result<Any?>) {
    val operation = current ?: return
    current = null
    operation.timeout?.let(handler::removeCallbacks)
    operation.complete(result)
    startNext()
  }

  /** Finishes the current operation when a callback belongs to it. */
  private fun answer(kind: GattOperation.Kind, characteristic: BluetoothGattCharacteristic?, status: Int, value: () -> Any?) {
    val operation = current ?: return
    if (operation.kind != kind || (characteristic != null && operation.characteristic !== characteristic)) return
    finish(
      if (status == BluetoothGatt.GATT_SUCCESS) Result.success(value())
      else Result.failure(BluetoothException(BluetoothException.Code.OPERATION_FAILED, "${operation.label} failed.", status))
    )
  }

  private fun find(service: UUID, characteristic: UUID): BluetoothGattCharacteristic {
    val gatt = gatt
    if (phase != Phase.CONNECTED || gatt == null) {
      throw BluetoothException(BluetoothException.Code.DISCONNECTED, "The device isn't connected.")
    }
    if (gatt.services.isEmpty()) {
      throw BluetoothException(BluetoothException.Code.CHARACTERISTIC_NOT_FOUND, "Services haven't been discovered. Call discoverServices first.")
    }
    val found = gatt.getService(service)
      ?: throw BluetoothException(BluetoothException.Code.CHARACTERISTIC_NOT_FOUND, "The device has no service $service.")
    return found.getCharacteristic(characteristic)
      ?: throw BluetoothException(BluetoothException.Code.CHARACTERISTIC_NOT_FOUND, "Service $service has no characteristic $characteristic.")
  }

  private fun key(characteristic: BluetoothGattCharacteristic) = "${characteristic.service.uuid}/${characteristic.uuid}"

  private fun characteristic(key: String) =
    gatt?.services?.asSequence()?.flatMap { it.characteristics.asSequence() }?.firstOrNull { key(it) == key }

  private fun notify(characteristic: BluetoothGattCharacteristic, value: ByteArray) {
    listeners[key(characteristic)]?.values?.toList()?.forEach { it.onValue(value) }
  }

  // Callbacks, on the handler thread.

  private val callback = object : BluetoothGattCallback() {
    override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
      if (gatt !== this@GattLink.gatt) return
      if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
        if (phase != Phase.CONNECTING) return
        phase = Phase.CONNECTED
        finishConnecting(Result.success(connectedDevice))
        return
      }
      if (phase == Phase.CONNECTING) {
        close()
        // 133 (GATT_ERROR) is Android's catch-all: out of range, or the stack gave up.
        finishConnecting(Result.failure(BluetoothException(BluetoothException.Code.CONNECTION_FAILED, "The device didn't connect.", status)))
        return
      }
      if (newState == BluetoothProfile.STATE_DISCONNECTED) {
        val error = if (status == BluetoothGatt.GATT_SUCCESS) null else " (status $status)"
        closeAfterDisconnect(if (phase == Phase.DISCONNECTING) null else "[${BluetoothException.Code.DISCONNECTED.value}] The link dropped${error ?: ""}.")
      }
    }

    override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
      answer(GattOperation.Kind.DISCOVER, null, status) { gatt.services.map { it.toGattService() }.toTypedArray() }
    }

    override fun onCharacteristicRead(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray, status: Int) {
      answer(GattOperation.Kind.READ, characteristic, status) { value }
    }

    @Deprecated("Android 13 calls the overload with the value.")
    override fun onCharacteristicRead(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
      if (Build.VERSION.SDK_INT >= 33) return
      @Suppress("DEPRECATION")
      answer(GattOperation.Kind.READ, characteristic, status) { characteristic.value ?: ByteArray(0) }
    }

    override fun onCharacteristicWrite(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
      answer(GattOperation.Kind.WRITE, characteristic, status) { null }
    }

    override fun onDescriptorWrite(gatt: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
      answer(GattOperation.Kind.DESCRIPTOR_WRITE, descriptor.characteristic, status) { null }
    }

    override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray) {
      notify(characteristic, value)
    }

    @Deprecated("Android 13 calls the overload with the value.")
    override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
      if (Build.VERSION.SDK_INT >= 33) return
      @Suppress("DEPRECATION")
      notify(characteristic, characteristic.value ?: ByteArray(0))
    }

    override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
      if (status == BluetoothGatt.GATT_SUCCESS) this@GattLink.mtu = mtu
      answer(GattOperation.Kind.MTU, null, status) { mtu }
    }

    // Android 12+: the device changed its services. The old characteristics are stale until they're
    // discovered again, so every listener ends.
    override fun onServiceChanged(gatt: BluetoothGatt) {
      if (gatt !== this@GattLink.gatt) return
      val ended = listeners.values.flatMap { it.values }
      listeners.clear()
      val message = "[${BluetoothException.Code.CHARACTERISTIC_NOT_FOUND.value}] The device changed its services. Discover services again."
      ended.forEach { it.onError(message) }
    }

    override fun onReadRemoteRssi(gatt: BluetoothGatt, rssi: Int, status: Int) {
      answer(GattOperation.Kind.RSSI, null, status) { rssi }
    }
  }

  companion object {
    private const val DEFAULT_MTU = 23
    private const val OPERATION_TIMEOUT_MS = 10_000L
    private const val DISCONNECT_GRACE_MS = 3_000L
    private val CLIENT_CONFIGURATION: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
  }
}
