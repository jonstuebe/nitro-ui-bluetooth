package com.margelo.nitro.nitroui.bluetooth

import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattService

internal fun BluetoothGattService.toGattService() = GattService(
  uuid = uuid.toString().lowercase(),
  isPrimary = type == BluetoothGattService.SERVICE_TYPE_PRIMARY,
  characteristics = characteristics.map { it.toGattCharacteristic() }.toTypedArray()
)

internal fun BluetoothGattCharacteristic.toGattCharacteristic() = GattCharacteristic(
  uuid = uuid.toString().lowercase(),
  properties = CharacteristicProperties(
    isReadable = properties and BluetoothGattCharacteristic.PROPERTY_READ != 0,
    isWritableWithResponse = properties and BluetoothGattCharacteristic.PROPERTY_WRITE != 0,
    isWritableWithoutResponse = properties and BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE != 0,
    isNotifiable = properties and BluetoothGattCharacteristic.PROPERTY_NOTIFY != 0,
    isIndicatable = properties and BluetoothGattCharacteristic.PROPERTY_INDICATE != 0
  )
)
