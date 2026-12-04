package com.margelo.nitro.nitroui.bluetooth

/** One `addNotificationListener` on a characteristic. */
internal class NotificationListener(val onValue: (ByteArray) -> Unit, val onError: (String) -> Unit)
