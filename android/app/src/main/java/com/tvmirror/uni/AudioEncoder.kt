package com.tvmirror.uni

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.projection.MediaProjection

/**
 * Other apps' audio (Android 10+ playback capture) to AAC-LC, 48 kHz stereo: one raw AAC
 * frame (1024 samples) at a time, with its System.nanoTime-based host time. Throws when
 * RECORD_AUDIO was not granted.
 */
@SuppressLint("MissingPermission")
class AudioEncoder(projection: MediaProjection, private val output: (ByteArray, Double) -> Unit) {
    private val record: AudioRecord
    private val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
    @Volatile private var running = true

    init {
        val capture = AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .build()
        val pcm = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(48000)
            .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
            .build()
        val minimum = AudioRecord.getMinBufferSize(48000, AudioFormat.CHANNEL_IN_STEREO, AudioFormat.ENCODING_PCM_16BIT)
        record = AudioRecord.Builder()
            .setAudioFormat(pcm)
            .setBufferSizeInBytes(maxOf(minimum, 48000 * 4 / 5))
            .setAudioPlaybackCaptureConfig(capture)
            .build()
        val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, 48000, 2)
        format.setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
        format.setInteger(MediaFormat.KEY_BIT_RATE, 128_000)
        format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
        codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        codec.start()
        record.startRecording()
        Thread({ feed() }, "tvmirror-audio-in").start()
        Thread({ drain() }, "tvmirror-audio-out").start()
    }

    /** PCM in 1024-sample chunks (21.3 ms), stamped with when they were captured. */
    private fun feed() {
        val chunk = ByteArray(1024 * 4)
        while (running) {
            var filled = 0
            while (running && filled < chunk.size) {
                val n = record.read(chunk, filled, chunk.size - filled)
                if (n <= 0) break
                filled += n
            }
            if (!running || filled == 0) continue
            val endNs = System.nanoTime()
            val startUs = (endNs - filled / 4 * 1_000_000_000L / 48000) / 1000
            try {
                val index = codec.dequeueInputBuffer(100_000)
                if (index < 0) continue
                val buffer = codec.getInputBuffer(index) ?: continue
                buffer.clear()
                buffer.put(chunk, 0, filled)
                codec.queueInputBuffer(index, 0, filled, startUs, 0)
            } catch (e: Exception) {
                break
            }
        }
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
            if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0 || bytes.isEmpty()) continue
            output(bytes, info.presentationTimeUs / 1e6)
        }
    }

    fun stop() {
        running = false
        try {
            record.stop()
            record.release()
        } catch (e: Exception) {
        }
        try {
            codec.stop()
            codec.release()
        } catch (e: Exception) {
        }
    }
}
