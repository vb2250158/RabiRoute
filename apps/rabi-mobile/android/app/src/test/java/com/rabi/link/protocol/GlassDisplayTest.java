package com.rabi.link.protocol;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import static org.junit.Assert.*;

public class GlassDisplayTest {
    private static final String ALL = "[\"agent\",\"message\",\"minute\",\"pet\",\"voice\",\"record\",\"delivery\",\"battery\"]";

    @Test public void legacyAndMalformedSettingsUseSafeDefaults() throws Exception {
        for (JSONObject raw : new JSONObject[]{null, new JSONObject(),
                new JSONObject("{always:'false',seconds:3.5,locked:1,triggers:'voice',secret:42}")}) {
            JSONObject normalized = GlassDisplay.normalize(raw);
            assertEquals(9, normalized.length());
            assertTrue(normalized.getBoolean("always"));
            assertFalse(normalized.getBoolean("locked"));
            assertFalse(normalized.getBoolean("screenOff"));
            assertEquals("any", normalized.getString("gate"));
            assertEquals(5, normalized.getInt("seconds"));
            assertFalse(normalized.getBoolean("follow"));
            assertEquals(-1, normalized.getInt("brightness"));
            assertEquals(30, normalized.getInt("fps"));
            assertEquals(ALL, normalized.getJSONArray("triggers").toString());
        }
        GlassDisplay display = new GlassDisplay();
        assertEquals(Long.MAX_VALUE, display.remaining(0));
        display.configure(null, false);
        assertTrue(display.visible(10000));
    }

    @Test public void brightnessAcceptsOnlyWholePercentagesAndBooleanFollow() throws Exception {
        JSONObject raw = new JSONObject("{follow:true}");
        for (int value : new int[]{0, 1, 50, 99, 100}) {
            JSONObject result = GlassDisplay.normalize(raw.put("brightness", value));
            assertTrue(result.getBoolean("follow"));
            assertEquals(value, result.getInt("brightness"));
        }
        raw.put("follow", "true");
        for (Object invalid : new Object[]{-2, -1, 101, 1.5, 4294967299L, true, "50", JSONObject.NULL}) {
            JSONObject result = GlassDisplay.normalize(raw.put("brightness", invalid));
            assertFalse(result.getBoolean("follow"));
            assertEquals(-1, result.getInt("brightness"));
        }
    }

    @Test public void onlySupportedFrameRatesAreAccepted() throws Exception {
        JSONObject raw = new JSONObject();
        for (int value : new int[]{15, 30, 60})
            assertEquals(value, GlassDisplay.normalize(raw.put("fps", value)).getInt("fps"));
        for (Object invalid : new Object[]{0, 24, 15.5, 4294967311L, true, "60", JSONObject.NULL})
            assertEquals(30, GlassDisplay.normalize(raw.put("fps", invalid)).getInt("fps"));
    }

    @Test public void renderingChangesLeaveEventDeadlineUntouched() throws Exception {
        GlassDisplay display = new GlassDisplay();
        JSONObject settings = GlassDisplay.normalize(new JSONObject("{always:false}"));
        display.configure(settings, false);
        display.trigger("agent", 100);
        display.configure(settings.put("follow", true).put("brightness", 75), false);
        assertEquals(4000, display.remaining(1100));
        display.configure(settings.put("fps", 60), false);
        assertEquals(3000, display.remaining(2100));
        display.configure(settings.put("follow", false).put("brightness", 0), false);
        assertEquals(1, display.remaining(5099));
        display.configure(settings.put("brightness", -1), false);
        assertFalse(display.visible(5100));
    }

    @Test public void normalizationFiltersDuplicatesAndPreservesExplicitEmptySelection() throws Exception {
        JSONObject raw = new JSONObject("{always:false,seconds:30,locked:true,triggers:[pet,bad,agent,null,pet]}");
        JSONObject normalized = GlassDisplay.normalize(raw);
        assertEquals("[\"agent\",\"pet\"]", normalized.getJSONArray("triggers").toString());
        assertEquals(5, raw.getJSONArray("triggers").length());
        assertEquals(normalized.toString(), GlassDisplay.normalize(normalized).toString());
        assertEquals(0, GlassDisplay.normalize(raw.put("triggers", new JSONArray())).getJSONArray("triggers").length());
        assertEquals(5, GlassDisplay.normalize(raw.put("seconds", 4294967299L)).getInt("seconds"));
    }

    @Test public void eachSupportedEventAndDurationExpiresExactlyOnTime() throws Exception {
        GlassDisplay display = new GlassDisplay();
        JSONArray events = new JSONArray(ALL);
        for (int seconds : new int[]{3, 5, 10, 30}) {
            display.configure(new JSONObject("{always:false}").put("seconds", seconds), false);
            for (int i = 0; i < events.length(); i++) {
                long start = i * 60000L;
                assertFalse(display.visible(start));
                display.trigger(events.getString(i), start);
                assertEquals(seconds * 1000L, display.remaining(start));
                assertTrue(display.visible(start + seconds * 1000L - 1));
                assertFalse(display.visible(start + seconds * 1000L));
            }
        }
    }

    @Test public void onlyNewSelectedEventsExtendDisplayAcrossHeartbeats() throws Exception {
        GlassDisplay display = new GlassDisplay();
        JSONObject settings = new JSONObject("{always:false,triggers:[pet,voice]}");
        display.configure(settings, false);
        display.trigger("unknown", 1);
        display.trigger("agent", 2);
        assertFalse(display.visible(2));
        display.trigger("pet", 100);
        display.configure(new JSONObject("{always:false,triggers:[voice,pet,pet]}"), false);
        assertEquals(1000, display.remaining(4100));
        display.trigger("voice", 4900);
        display.trigger("pet", 4800);
        display.trigger("battery", 5000);
        assertEquals(4900, display.remaining(5000));
        display.configure(settings, false);
        assertFalse(display.visible(9900));
        display.configure(settings, false);
        assertEquals(0, display.remaining(10000));
    }

    @Test public void continuousModesOverrideGatesAndAreMutuallyExclusive() throws Exception {
        JSONObject raw = new JSONObject("{always:false,locked:true,screenOff:true,gate:off}");
        JSONObject display = GlassDisplay.normalize(raw);
        assertTrue(display.getBoolean("locked"));
        assertFalse(display.getBoolean("screenOff"));
        assertEquals("any", display.getString("gate"));
        display = GlassDisplay.normalize(raw.put("locked", false));
        assertTrue(display.getBoolean("screenOff"));
        assertEquals("any", display.getString("gate"));
        display = GlassDisplay.normalize(raw.put("screenOff", false));
        assertEquals("off", display.getString("gate"));
        assertEquals("any", GlassDisplay.normalize(raw.put("gate", "broken")).getString("gate"));
        assertEquals("any", GlassDisplay.normalize(raw.put("gate", "locked").put("always", true)).getString("gate"));
    }

    @Test public void lockDoesNotAccumulateEventsOrRestoreOldTimers() throws Exception {
        GlassDisplay display = new GlassDisplay();
        JSONObject policy = new JSONObject("{always:false,locked:true,triggers:[message]}");
        display.configure(policy, true);
        assertEquals(Long.MAX_VALUE, display.remaining(10000));
        display.trigger("message", 11000);
        display.configure(policy, false);
        assertEquals(0, display.remaining(12000));
        display.trigger("message", 12000);
        assertEquals(4000, display.remaining(13000));
        display.configure(policy, true);
        assertEquals(Long.MAX_VALUE, display.remaining(13100));
        display.configure(policy, false);
        assertFalse(display.visible(13200));
        display.configure(policy.put("locked", false), true);
        assertFalse(display.visible(21000));
    }

    @Test public void screenOffIsIndependentFromLockAndDoesNotQueueTriggers() throws Exception {
        GlassDisplay display = new GlassDisplay();
        JSONObject policy = new JSONObject("{always:false,screenOff:true,gate:locked}");
        display.configure(policy, true, false);
        assertFalse(display.visible(0));
        display.trigger("agent", 1);
        assertEquals(5000, display.remaining(1));
        display.configure(policy, false, true);
        assertEquals(Long.MAX_VALUE, display.remaining(2));
        display.trigger("agent", 3);
        display.configure(policy, false, false);
        assertFalse(display.visible(4));
        display.trigger("agent", 5);
        assertTrue(display.visible(6));
    }

    @Test public void gatedEventsRequireNewTriggerAfterEachExit() throws Exception {
        for (String gate : new String[]{"locked", "off"}) {
            GlassDisplay display = new GlassDisplay();
            JSONObject settings = new JSONObject("{always:false}").put("gate", gate);
            boolean lock = "locked".equals(gate);
            display.configure(settings, !lock, lock);
            display.trigger("agent", 0);
            assertFalse(display.visible(0));
            display.configure(settings, lock, !lock);
            assertFalse(display.visible(1));
            display.trigger("agent", 2);
            display.configure(settings, lock, !lock);
            assertEquals(4999, display.remaining(3));
            display.configure(settings, false, false);
            assertFalse(display.visible(4));
            display.configure(settings, lock, !lock);
            assertFalse(display.visible(5));
            display.trigger("agent", 6);
            assertTrue(display.visible(7));
            display.configure(settings.put("gate", "any"), lock, !lock);
            assertFalse(display.visible(8));
        }
    }

    @Test public void changedPolicyDoesNotReviveEarlierEvents() throws Exception {
        GlassDisplay display = new GlassDisplay();
        JSONObject policy = new JSONObject("{always:false,triggers:[agent]}");
        display.configure(policy, false);
        display.trigger("agent", 0);
        display.configure(policy.put("seconds", 30), false);
        assertFalse(display.visible(1));
        display.trigger("agent", 2);
        display.configure(policy.put("triggers", new JSONArray()), false);
        display.trigger("agent", 3);
        assertFalse(display.visible(4));
        display.configure(policy.put("always", true), false);
        assertEquals(Long.MAX_VALUE, display.remaining(5));
        display.configure(policy.put("always", false), false);
        assertFalse(display.visible(6));
    }
}
