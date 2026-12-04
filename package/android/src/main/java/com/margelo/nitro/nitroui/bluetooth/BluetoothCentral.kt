package com.margelo.nitro.nitroui.bluetooth

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Handler
import android.os.HandlerThread
import android.os.ParcelUuid
import androidx.core.content.ContextCompat
import com.margelo.nitro.renderer.AndroidHost
import java.util.UUID

/**
 * The adapter, the scan every `startScan` shares, and the connected devices.
 * Everything here runs on one handler thread, which also receives the GATT
 * callbacks and the adapter's state broadcasts, so none of it needs locks.
 */
@SuppressLint("MissingPermission")
internal class BluetoothCentral(val permissions: BluetoothPermissions) {
  private val thread = HandlerThread("nitroui.bluetooth").apply { start() }
  val handler = Handler(thread.looper)

  private val stateListeners = mutableMapOf<Long, (AdapterState) -> Unit>()
  private val disconnectListeners = mutableMapOf<Long, (DisconnectEvent) -> Unit>()
  private val scans = mutableMapOf<Long, ScanListener>()
  /** The service filter of the scan running now: an empty set for every device. */
  private var runningScan: Set<String>? = null
  private val links = mutableMapOf<String, GattLink>()
  private var receiverRegistered = false
  private var lastState: AdapterState? = null

  // Read lazily: AndroidHost.context throws until the Activity attaches.
  private val context: Context get() = AndroidHost.context.applicationContext
  private val adapter: BluetoothAdapter?
    get() = if (context.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) {
      context.getSystemService(BluetoothManager::class.java)?.adapter
    } else {
      null
    }

  // State

  /**
   * The adapter's power state. The permission is reported separately: from
   * Android 12 reading the state needs none.
   */
  val state: AdapterState
    get() {
      watchAdapter()
      val adapter = adapter ?: return AdapterState.UNSUPPORTED
      return AdapterState.fromAdapterState(adapter.state)
    }

  fun addStateListener(id: Long, listener: (AdapterState) -> Unit) {
    stateListeners[id] = listener
    listener(state)
  }

  fun removeStateListener(id: Long) {
    stateListeners.remove(id)
  }

  /** Registers for the adapter's state broadcasts on first use, delivered on this thread. */
  private fun watchAdapter() {
    if (receiverRegistered) return
    receiverRegistered = true
    ContextCompat.registerReceiver(
      context,
      object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
          adapterChanged(AdapterState.fromAdapterState(intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)))
        }
      },
      IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED),
      null,
      handler,
      ContextCompat.RECEIVER_NOT_EXPORTED
    )
  }

  private fun adapterChanged(state: AdapterState) {
    if (state != AdapterState.POWEREDON) {
      // Scanning stops silently with the radio, and links may not report it in time.
      val message = "[${BluetoothException.Code.POWERED_OFF.value}] Bluetooth was turned off."
      runningScan = null
      val ended = scans.values.filter { it.isActive }
      scans.entries.removeAll { it.value.isActive }
      ended.forEach { it.onError(message) }
      links.values.toList().forEach { it.drop(message) }
    }
    if (state == lastState) return
    lastState = state
    stateListeners.values.toList().forEach { it(state) }
  }

  /** The failure an operation meets before it can start, or null. */
  private fun preflight(scan: Boolean): BluetoothException? {
    val adapter = adapter
      ?: return BluetoothException(BluetoothException.Code.UNSUPPORTED, "This device has no Bluetooth Low Energy.")
    val permitted = if (scan) permissions.canScan else permissions.canConnect
    if (!permitted) {
      return BluetoothException(BluetoothException.Code.UNAUTHORIZED, "Bluetooth permission isn't granted. Request it first.")
    }
    if (adapter.state != BluetoothAdapter.STATE_ON) {
      return BluetoothException(BluetoothException.Code.POWERED_OFF, "Bluetooth is off. Turn it on in Settings or Quick Settings.")
    }
    watchAdapter()
    return null
  }

  // Scanning

  fun startScan(id: Long, scan: ScanListener) {
    preflight(scan = true)?.let { return scan.onError(it.message ?: "") }
    scans[id] = scan
    scan.isActive = true
    updateScan()
  }

  fun stopScan(id: Long) {
    if (scans.remove(id) == null) return
    updateScan()
  }

  /**
   * One system scan for every listener: unfiltered when any listener wants
   * every device, else the union of theirs. Android reports each
   * advertisement, so duplicates are dropped per listener. Restarted only
   * when the filter changes: Android stops delivering results to an app that
   * starts more than five scans in 30 seconds.
   */
  private fun updateScan() {
    val scanner = adapter?.bluetoothLeScanner
    if (scans.isEmpty()) {
      if (runningScan != null) stopSystemScan()
      runningScan = null
      return
    }
    if (scanner == null) return
    val services = if (scans.values.any { it.services.isEmpty() }) emptySet() else scans.values.flatMap { it.services }.toSet()
    if (services == runningScan) return
    if (runningScan != null) stopSystemScan()
    runningScan = services
    val filters = services.map { ScanFilter.Builder().setServiceUuid(ParcelUuid(UUID.fromString(it))).build() }
    val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
    try {
      // No filters means no filtering, which Android also stops when the screen turns off.
      scanner.startScan(filters.ifEmpty { null }, settings, scanCallback)
    } catch (error: SecurityException) {
      scanFailed("[${BluetoothException.Code.UNAUTHORIZED.value}] Bluetooth permission was revoked.")
    }
  }

  private fun stopSystemScan() {
    try {
      adapter?.takeIf { it.state == BluetoothAdapter.STATE_ON }?.bluetoothLeScanner?.stopScan(scanCallback)
    } catch (_: SecurityException) {
      // Revoked: the system stopped it already.
    }
  }

  private fun scanFailed(message: String) {
    runningScan = null
    val ended = scans.values.toList()
    scans.clear()
    ended.forEach { it.onError(message) }
  }

  // Scan callbacks arrive on the main thread.
  private val scanCallback = object : ScanCallback() {
    override fun onScanResult(callbackType: Int, result: ScanResult) {
      val device = result.toScannedDevice()
      handler.post { scans.values.toList().forEach { it.offer(device) } }
    }

    override fun onBatchScanResults(results: MutableList<ScanResult>) {
      results.forEach { onScanResult(ScanSettings.CALLBACK_TYPE_ALL_MATCHES, it) }
    }

    override fun onScanFailed(errorCode: Int) {
      handler.post {
        // 2 (registration failed) is usually the scan throttle, or a stack that needs Bluetooth toggled.
        scanFailed("[${BluetoothException.Code.OPERATION_FAILED.value}:$errorCode] The scan failed to start.")
      }
    }
  }

  // Connections

  fun connect(deviceId: String, timeoutMs: Long, completion: (Result<ConnectedDevice>) -> Unit) {
    preflight(scan = false)?.let { return completion(Result.failure(it)) }
    val adapter = adapter ?: return
    if (!BluetoothAdapter.checkBluetoothAddress(deviceId)) {
      return completion(Result.failure(BluetoothException(BluetoothException.Code.DEVICE_NOT_FOUND, "\"$deviceId\" isn't a Bluetooth address.")))
    }
    links[deviceId]?.let { link ->
      return when (link.phase) {
        GattLink.Phase.CONNECTED -> completion(Result.success(link.connectedDevice))
        GattLink.Phase.CONNECTING -> link.addConnectWaiter(completion)
        else -> completion(Result.failure(BluetoothException(BluetoothException.Code.CONNECTION_FAILED, "The device is disconnecting. Try again once it has.")))
      }
    }
    val link = GattLink(adapter.getRemoteDevice(deviceId), handler, ::closed)
    links[deviceId] = link
    link.connect(context, timeoutMs) { result ->
      if (result.isFailure && links[deviceId] === link) links.remove(deviceId)
      completion(result)
    }
  }

  fun disconnect(deviceId: String, completion: () -> Unit) {
    val link = links[deviceId] ?: return completion()
    link.disconnect(completion)
  }

  fun isConnected(deviceId: String) = links[deviceId]?.phase == GattLink.Phase.CONNECTED

  /** The connected link for a device, or the failure an operation on it meets. */
  fun link(deviceId: String): GattLink {
    val link = links[deviceId]
    if (link == null || link.phase != GattLink.Phase.CONNECTED) {
      throw BluetoothException(BluetoothException.Code.DISCONNECTED, "Device $deviceId isn't connected. Connect to it first.")
    }
    return link
  }

  fun addDisconnectListener(id: Long, listener: (DisconnectEvent) -> Unit) {
    disconnectListeners[id] = listener
  }

  fun removeDisconnectListener(id: Long) {
    disconnectListeners.remove(id)
  }

  private fun closed(link: GattLink, error: String?) {
    if (links[link.id] === link) links.remove(link.id)
    val event = DisconnectEvent(link.id, error)
    disconnectListeners.values.toList().forEach { it(event) }
  }
}
