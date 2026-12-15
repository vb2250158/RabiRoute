package com.rabi.link;

import org.junit.Test;
import static org.junit.Assert.*;

public class GlassAssistantFeedTest {
    private final GlassAssistantFeed feed = new GlassAssistantFeed();

    @Test public void rejectsPrivateOldAndDuplicateReceipts() {
        assertFalse(feed.admit(1000, "a", "first", 2500, 3000));
        feed.begin("a");
        assertFalse(feed.admit(0, "a", "hidden", 2500, 3000));
        assertFalse(feed.admit(1000, "call_1", "call", 2500, 3000));
        assertFalse(feed.admit(1000, "a", "old", 999, 3000));
        assertFalse(feed.admit(1000, "a", "queued", 1500, 20000));
        assertFalse(feed.admit(1000, "a", "future", 3500, 3000));
        assertFalse(feed.admit(1000, "a", "", 2500, 3000));
        assertTrue(feed.admit(1000, "a", "first", 2500, 3000));
        assertFalse(feed.admit(1000, "a", "first", 2500, 3200));
        assertFalse(feed.admit(1000, "a", "delayed", 2400, 3200));
        assertTrue(feed.admit(1000, "a", "next", 3100, 3300));
        feed.begin("b");
        assertFalse(feed.admit(1000, "a", "wrong", 4000, 4100));
        feed.begin("");
        assertFalse(feed.admit(1000, "b", "paused", 4400, 4500));
    }

    @Test public void sendsPhaseChangesOnceAndDoesNotOverwriteFinalText() {
        feed.begin("a");
        assertNull(feed.changedState(0, "ready"));
        assertEquals(GlassAssistantFeed.State.LISTENING, feed.changedState(1000, "ready"));
        assertNull(feed.changedState(1000, "processing"));
        assertEquals(GlassAssistantFeed.State.MODEL, feed.changedState(1000, "missing"));
        assertNull(feed.changedState(1000, "modelError"));
        assertTrue(feed.admit(1000, "a", "first", 2500, 3000));
        assertNull(feed.changedState(1000, "active"));
        assertEquals(GlassAssistantFeed.State.LISTENING, feed.changedState(4000, "ready"));
        assertNull(feed.changedState(4000, "ready"));
        assertEquals(GlassAssistantFeed.State.PC, feed.changedState(4000, "offline"));
        assertEquals(GlassAssistantFeed.State.NETWORK, feed.changedState(4000, "network"));
    }
}
