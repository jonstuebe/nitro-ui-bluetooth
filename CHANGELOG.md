# Changelog

## 0.1.0

Initial release.

- Bluetooth Low Energy in the central role on iOS (CoreBluetooth) and Android (`BluetoothLeScanner`, `BluetoothGatt`).
- Adapter state and permission: `getStateAsync`, `addStateListener`, `getPermissionsAsync`, `requestPermissionsAsync`.
- Scanning with service filters and duplicates: `startScan`.
- Connections: `connectAsync`, `disconnectAsync`, `isConnectedAsync`, `addDisconnectListener`, `discoverServicesAsync`.
- Characteristics: `readAsync`, `writeAsync`, `addNotificationListener`.
- Link: `requestMtuAsync`, `readRssiAsync`.
- Typed `BluetoothError` with a `code` union, and UUID and byte helpers.
