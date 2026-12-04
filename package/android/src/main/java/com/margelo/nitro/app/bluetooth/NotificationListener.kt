package com.margelo.nitro.app.bluetooth

/** One `addNotificationListener` on a characteristic. */
internal class NotificationListener(val onValue: (ByteArray) -> Unit, val onError: (String) -> Unit)
