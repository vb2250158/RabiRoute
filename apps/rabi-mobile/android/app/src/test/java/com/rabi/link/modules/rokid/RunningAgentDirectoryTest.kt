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
    }

    @Test fun expensiveEscapedCharactersCannotOverflowOrMislabelAFrame() {
        val directory = RunningAgentDirectory()
        val entries = (1..5).map { row("$it").put("title", "\u0001".repeat(56) + "x")
            .put("computer", "机".repeat(17) + it).put("provider", "Codex") }
        directory.apply(RunningAgentDirectory.load(0) { page(*entries.toTypedArray()) })
        val packet = directory.packet(limit = 5)
        assertEquals(5, packet.titles().size)
        assertFrameFits(packet)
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
