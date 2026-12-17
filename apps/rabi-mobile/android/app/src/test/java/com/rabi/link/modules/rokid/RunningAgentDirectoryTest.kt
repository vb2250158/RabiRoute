package com.rabi.link.modules.rokid

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import com.rabiroute.sdk.RabiLinkManagerHttpResponse
import java.net.SocketTimeoutException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class RunningAgentDirectoryTest {
    private fun row(id: String, source: String = "a", state: String = "running") =
        JSONObject().put("sourceId", source).put("state", state).put("id", id)
            .put("title", "Task $id").put("computer", source).put("provider", "Codex")

    private fun page(vararg entries: Any, complete: Boolean = true): JSONObject {
        val sources = JSONArray()
        for (id in listOf("a", "b")) sources.put(JSONObject().put("sourceId", id)
            .put("state", "ready").put("activityComplete", complete))
        return JSONObject().put("ready", true).put("peerReady", true)
            .put("sources", sources).put("threads", JSONArray(entries.toList()))
    }

    private fun confirmed(id: String, state: String = "idle", source: String = "a") =
        page(row(id, source, state).put("sourceState", "ready"))

    @Test fun onlyObservedRunningTurnsCanCompleteOnceWithExactIdentity() {
        val feed = GlassCompletions()
        fun observe(vararg entries: JSONObject) = feed.observe(RunningAgentDirectory.load(1, "pc") { page(*entries) }, 1)
        assertTrue(observe(row("one", state = "idle")).isEmpty())
        assertTrue(observe(row("one")).isEmpty())
        val check = observe().single()
        assertTrue(observe().isEmpty())
        val done = feed.confirm(check, JSONObject().put("code", 0).put("data", confirmed("one")), 10)!!
        assertEquals("Task one", done.title)
        assertNull(feed.confirm(check, confirmed("one"), 11))
        assertTrue(observe().isEmpty())
        observe(row("one"))
        assertNotNull(feed.confirm(observe().single(), confirmed("one"), 12))
    }

    @Test fun disappearanceOfflineAndOldResultsNeverCountAsCompletions() {
        val feed = GlassCompletions()
        fun observe(payload: JSONObject, at: Long) =
            feed.observe(RunningAgentDirectory.load(at, "pc") { payload }, at)
        for (bad in listOf(null, page(), confirmed("other"), confirmed("one", source = "b"),
            confirmed("one").put("code", 403), confirmed("one").put("ready", false),
            confirmed("one").put("peerReady", false), page(row("one", state = "idle")),
            confirmed("one").apply { getJSONArray("sources").getJSONObject(0).put("state", "offline") })) {
            observe(page(row("one")), 1)
            assertNull(feed.confirm(observe(page(), 2).single(), bad, 3))
        }
        observe(page(row("one")), 4)
        val old = observe(page(), 5).single()
        observe(page(row("one")), 6)
        assertNull(feed.confirm(old, confirmed("one"), 7))
        assertTrue(observe(page().put("sources", JSONArray()), 8).isEmpty())
        assertTrue(observe(page(), 9).isEmpty())
        observe(page(row("one")), 10)
        assertTrue(observe(page(), 10 + RunningAgentDirectory.LEASE).isEmpty())
    }

    @Test fun waitingRetainsTheTurnWithoutPollingTheSameObservation() {
        val feed = GlassCompletions()
        val id = "a &?/#"
        fun state(stamp: Long, vararg entries: JSONObject) = page(*entries).apply {
            getJSONArray("sources").getJSONObject(0).put("provider", "tool+name").put("observedAt", stamp)
        }
        fun observe(at: Long, vararg rows: JSONObject) = feed.observe(RunningAgentDirectory.load(at) { state(at, *rows) }, at)
        observe(1, row(id))
        val check = observe(2).single()
        assertEquals("/api/agent/thread-directory?scope=local&q=a+%26%3F%2F%23&provider=tool%2Bname", check.path())
        assertNull(feed.confirm(check, state(2, row(id, state = "waiting").put("sourceState", "ready")), 3))
        assertTrue(observe(2).isEmpty())
        val idle = state(3, row(id, state = "idle").put("sourceState", "ready"))
        assertEquals("Task $id", feed.confirm(observe(3).single(), idle, 4)?.title)
    }

    @Test fun simultaneousCompletionsPreserveEachObservedComputerAndIcon() {
        val feed = GlassCompletions()
        feed.observe(RunningAgentDirectory.load(1) { page(row("1"), row("1","b").put("provider","dsh")) }, 1)
        val checks = feed.observe(RunningAgentDirectory.load(2) { page() }, 2)
        assertEquals(2, checks.size)
        for ((index, check) in checks.withIndex()) {
            val source = if (index == 0) "a" else "b"
            val row = feed.confirm(check, confirmed("1", source = source), 3)!!
            assertEquals(2, GlassCompletions.packet(row, index+1L, brief=true).length())
            val frame = GlassCompletions.packet(row, index+1L)
            val parsed = com.rabi.link.protocol.GlassCompletion.EMPTY.receive(frame, 50, 5000, false)
            assertEquals(source, parsed.row.pc)
            assertEquals(if (index == 0) "codex" else "dsh", parsed.row.provider)
            assertEquals("Task 1", parsed.row.title)
            assertEquals(index + 1L, parsed.sequence)
            assertEquals(5050L, parsed.end)
            assertSame(parsed, parsed.receive(frame, 51, 5000, false))
        }
        assertTrue(feed.observe(RunningAgentDirectory.load(4) { page() }, 4).isEmpty())
    }

    @Test fun arrivalsLeadBothFixedAndRotatingPagesWithoutReorderingOlderSessions() {
        val directory = RunningAgentDirectory()
        fun update(vararg ids: String) = directory.apply(RunningAgentDirectory.load(1) {
            page(*ids.map { row(it) }.toTypedArray())
        })
        assertTrue(update("A", "B", "C"))
        assertEquals(listOf("Task C"), directory.packet(true, 2).titles())
        assertTrue(update("D", "C", "E", "B", "A"))
        assertEquals(listOf("Task D", "Task E"), directory.packet(limit = 2).titles())
        assertEquals(listOf("Task A", "Task B"), directory.packet(true, 2).titles())
        assertFalse(update("B", "E", "D", "C", "A"))
        assertEquals(listOf("Task A", "Task B"), directory.packet(limit = 2).titles())
        assertEquals(listOf("Task D", "Task E"), directory.packet(limit = 2, rotate = false).titles())
        assertTrue(update("D", "F", "C", "B", "A", "E"))
        assertEquals(listOf("Task F", "Task D"), directory.packet(limit = 2, rotate = false).titles())
    }

    @Test fun exactStateRetiresOnlyThatComputersTurnEvenWithoutCompletionNotifications() {
        for (notify in listOf(false, true)) for (state in listOf("waiting", "idle")) {
            val directory = RunningAgentDirectory()
            val tracker = GlassCompletions(notify)
            val initial = RunningAgentDirectory.load(1, "first") { page(row("A")) }
            directory.apply(initial)
            directory.apply(RunningAgentDirectory.load(1, "second") { page(row("A").put("computer", "other")) })
            tracker.observe(initial, 1)
            val partial = RunningAgentDirectory.load(2, "first") { page(complete = false) }
            directory.apply(partial)
            val before = directory.changes
            val watch = tracker.observe(partial, 2).single()
            val finished = tracker.confirm(watch, confirmed("A", state, "a"), 3, directory)
            assertEquals(notify && state == "idle", finished != null)
            assertEquals(before + 1, directory.changes)
            assertEquals(1, directory.size)
            assertEquals("other · Codex", directory.packet().getString("source"))
            assertEquals(notify && state == "waiting", tracker.current(watch))
            assertNull(tracker.confirm(watch, confirmed("A"), 4, directory))
        }
    }

    @Test fun exactReadCannotRetireANewerObservationOrAResumedTurn() {
        val directory = RunningAgentDirectory()
        val tracker = GlassCompletions()
        fun stamp(value: JSONObject, at: Long) = value.apply {
            getJSONArray("sources").getJSONObject(0).put("observedAt", at)
        }
        fun update(at: Long, vararg rows: JSONObject): List<GlassCompletions.Watch> {
            val snapshot = RunningAgentDirectory.load(at) { stamp(page(*rows, complete = false), at) }
            directory.apply(snapshot)
            return tracker.observe(snapshot, at)
        }
        update(1, row("A"))
        val old = update(2).single()
        assertTrue(update(3).isEmpty())
        assertNull(tracker.confirm(old, stamp(confirmed("A"), 2), 4, directory))
        assertEquals(1, directory.size)
        val priorTurn = update(5).single()
        update(6, row("A"))
        assertNull(tracker.confirm(priorTurn, stamp(confirmed("A"), 7), 7, directory))
        assertEquals(1, directory.size)
        val current = update(8).single()
        assertNotNull(tracker.confirm(current, stamp(confirmed("A"), 8), 9, directory))
        assertEquals(0, directory.size)
    }

    @Test fun completeActivityWithoutNotificationsDoesNotIssuePerSessionReads() {
        val tracker = GlassCompletions(false)
        val data = RunningAgentDirectory.load(1) { page(*(1..200).map { row("$it") }.toTypedArray()) }
        tracker.observe(data, 1)
        assertTrue(tracker.observe(RunningAgentDirectory.load(2) { page() }, 2).isEmpty())
        tracker.notifications = true
        tracker.observe(RunningAgentDirectory.load(3) { page(row("A")) }, 3)
        val watch = tracker.observe(RunningAgentDirectory.load(4) { page(complete = false) }, 4).single()
        tracker.notifications = false
        tracker.notifications = true
        assertNull(tracker.confirm(watch, confirmed("A"), 5))
    }

    @Test fun unavailableComputersAreNotCountedAndPartialDeliveryDoesNotWakeTheDisplay() {
        val directory = RunningAgentDirectory()
        val frames = AgentFrames()
        val sent = mutableListOf<JSONObject>()
        fun send(now: Long, vararg failed: String) {
            failed.forEach(directory::unavailable)
            val packet = directory.packet(limit = 3, partial = failed.isNotEmpty())
            frames.send(packet, directory.changes, now, false) { sent += it; true }
        }
        directory.apply(RunningAgentDirectory.load(1, "first") { page(row("1")) })
        directory.apply(RunningAgentDirectory.load(2, "second") { page(row("2")) })
        send(2)
        send(3, "first")
        send(4, "first")
        send(5, "first", "second")
        directory.apply(RunningAgentDirectory.load(6, "first") { page(row("1")) })
        directory.apply(RunningAgentDirectory.load(6, "second") { page(row("2")) })
        send(6)
        assertEquals(listOf(2, 1, 0, 2), sent.map { it.getInt("count") })
        assertEquals(listOf("working", "working", "unknown", "working"), sent.map { it.getString("status") })
        assertEquals(listOf(false, true, false, false), sent.map { it.optBoolean("partial") })
        assertEquals(listOf(true, false, false, false), sent.map { it.getBoolean("changed") })
        assertEquals(listOf("Task 2"), sent[1].titles())
        assertTrue(sent[2].titles().isEmpty())
        assertEquals(listOf("Task 2", "Task 1"), sent[3].titles())
        directory.forgetWorker("first")
        assertEquals(1, directory.size)
        assertTrue(directory.packet(partial = true).getBoolean("partial"))
        directory.forgetWorker("second")
        assertEquals("unknown", directory.packet().getString("status"))
    }

    @Test fun exactRunningRenewsTheDisplayedRowEvenWhenEveryActivitySetIsIncomplete() {
        val directory = RunningAgentDirectory()
        val tracker = GlassCompletions(false)
        val first = RunningAgentDirectory.load(0, "pc") { page(row("A"), complete = false) }
        directory.apply(first)
        tracker.observe(first, 0)
        for (at in 10_000L..60_000L step 10_000L) {
            val partial = RunningAgentDirectory.load(at, "pc") { page(complete = false) }
            directory.apply(partial)
            val check = tracker.observe(partial, at).single()
            assertNull(tracker.confirm(check, confirmed("A", "running"), at, directory))
            assertFalse(directory.expire(at))
            assertEquals(listOf("Task A"), directory.packet().titles())
        }
        assertEquals(1L, directory.changes)
        assertFalse(directory.expire(104_999L))
        assertTrue(directory.expire(105_000L))
    }

    @Test fun warmingPagesAfterTimeoutOnlyRestoreReconfirmedRows() {
        val directory = RunningAgentDirectory()
        directory.apply(RunningAgentDirectory.load(0, "pc") { page(row("A"), row("B")) })
        directory.unavailable("pc")
        assertEquals("unknown", directory.packet().getString("status"))
        directory.apply(RunningAgentDirectory.load(1, "pc") { page().put("ready", false) })
        assertEquals(0, directory.packet(partial = true).getInt("count"))
        directory.apply(RunningAgentDirectory.load(2, "pc") { page(row("B")).put("ready", false) })
        val packet = directory.packet(limit = 3, partial = true)
        assertEquals(1, packet.getInt("count"))
        assertEquals(listOf("Task B"), packet.titles())
        assertTrue(packet.getBoolean("partial"))
        assertEquals(1L, directory.changes)
    }

    private fun stamped(at: Long, vararg entries: JSONObject, ready: Boolean = true): JSONObject =
        page(*entries, complete = false).put("ready", ready).apply {
            getJSONArray("sources").getJSONObject(0).put("observedAt", at)
        }

    @Test fun anExactRunningTurnAfterWaitingComesBackOnceAndKeepsItsLease() {
        for (notify in listOf(true, false)) {
            val directory = RunningAgentDirectory()
            val tracker = GlassCompletions(notify)
            fun sample(at: Long, vararg rows: JSONObject): List<GlassCompletions.Watch> {
                val data = RunningAgentDirectory.load(at, "pc") { stamped(at, *rows) }
                directory.apply(data, at)
                return tracker.observe(data, at)
            }
            fun exact(at: Long, state: String) = tracker.confirm(sample(at).single(),
                stamped(at, row("A", state = state).put("sourceState", "ready")), at + 1, directory)
            sample(1, row("A"))
            directory.apply(RunningAgentDirectory.load(1, "second") { page(row("B")) })
            assertNull(exact(10_001, "waiting"))
            assertEquals(listOf("Task B"), directory.packet(limit = 2).titles())
            val before = directory.changes
            assertNull(exact(20_001, "running"))
            assertEquals(listOf("Task A", "Task B"), directory.packet(limit = 2).titles())
            assertEquals(before + 1, directory.changes)
            assertNull(exact(30_001, "running"))
            assertEquals(before + 1, directory.changes)
            assertEquals(2, directory.size)
            assertTrue(directory.expire(60_000))
            assertEquals(listOf("Task A"), directory.packet().titles())
            assertEquals(notify, exact(60_001, "idle") != null)
            assertEquals(0, directory.size)
        }
    }

    @Test fun staleWarmupCannotRestoreAFailedTurnEvenAfterItsDisplayLease() {
        val directory = RunningAgentDirectory()
        fun sample(clock: Long, observed: Long, ready: Boolean) {
            val data = RunningAgentDirectory.load(clock, "pc") { stamped(observed, row("A"), ready = ready) }
            directory.apply(data, clock)
        }
        sample(1, 1, true)
        directory.unavailable("pc")
        for (clock in 10_001L..60_001L step 10_000L) {
            directory.expire(clock)
            sample(clock, 1, false)
            assertEquals("unknown", directory.packet(partial = true).getString("status"))
            assertEquals(1L, directory.changes)
        }
        sample(70_001, 2, false)
        val fresh = directory.packet(partial = true)
        assertEquals(1, fresh.getInt("count"))
        assertTrue(fresh.getBoolean("partial"))
    }

    @Test fun failedObservationIsScopedAndIndependentOfPhoneOrOtherComputerClocks() {
        val directory = RunningAgentDirectory()
        val farAhead = 1_900_000_000_000L
        directory.apply(RunningAgentDirectory.load(0, "first") { stamped(farAhead, row("A")) })
        directory.unavailable("first")
        directory.apply(RunningAgentDirectory.load(1, "first") {
            stamped(farAhead, row("A"), row("B"), row("C", "b"), ready = false)
        })
        directory.apply(RunningAgentDirectory.load(1, "second") {
            stamped(1, row("A").put("title", "Other A"), ready = false)
        })
        assertEquals(listOf("Other A", "Task B", "Task C"), directory.packet(limit = 5).titles())
        directory.apply(RunningAgentDirectory.load(2, "first") { stamped(farAhead + 1, row("A"), ready = false) })
        assertEquals(4, directory.packet(limit = 5).getInt("count"))
        directory.unavailable("first")
        directory.forgetWorker("first")
        directory.apply(RunningAgentDirectory.load(3, "first") { stamped(2, row("A"), ready = false) })
        assertEquals(2, directory.packet(limit = 5).getInt("count"))
    }

    @Test fun exactRunningAdvancesFailureBaselineButFullReadyCanReuseTheSample() {
        val directory = RunningAgentDirectory()
        val tracker = GlassCompletions()
        val first = RunningAgentDirectory.load(0, "pc") { stamped(1, row("A")) }
        directory.apply(first)
        tracker.observe(first, 0)
        val missing = RunningAgentDirectory.load(1, "pc") { stamped(2) }
        directory.apply(missing)
        val watch = tracker.observe(missing, 1).single()
        assertNull(tracker.confirm(watch, stamped(3, row("A").put("sourceState", "ready")), 2, directory))
        directory.unavailable("pc")
        directory.apply(RunningAgentDirectory.load(3, "pc") { stamped(3, row("A"), ready = false) })
        assertEquals(0, directory.packet(partial = true).getInt("count"))
        directory.apply(RunningAgentDirectory.load(4, "pc") { stamped(3, row("A")) })
        assertEquals(1, directory.packet().getInt("count"))
    }

    @Test fun onlyRealChangesWakeTheDisplay() {
        val directory = RunningAgentDirectory()
        directory.apply(RunningAgentDirectory.load(10) { page(row("1"), row("2")) })
        assertEquals(1L, directory.changes)
        directory.packet(true)
        directory.apply(RunningAgentDirectory.load(20) { page(row("2"), row("1")) })
        assertEquals(1L, directory.changes)
        directory.apply(RunningAgentDirectory.load(30) { page(row("2"), row("3")) })
        assertEquals(2L, directory.changes)
        directory.apply(RunningAgentDirectory.load(40) { page() })
        assertEquals(3L, directory.changes)
    }

    @Test fun warmupCannotRetireRowsAndSlowRequestsGetAFullLeaseOnArrival() {
        val directory = RunningAgentDirectory()
        directory.apply(RunningAgentDirectory.load(0) { page(row("1")) }, 20_000)
        directory.apply(RunningAgentDirectory.load(21_000) { page().put("ready",false) })
        assertEquals("working", directory.packet().getString("status"))
        assertFalse(directory.expire(64_999))
        assertTrue(directory.expire(65_000))
        assertEquals("unknown", directory.packet().getString("status"))
        directory.apply(RunningAgentDirectory.load(65_500) { page().put("sources", JSONArray()) })
        assertEquals("unknown", directory.packet().getString("status"))
        directory.apply(RunningAgentDirectory.load(65_600) { page(complete = false) })
        assertEquals("unknown", directory.packet().getString("status"))
        directory.apply(RunningAgentDirectory.load(66_000) { page() })
        assertEquals("idle", directory.packet().getString("status"))
        directory.clear()
        assertEquals("unknown", directory.packet().getString("status"))
    }

    @Test fun localRejectionDoesNotSuppressRetryAndHeartbeatsUseReceivedRatherThanDrawnCount() {
        val frames = AgentFrames()
        val directory = RunningAgentDirectory()
        directory.apply(RunningAgentDirectory.load(10) { page(row("1")) })
        val sent = mutableListOf<Boolean>()
        fun send(at: Long, accepted: Boolean, force: Boolean = false) {
            frames.send(directory.packet(), directory.changes, at, force) {
                sent.add(it.getBoolean("changed"))
                accepted
            }
        }
        send(10, false)
        send(5010, true)
        send(6010, true)
        assertEquals(listOf(true, true), sent)
        assertFalse(frames.needsSync("", -1))
        assertFalse(frames.needsSync("working", 1))
        assertTrue(frames.needsSync("working", 3))
        assertTrue(frames.needsSync("unknown", -1))
        send(7010, true, force = true)
        assertEquals(listOf(true, true, false), sent)
        directory.apply(RunningAgentDirectory.load(8000) { page() })
        send(8010, false)
        send(9010, true)
        assertFalse(frames.needsSync("idle", 0))
        assertTrue(frames.needsSync("working", 1))
        assertEquals(listOf(true, true, false, true, true), sent)
    }

    private fun response(status: Int) =
        RabiLinkManagerHttpResponse(status, emptyMap(), ByteArray(0), "relay", emptySet())

    @Test fun directoryFallbackIsScopedToOneComputerAndDoesNotRetryDenials() {
        val routes = GlassDirectoryRoutes()
        val a = "pc" to "a"
        val b = "pc" to "b"
        val calls = mutableListOf<Boolean>()
        routes.read(a) { native ->
            calls.add(native)
            if (!native) throw SocketTimeoutException()
            response(200)
        }
        routes.read(a) { calls.add(it); response(200) }
        routes.read(b) { calls.add(it); response(403) }
        routes.read(a) { calls.add(it); response(if (it) 504 else 200) }
        routes.read(a) { calls.add(it); response(404) }
        assertEquals(listOf(false,true,true,false,true,false,false), calls)
    }

    @Test fun slowComputerDoesNotBlockAnotherAndReadBudgetIncludesBothPaths() {
        val routes = GlassDirectoryRoutes(1_000)
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val task = java.util.concurrent.FutureTask {
            runCatching {
                routes.read("pc" to "a") {
                    started.countDown()
                    release.await(10,TimeUnit.SECONDS)
                    response(200)
                }
            }.exceptionOrNull()
        }
        Thread(task).start()
        try {
            assertTrue(started.await(2, TimeUnit.SECONDS))
            assertEquals(200, routes.read("pc" to "b") { response(200) }.statusCode)
            assertTrue(task.get(3, TimeUnit.SECONDS) is SocketTimeoutException)
        } finally { release.countDown() }
    }

    @Test fun startsWithExistingThreadsFromEveryPageAndRotatesBySourceId() {
        val directory = RunningAgentDirectory()
        val reads = mutableListOf<Int>()
        directory.apply(RunningAgentDirectory.load(10) { offset ->
            reads.add(offset)
            if (offset == 0) page(row("1"), "bad").put("total", 5).put("nextOffset", 2)
            else page(row("1", "b"), row("1"), row("2", state = "idle"))
        })
        assertEquals(listOf(0, 2), reads)
        assertEquals(2, directory.size)
        assertEquals("a · Codex", directory.packet().getString("source"))
        assertEquals("b · Codex", directory.packet(true).getString("source"))
        directory.apply(RunningAgentDirectory.load(20) { page(row("1", "b"), row("1")) })
        assertEquals("b · Codex", directory.packet().getString("source"))
        assertEquals(1, directory.packet(true).getInt("index"))
    }

    private fun JSONObject.titles(): List<String> {
        val titles = getJSONArray("titles")
        return List(titles.length()) { titles.getString(it) }
    }

    private fun JSONObject.sources(): List<List<String>> {
        val refs = getJSONArray("refs")
        val table = getJSONArray("srcs")
        assertEquals(titles().size, refs.length())
        return List(refs.length()) { index ->
            val ref = refs.getInt(index)
            if (ref == -1) emptyList() else {
                val tuple = table.getJSONArray(ref)
                List(tuple.length()) { tuple.getString(it) }
            }
        }
    }

    @Test fun sourceTableFollowsPageOrderWithMixedAgentsAndNoStaleRows() {
        val directory = RunningAgentDirectory()
        val data = page(row("1"), row("2", "b").put("provider", "deepseek-harness"),
            row("3"), row("4").put("provider", "Other").put("computer", ""))
        data.getJSONArray("sources").getJSONObject(1).put("label", "自定义显示名")
        directory.apply(RunningAgentDirectory.load(0, "id", "工作电脑") { data })
        val first = directory.packet(limit = 3)
        val codex = listOf("a", "Codex", "codex")
        assertEquals(2, first.getJSONArray("srcs").length())
        assertEquals(listOf(codex, listOf("b", "自定义显示名", "dsh"), codex), first.sources())
        assertEquals("a · Codex", first.getString("source"))
        val last = directory.packet(true, 3)
        assertEquals(listOf(listOf("工作电脑", "Other", "")), last.sources())
        assertEquals("工作电脑 · Other", last.getString("source"))
        val compact = directory.packet(limit = 0)
        assertTrue(compact.sources().isEmpty())
        assertEquals(0, compact.getJSONArray("srcs").length())
        directory.expire(RunningAgentDirectory.LEASE)
        assertTrue(directory.packet().sources().isEmpty())
    }

    @Test fun differentComputersStayDistinctEvenWithMatchingPrefixesAndDenseTitles() {
        val directory = RunningAgentDirectory()
        val entries = (1..5).map { row("$it").put("title", "测".repeat(56))
            .put("computer", "机".repeat(17) + it).put("provider", "Codex") }
        directory.apply(RunningAgentDirectory.load(0) { page(*entries.toTypedArray()) })
        val packet = directory.packet(limit = 5)
        assertEquals(5, packet.getJSONArray("srcs").length())
        assertEquals((1..5).map { it.toString() }, packet.sources().map { it.first().takeLast(1) })
        assertEquals(List(5) { "codex" }, packet.sources().map { it.last() })
        assertFrameFits(packet)
        assertFrameFits(directory.packet(limit = 5, partial = true))
    }

    @Test fun expensiveEscapedCharactersCannotOverflowOrMislabelAFrame() {
        val directory = RunningAgentDirectory()
        val entries = (1..5).map { row("$it").put("title", "\u0001".repeat(56) + "x")
            .put("computer", "机".repeat(17) + it).put("provider", "Codex") }
        directory.apply(RunningAgentDirectory.load(0) { page(*entries.toTypedArray()) })
        val packet = directory.packet(limit = 5)
        assertEquals(5, packet.titles().size)
        assertFrameFits(packet)
        assertFrameFits(directory.packet(limit = 5, partial = true))
    }

    private fun assertFrameFits(packet: JSONObject) {
        packet.put("session", "0".repeat(36)).put("event", "agent").put("changed", false)
        assertTrue(packet.toString().toByteArray().size <= 1024)
    }

    @Test fun eachPageSizeShowsEachRunningThreadOnceBeforeWrapping() {
        val directory = RunningAgentDirectory()
        directory.apply(RunningAgentDirectory.load(0) { page(*(1..11).map { row("$it") }.toTypedArray()) })
        for (limit in 1..5) {
            val expected = (1..11).map { "Task $it" }.chunked(limit)
            for ((i, titles) in expected.withIndex()) {
                val packet = directory.packet(i > 0, limit, true)
                assertEquals(titles, packet.titles())
                assertEquals(titles.first(), packet.getString("text"))
                assertEquals(1 + i * limit, packet.getInt("index"))
                assertEquals(11, packet.getInt("count"))
                assertEquals(titles, directory.packet(false, limit, true).titles())
            }
            assertEquals(expected.first(), directory.packet(true, limit, true).titles())
        }
    }

    @Test fun displaySettingsRefreshFromTheSameSnapshot() {
        val directory = RunningAgentDirectory()
        directory.apply(RunningAgentDirectory.load(0) { page(row("1"), row("2"), row("3"), row("4")) })
        assertEquals(listOf("Task 3", "Task 4"), directory.packet(true, 2, true).titles())
        repeat(2) {
            assertEquals(listOf("Task 1", "Task 2"), directory.packet(true, 2, false).titles())
        }
        val compact = directory.packet(true, 0, true)
        assertEquals(4, compact.getInt("count"))
        assertEquals("working", compact.getString("status"))
        assertEquals(0, compact.getInt("index"))
        assertEquals("", compact.getString("text"))
        assertEquals("", compact.getString("source"))
        assertTrue(compact.titles().isEmpty())
        assertEquals(listOf("Task 1", "Task 2", "Task 3"), directory.packet(false, 3, true).titles())
        assertEquals(listOf("Task 4"), directory.packet(true, 3, true).titles())
        directory.apply(RunningAgentDirectory.load(1) { page(row("3"), row("2"), row("4")) })
        assertEquals(listOf("Task 2", "Task 3", "Task 4"), directory.packet(false, 3, true).titles())
        directory.expire(45_001)
        assertTrue(directory.packet(true, 3, true).titles().isEmpty())
    }

    @Test fun fiveTitlesKeepUnicodeIntactAndFitASmallFrame() {
        val directory = RunningAgentDirectory()
        val title = "文".repeat(31) + "\uD83D\uDE03" + "文".repeat(23)
        val entries = (1..5).map { row("$it").put("title", title).put("computer", "机".repeat(18))
            .put("provider", "端".repeat(18)) }
        directory.apply(RunningAgentDirectory.load(0) { page(*entries.toTypedArray()) })
        val packet = directory.packet(false, 5, true)
        assertEquals(title, packet.getString("text"))
        assertEquals(List(5) { "文".repeat(31) }, packet.titles())
        assertFrameFits(packet)
    }

    @Test fun partialSourcesAndFailedContinuationsDoNotClearRunningRows() {
        val directory = RunningAgentDirectory()
        directory.apply(RunningAgentDirectory.load(0) { page(row("1"), row("2")) })
        assertTrue(runCatching {
            directory.apply(RunningAgentDirectory.load(100) { offset ->
                if (offset == 0) page(row("1")).put("total", 2).put("nextOffset", 1) else error("offline")
            })
        }.isFailure)
        assertEquals(2, directory.size)
        directory.apply(RunningAgentDirectory.load(5000) { page(row("2"), complete = false) })
        assertFalse(directory.expire(44_999))
        assertTrue(directory.expire(45_000))
        assertEquals("Task 2", directory.packet().getString("text"))
        assertTrue(directory.expire(50_000))
        assertEquals("unknown", directory.packet().getString("status"))
    }

    @Test fun onlyConfirmedEmptyClearsImmediatelyAndLongEmojiStayValid() {
        val directory = RunningAgentDirectory()
        val title = "x".repeat(55) + "\uD83D\uDE03"
        directory.apply(RunningAgentDirectory.load(0) { page(row("1").put("title", title)) })
        assertEquals("x".repeat(55), directory.packet().getString("text"))
        directory.apply(RunningAgentDirectory.load(100) { page(row("1", state = "waiting")) })
        assertEquals(0, directory.packet().getInt("count"))
        assertEquals("idle", directory.packet().getString("status"))
    }

    @Test fun localDirectoriesDoNotOverwriteOtherComputersAndAcceptBothEnvelopes() {
        val directory = RunningAgentDirectory()
        val response = page(row("1")).put("total", 1).put("nextOffset", JSONObject.NULL)
        directory.apply(RunningAgentDirectory.load(10, "pc-one") { JSONObject().put("code", 0).put("data", response) })
        directory.apply(RunningAgentDirectory.load(20, "pc-two") { response })
        assertEquals(2, directory.size)
        directory.apply(RunningAgentDirectory.load(30, "pc-one") { page() })
        assertEquals(1, directory.size)
        assertTrue(runCatching {
            RunningAgentDirectory.load(40, "pc-two") { JSONObject().put("code", 403).put("data", page()) }
        }.isFailure)
        assertEquals("working", directory.packet().getString("status"))
    }
}
