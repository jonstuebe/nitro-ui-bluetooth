package com.margelo.nitro.nitroui.bluetooth

import android.bluetooth.BluetoothAdapter

/** `BluetoothAdapter.STATE_*`, as react-native-ble-plx maps it: turning on or off is `resetting`. */
internal fun AdapterState.Companion.fromAdapterState(state: Int): AdapterState = when (state) {
  BluetoothAdapter.STATE_ON -> AdapterState.POWEREDON
  BluetoothAdapter.STATE_OFF -> AdapterState.POWEREDOFF
  BluetoothAdapter.STATE_TURNING_ON, BluetoothAdapter.STATE_TURNING_OFF -> AdapterState.RESETTING
  else -> AdapterState.UNKNOWN
}
