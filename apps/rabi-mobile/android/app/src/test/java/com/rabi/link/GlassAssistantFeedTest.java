package com.rabi.link;

import com.rabi.link.modules.rokid.GlassVoiceFrame;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class GlassAssistantFeedTest {
    private final GlassAssistantFeed feed = new GlassAssistantFeed();

    @Test public void idlePcmHidesMicEvenWhenBackgroundIsLoud() {
        GlassAssistantFeed.Meter meter = new GlassAssistantFeed.Meter(now -> new float[]{0.1f});
        assertFalse(meter.accept(100, false));
        assertEquals(-1, meter.current(100));
        assertTrue(meter.accept(200, true));
        assertTrue(meter.current(200) > 0);
        assertTrue(meter.accept(220, false));
        assertEquals(-1, meter.current(220));
        assertFalse(meter.accept(230, false));
        assertTrue(meter.accept(240, true));
        assertEquals(-1, meter.current(1740));
    }

    @Test public void trailingPauseKeepsTheMicrophoneWithoutRepeatedFramesUntilInputStalls() {
        int[] snapshots = {0};
        GlassAssistantFeed.Meter meter = new GlassAssistantFeed.Meter(now -> {
            snapshots[0]++;
            return new float[]{0.8f, 0, 0.001f, 0};
        });
        assertEquals(-1, meter.current(0));
        assertTrue(meter.accept(0, true));
        assertEquals(0, meter.current(0));
        for (long now = 10; now < 2000; now += 10) assertFalse(meter.accept(now, true));
        assertEquals(8, snapshots[0]);
        assertEquals(0, meter.current(2000));
        assertEquals(1490L, meter.expiresIn(2000));
        assertEquals(0, meter.current(3489));
        assertEquals(-1, meter.current(3490));
        assertTrue(meter.accept(3500, true));
        assertEquals(0, meter.current(3500));
    }

    @Test public void meterUsesRecentRmsPeakAndRateLimitsChangesBeforePosting() {
        float[] bars = {0.9f, 0.005f, 0, 0};
        GlassAssistantFeed.Meter meter = new GlassAssistantFeed.Meter(now -> bars);
        assertTrue(meter.accept(1000, true));
        int quiet = meter.current(1000);
        assertTrue(quiet > 0 && quiet < 5);
        bars[2] = 0.05f;
        assertFalse(meter.accept(1249, true));
        assertEquals(quiet, meter.current(1249));
        assertTrue(meter.accept(1250, true));
        int speech = meter.current(1250);
        assertTrue(speech > quiet && speech < 10);
        bars[3] = 1f;
        assertTrue(meter.accept(1500, true));
        assertEquals(10, meter.current(1500));
        assertFalse(meter.accept(1300, true));
        assertFalse(meter.accept(1750, true));
        assertEquals(-1, new GlassAssistantFeed.Meter(now -> bars).current(1800));
    }

    @Test public void onlyFreshRequestsFromTheCurrentAssistantCanStart() {
        assertFalse(feed.start(1000, "a", "first", 2500, 3000));
        feed.begin("a");
        assertTrue(feed.active());
        assertFalse(feed.start(0, "a", "hidden", 2500, 3000));
        assertFalse(feed.start(1000, "call_1", "call", 2500, 3000));
        assertFalse(feed.start(1000, "a", "old", 999, 3000));
        assertFalse(feed.start(1000, "a", "queued", 1500, 20000));
        assertFalse(feed.start(1000, "a", "future", 3500, 3000));
        assertFalse(feed.start(1000, "a", "", 2500, 3000));
        assertNull(feed.finish(1000, "a", "cached", 2500, 3000, "old"));
        assertTrue(feed.start(1000, "a", "first", 2500, 3000));
        assertFalse(feed.start(1000, "a", "first", 2500, 3050));
        assertNull(feed.finish(1000, "call_1", "first", 2500, 3100, "private"));
        assertNull(feed.finish(1000, "a", "different", 2500, 3100, "stale"));
        assertEquals("final", feed.finish(1000, "a", "first", 2500, 3200, "current"));
        assertFalse(feed.start(1000, "a", "first", 2500, 3300));
        assertNull(feed.finish(1000, "a", "first", 2500, 3300, "duplicate"));
        assertNull(feed.finish(1000, "a", "first", 2500, 3300, null));
        assertFalse(feed.start(1000, "a", "delayed", 2400, 3300));
    }

    @Test public void lateResultCannotReplaceNextRequestAfterPauseOrRebind() {
        feed.begin("a");
        assertTrue(feed.start(1000, "a", "first", 2500, 3000));
        assertTrue(feed.start(1000, "a", "next", 3100, 3300));
        assertNull(feed.finish(1000, "a", "first", 2500, 3400, "old"));
        assertNull(feed.finish(1000, "a", "first", 2500, 3400, null));
        assertNull(feed.finish(3400, "a", "next", 3100, 3500, "rebound"));
        feed.begin("b");
        assertNull(feed.finish(1000, "a", "next", 3100, 3500, "replaced"));
        assertFalse(feed.start(1000, "a", "wrong", 4000, 4100));
        assertTrue(feed.start(1000, "b", "last", 4000, 4100));
        feed.begin("");
        assertFalse(feed.active());
        assertNull(feed.finish(1000, "b", "last", 4000, 4200, "paused"));
    }

    @Test public void matchingFailureSilenceAndExpiryClearTheGlyph() {
        feed.begin("a");
        assertTrue(feed.start(1000, "a", "first", 2500, 3000));
        assertEquals("clear", feed.finish(1000, "a", "first", 2500, 3010, null));
        assertTrue(feed.start(1000, "a", "first", 2500, 3200));
        assertEquals("clear", feed.finish(1000, "a", "first", 2500, 3300, "   "));
        assertTrue(feed.start(1000, "a", "next", 3400, 3400));
        assertEquals("clear", feed.finish(1000, "a", "next", 3400, 18401, "late"));
    }

    @Test public void foregroundOwnsItsAudioUntilWakeAndBackgroundResumesOnlyOnNewAudio() {
        assertFalse(feed.selectUtterance("pcm", true, 2000));
        feed.begin("capture");
        assertFalse(feed.startUtterance(1000, "pcm", "wake", 2000));
        assertTrue(feed.start(1000, "capture", "previous", 2200, 2200));
        assertTrue(feed.selectUtterance("pcm", true, 2300));
        assertNull(feed.finish(1000, "capture", "previous", 2200, 2400, "previous"));
        assertFalse(feed.start(1000, "capture", "duplicate", 2500, 2600));
        assertTrue(feed.startUtterance(1000, "pcm", "active", 2600));
        assertFalse(feed.selectUtterance("pcm", true, 2601));
        assertNull(feed.finishUtterance(1000, "pcm", "wrong", 2650, "wrong"));
        assertEquals("final", feed.finishUtterance(1000, "pcm", "active", 2700, "current"));
        assertNull(feed.finishUtterance(1000, "pcm", "active", 2710, "duplicate"));
        assertFalse(feed.start(1000, "capture", "copied", 2800, 2900));
        assertTrue(feed.selectUtterance("pcm", false, 3000));
        assertFalse(feed.start(1000, "capture", "delayed", 2800, 3100));
        assertFalse(feed.start(1000, "capture", "boundary", 3000, 3100));
        assertTrue(feed.start(1000, "capture", "new", 3100, 3200));
        assertEquals("final", feed.finish(1000, "capture", "new", 3100, 3300, "new"));
    }

    @Test public void foregroundRejectsStaleOwnersAndClearsFailuresAndSilence() {
        feed.begin("capture");
        assertTrue(feed.selectUtterance("old", true, 2000));
        assertFalse(feed.startUtterance(0, "old", "hidden", 2050));
        assertTrue(feed.startUtterance(1000, "old", "first", 2100));
        assertTrue(feed.selectUtterance("new", true, 2200));
        assertFalse(feed.selectUtterance("old", false, 2210));
        assertNull(feed.finishUtterance(1000, "old", "first", 2300, "old"));
        assertTrue(feed.startUtterance(1000, "new", "retry", 2400));
        assertNull(feed.finishUtterance(1000, "old", "retry", 2450, "old"));
        assertEquals("clear", feed.finishUtterance(1000, "new", "retry", 2500, null));
        assertTrue(feed.startUtterance(1000, "new", "silent", 2600));
        assertEquals("clear", feed.finishUtterance(1000, "new", "silent", 2700, "  "));
        assertTrue(feed.startUtterance(1000, "new", "last", 2800));
        feed.begin("");
        assertNull(feed.finishUtterance(1000, "new", "last", 2900, "past"));
    }

    @Test public void onlyTheCurrentRecognizedTextIsShownWithConfiguredLifetime() throws Exception {
        JSONObject item = new JSONObject().put("k", "voice").put("seconds", 3);
        JSONObject policy = new JSONObject().put("mode", "event").put("rules", new JSONObject().put("voice", 9));
        GlassVoiceFrame processing = new GlassVoiceFrame(item, policy, "transcribing", "old");
        assertEquals("transcribing", processing.getState());
        assertEquals(15000L, processing.getDurationMs());
        assertEquals("", processing.getText());
        GlassVoiceFrame result = new GlassVoiceFrame(item, policy, "final", "本次\n识别结果");
        assertEquals(9000L, result.getDurationMs());
        JSONObject packet = result.packet(42);
        assertEquals("final", packet.getString("status"));
        assertEquals("本次 识别结果", packet.getString("text"));
        assertEquals(42L, packet.getLong("seq"));
        assertEquals(3, packet.length());
        assertEquals(3000L, new GlassVoiceFrame(item, null, "final", "ok").getDurationMs());
        assertEquals("clear", new GlassVoiceFrame(item, null, "listen", "listening").getState());
    }

    @Test public void iconOnlyAndSmallLayoutsNeverSendText() throws Exception {
        for (JSONObject item : new JSONObject[] {new JSONObject().put("brief", true), new JSONObject().put("scale", 75)}) {
            GlassVoiceFrame frame = new GlassVoiceFrame(item, null, "final", "private");
            assertEquals("clear", frame.getState());
            assertEquals(0, frame.getDurationMs());
            assertEquals("", frame.packet(1).getString("text"));
        }
    }

    @Test public void escapedAndSupplementaryTextStaysWithinTheTransportBudget() throws Exception {
        for (String symbol : new String[] { "试", "😀", "\u0001x" }) {
            StringBuilder input = new StringBuilder("test");
            for (int i = 0; i < 320; i++) input.append(symbol);
            GlassVoiceFrame frame = new GlassVoiceFrame(new JSONObject(), null, "final", input.toString());
            JSONObject packet = frame.packet(Long.MAX_VALUE).put("event", "voice")
                    .put("session", "00000000-0000-0000-0000-000000000000");
            assertTrue(packet.toString().getBytes(StandardCharsets.UTF_8).length <= 1024);
            assertFalse(Character.isHighSurrogate(frame.getText().charAt(frame.getText().length()-2)));
        }
    }
}
