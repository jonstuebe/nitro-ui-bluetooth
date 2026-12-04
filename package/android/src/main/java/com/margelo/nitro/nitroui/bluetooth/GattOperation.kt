package com.margelo.nitro.nitroui.bluetooth

import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCharacteristic

/**
 * One queued GATT request. Android's GATT client allows a single outstanding
 * request per connection: starting another before the last one's callback
 * makes the call return false (or a busy status) and the request is lost.
 * So `GattLink` runs these one at a time, and matches each callback to the
 * current one by kind and characteristic.
 */
internal class GattOperation(
  val kind: Kind,
  val label: String,
  val characteristic: BluetoothGattCharacteristic?,
  /** Starts the request, saying whether Android accepted it or it's already done. */
  val start: (BluetoothGatt) -> Start,
  val complete: (Result<Any?>) -> Unit
) {
  enum class Kind { DISCOVER, READ, WRITE, DESCRIPTOR_WRITE, MTU, RSSI }
  enum class Start { STARTED, DONE, REFUSED }

  var timeout: Runnable? = null
}
