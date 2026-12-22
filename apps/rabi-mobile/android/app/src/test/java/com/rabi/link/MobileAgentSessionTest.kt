package com.rabi.link

import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiLinkPc
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.ContinuationInterceptor

/** Run the production session loop. Only the Android connection, disk and event transport are replaced. */
class MobileAgentSessionTest {
    private val pc = RabiLinkPc("computer", "instance", "Desk", "", "", true, "", JSONObject())
    private val slow = pc.copy(id = "slow", guid = "second")
    private val old = pc.copy(id = "old", guid = "third")
    private val key = MobileAgentDirectory.key(pc.id, pc.guid)
    private val sourceId = "2f".repeat(16)

    private class Stream : AgentEventStream {
        val closed = CountDownLatch(1)
        @Volatile var emit: ((String) -> Unit)? = null
        override fun listen(notify: (String) -> Unit) {
            emit = notify
            closed.await()
        }
        override fun close() { closed.countDown() }
    }

    private inner class Fixture : MobileAgentSource {
        override val relay = RabiLinkRelayConfig("https://example.invalid", "test", true)
        override val account = "sample"
        override val scope = "preview"
        override val eventScope = "events"
        @Volatile var accepted = true
        @Volatile var recent: String? = null
        @Volatile var busy = true
        @Volatile var localBusy = false
        @Volatile var response = 200
        @Volatile var roster: () -> List<RabiLinkPc> = { listOf(pc) }
        @Volatile var onRead: (RabiLinkPc, String) -> Unit = { _, _ -> }
        val streams = ConcurrentHashMap<String, Stream>()
        val overviews = ConcurrentHashMap<String, AtomicInteger>()
        val activity = AtomicInteger()
        val invalidations = AtomicInteger()
        val unconfirmed = AtomicInteger()
        @Volatile var closed = false
        @Volatile var forgotten = false
        override fun current() = accepted
        override fun elapsed() = System.nanoTime() / 1_000_000L
        override fun recent() = recent
        override fun save(document: String) { recent = document }
        override fun phone() = MobileAgentDirectory.phone(JSONObject().put("sessions", JSONArray()
            .put(JSONObject().put("id", "phone").put("busy", localBusy).put("title", "Local"))))
        override fun workers() = roster()
        override fun invalidate() { invalidations.incrementAndGet() }
        override fun markUnconfirmed() { unconfirmed.incrementAndGet() }
        override fun forget() { forgotten = true }
        override fun events(pc: RabiLinkPc) = Stream().also { streams[pc.id] = it }
        override fun trace(message: String) = Unit
        override fun close() { closed = true }
        fun count(worker: RabiLinkPc) = overviews[worker.id]?.get() ?: 0
        override fun get(pc: RabiLinkPc, path: String): JSONObject {
            if (path == MobileAgentDirectory.OVERVIEW) overviews.computeIfAbsent(pc.id) { AtomicInteger() }.incrementAndGet()
            else activity.incrementAndGet()
            val running = busy
            onRead(pc, path)
            if (response != 200 || pc.id == old.id)
                throw RabiHttpException(if (pc.id == old.id) 404 else response, "Fixture")
            val task = JSONObject().put("id", "task").put("sourceId", sourceId).put("provider", "codex")
                .put("rootSession", true).put("instanceId", "instance").put("title", "Example")
                .put("state", if (running) "running" else "idle")
            val owner = JSONObject().put("sourceId", sourceId).put("state", "ready").put("provider", "codex")
                .put("activityComplete", true).put("instanceId", "instance").put("agentId", "local:codex")
                .put("observedAt", System.currentTimeMillis()).put("host", true).put("items", JSONArray().put(task))
            return JSONObject().put("sources", JSONArray().put(owner)).put("ready", true).put("peerReady", true)
                .put("threads", if (running) JSONArray().put(task) else JSONArray())
        }
    }

    private suspend fun until(ready: () -> Boolean) {
        withTimeout(8_000L) { while (!ready()) delay(10) }
    }

    private fun testSession(prepare: Fixture.() -> Unit = {}, run: suspend Fixture.(MobileAgentSession) -> Unit) {
        runBlocking {
            val data = Fixture().apply(prepare)
            val model = MobileAgentSession(data, {}, coroutineContext[ContinuationInterceptor] as CoroutineDispatcher)
            try {
                model.start()
                data.run(model)
            } finally {
                model.close()
                assertTrue(data.closed)
            }
        }
    }

    @Test fun slowAndOldComputersCannotBlockTheFirstUsableState() {
        val gate = CountDownLatch(1)
        testSession({
            roster = { listOf(slow, old, pc) }
            onRead = { target, _ -> if (target == slow) check(gate.await(12, TimeUnit.SECONDS)) }
        }) { session ->
            until { session.home.length() == 1 && session.computers.values.any { it.issue.contains("更新电脑") } }
            assertTrue(session.computers.getValue(key).live)
            assertTrue(session.home.getJSONObject(0).getBoolean("live"))
            assertTrue(session.computers.values.first { it.worker == slow }.reading)
            assertEquals(1, count(old))
            session.watchRunning(true)
            until { session.running().snapshots[pc.guid]?.rows?.size == 1 }
            assertEquals("ready", session.running().state)
            assertFalse(session.running().snapshots.containsKey(slow.guid))
            assertTrue(session.running().snapshots.containsKey(old.guid))
            gate.countDown()
            until { session.running().snapshots[slow.guid] != null }
        }
    }

    @Test fun peerMetadataDoesNotPollAllComputersOrBypassAnUnsupportedDirectory() {
        testSession({ roster = { listOf(pc, old) } }) { session ->
            until { session.home.length() == 1 && session.computers.values.any { it.issue.contains("更新电脑") } }
            val renamed = pc.copy(name = "Renamed", lastSeenAt = "now")
            roster = { listOf(renamed, old) }
            session.refreshRoster(invalidated = true)
            until { session.roster?.get(pc.id) == renamed }
            repeat(12) { session.invalidate(old.id) }
            delay(1_800)
            assertEquals(1, count(pc))
            assertEquals(1, count(old))
            // Rejoining the relay can miss real activity, but cannot add an API to an unchanged PC.
            session.refreshRoster(invalidated = true, recheck = true)
            until { count(pc) == 2 && !session.computers.getValue(key).reading }
            assertEquals(1, count(old))
            session.refresh()
            until { count(old) == 2 }
        }
    }

    @Test fun unsupportedDirectorySurvivesAddressChangesAndShortDisconnects() {
        testSession({ response = 404 }) { session ->
            until { session.computers[key]?.issue?.contains("更新电脑") == true }
            val moved = pc.copy(rawJson = JSONObject().put("peerUrls", JSONArray().put("https://example.invalid")))
            roster = { listOf(moved) }
            session.refreshRoster(invalidated = true)
            until { session.roster?.get(pc.id) === moved }
            session.connectivity(false)
            session.connectivity(true)
            until { session.roster?.get(pc.id) === moved }
            roster = { emptyList() }
            session.refreshRoster(invalidated = true)
            until { session.computers.isEmpty() }
            roster = { listOf(pc) }
            session.refreshRoster(invalidated = true)
            until { session.computers[key]?.issue?.contains("更新电脑") == true }
            session.invalidate(pc.id)
            session.foreground()
            delay(500)
            assertEquals(1, count(pc))
            response = 200
            session.refresh()
            until { session.computers.getValue(key).live }
            assertEquals(2, count(pc))
        }
    }

    @Test fun aPendingHintCannotUndoBackoffButNewCapabilitiesRestoreTheDirectory() {
        val gate = CountDownLatch(1)
        testSession({
            response = 404
            onRead = { _, _ -> check(gate.await(12, TimeUnit.SECONDS)) }
        }) { session ->
            until { count(pc) == 1 }
            session.invalidate(pc.id)
            gate.countDown()
            until { session.computers.getValue(key).issue.contains("更新电脑") }
            delay(1_800)
            assertEquals(1, count(pc))
            response = 200
            roster = { listOf(pc.copy(rawJson = JSONObject().put("capabilities", JSONArray().put("agent")))) }
            session.refreshRoster(invalidated = true)
            until { session.computers.getValue(key).live && session.home.length() == 1 }
            assertEquals(2, count(pc))
        }
    }

    @Test fun eventsDuringAReadProduceOneTrailingReadAndPhoneChangesDoNotReadThePc() {
        val gate = CountDownLatch(1)
        testSession {
            session ->
            until { streams[pc.id]?.emit != null && session.home.length() == 1 }
            val send = requireNotNull(streams[pc.id]?.emit)
            onRead = { _, _ -> check(gate.await(12, TimeUnit.SECONDS)) }
            send("ready")
            until { count(pc) == 2 }
            busy = false
            repeat(30) { send("agent_thread_directory_changed") }
            gate.countDown()
            until { count(pc) == 3 && session.home.length() == 0 }
            localBusy = true
            session.refreshPhone()
            until { session.home.length() == 1 && session.home.getJSONObject(0).getString("title") == "Local" }
            session.foreground()
            delay(1_600)
            assertEquals(3, count(pc))
            assertEquals(0, activity.get())
        }
    }

    @Test fun disconnectDropsLiveStateAndOldStreamCannotWakeTheReconnectedAccount() = testSession { session ->
        session.watchRunning(true)
        until { streams[pc.id]?.emit != null && session.running().snapshots[pc.guid] != null && session.home.length() == 1 }
        val first = requireNotNull(streams[pc.id])
        session.connectivity(false)
        assertEquals(1, unconfirmed.get())
        assertFalse(session.computers.getValue(key).live)
        assertEquals(0, session.home.length())
        assertEquals("unavailable", session.running().state)
        assertNull(session.roster)
        until { first.closed.count == 0L }
        busy = false
        session.connectivity(true)
        until { streams[pc.id] !== first && session.running().snapshots[pc.guid]?.rows?.isEmpty() == true }
        requireNotNull(first.emit)("agent_thread_directory_changed")
        delay(1_650L)
        assertEquals(2, count(pc))
        assertTrue(session.computers.getValue(key).live)
        assertEquals(0, session.home.length())
    }

    @Test fun aDirectoryOutageHidesPresenceButKeepsTheAuthenticatedStream() = testSession { session ->
        until { session.roster != null && streams[pc.id]?.emit != null }
        val first = requireNotNull(streams[pc.id])
        roster = { throw RabiHttpException(503, "Unavailable") }
        session.refreshRoster(invalidated = true, recheck = false)
        until { session.notice.isNotEmpty() }
        assertNull(session.roster)
        assertEquals(1, unconfirmed.get())
        assertFalse(forgotten)
        assertEquals(1L, first.closed.count)
        roster = { listOf(pc) }
        session.refreshRoster(invalidated = true, recheck = false)
        until { session.roster?.get(pc.id) == pc && session.notice.isEmpty() }
    }

    @Test fun authorizationLossEvictsCachedSessionsAndClosesTheListener() = testSession { session ->
        until { streams[pc.id]?.emit != null && recent != null && session.home.length() == 1 }
        val first = requireNotNull(streams[pc.id])
        response = 403
        session.invalidate(pc.id)
        until { session.computers.getValue(key).denied && first.closed.count == 0L }
        assertNull(session.computers.getValue(key).directory)
        assertNull(session.computers.getValue(key).preview)
        assertEquals(0, session.home.length())
        until { MobileAgentPreview.decode(recent, scope, System.currentTimeMillis()).isEmpty() }
        roster = { throw RabiHttpException(401, "Fixture") }
        session.refreshRoster(invalidated = true)
        until { forgotten && session.computers.isEmpty() }
        assertTrue(session.notice.contains("重新登录"))
    }

    @Test fun oldRosterReadCannotReviveARemovedPcOrLoadItsActivity() {
        val blocked = CountDownLatch(1)
        val gate = CountDownLatch(1)
        testSession({
            roster = {
                blocked.countDown()
                check(gate.await(12, TimeUnit.SECONDS))
                listOf(pc)
            }
        }) { session ->
            until { blocked.count == 0L }
            roster = { listOf(slow) }
            session.refreshRoster(invalidated = true)
            gate.countDown()
            until { session.home.length() == 1 }
            assertEquals(setOf(slow.id), session.roster?.keys)
            assertEquals(0, count(pc))
            assertEquals(1, count(slow))
        }
    }

    @Test fun anAccountChangeDuringAReadCannotPublishOrPersistItsResponse() {
        val gate = CountDownLatch(1)
        val finished = CountDownLatch(1)
        testSession({
            onRead = { _, _ -> check(gate.await(12, TimeUnit.SECONDS)); finished.countDown() }
        }) { session ->
            until { count(pc) == 1 }
            accepted = false
            gate.countDown()
            until { finished.count == 0L }
            delay(100)
            assertFalse(session.current())
            assertEquals(0, session.home.length())
            assertTrue(streams.isEmpty())
            assertTrue(MobileAgentPreview.decode(recent, scope, System.currentTimeMillis()).isEmpty())
        }
    }
}
