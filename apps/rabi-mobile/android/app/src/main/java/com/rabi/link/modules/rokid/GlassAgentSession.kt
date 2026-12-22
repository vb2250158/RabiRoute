package com.rabi.link.modules.rokid

import android.content.Context
import android.os.SystemClock
import com.rabi.link.MobileAgentSync
import com.rabi.link.RabiLinkRelaySettings
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiLinkPc
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import org.json.JSONObject

/** The phone owns polling and event recovery. Keep only the display order, expiry and
 * completion watches for this layout. An unrelated computer's event never renews a row. */
internal class GlassAgentFeed {
    enum class Change { NONE, REFRESHED, ARRIVED }
    val directory = RunningAgentDirectory()
    private var computers = emptyMap<String, RabiLinkPc>()
    private var samples = emptyMap<String, RunningAgentDirectory.Snapshot?>()
    private var state: String? = null

    // Even an empty (idle) result expires. Opening the editor cannot renew that result.
    fun nextExpiry(now: Long): Long? {
        val sample = samples.values.mapNotNull { it?.receivedAt?.plus(RunningAgentDirectory.LEASE) }
            .filter { it > now }.minOrNull()
        return listOfNotNull(sample, directory.nextExpiry).minOrNull()
    }

    fun update(
        running: MobileAgentSync.Running, now: Long,
        reset: (String) -> Unit = {},
        observe: (RabiLinkPc, RunningAgentDirectory.Snapshot, Long) -> Unit = { _, _, _ -> }
    ): Change {
        if (state == running.state && computers.size == running.workers.size &&
            running.workers.all { computers[it.guid]?.id == it.id } &&
            samples.size == running.snapshots.size &&
            running.snapshots.all { (key, sample) -> key in samples && samples[key] === sample }) {
            return Change.NONE
        }
        val next = running.workers.associateBy { it.guid }
        val removed = computers.filter { (owner, old) -> next[owner]?.id != old.id }
        if (removed.isNotEmpty()) {
            // If the last busy computer leaves, the remaining ones may already have
            // confirmed idle. No need to replay their snapshots or wait for another event.
            val remainingIdle = next.isNotEmpty() && running.state == "ready" && next.keys.all { key ->
                val sample = running.snapshots[key]
                sample?.ready == true && sample.rows.isEmpty() && sample.complete.isNotEmpty() &&
                    sample.complete.containsAll(sample.observed.keys)
            }
            for (owner in removed.keys) {
                reset(owner)
                directory.forgetWorker(owner, remainingIdle)
            }
        }
        var arrived = false
        for ((owner, pc) in next) {
            val sample = running.snapshots[owner]
            val same = computers[owner]?.id == pc.id
            if (same && samples[owner] === sample) continue
            val receipt = sample?.receivedAt
            if (sample == null || receipt == null || now - receipt >= RunningAgentDirectory.LEASE) {
                if (same && samples[owner] != null) {
                    directory.unavailable(owner)
                    reset(owner)
                }
                continue
            }
            if (directory.apply(sample)) arrived = true
            observe(pc, sample, receipt)
        }
        computers = next
        samples = running.snapshots
        state = running.state
        directory.expire(now)
        return if (arrived) Change.ARRIVED else Change.REFRESHED
    }

    fun packet(now: Long, advance: Boolean, rows: Int, rotate: Boolean): JSONObject {
        directory.expire(now)
        val partial = computers.isEmpty() || state != "ready" || computers.keys.any { owner ->
            val sample = samples[owner]
            sample?.ready != true || sample.receivedAt == null ||
                now - sample.receivedAt !in 0L until RunningAgentDirectory.LEASE
        }
        return directory.packet(advance, rows, rotate, partial)
    }

    // This hint never travels over the glasses' 1 KiB wire protocol.
    fun preview(now: Long): JSONObject = packet(now, false, 5, false).also { page ->
        if (page.optString("status") == "unknown") page.put("agentSync", when {
            state != "ready" -> state ?: "loading"
            computers.keys.any { it !in samples } -> "loading"
            else -> "unavailable"
        })
    }

    companion object {
        private val fields = listOf("count", "index", "text", "source", "status", "titles", "srcs", "refs", "partial")

        fun writePage(status: JSONObject, page: JSONObject?) {
            // Missing keys remove optional fields from the previous page.
            for (key in fields) status.put(key, page?.opt(key))
        }

        fun editorStatus(raw: String, page: JSONObject, sameAccount: Boolean): String {
            val status = JSONObject(raw)
            if (sameAccount && page.optString("agentSync") != "signedOut") {
                when (status.optString("status")) {
                    "working" -> if (status.optInt("count") > 0) return raw
                    "idle" -> if (status.optInt("count", -1) == 0) return raw
                }
            }
            writePage(status, page)
            return status.put("agentSync", page.opt("agentSync")).toString()
        }
    }
}

/** Exact GETs are only for previously observed turns. A disappearing list entry alone
 * cannot distinguish completion from a partial result or a request for user input. */
internal class GlassAgentSession(
    private val app: Context,
    private var seconds: Int,
    private val emit: (JSONObject) -> Boolean,
    private var rows: Int = 1,
    private var rotate: Boolean = true,
    private var completed: Boolean = false,
    private val onCompletion: (RunningAgentDirectory.Row) -> Unit = {},
    private val onAccountChanged: () -> Unit = {}
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val config = RabiLinkRelaySettings.load(app)
    private val account = RabiLinkRelaySettings.accountId(app)
    private val feed = GlassAgentFeed()
    private val directory get() = feed.directory
    private var reader: GlassDirectoryReader? = null
    private val workers = mutableMapOf<String, Tracker>()
    private val confirmations = Semaphore(1)
    private val frames = AgentFrames()
    private var ticker: Job? = null
    private var subscription: AutoCloseable? = null

    fun current() = scope.isActive && config == RabiLinkRelaySettings.load(app) &&
        account == RabiLinkRelaySettings.accountId(app)

    fun close() {
        scope.cancel()
        subscription?.close()
        subscription = null
        reader?.close()
    }

    fun acknowledge(state: String, count: Int) {
        if (current() && frames.needsSync(state, count)) publish(false, force = true)
    }

    fun configure(rows: Int, rotate: Boolean, seconds: Int, completed: Boolean) {
        if (this.completed != completed) {
            this.completed = completed
            workers.values.forEach { it.completions.notifications = completed }
            if (completed && current()) MobileAgentSync.refreshRunning(app)
        }
        if (this.rows == rows && this.rotate == rotate && this.seconds == seconds) return
        this.rows = rows
        this.rotate = rotate
        this.seconds = seconds
        if (!current()) return
        publish(false, force = true)
        restartTicker()
    }

    // Rotation and CXR lease renewals stay local, even while a computer is slow.
    private fun restartTicker() {
        ticker?.cancel()
        if (!config.configured || seconds <= 0) return
        ticker = scope.launch {
            val period = seconds * 1000L
            var nextPage = SystemClock.elapsedRealtime() + period
            while (isActive && current()) {
                val due = minOf(nextPage, feed.nextExpiry(SystemClock.elapsedRealtime()) ?: Long.MAX_VALUE)
                delay(due - SystemClock.elapsedRealtime())
                if (!current()) break
                val now = SystemClock.elapsedRealtime()
                val advance = now >= nextPage
                if (advance) nextPage = now + period
                publish(advance)
            }
        }
    }

    fun start() {
        restartTicker()
        subscription = MobileAgentSync.observeRunning(app) { running ->
            if (!scope.isActive) return@observeRunning
            if (!current()) {
                onAccountChanged()
                return@observeRunning
            }
            val change = feed.update(running, SystemClock.elapsedRealtime(),
                reset = { workers.remove(it)?.job?.cancel() },
                observe = { pc, sample, received ->
                    workers.getOrPut(pc.guid) { Tracker(pc) }.observe(sample, received)
                })
            if (change == GlassAgentFeed.Change.NONE) return@observeRunning
            if (change == GlassAgentFeed.Change.ARRIVED) restartTicker()
            publish(false)
        }
    }

    private inner class Tracker(val pc: RabiLinkPc) {
        val job = SupervisorJob(scope.coroutineContext.job)
        val completions = GlassCompletions(completed)

        fun observe(sample: RunningAgentDirectory.Snapshot, received: Long) {
            val checks = completions.observe(sample, received)
            if (checks.isNotEmpty()) scope.launch(job) {
                for (watch in checks) confirm(watch)
            }
        }

        private suspend fun confirm(watch: GlassCompletions.Watch) {
            fun active() = completions.current(watch) && current()
            val result = try {
                confirmations.withPermit {
                    if (!active()) return
                    val client = reader ?: GlassDirectoryReader(app, config).also { reader = it }
                    runInterruptible(Dispatchers.IO) {
                        val reply = client.get(pc, watch.path())
                        if (reply.statusCode != 200) throw RequestFailed(reply.statusCode)
                        check(reply.body.size in 1..2_097_152)
                        JSONObject(String(reply.body, Charsets.UTF_8))
                    }
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                if (com.rabi.link.BuildConfig.DEBUG) {
                    val status = (error as? RequestFailed)?.status ?: (error as? RabiHttpException)?.statusCode ?: 0
                    val frame = error.stackTrace.firstOrNull { it.className.startsWith("com.rabi") }
                    android.util.Log.w("RabiWidgets", "Agent completion failed: ${error.javaClass.simpleName} status=$status at ${frame?.fileName}:${frame?.lineNumber}")
                }
                null
            }
            currentCoroutineContext().ensureActive()
            if (!active()) return
            val before = directory.changes
            val size = directory.size
            val finished = completions.confirm(watch, result, SystemClock.elapsedRealtime(), directory)
            if (directory.size > size) restartTicker()
            if (directory.changes != before) publish(false)
            finished?.let(onCompletion)
        }
    }

    private fun publish(advance: Boolean, force: Boolean = false) {
        if (seconds == 0) return
        val now = SystemClock.elapsedRealtime()
        val packet = feed.packet(now, advance, rows, rotate)
        frames.send(packet, directory.changes, now, force, emit)
    }

    private class RequestFailed(val status: Int) : Exception()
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
