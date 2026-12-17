package com.rabi.link.modules.rokid

import android.content.Context
import android.os.SystemClock
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.recording.TargetWorkerIdentity
import com.rabiroute.sdk.RabiHttpException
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
    private val emit: (JSONObject) -> Boolean,
    private var rows: Int = 1,
    private var rotate: Boolean = true,
    private var completed: Boolean = false,
    private val onCompletion: (RunningAgentDirectory.Row) -> Unit = {}
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val config = RabiLinkRelaySettings.load(app)
    private val directory = RunningAgentDirectory()
    private val reader = GlassDirectoryReader(app, config)
    private val workers = linkedMapOf<String, Poll>()
    private val reads = Semaphore(2)
    // Reserve at least one directory slot for running-state updates during a burst of completions.
    private val confirmations = Semaphore(1)
    private val frames = AgentFrames()
    private var ticker: Job? = null
    private var nextSlot = 1

    fun current() = config == RabiLinkRelaySettings.load(app)
    fun refresh() { workers.values.forEach { it.wake.trySend(Unit) } }
    fun close() {
        scope.cancel()
        reader.close()
    }

    fun acknowledge(state: String, count: Int) {
        if (current() && frames.needsSync(state, count)) publish(false, force = true)
    }

    fun configure(rows: Int, rotate: Boolean, seconds: Int, completed: Boolean) {
        if (this.completed != completed) {
            this.completed = completed
            for (worker in workers.values) {
                worker.completions.notifications = completed
                if (completed) worker.wake.trySend(Unit)
            }
        }
        if (this.rows == rows && this.rotate == rotate && this.seconds == seconds) return
        this.rows = rows
        this.rotate = rotate
        this.seconds = seconds
        if (seconds == 0) directory.clear()
        if (!current()) return
        if (seconds > 0 && directory.size == 0) refresh()
        publish(false, force = true)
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
                publish(true)
            }
        }
    }

    fun start() {
        publish(false)
        if (!config.configured) return
        restartTicker()
        scope.launch {
            // A slow roster refresh must not stop reads from known computers.
            var failures = 0
            while (isActive && current()) {
                val online = try {
                    withContext(Dispatchers.IO) { online() }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    report("workers", error)
                    currentCoroutineContext().ensureActive()
                    if (error is RabiHttpException && (error.statusCode == 401 || error.statusCode == 403)) {
                        replaceWorkers(emptyList())
                        directory.clear()
                        publish(false)
                    }
                    null
                }
                if (!current()) break
                if (online != null) {
                    replaceWorkers(online)
                    publish(false)
                }
                failures = if (online.isNullOrEmpty()) failures + 1 else 0
                delay(if (failures == 0) 60_000L else retryDelay(failures))
            }
        }
    }

    private fun replaceWorkers(online: List<RabiLinkPc>) {
        val next = online.associateBy { it.guid.ifBlank { it.id } }
        for ((owner, poll) in workers.toMap()) {
            val pc = next[owner]
            if (pc == null || poll.pc.id != pc.id || poll.pc.name != pc.name) {
                workers.remove(owner)
                poll.job.cancel()
                directory.forgetWorker(owner)
            }
        }
        for ((owner, pc) in next) if (owner !in workers) {
            val poll = Poll(pc, nextSlot++)
            workers[owner] = poll
            poll.job = scope.launch { poll.run() }
        }
    }

    private inner class Poll(val pc: RabiLinkPc, val slot: Int) {
        lateinit var job: Job
        val wake = Channel<Unit>(Channel.CONFLATED)
        var ready = false
        val completions = GlassCompletions(completed)
        private var previousCount = -1
        private var failures = 0

        suspend fun run() {
            while (currentCoroutineContext().isActive && current()) {
                val currentJob = currentCoroutineContext().job
                val started = SystemClock.elapsedRealtime()
                var unsupported = false
                val snapshot = try {
                    reads.withPermit { runInterruptible(Dispatchers.IO) { read(pc, slot, currentJob) } }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Exception) {
                    currentCoroutineContext().ensureActive()
                    unsupported = (error as? RequestFailed)?.status == 404
                    report("directory pc#$slot elapsedMs=" + (SystemClock.elapsedRealtime() - started), error)
                    null
                }
                if (!current()) return
                ready = snapshot?.ready == true
                failures = if (snapshot == null) failures + 1 else 0
                if (snapshot == null) {
                    directory.unavailable(pc.guid.ifBlank { pc.id })
                    completions.clear()
                } else {
                    val received = SystemClock.elapsedRealtime()
                    if (seconds > 0 && directory.apply(snapshot, received)) restartTicker()
                    previousCount = snapshot.rows.size
                    val checks = completions.observe(snapshot, received)
                    if (checks.isNotEmpty()) CoroutineScope(currentCoroutineContext()).launch {
                        for (watch in checks) confirm(watch)
                    }
                }
                publish(false)
                val interval = when {
                    unsupported -> 300_000L
                    failures > 0 -> retryDelay(failures)
                    !ready -> 10_000L
                    previousCount == 0 -> 30_000L
                    else -> 15_000L
                }
                if (unsupported) delay(interval) else withTimeoutOrNull(interval) { wake.receive() }
                delay((started + 5_000L - SystemClock.elapsedRealtime()).coerceAtLeast(0))
                wake.tryReceive()
            }
        }

        private suspend fun confirm(watch: GlassCompletions.Watch) {
            fun active() = completions.current(watch) && current()
            val result = try {
                confirmations.withPermit {
                    reads.withPermit {
                        if (!active()) return
                        runInterruptible(Dispatchers.IO) {
                            val reply = reader.get(pc, watch.path())
                            if (reply.statusCode != 200) throw RequestFailed(reply.statusCode)
                            check(reply.body.size in 1..2_097_152)
                            JSONObject(String(reply.body, Charsets.UTF_8))
                        }
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                report("completion pc#$slot", error)
                null
            }
            currentCoroutineContext().ensureActive()
            if (!active()) return
            val before = directory.changes
            val size = directory.size
            val finished = completions.confirm(watch, result, SystemClock.elapsedRealtime(),
                directory.takeIf { seconds > 0 })
            if (directory.size > size) restartTicker()
            if (directory.changes != before) publish(false)
            finished?.let(onCompletion)
        }

        private fun read(worker: RabiLinkPc, slot: Int, context: Job): RunningAgentDirectory.Snapshot {
            val owner = worker.guid.ifBlank { worker.id }
            var route = ""
            val snapshot = RunningAgentDirectory.load(SystemClock.elapsedRealtime(), owner, worker.name) { offset ->
                context.ensureActive()
                check(current())
                val path = "/api/agent/thread-directory?scope=local&state=running&limit=200&offset=$offset"
                val result = reader.get(worker, path)
                if (result.statusCode != 200) throw RequestFailed(result.statusCode)
                check(result.body.size in 1..2_097_152)
                route = result.transport
                JSONObject(String(result.body, Charsets.UTF_8))
            }
            if (com.rabi.link.BuildConfig.DEBUG && (failures > 0 || previousCount != snapshot.rows.size)) {
                android.util.Log.d("RabiWidgets", "Agent directory pc#$slot via=$route rows=${snapshot.rows.size} ready=${snapshot.ready}")
            }
            return snapshot
        }
    }

    private fun publish(advance: Boolean, force: Boolean = false) {
        if (seconds == 0) return
        val now = SystemClock.elapsedRealtime()
        directory.expire(now)
        val partial = workers.isEmpty() || workers.values.any { !it.ready }
        val packet = directory.packet(advance, rows, rotate, partial)
        frames.send(packet, directory.changes, now, force, emit)
    }

    private fun report(stage: String, error: Exception) {
        if (com.rabi.link.BuildConfig.DEBUG) {
            val status = (error as? RequestFailed)?.status ?: (error as? RabiHttpException)?.statusCode ?: 0
            val frame = error.stackTrace.firstOrNull { it.className.startsWith("com.rabi") }
            android.util.Log.w("RabiWidgets", "Agent $stage failed: ${error.javaClass.simpleName} status=$status at ${frame?.fileName}:${frame?.lineNumber}")
        }
    }

    private class RequestFailed(val status: Int) : Exception()

    private fun online(): List<RabiLinkPc> {
        val preferred = TargetWorkerIdentity.load(app, config.baseUrl, config.token)
        val state = RabiRouteSdk(timeoutMs = 5_000).getMobileState(config.baseUrl, config.token)
        check(state.rawJson.optJSONArray("workers") != null)
        val selected = preferred.ifBlank { state.selectedTargetDeviceId }
        return state.workers.filter { it.online && it.id.isNotBlank() }
            .sortedByDescending { it.id == selected || it.guid == selected }
            .distinctBy { it.guid.ifBlank { it.id } }
    }

    private fun retryDelay(failures: Int) = when (failures) {
        1 -> 5_000L
        2 -> 10_000L
        3 -> 30_000L
        else -> 60_000L
    }
}

/** A local CXR acceptance is not proof of receipt. Reconcile the data at heartbeat,
 * not the drawn count: a display gate is allowed to hide a perfectly valid frame. */
internal class AgentFrames {
    private var lastSent = 0L
    private var lastPacket = ""
    private var sentChanges = 0L
    private var lastState = ""
    private var lastCount = -1

    fun needsSync(state: String, count: Int): Boolean =
        state.isNotEmpty() && lastState.isNotEmpty() && (state != lastState || count != lastCount)

    fun send(packet: JSONObject, changes: Long, now: Long, force: Boolean, emit: (JSONObject) -> Boolean) {
        val raw = packet.toString()
        val changed = changes != sentChanges
        val count = packet.optInt("count")
        if (!force && !changed && lastPacket == raw && (count == 0 || now - lastSent < 15_000)) return
        val status = packet.optString("status")
        if (!emit(packet.put("changed", changed))) {
            lastPacket = ""
            return
        }
        lastPacket = raw
        lastSent = now
        sentChanges = changes
        lastState = status
        lastCount = if (status == "unknown") -1 else count
    }
}
