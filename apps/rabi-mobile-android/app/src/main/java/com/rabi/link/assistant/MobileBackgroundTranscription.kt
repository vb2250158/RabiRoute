package com.rabi.link.assistant

import android.content.Context
import android.os.SystemClock
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.recording.RabiAudioRecordRepository
import com.rabi.link.transport.AsrDirectory
import com.rabi.link.transport.RabiSpeechTunnel
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Read-only projection of the existing recording receipts and selected ASR worker. */
internal class MobileBackgroundTranscription(private val context: Context) : AutoCloseable {
    private val executor = Executors.newSingleThreadExecutor()
    private val reading = AtomicBoolean()
    private val probing = AtomicBoolean()
    @Volatile private var probe: Probe? = null
    @Volatile private var closed = false
    private var receiptRevision = -1L
    private var recent = "[]"

    private data class Probe(val scope: String, val expiresAt: Long, val phase: String)

    fun status(): String {
        val relay = RabiLinkRelaySettings.load(context)
        if (!relay.configured) return "error"
        val scope = AsrDirectory.accountIdentity(relay.baseUrl, relay.token)
        val last = probe?.takeIf { it.scope == scope }
        if (!closed && (last == null || last.expiresAt <= SystemClock.elapsedRealtime()) && probing.compareAndSet(false, true)) {
            execute(probing) {
                val ready = runCatching {
                    AsrDirectory.load(context, relay).workers.filter { it.online }.any { worker ->
                        runCatching {
                            RabiSpeechTunnel(context, relay, worker).use { tunnel ->
                                val response = tunnel.request("GET", "/v1/models", "", ByteArray(0), 5000)
                                if (response.status != 200) return@use false
                                val models = JSONObject(response.body.toString(Charsets.UTF_8)).getJSONArray("data")
                                (0 until models.length()).any { index ->
                                    val model = models.getJSONObject(index)
                                    model.optString("capability") == "asr" && model.optBoolean("available")
                                }
                            }
                        }.getOrDefault(false)
                    }
                }.getOrDefault(false)
                probe = Probe(scope, SystemClock.elapsedRealtime() + 25_000, if (ready) "active" else "error")
            }
        }
        return last?.takeIf { it.expiresAt + 8000L > SystemClock.elapsedRealtime() }?.phase ?: "starting"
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
