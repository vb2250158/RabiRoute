package com.rabi.link.assistant

import android.content.Context
import com.rabi.link.recording.RabiAudioRecordRepository
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Read-only projection of the existing recording receipts. */
internal class MobileBackgroundTranscription(private val context: Context) : AutoCloseable {
    private val executor = Executors.newSingleThreadExecutor()
    private val reading = AtomicBoolean()
    @Volatile private var closed = false
    companion object {
        @Volatile private var receiptRevision = -1L
        @Volatile private var recent = "[]"
    }

    fun readRecent(publish: (String) -> Unit) {
        if (closed || !reading.compareAndSet(false, true)) return
        execute(reading) {
            val revision = RabiAudioRecordRepository.revision(context)
            if (revision != receiptRevision) {
                recent = RabiAudioRecordRepository.recentBackgroundTranscripts(context, 12).toString()
                receiptRevision = revision
            }
            publish(recent)
        }
    }

    private fun execute(pending: AtomicBoolean, block: () -> Unit) {
        try {
            executor.execute {
                try { block() }
                finally { pending.set(false) }
            }
        } catch (_: java.util.concurrent.RejectedExecutionException) {
            pending.set(false)
        }
    }

    override fun close() {
        closed = true
        executor.shutdownNow()
    }
}
