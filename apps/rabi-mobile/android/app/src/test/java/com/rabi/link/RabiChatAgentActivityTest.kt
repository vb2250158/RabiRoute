package com.rabi.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RabiChatAgentActivityTest {
    private val target = RabiChatAgentActivity.Target("account-a", "pc-a", "night")

    @Test
    fun nativeEventsInvalidateOlderSnapshotResultsAndTimeouts() {
        val activity = RabiChatAgentActivity()
        activity.select(target)
        val first = activity.beginSnapshot(refresh = false)!!
        assertNull(activity.beginSnapshot(refresh = false))
        assertTrue(activity.applyEvent(target, "working"))
        assertFalse(activity.applySnapshot(first, "idle"))
        assertFalse(activity.applySnapshot(first, "timeout", complete = false))
        assertEquals("working", activity.currentStatus(target))
        assertTrue(activity.applyEvent(target, "idle"))
        assertEquals("idle", activity.currentStatus(target))
        assertNull(activity.beginSnapshot(refresh = false))
    }

    @Test
    fun eventsAreScopedByAccountWorkerAndWireRoute() {
        val activity = RabiChatAgentActivity()
        activity.select(target)
        assertFalse(activity.applyEvent(target.copy(accountScope = "account-b"), "working"))
        assertFalse(activity.applyEvent(target.copy(workerId = "pc-b"), "working"))
        assertFalse(activity.applyEvent(target.copy(routeId = "other"), "working"))
        assertFalse(activity.applyEvent(target, "unknown"))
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
}
