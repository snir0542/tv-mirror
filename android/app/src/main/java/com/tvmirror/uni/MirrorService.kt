package com.tvmirror.uni

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.IBinder
import android.widget.Toast

/**
 * Screen capture while mirroring: a foreground service of type mediaProjection. It encodes
 * the screen and app audio and hands the frames to the shared code (mirrorStart /
 * mirrorVideo / mirrorAudio, generated from src/mirror.ts) on the main thread.
 */
class MirrorService : Service() {
    companion object {
        const val EXTRA_CODE = "code"
        const val EXTRA_DATA = "data"
        const val ACTION_STOP = "com.tvmirror.uni.STOP"
        private const val CHANNEL = "mirroring"
        private const val WIDTH = 1920
        private const val HEIGHT = 1080
    }

    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var video: VideoEncoder? = null
    private var audio: AudioEncoder? = null
    private var stopping = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            end(null)
            return START_NOT_STICKY
        }
        // Android 14+: the service must be in the foreground before it gets the projection.
        startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        val code = intent?.getIntExtra(EXTRA_CODE, 0) ?: 0
        val data: Intent? = if (Build.VERSION.SDK_INT >= 33) {
            intent?.getParcelableExtra(EXTRA_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION") intent?.getParcelableExtra(EXTRA_DATA)
        }
        if (data == null) {
            end(null)
            return START_NOT_STICKY
        }
        val manager = getSystemService(MediaProjectionManager::class.java)
        val p = manager.getMediaProjection(code, data)
        projection = p
        p.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                uniMain.post { end(null) }
            }
        }, uniMain)
        start(p)
        return START_NOT_STICKY
    }

    private fun start(p: MediaProjection) {
        uniContext = applicationContext
        val v = VideoEncoder(WIDTH, HEIGHT) { data, host, key, sps, pps ->
            uniMain.post { mirrorVideo(data, host, key, sps, pps) }
        }
        video = v
        display = p.createVirtualDisplay(
            "tv-mirror", WIDTH, HEIGHT, resources.displayMetrics.densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, v.surface, null, null,
        )
        // App audio needs RECORD_AUDIO; without it the TV gets silence.
        audio = try {
            AudioEncoder(p) { frame, host -> uniMain.post { mirrorAudio(frame, host) } }
        } catch (e: Exception) {
            logLine("no app audio: " + e)
            null
        }
        uniKeyframeHook = { v.requestKeyframe() }
        uniBitrateHook = { bps -> v.setBitrate(bps.toInt()) }
        uniFinishHook = { message -> end(message) }
        uniMirroring.value = true
        mirrorStart(WIDTH.toDouble(), HEIGHT.toDouble(), true)
    }

    /** Stops everything; shows `message` when the shared code ended the session. */
    private fun end(message: String?) {
        if (stopping) return
        stopping = true
        mirrorStop()
        video?.stop()
        audio?.stop()
        display?.release()
        projection?.stop()
        video = null
        audio = null
        display = null
        projection = null
        uniMirroring.value = false
        if (message != null) Toast.makeText(this, message, Toast.LENGTH_LONG).show()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        end(null)
        super.onDestroy()
    }

    private fun notification(): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "TV Mirror", NotificationManager.IMPORTANCE_LOW))
        return Notification.Builder(this, CHANNEL)
            .setContentTitle("TV Mirror")
            .setContentText("משקף את המסך לטלוויזיה")
            .setSmallIcon(android.R.drawable.ic_menu_upload)
            .setOngoing(true)
            .build()
    }
}
