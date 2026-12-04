package com.margelo.nitro.nitroui.bluetooth

import android.Manifest
import android.content.Context
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.activity.result.contract.ActivityResultContracts
import androidx.fragment.app.FragmentActivity
import com.margelo.nitro.renderer.AndroidHost
import java.util.UUID

/**
 * Bluetooth's runtime permissions, requested the way the Permissions module
 * does: the Activity's result registry with `RequestMultiplePermissions`,
 * and "don't ask again" inferred from the rationale flag, kept in
 * SharedPreferences.
 *
 * Android 12+ needs `BLUETOOTH_SCAN` (declared `neverForLocation`) and
 * `BLUETOOTH_CONNECT`. Before that, `BLUETOOTH` and `BLUETOOTH_ADMIN` are
 * granted at install, and scanning needs fine location.
 */
internal class BluetoothPermissions {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var pending: ((NativePermissionResponse) -> Unit)? = null

  // Read lazily: AndroidHost.context throws until the Activity attaches.
  private val context: Context get() = AndroidHost.context.applicationContext
  private val prefs: SharedPreferences get() = context.getSharedPreferences("nitroui.bluetooth.permissions", Context.MODE_PRIVATE)
  private val activity: FragmentActivity?
    get() = try {
      AndroidHost.activity
    } catch (_: IllegalStateException) {
      null
    }

  val required: List<String>
    get() = if (Build.VERSION.SDK_INT >= 31) {
      listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
    } else {
      listOf(Manifest.permission.ACCESS_FINE_LOCATION)
    }

  fun isGranted(permission: String) = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

  /** Scanning: `BLUETOOTH_SCAN` from Android 12, fine location before. */
  val canScan: Boolean
    get() = isGranted(if (Build.VERSION.SDK_INT >= 31) Manifest.permission.BLUETOOTH_SCAN else Manifest.permission.ACCESS_FINE_LOCATION)

  /** Connecting and GATT: `BLUETOOTH_CONNECT` from Android 12, nothing extra before. */
  val canConnect: Boolean
    get() = Build.VERSION.SDK_INT < 31 || isGranted(Manifest.permission.BLUETOOTH_CONNECT)

  fun response(): NativePermissionResponse {
    val missing = required.filterNot(::isGranted)
    if (missing.isEmpty()) return NativePermissionResponse(PermissionStatus.GRANTED, true)
    val activity = activity
    val rationale = { permission: String -> activity?.shouldShowRequestPermissionRationale(permission) ?: false }
    // A rationale means the system will prompt again, whatever we recorded.
    val blocked = missing.any { prefs.getString(it, null) == BLOCKED && !rationale(it) }
    val denied = missing.any { rationale(it) || prefs.getString(it, null) != null }
    return when {
      blocked -> NativePermissionResponse(PermissionStatus.DENIED, false)
      denied -> NativePermissionResponse(PermissionStatus.DENIED, true)
      else -> NativePermissionResponse(PermissionStatus.UNDETERMINED, true)
    }
  }

  /** Shows the system dialog on the main thread and calls back with the state after it. */
  fun request(completion: (Result<NativePermissionResponse>) -> Unit) {
    mainHandler.post {
      val missing = required.filterNot(::isGranted)
      if (missing.isEmpty()) return@post completion(Result.success(response()))
      val undeclared = missing.filterNot(declared()::contains)
      if (undeclared.isNotEmpty()) {
        // Android denies an undeclared permission without showing anything.
        return@post completion(Result.failure(
          BluetoothException(BluetoothException.Code.UNAUTHORIZED, "AndroidManifest.xml doesn't declare ${undeclared.joinToString()}.")
        ))
      }
      if (pending != null) {
        return@post completion(Result.failure(
          BluetoothException(BluetoothException.Code.OPERATION_FAILED, "A Bluetooth permission request is already open.")
        ))
      }
      val activity = activity ?: return@post completion(Result.failure(
        BluetoothException(BluetoothException.Code.OPERATION_FAILED, "There's no screen to show the permission dialog over.")
      ))
      val rationaleBefore = missing.associateWith(activity::shouldShowRequestPermissionRationale)
      pending = { completion(Result.success(it)) }
      try {
        lateinit var unregister: () -> Unit
        val launcher = activity.activityResultRegistry.register(
          "nitroui.bluetooth.permissions.${UUID.randomUUID()}",
          ActivityResultContracts.RequestMultiplePermissions()
        ) { results ->
          unregister()
          // An empty result means the request was interrupted, not answered.
          if (results.isNotEmpty()) record(missing, rationaleBefore)
          val done = pending
          pending = null
          done?.invoke(response())
        }
        unregister = launcher::unregister
        launcher.launch(missing.toTypedArray())
      } catch (error: RuntimeException) {
        pending = null
        completion(Result.failure(error))
      }
    }
  }

  /** Remembers which permissions this answer left denied, or blocked. */
  private fun record(permissions: List<String>, rationaleBefore: Map<String, Boolean>) {
    val activity = activity
    val editor = prefs.edit()
    for (permission in permissions) {
      val before = prefs.getString(permission, null)
      val rationaleAfter = activity?.shouldShowRequestPermissionRationale(permission) ?: false
      when {
        isGranted(permission) -> editor.remove(permission)
        rationaleAfter -> editor.putString(permission, DENIED)
        rationaleBefore[permission] == true || before != null -> editor.putString(permission, BLOCKED)
        // Neither: the dialog was dismissed, which doesn't count as an answer.
        else -> {}
      }
    }
    editor.apply()
  }

  private fun declared(): Set<String> {
    val info = if (Build.VERSION.SDK_INT >= 33) {
      context.packageManager.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(PackageManager.GET_PERMISSIONS.toLong()))
    } else {
      @Suppress("DEPRECATION")
      context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS)
    }
    return info.requestedPermissions?.toSet() ?: emptySet()
  }

  private companion object {
    const val DENIED = "denied"
    const val BLOCKED = "blocked"
  }
}
