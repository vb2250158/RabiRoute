package com.rabi.link.protocol;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import java.util.Arrays;
import java.util.HashSet;
import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;

public class GlassDisplayTest {
    private GlassDisplay widgets(JSONObject settings, String... ids) {
        GlassDisplay policy=new GlassDisplay();
        policy.setVisibleItems(new HashSet<>(Arrays.asList(ids)));
        policy.configure(GlassDisplay.wire(settings),false,false);
        return policy;
    }

    @Test public void sixteenFullRulesRoundTripWithinOneHeartbeat() throws Exception {
        JSONObject rules=new JSONObject();
        for(int i=0;i<16;i++)rules.put("pet-"+(123456789+i),new JSONObject("{mode:pin,period:hour,seconds:30}"));
        JSONObject raw=new JSONObject("{mode:always,onlyOff:true,brightness:100,follow:false,fps:60}").put("rules",rules);
        JSONObject stored=GlassDisplay.normalize(raw);
        JSONObject wire=GlassDisplay.wire(stored);
        JSONObject packet=new JSONObject("{event:ping,locked:false,off:false,brightness:100,level:100,phoneCharging:false}")
                .put("session","12345678-1234-1234-1234-123456789abc").put("display",wire);
        assertTrue((GlassWidgets.PREFIX+packet).getBytes(StandardCharsets.UTF_8).length<=1024);
        assertEquals(stored.toString(),GlassDisplay.normalize(wire).toString());
        assertEquals(16,stored.getJSONObject("rules").length());
        assertEquals(30,stored.getJSONObject("rules").getJSONObject("pet-123456789").getInt("seconds"));
    }

    @Test public void pinNeverWakesAndEachInstanceHasItsOwnDeadline() throws Exception {
        JSONObject raw=new JSONObject("{mode:event,rules:{pet:{mode:event,seconds:1},'pet-2':{mode:event,seconds:30}}}");
        GlassDisplay policy=widgets(raw,"clock","pet","pet-2","battery");
        policy.trigger("clock",90);
        policy.trigger("battery",100);
        assertFalse(policy.visible(100));
        policy.trigger("pet",100);
        assertTrue(policy.visible(100));
        assertTrue(policy.showsItem("battery",100));
        assertFalse(policy.showsItem("pet-2",100));
        policy.trigger("pet-2",500);
        assertEquals(600,policy.remaining(500));
        policy.configure(GlassDisplay.wire(raw.put("brightness",55)),true,false);
        assertEquals(29400,policy.remaining(1100));
        assertFalse(policy.showsItem("pet",1100));
        assertTrue(policy.showsItem("pet-2",1100));
        assertFalse(policy.visible(30500));
        policy.trigger("pet",40000);
        policy.trigger("pet",40950);
        assertTrue(policy.visible(41949));
        assertFalse(policy.visible(41950));
    }

    @Test public void screenGateHonorsScreenStateNotJustKeyguardAndDropsDeferredEvents() throws Exception {
        JSONObject raw=new JSONObject("{mode:event,onlyOff:true,rules:{reply:{mode:event,seconds:7}}}");
        GlassDisplay policy=widgets(raw,"reply","clock");
        policy.configure(raw,true,false);
        policy.trigger("reply",100);
        assertFalse(policy.visible(100));
        policy.configure(raw,false,true);
        assertFalse(policy.visible(200));
        policy.trigger("reply",300);
        assertEquals(7000,policy.remaining(300));
        policy.configure(raw,true,false);
        policy.configure(raw,true,true);
        assertFalse(policy.visible(400));
        raw.put("mode","off");
        policy.configure(raw,false,true);
        assertTrue(policy.visible(500));
        assertTrue(policy.showsItem("clock",500));
        assertFalse(policy.showsItem("reply",500));
        policy.configure(raw,true,false);
        assertFalse(policy.visible(501));
        policy.configure(raw.put("mode","always"),false,false);
        assertTrue(policy.visible(502));
        assertFalse(policy.showsItem("reply",502));
        policy.trigger("reply",510);
        assertTrue(policy.showsItem("reply",7509));
        assertTrue(policy.visible(7510));
        assertFalse(policy.showsItem("reply",7510));
    }

    @Test public void onlyMatchingWidgetWakesAndRemovingOrEditingOneDoesNotResetOthers() throws Exception {
        JSONObject raw=new JSONObject("{mode:event,rules:{question:{mode:event,seconds:2},reply:{mode:event,seconds:9},"+
                "battery:{mode:event,seconds:20},phoneBattery:{mode:event,seconds:1}}}");
        GlassDisplay policy=widgets(raw,"reply","question","phoneBattery","battery");
        policy.trigger("reply",0);
        assertEquals(9,policy.contentSeconds("reply",3));
        assertFalse(policy.showsItem("question",0));
        policy.trigger("phoneBattery",100);
        assertFalse(policy.showsItem("battery",101));
        raw.getJSONObject("rules").getJSONObject("phoneBattery").put("seconds",21);
        policy.configure(raw,false);
        assertEquals(8800,policy.remaining(200));
        policy.setVisibleItems(new HashSet<>(Arrays.asList("question","phoneBattery")));
        assertFalse(policy.visible(300));
        policy.trigger("reply",310);
        assertFalse(policy.visible(310));
        policy.trigger("question",400);
        assertEquals(2000,policy.remaining(400));
    }

    @Test public void hourlyClockUsesTheActualBoundaryEvenAfterSleep() throws Exception {
        JSONObject raw=new JSONObject("{mode:event,rules:{clock:{mode:event,period:hour,seconds:4}}}");
        GlassDisplay policy=widgets(raw,"clock","phoneBattery");
        policy.clockBoundary(60010,10,false);
        assertFalse(policy.visible(60010));
        policy.clockBoundary(3601500,1500,true);
        assertEquals(2500,policy.remaining(3601500));
        policy.clockBoundary(7220000,20000,true);
        assertFalse(policy.visible(7220000));
        raw.getJSONObject("rules").getJSONObject("clock").put("period","minute");
        policy.configure(raw,false);
        policy.clockBoundary(7260000,0,false);
        assertEquals(4000,policy.remaining(7260000));
        policy.configure(raw.put("mode","off"),false,false);
        assertFalse(policy.clockTriggers());
    }

    @Test public void legacyCategoriesStillAcceptIndividualIdentityEvents() throws Exception {
        JSONObject raw=new JSONObject("{always:false,seconds:10,triggers:[minute,battery,message,pet]}");
        for(String id:new String[]{"clock","question","reply","phoneBattery","pet-7"}){
            GlassDisplay policy=widgets(raw,id);
            policy.trigger(id,100);
            assertEquals(10000,policy.remaining(100));
            assertEquals(3,policy.contentSeconds(id,3));
        }
        assertFalse(GlassDisplay.wire(raw).has("mode"));
    }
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
