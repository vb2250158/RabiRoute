package com.rabi.link.modules.rokid

import com.rabi.link.MobileAgentSync.Running
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class GlassAgentFeedTest {
    private val first = RabiLinkPc("pc", "a", "Office", "", "", true, "", JSONObject())
    private val second = first.copy(id = "pc2", guid = "b", name = "Home")

    private fun sample(pc: RabiLinkPc, at: Long, title: String? = null, ready: Boolean = true) =
        RunningAgentDirectory.load(at, pc.guid, pc.name) {
            val response = JSONObject("""{"ready":true,"peerReady":true,
                "sources":[{"sourceId":"s","state":"ready","activityComplete":true,"provider":"codex"}],
                "threads":[]}""")
            response.put("ready", ready)
            response.getJSONArray("sources").getJSONObject(0).put("observedAt", at)
            if (title != null) response.getJSONArray("threads").put(
                JSONObject().put("sourceId", "s").put("id", "task")
                    .put("provider", "codex").put("state", "running").put("title", title))
            response
        }

    @Test fun openingLateOrReceivingAnotherComputerDoesNotRenewTheLease() {
        val feed = GlassAgentFeed()
        val running = sample(first, 100, "Active")
        val seen = mutableListOf<Long>()
        fun update(at: Long, other: RunningAgentDirectory.Snapshot?) {
            feed.update(Running(listOf(first, second), mapOf("a" to running, "b" to other), "ready"),
                at, observe = { pc, _, receipt -> if (pc.guid == "a") seen += receipt })
        }
        update(20_000, null)
        assertEquals(45_100L, feed.directory.nextExpiry)
        assertTrue(feed.preview(20_000).getBoolean("partial"))
        update(40_000, sample(second, 40_000))
        assertEquals(listOf(100L), seen)
        assertEquals(45_100L, feed.directory.nextExpiry)
        assertFalse(feed.preview(45_099).optBoolean("partial"))
        assertEquals("unknown", feed.preview(45_100).getString("status"))
        assertNull(feed.directory.nextExpiry)
        update(48_000, sample(second, 48_000, "New"))
        val page = feed.preview(48_000)
        assertEquals(1, page.getInt("count"))
        assertTrue(page.getBoolean("partial"))
        assertEquals("New", page.getString("text"))
        assertEquals(listOf(100L), seen)
    }

    @Test fun anEmptyResultHasItsOwnDeadlineEvenWithNoVisibleRows() {
        val feed = GlassAgentFeed()
        val empty = Running(listOf(first), mapOf("a" to sample(first, 100)), "ready")
        feed.update(empty, 10_000)
        assertEquals(45_100L, feed.nextExpiry(10_000))
        assertEquals("idle", feed.preview(45_099).getString("status"))
        feed.update(empty, 45_100)
        val stale = feed.preview(45_100)
        assertEquals("unknown", stale.getString("status"))
        assertEquals("unavailable", stale.getString("agentSync"))
        assertNull(feed.nextExpiry(45_100))
        feed.update(empty.copy(snapshots = mapOf("a" to sample(first, 46_000))), 46_020)
        assertEquals("idle", feed.preview(46_020).getString("status"))
        assertEquals(91_000L, feed.nextExpiry(46_020))
    }

    @Test fun staleSnapshotNeverStartsWatchingAnOldTurn() {
        val feed = GlassAgentFeed()
        val old = Running(listOf(first), mapOf("a" to sample(first, 1, "Old")), "ready")
        feed.update(old, 45_001, observe = { _, _, _ -> fail("expired turn") })
        assertEquals("unknown", feed.preview(45_001).getString("status"))
        assertNull(feed.directory.nextExpiry)
    }

    @Test fun unrelatedUiEventsDoNotRepublishOrRestartAWatch() {
        val feed = GlassAgentFeed()
        val active = sample(first, 2, "Task")
        val data = Running(listOf(first), mapOf("a" to active), "ready")
        assertEquals(GlassAgentFeed.Change.ARRIVED, feed.update(data, 2))
        assertEquals(GlassAgentFeed.Change.NONE, feed.update(data.copy(), 7_000,
            observe = { _, _, _ -> fail("duplicate observation") }))
        assertEquals(GlassAgentFeed.Change.REFRESHED,
            feed.update(data.copy(snapshots = mapOf("a" to sample(first, 8_000, "Task"))), 8_000))
        assertEquals(53_000L, feed.directory.nextExpiry)
        val loading = data.copy(snapshots = emptyMap())
        assertEquals(GlassAgentFeed.Change.REFRESHED, feed.update(loading, 9_000))
        assertEquals("loading", feed.preview(9_000).getString("agentSync"))
        assertEquals(GlassAgentFeed.Change.REFRESHED,
            feed.update(data.copy(snapshots = mapOf("a" to null)), 9_001))
        assertEquals("unavailable", feed.preview(9_001).getString("agentSync"))
    }

    @Test fun removingTheOnlyBusyComputerPreservesTheOtherComputersConfirmedIdleState() {
        val feed = GlassAgentFeed()
        val idle = sample(first, 1)
        feed.update(Running(listOf(first, second), mapOf("a" to idle, "b" to sample(second, 1, "Task")), "ready"), 1)
        assertEquals("working", feed.preview(1).getString("status"))
        feed.update(Running(listOf(first), mapOf("a" to idle), "ready"), 2,
            observe = { _, _, _ -> fail("unchanged computer should not be reapplied") })
        assertEquals("idle", feed.preview(2).getString("status"))
        feed.update(Running(emptyList(), emptyMap(), "offline"), 3)
        assertEquals("unknown", feed.preview(3).getString("status"))
    }

    @Test fun incompleteFailuresAndSignOutDoNotImplyIdle() {
        val feed = GlassAgentFeed()
        fun page(data: Running): JSONObject {
            feed.update(data, 100)
            return feed.preview(100)
        }
        val waiting = Running(listOf(first), emptyMap(), "ready")
        assertEquals("loading", page(waiting).getString("agentSync"))
        assertEquals("unavailable", page(waiting.copy(snapshots = mapOf("a" to null))).getString("agentSync"))
        val idle = page(waiting.copy(snapshots = mapOf("a" to sample(first, 100))))
        assertEquals("idle", idle.getString("status"))
        assertFalse(idle.has("agentSync"))
        val warming = page(waiting.copy(snapshots = mapOf("a" to sample(first, 100, ready = false))))
        assertEquals("unknown", warming.getString("status"))
        for (state in listOf("offline", "signedOut", "unavailable")) {
            val empty = page(Running(emptyList(), emptyMap(), state))
            assertEquals("unknown", empty.getString("status"))
            assertEquals(state, empty.getString("agentSync"))
        }
    }

    @Test fun failedAndReplacedComputersRetireOnlyTheirOwnWatches() {
        val feed = GlassAgentFeed()
        val active = Running(listOf(first, second), mapOf("a" to sample(first, 1, "A"),
            "b" to sample(second, 1, "B")), "ready")
        val reset = mutableListOf<String>()
        feed.update(active, 1)
        val failed = active.copy(snapshots = active.snapshots + ("b" to null))
        feed.update(failed, 2, reset = { reset += it })
        feed.update(failed, 3, reset = { reset += it })
        assertEquals(listOf("b"), reset)
        assertEquals("A", feed.preview(3).getString("text"))
        val replaced = failed.copy(workers = listOf(first.copy(id = "new"), second),
            snapshots = mapOf("b" to null))
        feed.update(replaced, 4, reset = { reset += it })
        assertEquals(listOf("b", "a"), reset)
        assertEquals("unknown", feed.preview(4).getString("status"))
        feed.update(active.copy(snapshots = active.snapshots + ("a" to sample(first, 5, "A2"))), 5)
        assertEquals(2, feed.preview(5).getInt("count"))
    }

    @Test fun editorUsesConfirmedGlassFrameThenPhoneWithoutLeakingAcrossAccountsOrHidingSensors() {
        val feed = GlassAgentFeed()
        feed.update(Running(listOf(first), mapOf("a" to sample(first, 1, "Phone")), "ready"), 1)
        val page = feed.preview(1)
        val raw = """{"glassLevel":80,"voiceLevel":3,"status":"working","count":1,"partial":true,"text":"Glass"}"""
        assertEquals(raw, GlassAgentFeed.editorStatus(raw, page, true))
        val local = JSONObject(GlassAgentFeed.editorStatus(raw, page, false))
        assertEquals("Phone", local.getString("text"))
        assertFalse(local.has("partial"))
        assertEquals(3, local.getInt("voiceLevel"))
        assertEquals(80, local.getInt("glassLevel"))
        assertEquals("Phone", JSONObject(GlassAgentFeed.editorStatus("""{"status":"unknown"}""", page, true))
            .getString("text"))
        feed.update(Running(emptyList(), emptyMap(), "signedOut"), 2)
        val cleared = JSONObject(GlassAgentFeed.editorStatus(raw, feed.preview(2), true))
        assertEquals("signedOut", cleared.getString("agentSync"))
        assertEquals("unknown", cleared.getString("status"))
        assertEquals("", cleared.getString("text"))
        assertFalse(cleared.has("partial"))
        assertFalse(feed.packet(2, false, 5, false).has("agentSync"))
    }
}
