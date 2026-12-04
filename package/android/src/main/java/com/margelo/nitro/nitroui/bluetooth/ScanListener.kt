package com.margelo.nitro.nitroui.bluetooth

/**
 * One `startScan`. Scans share the adapter's single scan, so each keeps its
 * own filter and, without duplicates, the devices it has already reported.
 */
internal class ScanListener(
  val services: Set<String>,
  allowDuplicates: Boolean,
  val onDevice: (ScannedDevice) -> Unit,
  val onError: (String) -> Unit
) {
  private val seen: MutableSet<String>? = if (allowDuplicates) null else mutableSetOf()

  /** False until permission and power are checked and the scan has started. */
  var isActive = false

  fun offer(device: ScannedDevice) {
    if (!isActive) return
    if (services.isNotEmpty() && device.serviceUUIDs.none(services::contains)) return
    if (seen != null && !seen.add(device.id)) return
    onDevice(device)
  }
}
