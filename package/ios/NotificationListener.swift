internal import Foundation

/// One `addNotificationListener` on a characteristic.
struct NotificationListener {
  let onValue: (Data) -> Void
  let onError: (String) -> Void
}
