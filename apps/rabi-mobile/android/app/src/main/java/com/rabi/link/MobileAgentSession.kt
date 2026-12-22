package com.rabi.link

import com.rabi.link.MobileAgentDirectory.Endpoint
import com.rabi.link.MobileAgentDirectory.Snapshot
import com.rabi.link.modules.rokid.RunningAgentDirectory
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiLinkPc
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import org.json.JSONArray

/** One signed-in connection. State changes are serialized on Main. IO never waits for a visible page. */
internal class MobileAgentSession(
    private val source: MobileAgentSource,
    private val changed: () -> Unit,
    dispatcher: CoroutineDispatcher = Dispatchers.Main.immediate
) : AutoCloseable {
    val eventScope get() = source.eventScope
    val relay get() = source.relay
    val account get() = source.account
    private val jobs = CoroutineScope(SupervisorJob() + dispatcher)
    private val slots = Semaphore(3)
    private val streams = Semaphore(4)
    // An address change or a brief absence from the roster does not install a missing API.
    // Keep the negative result scoped to this account and stable PC identity, never to a socket.
    private data class MissingApi(val retryAt: Long, val capabilities: Set<String>)
    private val missingApis = mutableMapOf<String, MissingApi>()
    private fun RabiLinkPc.capabilities(): Set<String> {
        val list = rawJson.optJSONArray("capabilities") ?: return emptySet()
        return (0 until list.length()).mapNotNull { list.opt(it) as? String }.toSet()
    }
    private val rosterWake = Channel<Unit>(Channel.CONFLATED)
    private val phoneWake = Channel<Unit>(Channel.CONFLATED)
    private var watching = false
    private var rosterAt = 0L
    private var rosterRecovery = false
    private var rosterFailure = false
    private var networkAvailable = true
    private var rosterEpoch = 0L
    private var cacheWrite: Job? = null
    private var expire: Job? = null
    private var cacheRevision = 0L
    val computers = linkedMapOf<String, Computer>()
    var roster: Map<String, RabiLinkPc>? = null
        private set
    var phone: Endpoint? = null
        private set
    var notice = ""
        private set
    var phoneIssue = ""
        private set
    var receivedRelay = false
        private set
    var readPhone = false
        private set
    var home = JSONArray()
        private set

    @Volatile private var closed = false
    fun current() = !closed && source.current()

    fun start() {
        jobs.launch {
            val cached = withContext(Dispatchers.IO) {
                MobileAgentPreview.decode(source.recent(), source.scope, System.currentTimeMillis())
            }
            if (!current()) return@launch
            cached.forEach { entry ->
                computers[entry.key] = Computer(entry.key, entry.name).apply { preview = entry }
            }
            if (!networkAvailable) computers.values.forEach { it.disconnect() }
            publish()
            rosterLoop()
        }
        jobs.launch {
            while (isActive && current()) {
                val result = runCatching { withContext(Dispatchers.IO) {
                    source.phone()
                } }
                ensureActive()
                if (!current()) return@launch
                readPhone = true
                phone = result.getOrNull()
                phoneIssue = if (result.isFailure) "本机会话读取失败，请重试。" else ""
                publish()
                phoneWake.receive()
            }
        }
    }

    fun refreshPhone() { phoneWake.trySend(Unit) }

    fun connectivity(available: Boolean) {
        if (networkAvailable == available) return
        networkAvailable = available
        if (!available) {
            source.markUnconfirmed()
            computers.values.forEach { it.disconnect() }
            roster = null
            notice = "手机网络已断开，恢复后会自动同步。"
            receivedRelay = true
            rosterFailure = true
            publish(save = computers.isNotEmpty())
        }
        refreshRoster(invalidated = true)
    }

    private var rosterInvalidated = false
    fun refreshRoster(invalidated: Boolean = false, recheck: Boolean = false) {
        if (invalidated) {
            source.invalidate()
            rosterEpoch++
        }
        rosterInvalidated = rosterInvalidated || recheck
        rosterWake.trySend(Unit)
    }

    fun foreground() {
        publish()
        if (!receivedRelay) return
        val now = source.elapsed()
        if (now - rosterAt >= 15_000 || rosterFailure) refreshRoster()
        for (node in computers.values) {
            if (node.needsForegroundRead(now)) node.wake()
        }
    }

    fun watchRunning(active: Boolean) {
        if (watching == active) return
        watching = active
        if (active) computers.values.forEach { it.ensureRunning() }
    }

    fun invalidate(workerId: String? = null) {
        val targets = computers.values.filter { it.online && (workerId == null || it.worker?.id == workerId) }
        if (workerId != null && targets.isEmpty()) refreshRoster()
        targets.forEach { it.wake(invalidate = true) }
    }

    fun refresh() {
        refreshPhone()
        refreshRoster(invalidated = true)
        computers.values.forEach { it.wake(invalidate = true, manual = true) }
    }

    fun running(): MobileAgentSync.Running {
        val online = computers.values.filter { it.online }
        val results = online.filter { it.runningChecked }.associate { it.worker!!.guid to it.running }
        val state = when {
            !receivedRelay -> "loading"
            results.values.any { it != null } -> "ready"
            rosterFailure -> "unavailable"
            online.isEmpty() -> "offline"
            results.size < online.size -> "loading"
            else -> "unavailable"
        }
        return MobileAgentSync.Running(online.mapNotNull { it.worker }, results, state)
    }

    private fun publish(save: Boolean = false) {
        if (!current()) return
        val entries = computers.values.mapNotNull { it.preview }
        val now = System.currentTimeMillis()
        val confirmed = computers.values.filter { it.live }.mapTo(hashSetOf()) { it.key }
        home = MobileAgentPreview.home(entries, phone, confirmed, now)
        // A blocked renewal must never let a stale task keep its live badge. This deadline
        // only redraws local state. Network reads remain owned by the event and recovery loop.
        expire?.cancel()
        val next = computers.values.mapNotNull { it.nextExpiry(now) }.minOrNull()
        if (next != null) expire = jobs.launch { delay(next); publish() }
        changed()
        if (!save) return
        // Coalesce independent computer arrivals. Never let an older serialization win on disk.
        cacheRevision++
        if (cacheWrite?.isActive == true) return
        cacheWrite = jobs.launch {
            do {
                val revision = cacheRevision
                val snapshots = computers.values.mapNotNull { it.preview }
                val encoded = withContext(Dispatchers.Default) { MobileAgentPreview.encode(source.scope, snapshots) }
                if (!current()) return@launch
                if (revision == cacheRevision) source.save(encoded)
            } while (revision != cacheRevision)
        }
    }

    private suspend fun rosterLoop() {
        var failures = 0
        while (currentCoroutineContext().isActive && current()) {
            while (!networkAvailable) rosterWake.receive()
            val epoch = rosterEpoch
            rosterWake.tryReceive()
            val result = runCatching { withContext(Dispatchers.IO) { source.workers() } }
            currentCoroutineContext().ensureActive()
            if (!current()) return
            if (epoch != rosterEpoch) {
                if (!networkAvailable) source.markUnconfirmed()
                continue
            }
            receivedRelay = true
            rosterAt = source.elapsed()
            rosterRecovery = rosterFailure || rosterInvalidated
            rosterInvalidated = false
            rosterFailure = result.isFailure
            result.onSuccess { workers ->
                failures = 0
                notice = ""
                val ids = workers.groupingBy { it.id }.eachCount()
                val guids = workers.groupingBy { it.guid }.eachCount()
                val next = linkedMapOf<String, Computer>()
                for (worker in workers) {
                    if (worker.id.isBlank() || worker.guid.isBlank() || ids[worker.id] != 1 || guids[worker.guid] != 1) continue
                    val key = MobileAgentDirectory.key(worker.id, worker.guid)
                    val node = computers[key] ?: Computer(key, worker.name)
                    node.name = worker.name.ifBlank { worker.id }
                    next[key] = node
                }
                val removed = computers.keys - next.keys
                removed.forEach { computers[it]?.stop() }
                missingApis.entries.removeAll { (key, api) -> key !in next && api.retryAt <= rosterAt }
                val oldSize = computers.size
                computers.clear()
                computers.putAll(next)
                workers.forEach { worker ->
                    val node = computers[MobileAgentDirectory.key(worker.id, worker.guid)] ?: return@forEach
                    node.attach(worker)
                }
                roster = computers.values.mapNotNull { it.worker }.associateBy { it.id }
                publish(save = removed.isNotEmpty() || oldSize != next.size || next.values.any { !it.online })
            }.onFailure { error ->
                failures++
                roster = null
                if (error.denied()) {
                    computers.values.forEach { it.stop() }
                    computers.clear()
                    source.forget()
                    notice = "设备授权已失效，请重新登录。"
                    publish(save = true)
                } else {
                    // A roster failure does not invalidate a working authenticated PC connection.
                    source.markUnconfirmed()
                    notice = "暂时无法更新电脑列表。"
                    publish()
                }
            }
            val delayMs = if (failures > 0) retry(failures) else 60_000L
            withTimeoutOrNull(delayMs) { rosterWake.receive() }
            delay(300)
            rosterWake.tryReceive()
        }
    }

    inner class Computer(val key: String, var name: String) {
        var worker: RabiLinkPc? = null
            private set
        var directory: Snapshot? = null
            private set
        var preview: MobileAgentPreview? = null
        var issue = ""
            private set
        var denied = false
            private set
        var pageIssue = ""
            private set
        var reading = false
            private set
        var paging = false
            private set
        var checkedAt = 0L
            private set
        var running: RunningAgentDirectory.Snapshot? = null
            private set
        var runningChecked = false
            private set
        private var runningAt = 0L
        private var receivedAt = 0L
        val online get() = networkAvailable && worker?.online == true
        val live get() = online && issue.isEmpty() && receivedAt > 0 &&
            source.elapsed() - receivedAt in 0L until MobileAgentPreview.ACTIVITY_MS

        private val wakeups = Channel<Unit>(Channel.CONFLATED)
        private var loop: Job? = null
        private var events: Job? = null
        private var stream: AgentEventStream? = null
        private var invalid = false
        private var requestedPage: Int? = null
        private var failures = 0
        private val unsupported get() = key in missingApis

        fun needsForegroundRead(now: Long) = online && !reading && !unsupported && now - checkedAt >= 15_000L

        fun ensureRunning() {
            if (!unsupported && (running == null || source.elapsed() - runningAt >= 24_000L)) wake()
        }

        fun nextExpiry(now: Long): Long? {
            var remaining = Long.MAX_VALUE
            fun include(ms: Long) {
                if (ms in 1..MobileAgentPreview.ACTIVITY_MS) remaining = minOf(remaining, ms)
            }
            if (live) {
                include(MobileAgentPreview.ACTIVITY_MS - (source.elapsed() - receivedAt))
                directory?.endpoints?.forEach { source ->
                    if (source.live) source.rows.forEach { row ->
                        if (row.confirmed && row.observedAt > 0L) include(MobileAgentPreview.ACTIVITY_MS - (now - row.observedAt))
                    }
                }
            }
            preview?.rows?.let { rows ->
                for (i in 0 until rows.length()) {
                    val row = rows.getJSONObject(i)
                    val state = row.optString("state")
                    if (state == "running" || state == "waiting") include(MobileAgentPreview.ACTIVITY_MS - (now - row.optLong("observedAt")))
                }
            }
            return remaining.takeUnless { it == Long.MAX_VALUE }
        }

        fun attach(pc: RabiLinkPc) {
            val previous = worker
            val capabilities = pc.capabilities()
            val upgraded = missingApis[key]?.let { (capabilities - it.capabilities).isNotEmpty() } == true
            if (upgraded) missingApis.remove(key)
            val changedPeer = previous != null && (previous.online != pc.online ||
                previous.rawJson.optJSONArray("peerUrls")?.toString() != pc.rawJson.optJSONArray("peerUrls")?.toString() ||
                previous.capabilities() != capabilities)
            if (changedPeer) disconnect()
            worker = pc
            if (!pc.online) {
                markHistorical()
                issue = ""
                return
            }
            if (loop?.isActive == true) {
                if (rosterRecovery) wake(invalidate = true)
                return
            }
            if (unsupported) {
                issue = "请更新电脑上的 Rabi，再读取会话。"
                runningChecked = true
            }
            invalid = true
            loop = jobs.launch { observe() }
        }

        fun disconnect() {
            stop()
            markHistorical()
        }

        fun stop() {
            loop?.cancel()
            events?.cancel()
            stream?.close()
            stream = null
            events = null
            loop = null
            reading = false
            paging = false
            requestedPage = null
            wakeups.tryReceive()
            receivedAt = 0L
            running = null
            runningChecked = false
            failures = 0
        }

        fun wake(invalidate: Boolean = false, manual: Boolean = false) {
            if (!online || (unsupported && !manual)) return
            if (manual) missingApis.remove(key)
            invalid = invalid || invalidate
            wakeups.trySend(Unit)
        }

        fun more() {
            if (!live || paging || requestedPage != null) return
            requestedPage = directory?.next ?: return
            wake()
        }

        private fun markHistorical() {
            val old = preview ?: return
            if (old.hasActivity()) preview = old.copy(rows = JSONArray(old.rows.toString())).also { it.markHistorical() }
        }

        private fun fail(error: Throwable) {
            failures++
            receivedAt = 0L
            running = null
            runningChecked = true
            if (error is RabiHttpException && error.statusCode == 404) {
                missingApis[key] = MissingApi(source.elapsed() + 300_000L, requireNotNull(worker).capabilities())
            }
            denied = error.denied()
            if (unsupported) {
                // A hint queued during the failed read must not turn a missing API into a tight retry loop.
                invalid = false
                wakeups.tryReceive()
            }
            if (denied || unsupported) {
                events?.cancel()
                events = null
                stream?.close()
                stream = null
            }
            if (denied) {
                preview = null
                directory = null
            } else markHistorical()
            issue = when {
                error.denied() -> "当前连接没有读取会话的权限。"
                unsupported -> "请更新电脑上的 Rabi，再读取会话。"
                error is java.net.SocketTimeoutException ||
                    error is RabiHttpException && error.statusCode in listOf(408, 504) -> "读取会话超时"
                else -> "暂时无法同步会话"
            }
            source.trace("directory failed: " + failureLabel(error))
        }

        private fun startEvents(pc: RabiLinkPc) {
            if (events?.isActive == true) return
            events = jobs.launch {
                streams.withPermit {
                    var attempts = 0
                    while (isActive && current() && online) {
                        val started = source.elapsed()
                        val connection = try {
                            withContext(Dispatchers.IO) { source.events(pc) }
                        } catch (cancel: CancellationException) {
                            throw cancel
                        } catch (error: Exception) {
                            source.trace("events init: " + failureLabel(error))
                            delay(retry(++attempts))
                            continue
                        }
                        stream = connection
                        try {
                            runInterruptible(Dispatchers.IO) {
                                connection.listen { event ->
                                    jobs.launch delivery@{
                                        if (stream !== connection || !current()) return@delivery
                                        source.trace(if (event == "ready") "directory events ready" else "directory changed")
                                        wake(invalidate = true)
                                    }
                                }
                            }
                        } catch (cancel: CancellationException) {
                            throw cancel
                        } catch (error: Exception) {
                            source.trace("events: " + failureLabel(error))
                        } finally {
                            connection.close()
                            if (stream === connection) stream = null
                        }
                        attempts = if (source.elapsed() - started > 30_000) 1 else attempts + 1
                        delay(retry(attempts))
                    }
                }
            }
        }

        private suspend fun observe() {
            while (currentCoroutineContext().isActive && current() && online) {
                val cooldown = missingApis[key]
                if (cooldown != null) {
                    val remaining = cooldown.retryAt - source.elapsed()
                    if (remaining > 0) {
                        withTimeoutOrNull(remaining) { wakeups.receive() }
                        continue
                    }
                    missingApis.remove(key)
                }
                val pc = requireNotNull(worker)
                val validPage = requestedPage?.takeIf { live && directory?.next == it }
                requestedPage = null
                val refresh = invalid
                if (validPage == null) invalid = false
                val started = source.elapsed()
                reading = true
                paging = validPage != null
                if (paging || !live) changed()
                try {
                    val before = directory
                    val previous = preview
                    val snapshot = readDirectory {
                        if (validPage == null) {
                            val data = source.get(pc, MobileAgentDirectory.OVERVIEW)
                            MobileAgentDirectory.overview(key, data, before, previous?.titles().orEmpty(), refresh)
                        } else {
                            MobileAgentDirectory.append(requireNotNull(before), source.get(pc, MobileAgentDirectory.ranked(validPage)), validPage)
                        }
                    }
                    pageIssue = ""
                    val at = source.elapsed()
                    if (validPage == null) receivedAt = at
                    issue = ""
                    denied = false
                    failures = 0
                    startEvents(pc)
                    val needActivity = validPage == null && (snapshot.needsRunning || watching)
                    if (validPage == null && !needActivity) {
                        running = null
                        runningChecked = false
                    }
                    directory = if (needActivity) snapshot.pendingRunning(before, System.currentTimeMillis()) else snapshot
                    if (needActivity) {
                        if (before == null || before != directory) changed()
                        val result = readActivity(pc, snapshot)
                        directory = result
                    }
                    val complete = requireNotNull(directory)
                    preview = withContext(Dispatchers.Default) {
                        MobileAgentPreview.capture(key, name, complete, System.currentTimeMillis(), previous)
                            .takeIf { it.rows.length() > 0 }
                    }
                    source.trace("directory ms=" + (at - started) +
                        " rows=" + complete.endpoints.sumOf { it.rows.size } + " active=" + (running?.rows?.size ?: -1))
                } catch (cancel: CancellationException) {
                    throw cancel
                } catch (error: Exception) {
                    if (validPage == null || error.denied()) fail(error)
                    else {
                        source.trace("page: " + failureLabel(error))
                        pageIssue = "未能读取更多会话，请重试。"
                    }
                }
                currentCoroutineContext().ensureActive()
                if (!current()) return
                reading = false
                paging = false
                checkedAt = source.elapsed()
                publish(save = true)
                if (unsupported) continue
                // An event during a request schedules one trailing read. Renew the activity
                // lease even on old PCs where the event stream is unavailable.
                val interval = when {
                    failures > 0 -> retry(failures)
                    directory?.ready != true -> 7_500L
                    watching -> 24_000L
                    else -> 42_000L
                }
                if (!invalid && requestedPage == null) withTimeoutOrNull(interval) { wakeups.receive() }
                if (requestedPage == null) delay(maxOf(300L, started + 1_500L - source.elapsed()))
                wakeups.tryReceive()
            }
        }

        private suspend fun readActivity(pc: RabiLinkPc, overview: Snapshot): Snapshot {
            return try {
                val (merged, activity) = readDirectory {
                    var enriched = overview
                    val snapshot = RunningAgentDirectory.load(source.elapsed(), pc.guid, pc.name) { offset ->
                        val page = source.get(pc, MobileAgentDirectory.RUNNING.substringBeforeLast('=') + "=" + offset)
                        enriched = MobileAgentDirectory.running(enriched, page)
                        page
                    }
                    val received = source.elapsed()
                    val result = snapshot.copy(rows = snapshot.rows.mapValues { it.value.copy(seen = received) },
                        receivedAt = received)
                    enriched to result
                }
                running = activity
                runningAt = source.elapsed()
                runningChecked = true
                merged
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (error: Exception) {
                if (error.denied()) throw error
                source.trace("activity: " + failureLabel(error))
                running = null
                runningChecked = true
                overview
            }
        }
    }

    private suspend fun <T> readDirectory(block: () -> T) = slots.withPermit {
        runInterruptible(Dispatchers.IO) {
            check(current())
            block()
        }
    }

    override fun close() {
        closed = true
        computers.values.forEach { it.stop() }
        jobs.cancel()
        source.close()
    }

    private fun Throwable.denied() = this is RabiHttpException && statusCode in listOf(401, 403)

    private fun failureLabel(error: Throwable) = error.javaClass.simpleName +
        if (error is RabiHttpException) " HTTP " + error.statusCode else ""

    private fun retry(attempt: Int) = when (attempt) {
        1 -> 5_000L
        2 -> 10_000L
        3 -> 30_000L
        else -> 60_000L
    }
}
