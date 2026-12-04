package com.margelo.nitro.nitroui.bluetooth

/**
 * A rejection JavaScript turns into a typed error: its message starts with
 * the code in brackets, `[timeout] …`, and a GATT failure carries the
 * platform's status, `[operation-failed:133] …`.
 */
internal class BluetoothException(code: Code, message: String, status: Int? = null, cause: Throwable? = null) :
  Exception("[${code.value}${if (status == null) "" else ":$status"}] $message", cause) {
  enum class Code(val value: String) {
    UNAUTHORIZED("unauthorized"),
    POWERED_OFF("powered-off"),
    UNSUPPORTED("unsupported"),
    DEVICE_NOT_FOUND("device-not-found"),
    CONNECTION_FAILED("connection-failed"),
    DISCONNECTED("disconnected"),
    TIMEOUT("timeout"),
    CHARACTERISTIC_NOT_FOUND("characteristic-not-found"),
    OPERATION_FAILED("operation-failed")
  }
}
