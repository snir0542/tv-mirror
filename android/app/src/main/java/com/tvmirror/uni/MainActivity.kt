package com.tvmirror.uni

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.core.content.ContextCompat

/**
 * Hosts the Uni screen (UniContent, generated from src/screen.tsx). Its mirror button
 * calls uniStartMirroring: permissions for app audio and the notification, then the
 * system's screen-capture consent, then MirrorService.
 */
class MainActivity : ComponentActivity() {
    private val consent = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            val intent = Intent(this, MirrorService::class.java)
                .putExtra(MirrorService.EXTRA_CODE, result.resultCode)
                .putExtra(MirrorService.EXTRA_DATA, data)
            ContextCompat.startForegroundService(this, intent)
        }
    }

    private val permissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        val manager = getSystemService(MediaProjectionManager::class.java)
        consent.launch(manager.createScreenCaptureIntent())
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        uniContext = applicationContext
        uniStartMirroring = {
            val wanted = mutableListOf(Manifest.permission.RECORD_AUDIO)
            if (Build.VERSION.SDK_INT >= 33) wanted.add(Manifest.permission.POST_NOTIFICATIONS)
            permissions.launch(wanted.toTypedArray())
        }
        uniStopMirroring = {
            startService(Intent(this, MirrorService::class.java).setAction(MirrorService.ACTION_STOP))
        }
        setContent {
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    UniContent()
                }
            }
        }
    }
}
