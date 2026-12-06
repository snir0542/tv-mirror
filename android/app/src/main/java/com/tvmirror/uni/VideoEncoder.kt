package com.tvmirror.uni

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.os.Bundle
import android.view.Surface

/**
 * H.264 for the TV page from a VirtualDisplay surface: Main profile, a keyframe every
 * 0.5 s, and the last picture repeated when the screen does not change, so frames keep
 * coming. MediaCodec gives Annex-B; the shared code wants AVCC (4-byte lengths), plus
 * the SPS and PPS with every keyframe.
 */
class VideoEncoder(width: Int, height: Int, private val output: (ByteArray, Double, Boolean, ByteArray, ByteArray) -> Unit) {
    private val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
    val surface: Surface
    private var sps = ByteArray(0)
    private var pps = ByteArray(0)
    @Volatile private var running = true

    init {
        try {
            codec.configure(format(width, height, true), null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        } catch (e: Exception) {
            // Some encoders refuse an explicit profile/level; let them choose.
            codec.reset()
            codec.configure(format(width, height, false), null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        }
        surface = codec.createInputSurface()
        codec.start()
        Thread({ drain() }, "tvmirror-video").start()
    }

    private fun format(width: Int, height: Int, withProfile: Boolean): MediaFormat {
        val f = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height)
        f.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
        f.setInteger(MediaFormat.KEY_BIT_RATE, 3_000_000)
        f.setInteger(MediaFormat.KEY_FRAME_RATE, 30)
        f.setFloat(MediaFormat.KEY_I_FRAME_INTERVAL, 0.5f)
        f.setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 1_000_000L / 30)
        f.setInteger(MediaFormat.KEY_PRIORITY, 0)
        if (withProfile) {
            f.setInteger(MediaFormat.KEY_PROFILE, MediaCodecInfo.CodecProfileLevel.AVCProfileMain)
            f.setInteger(MediaFormat.KEY_LEVEL, MediaCodecInfo.CodecProfileLevel.AVCLevel4)
        }
        return f
    }

    private fun drain() {
        val info = MediaCodec.BufferInfo()
        while (running) {
            val index = try { codec.dequeueOutputBuffer(info, 100_000) } catch (e: Exception) { break }
            if (index < 0) continue
            val buffer = codec.getOutputBuffer(index)
            val bytes = ByteArray(info.size)
            if (buffer != null) {
                buffer.position(info.offset)
                buffer.get(bytes, 0, info.size)
            }
            try { codec.releaseOutputBuffer(index, false) } catch (e: Exception) { break }
            if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) {
                for (nal in nalUnits(bytes)) {
                    when (nal[0].toInt() and 31) {
                        7 -> sps = nal
                        8 -> pps = nal
                    }
                }
                continue
            }
            val key = info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0
            var avcc = ByteArray(0)
            for (nal in nalUnits(bytes)) {
                when (nal[0].toInt() and 31) {
                    7 -> sps = nal
                    8 -> pps = nal
                    9, 6 -> {}
                    else -> avcc += lengthPrefixed(nal)
                }
            }
            if (avcc.isNotEmpty()) output(avcc, info.presentationTimeUs / 1e6, key, sps, pps)
        }
    }

    fun requestKeyframe() {
        try {
            codec.setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) })
        } catch (e: Exception) {
        }
    }

    fun setBitrate(bitsPerSecond: Int) {
        try {
            codec.setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, bitsPerSecond) })
        } catch (e: Exception) {
        }
    }

    fun stop() {
        running = false
        try {
            codec.signalEndOfInputStream()
        } catch (e: Exception) {
        }
        try {
            codec.stop()
            codec.release()
        } catch (e: Exception) {
        }
        surface.release()
    }

    companion object {
        /** The NAL units of an Annex-B buffer, without start codes. */
        fun nalUnits(data: ByteArray): List<ByteArray> {
            val starts = ArrayList<IntArray>()
            var i = 0
            while (i + 3 <= data.size) {
                if (data[i].toInt() == 0 && data[i + 1].toInt() == 0 && data[i + 2].toInt() == 1) {
                    val four = i > 0 && data[i - 1].toInt() == 0
                    starts.add(intArrayOf(i + 3, if (four) 4 else 3))
                    i += 3
                } else {
                    i++
                }
            }
            val out = ArrayList<ByteArray>()
            for (k in starts.indices) {
                val begin = starts[k][0]
                var end = if (k + 1 < starts.size) starts[k + 1][0] - starts[k + 1][1] else data.size
                while (end > begin && data[end - 1].toInt() == 0) end--
                if (end > begin) out.add(data.copyOfRange(begin, end))
            }
            return out
        }

        fun lengthPrefixed(nal: ByteArray): ByteArray {
            val n = nal.size
            return byteArrayOf((n ushr 24).toByte(), (n ushr 16).toByte(), (n ushr 8).toByte(), n.toByte()) + nal
        }
    }
}
