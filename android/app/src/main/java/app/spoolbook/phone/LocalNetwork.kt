package app.spoolbook.phone

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat

/**
 * From Android 17 on, an app that targets it can't reach addresses on the local network
 * until the person allows it; connections just time out. Older versions don't ask.
 */
object LocalNetwork {
    const val PERMISSION = Manifest.permission.ACCESS_LOCAL_NETWORK
    private const val FIRST_SDK = 37

    fun isDenied(context: Context): Boolean =
        Build.VERSION.SDK_INT >= FIRST_SDK &&
            ContextCompat.checkSelfPermission(context, PERMISSION) != PackageManager.PERMISSION_GRANTED
}
