package com.rabi.link

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RabiChatAgentActivityTest {
    private val target = RabiChatAgentActivity.Target("account-a", "pc-a", "night")

    @After
    fun clearSharedState() = RabiChatAgentActivity.clear()

    private fun record(value: String, route: RabiChatAgentActivity.Target = target) =
        RabiChatAgentActivity.recordEvent(route.accountScope, route.workerId, route.routeId, value)

    private fun RabiChatAgentActivity.receive(route: RabiChatAgentActivity.Target, value: String): Boolean {
        record(value, route)
        return applyRecordedEvent(route, value)
    }

    @Test
    fun nativeEventsInvalidateOlderSnapshotResultsAndTimeouts() {
        val activity = RabiChatAgentActivity()
        activity.select(target)
        val first = activity.beginSnapshot(refresh = false)!!
        assertNull(activity.beginSnapshot(refresh = false))
        assertTrue(activity.receive(target, "working"))
        assertFalse(activity.applySnapshot(first, "idle"))
        assertFalse(activity.applySnapshot(first, "timeout", complete = false))
        assertEquals("working", activity.currentStatus(target))
        assertTrue(activity.receive(target, "idle"))
        assertEquals("idle", activity.currentStatus(target))
        assertNull(activity.beginSnapshot(refresh = false))
    }

    @Test
    fun eventsAreScopedByAccountWorkerAndWireRoute() {
        val activity = RabiChatAgentActivity()
        activity.select(target)
        assertFalse(activity.receive(target.copy(accountScope = "account-b"), "working"))
        assertFalse(activity.receive(target.copy(workerId = "pc-b"), "working"))
        assertFalse(activity.receive(target.copy(routeId = "other"), "working"))
        assertFalse(activity.receive(target, "unknown"))
        assertNull(activity.currentStatus(target))
    }

    @Test
    fun reconnectAndSwitchAwayAndBackRejectObsoleteRequests() {
        val activity = RabiChatAgentActivity()
        activity.select(target)
        val initial = activity.beginSnapshot(refresh = false)!!
        val reconnect = activity.beginSnapshot(refresh = true)!!
        assertFalse(activity.applySnapshot(initial, "working"))
        activity.select(target.copy(routeId = "other"))
        activity.select(target)
        assertFalse(activity.applySnapshot(reconnect, "working"))
        val current = activity.beginSnapshot(refresh = false)!!
        assertTrue(activity.applySnapshot(current, "timeout", complete = false))
        assertTrue(activity.applySnapshot(current, "idle"))
        assertEquals("idle", activity.currentStatus(target))
    }

    @Test
    fun backgroundEventsAreVisibleBeforeHeaderSelectionAndStillVerified() {
        val activity = RabiChatAgentActivity()
        record("working")
        assertEquals("working", activity.currentStatus(target))
        activity.select(target)
        val request = activity.beginSnapshot(false)!!
        assertNull(activity.beginSnapshot(false))
        assertTrue(activity.applyRecordedEvent(target, "working"))
        assertTrue(activity.applySnapshot(request, "idle"))
        assertFalse(activity.applyRecordedEvent(target, "working"))
        activity.select(null)
        assertEquals("idle", RabiChatAgentActivity().currentStatus(target))
        record("working")
        activity.select(target)
        assertEquals("working", activity.currentStatus(target))
        assertNotNull(activity.beginSnapshot(false))
    }

    @Test
    fun serviceReceiptFencesOlderReadEvenBeforeTheBroadcastIsDelivered() {
        val activity = RabiChatAgentActivity()
        activity.select(target)
        val request = activity.beginSnapshot(false)!!
        record("working")
        record("idle")
        assertFalse(activity.applySnapshot(request, "timeout", complete = false))
        assertFalse(activity.applySnapshot(request, "working"))
        assertFalse(activity.applyRecordedEvent(target, "working"))
        assertTrue(activity.applyRecordedEvent(target, "idle"))
        assertEquals("idle", activity.currentStatus(target))
    }

    @Test
    fun disconnectRejectsLateResultsAndBroadcastsOnlyForTheMatchingAccount() {
        val other = target.copy(accountScope = "account-b")
        val activity = RabiChatAgentActivity()
        record("working")
        record("idle", other)
        activity.select(target)
        val first = activity.beginSnapshot(false)!!
        RabiChatAgentActivity.invalidate(target.accountScope)
        assertFalse(activity.applyRecordedEvent(target, "working"))
        assertFalse(activity.applySnapshot(first, "working"))
        assertNull(activity.currentStatus(target))
        assertEquals("idle", RabiChatAgentActivity().currentStatus(other))
        val cold = activity.beginSnapshot(false)!!
        RabiChatAgentActivity.clear()
        assertFalse(activity.applySnapshot(cold, "working"))
        assertNull(RabiChatAgentActivity().currentStatus(other))
        assertNotNull(activity.beginSnapshot(false))
    }

    @Test
    fun failuresAndProvisionalTimeoutsAllowOneNewReadWithoutReplayingTheError() {
        val activity = RabiChatAgentActivity()
        activity.select(target)
        val request = activity.beginSnapshot(false)!!
        assertTrue(activity.applySnapshot(request, "timeout", complete = false))
        val retry = activity.beginSnapshot(false)!!
        assertNull(activity.beginSnapshot(false))
        assertFalse(activity.applySnapshot(request, "idle"))
        assertTrue(activity.applySnapshot(retry, "manager_unreachable"))
        assertEquals("manager_unreachable", activity.currentStatus(target))
        assertNull(RabiChatAgentActivity().currentStatus(target))
        assertNotNull(activity.beginSnapshot(false))
    }

    @Test
    fun cachedPreviewExpiresWithoutExtendingItsLifetimeOnRead() {
        var time = 20_000L
        val recent = RabiChatAgentActivity.Recent { time }
        val activity = RabiChatAgentActivity(recent)
        recent.record(target, "idle")
        time += RabiChatAgentActivity.PREVIEW_MS - 1
        assertEquals("idle", activity.currentStatus(target))
        time++
        assertNull(activity.currentStatus(target))
        activity.select(target)
        assertFalse(activity.applyRecordedEvent(target, "idle"))
        assertTrue(activity.applySnapshot(activity.beginSnapshot(false)!!, "working"))
        activity.select(null)
        time--
        assertNull(activity.currentStatus(target))
    }

    @Test
    fun boundedPreviewsDoNotCancelAnUnrelatedInFlightRead() {
        val recent = RabiChatAgentActivity.Recent { 0L }
        val activity = RabiChatAgentActivity(recent)
        recent.record(target, "idle")
        activity.select(target)
        val request = activity.beginSnapshot(false)!!
        repeat(RabiChatAgentActivity.MAX_ROUTES) { recent.record(target.copy(routeId = "r-$it"), "working") }
        assertNull(activity.currentStatus(target))
        assertTrue(activity.applySnapshot(request, "working"))
        assertEquals("working", activity.currentStatus(target))
    }
}
