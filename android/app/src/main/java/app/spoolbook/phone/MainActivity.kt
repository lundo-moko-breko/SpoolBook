package app.spoolbook.phone

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.foundation.isSystemInDarkTheme

/**
 * Mirrors ios/SpoolBook/SpoolBookApp.swift.
 */
class MainActivity : ComponentActivity() {
    private lateinit var bridge: Bridge
    private lateinit var tagReader: TagReader

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        TokenStore.init(applicationContext)
        HubTrust.init(applicationContext)
        HubAddresses.init(applicationContext)
        HubWebStorage.init(applicationContext)
        HubWebStorage.drainPendingDeletes()

        bridge = Bridge(applicationContext)
        tagReader = TagReader(this)
        bridge.tagReader = tagReader
        bridge.openDeepLink(intent?.data)

        setContent {
            val colors = if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme()
            MaterialTheme(colorScheme = colors) {
                SystemBarBackground(forceBlack = bridge.panel != null || bridge.oneShot != null) {
                    ContentView(bridge = bridge)
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        bridge.openDeepLink(intent.data)
    }

    override fun onPause() {
        super.onPause()
        // Release NFC reader mode cleanly if the user switches away mid-scan.
        if (bridge.nfcPrompt != null) {
            bridge.cancelNfc()
        }
    }
}
