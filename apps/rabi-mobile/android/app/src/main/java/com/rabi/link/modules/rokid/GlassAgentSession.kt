package com.rabi.link.modules.rokid

import android.content.Context
import android.os.SystemClock
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.recording.TargetWorkerIdentity
import com.rabi.link.transport.RabiBufferedManagerTransport
import com.rabiroute.sdk.RabiLinkPc
import com.rabiroute.sdk.RabiRouteSdk
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import org.json.JSONObject

/** RabiLink ingress sees only the target Manager's local directory. Poll each
 * online computer, not each thread. Never request messages or thread history. */
internal class GlassAgentSession(
    private val app: Context,
    private var seconds: Int,
    private val emit: (JSONObject) -> Unit,
    private var rows: Int = 1,
    private var rotate: Boolean = true
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val wake = Channel<Unit>(Channel.CONFLATED)
    private val config = RabiLinkRelaySettings.load(app)
    private val directory = RunningAgentDirectory()
    private var targets = emptyList<RabiLinkPc>()
    private val reads = Semaphore(2)
    private var refreshTargetAt = 0L
    private var lastSent = 0L
    private var lastPacket = ""
    private var sentChanges = 0L
    private var hasSnapshot = false
    private var ticker: Job? = null

    fun current() = config == RabiLinkRelaySettings.load(app)
    fun refresh() { wake.trySend(Unit) }
    fun close() { scope.cancel() }

    fun configure(rows: Int, rotate: Boolean, seconds: Int) {
        if (this.rows == rows && this.rotate == rotate && this.seconds == seconds) return
        this.rows = rows
        this.rotate = rotate
        this.seconds = seconds
        if (!current()) return
        directory.expire(SystemClock.elapsedRealtime())
        lastPacket = ""
        publish(false)
        restartTicker()
    }

    // Reconfigure local rotation and expiry without interrupting in-flight Manager requests.
    private fun restartTicker() {
        ticker?.cancel()
        if (!config.configured || seconds <= 0) return
        ticker = scope.launch {
            while (isActive && current()) {
                delay(seconds * 1000L)
                if (!current()) break
                directory.expire(SystemClock.elapsedRealtime())
                publish(true)
            }
        }
    }

    fun start() {
        // An unavailable directory must never look like an empty confirmed list.
        publish(false)
        if (!config.configured) return
        restartTicker()
        scope.launch {
            var failures = 0
            // These small read-only snapshots do not need a separate WebRTC handshake.
            val transport = RabiBufferedManagerTransport()
            val cooldown = mutableMapOf<String,Long>()
            while (isActive && current()) {
                val started = SystemClock.elapsedRealtime()
                val workers = try {
                    withContext(Dispatchers.IO) { online(started) }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    report("workers", error)
                    emptyList()
                }
                if (!current()) break
                var successful = 0
                var warming = false
                coroutineScope {
                    for (worker in workers) launch peer@{
                        if ((cooldown[worker.id] ?: 0) > started) return@peer
                        val snapshot = try {
                            reads.withPermit {
                                withContext(Dispatchers.IO) { read(transport, worker) }
                            }
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (error: Exception) {
                            cooldown[worker.id] = SystemClock.elapsedRealtime() +
                                if ((error as? RequestFailed)?.status == 404) 300_000L else 30_000L
                            report("directory", error)
                            return@peer
                        }
                        if (!current()) return@peer
                        successful++
                        warming = warming || !snapshot.ready
                        directory.apply(snapshot)
                        hasSnapshot = true
                        directory.expire(SystemClock.elapsedRealtime())
                        publish(false)
                    }
                }
                if (!current()) break
                failures = if (successful > 0) 0 else failures + 1
                if (successful == 0) {
                    refreshTargetAt = 0L
                    hasSnapshot = false
                }
                directory.expire(SystemClock.elapsedRealtime())
                publish(false)
                val interval = when {
                    failures > 2 -> 60_000L
                    failures > 0 || warming -> 10_000L
                    directory.size == 0 -> 30_000L
                    else -> 15_000L
                }
                withTimeoutOrNull(interval) { wake.receive() }
                // Coalesce bursts of route changes without parallel requests.
                delay((started + 5_000L - SystemClock.elapsedRealtime()).coerceAtLeast(0))
                wake.tryReceive()
            }
        }
    }

    private fun publish(advance: Boolean) {
        val packet = directory.packet(advance, rows, rotate)
        if (!hasSnapshot && directory.size == 0) packet.put("status", "unknown")
        val raw = packet.toString()
        val now = SystemClock.elapsedRealtime()
        val changed = directory.changes != sentChanges
        if (!changed && lastPacket == raw && (directory.size == 0 || now - lastSent < 15_000)) return
        lastPacket = raw
        lastSent = now
        sentChanges = directory.changes
        emit(packet.put("changed", changed))
    }

    private fun report(stage: String, error: Exception) {
        if (com.rabi.link.BuildConfig.DEBUG) {
            val status = (error as? RequestFailed)?.status ?: 0
            val frame = error.stackTrace.firstOrNull { it.className.startsWith("com.rabi") }
            android.util.Log.w("RabiWidgets", "Agent $stage failed: ${error.javaClass.simpleName} status=$status at ${frame?.fileName}:${frame?.lineNumber}")
        }
    }

    private class RequestFailed(val status: Int) : Exception()

    private fun online(now: Long): List<RabiLinkPc> {
        if (now >= refreshTargetAt) {
            val preferred = TargetWorkerIdentity.load(app, config.baseUrl, config.token)
            val state = RabiRouteSdk().getMobileState(config.baseUrl, config.token)
            val selected = preferred.ifBlank { state.selectedTargetDeviceId }
            targets = state.workers.filter { it.online }
                .sortedByDescending { it.id == selected || it.guid == selected }
                .distinctBy { it.guid.ifBlank { it.id } }
            refreshTargetAt = now + 60_000L
        }
        return targets
    }

    private suspend fun read(transport: RabiBufferedManagerTransport, worker: RabiLinkPc): RunningAgentDirectory.Snapshot {
        val job = currentCoroutineContext()
        val owner = worker.guid.ifBlank { worker.id }
        return RunningAgentDirectory.load(SystemClock.elapsedRealtime(), owner, worker.name) { offset ->
            job.ensureActive()
            check(current())
            val path = "/api/agent/thread-directory?scope=local&state=running&limit=200&offset=$offset"
            val result = transport.request(config.baseUrl, config.token, worker, "GET", path,
                mapOf("accept" to "application/json"), ByteArray(0), null, 12000)
            if (result.statusCode != 200) throw RequestFailed(result.statusCode)
            check(result.body.size in 1..2_097_152)
            JSONObject(String(result.body, Charsets.UTF_8))
        }
    }
}
