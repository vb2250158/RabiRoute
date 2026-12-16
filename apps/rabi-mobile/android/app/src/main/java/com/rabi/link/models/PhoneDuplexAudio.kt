package com.rabi.link.models

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import com.rabi.link.RabiConversationService
import java.util.ArrayDeque
import java.util.function.Consumer

/** Borrow the assistant's current PCM stream. Releasing the handle never stops the recorder. */
internal fun subscribeDuplexPcm(receive: (ByteArray) -> Unit): AutoCloseable {
    val observer = Consumer(receive)
    RabiConversationService.observeAssistantPcm(observer)
    return AutoCloseable { RabiConversationService.releaseAssistantPcm(observer) }
}

/** Signed mono PCM16LE. A 3:2 interpolator retains phase and incomplete samples between reads. */
internal class PhoneDuplexResampler {
    private var lowByte: Int? = null
    private var first: Int? = null
    private var previous: Int? = null

    fun convert(source: ByteArray): ByteArray {
        val output = ByteArray((source.size + 3) / 4 * 6)
        var cursor = 0
        fun sample(value: Int) {
            output[cursor++] = value.toByte()
            output[cursor++] = (value shr 8).toByte()
        }
        for (byte in source) {
            val low = lowByte
            if (low == null) {
                lowByte = byte.toInt() and 255
                continue
            }
            val b = low or (byte.toInt() shl 8)
            lowByte = null
            val a = first
            if (a == null) {
                first = b
                continue
            }
            val prior = previous ?: a
            sample(prior)
            sample((prior + a * 2) / 3)
            sample((a * 2 + b) / 3)
            previous = b
            first = null
        }
        return if (cursor == output.size) output else output.copyOf(cursor)
    }
}

/** Writes never block the socket, interrupt or close paths. The head counts frames actually played. */
internal interface PhoneDuplexSink : AutoCloseable {
    fun write(bytes: ByteArray, offset: Int): Int
    fun playedFrames(): Long
    fun mute(value: Boolean)
}

internal const val DUPLEX_RATE = 24_000

internal class PhoneDuplexTrack : PhoneDuplexSink {
    private val track: AudioTrack
    init {
        val minimum = AudioTrack.getMinBufferSize(DUPLEX_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        check(minimum > 0)
        track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(DUPLEX_RATE)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
            .setBufferSizeInBytes(maxOf(minimum, DUPLEX_RATE / 5))
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build()
        try {
            check(track.state == AudioTrack.STATE_INITIALIZED)
            track.play()
        } catch (error: Exception) {
            track.release()
            throw error
        }
    }

    override fun write(bytes: ByteArray, offset: Int): Int =
        track.write(bytes, offset, bytes.size - offset, AudioTrack.WRITE_NON_BLOCKING)

    override fun playedFrames() = track.playbackHeadPosition.toLong() and 0xffff_ffffL

    override fun mute(value: Boolean) {
        check(track.setVolume(if (value) 0f else 1f) == AudioTrack.SUCCESS)
    }

    override fun close() {
        try {
            track.pause()
            track.flush()
        } finally { track.release() }
    }
}

/** The model may produce audio faster than real time. Keep one bounded FIFO and one output device. */
internal class PhoneDuplexPlayback(private val create: () -> PhoneDuplexSink) : AutoCloseable {
    data class Part(val itemId: String, val index: Int, val responseId: String)
    data class Cut(val part: Part, val audioEndMs: Int)
    private class Span(val start: Long) { var end = start; var complete = false }

    private val pending = ArrayDeque<ByteArray>()
    private val spans = linkedMapOf<Part, Span>()
    private var offset = 0
    private var frames = 0L
    private var sink: PhoneDuplexSink? = null
    private var muted = false
    val active get() = spans.isNotEmpty()

    fun offer(part: Part, bytes: ByteArray) {
        if (bytes.isEmpty()) return
        require(bytes.size % 2 == 0)
        if (sink == null) {
            sink = create()
            if (muted) sink?.mute(true)
        }
        val span = spans.getOrPut(part) { Span(frames) }
        check(!span.complete && span.end == frames)
        frames += bytes.size / 2
        check(frames - checkNotNull(sink).playedFrames() <= DUPLEX_RATE * 120L)
        span.end = frames
        pending.add(bytes)
    }

    fun end(responseId: String) {
        for ((part, span) in spans) if (part.responseId == responseId) span.complete = true
    }

    fun pump(): Boolean {
        val track = sink ?: return false
        while (pending.isNotEmpty()) {
            val bytes = pending.first()
            val written = track.write(bytes, offset)
            check(written in 0..bytes.size - offset && written % 2 == 0)
            if (written == 0) break
            offset += written
            if (offset == bytes.size) {
                pending.removeFirst()
                offset = 0
            }
        }
        val heard = track.playedFrames()
        spans.values.removeAll { it.complete && it.end <= heard }
        return pending.isNotEmpty() || heard < frames
    }

    fun mute(value: Boolean) {
        muted = value
        sink?.mute(value)
    }

    /** A client-side interruption must also remove all unheard samples from the server context. */
    fun interrupt(): List<Cut> {
        val track = sink ?: return emptyList()
        val heard = track.playedFrames()
        val cuts = spans.mapNotNull { (part, span) ->
            if (span.complete && heard >= span.end) null
            else Cut(part, ((heard.coerceIn(span.start, span.end) - span.start) * 1000 / DUPLEX_RATE).toInt())
        }
        close()
        return cuts
    }

    override fun close() {
        pending.clear()
        spans.clear()
        frames = 0L
        offset = 0
        val track = sink
        sink = null
        track?.close()
    }
}
