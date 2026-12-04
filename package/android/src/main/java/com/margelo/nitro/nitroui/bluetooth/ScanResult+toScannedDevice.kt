package com.margelo.nitro.nitroui.bluetooth

import android.annotation.SuppressLint
import android.bluetooth.le.ScanResult
import com.margelo.nitro.core.ArrayBuffer

/**
 * A scan result in the shape iOS reports: manufacturer data starts with the
 * 16-bit company ID, little-endian, as it does over the air.
 */
@SuppressLint("MissingPermission")
internal fun ScanResult.toScannedDevice(): ScannedDevice {
  val record = scanRecord
  val manufacturer = record?.manufacturerSpecificData?.takeIf { it.size() > 0 }?.let { data ->
    val company = data.keyAt(0)
    byteArrayOf((company and 0xff).toByte(), ((company shr 8) and 0xff).toByte()) + data.valueAt(0)
  }
  // The cached name needs BLUETOOTH_CONNECT from Android 12; the advertised one doesn't.
  val cachedName = try {
    device.name
  } catch (_: SecurityException) {
    null
  }
  return ScannedDevice(
    id = device.address,
    name = record?.deviceName ?: cachedName,
    rssi = rssi.toDouble(),
    serviceUUIDs = record?.serviceUuids?.map { it.uuid.toString().lowercase() }?.toTypedArray() ?: emptyArray(),
    manufacturerData = manufacturer?.let(ArrayBuffer::copy),
    isConnectable = isConnectable
  )
}
