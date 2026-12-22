package com.rabi.link.protocol;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.util.Collections;
import static org.junit.Assert.*;

public class GlassCardWireTest {
    @Test public void explicitInstancesSurviveMoveAndOrderChanges() throws Exception {
        JSONArray before = GlassWidgets.layout("[{k:card,id:card-1,x:0,y:0},{k:agent,row:1}]");
        JSONArray after = GlassWidgets.layout("[{k:card,id:card-999999,x:2,y:5,brief:true},"
                + "{k:agent,row:1},{k:card,id:card-1,x:100,y:50}]");
        JSONArray applied = WidgetDelta.apply(before, WidgetDelta.diff(before, after));
        assertEquals(0, WidgetDelta.diff(applied, after).length());
        assertEquals("card-999999", GlassWidgets.id(applied.getJSONObject(0)));
        assertEquals("card-1", GlassWidgets.id(applied.getJSONObject(2)));
        assertEquals(36, GlassWidgets.height(applied.getJSONObject(0)));
        assertEquals(76, GlassWidgets.height(applied.getJSONObject(2)));
        assertEquals(240, GlassWidgets.width(applied.getJSONObject(2)));
        assertEquals(0, applied.getJSONObject(2).getInt("seconds"));
        assertEquals(0, WidgetDelta.diff(before, WidgetDelta.apply(applied, WidgetDelta.diff(applied, before))).length());
    }

    @Test public void previewHonorsSizeAndBounds() throws Exception {
        JSONArray draft = GlassWidgets.preview(new JSONArray("[[card,-180,12,20,false,75,0,card-8],"
                + "[card,-179,12,20,false,75,0,card-9]]"));
        assertFalse(GlassWidgets.visible(draft.getJSONObject(0)));
        assertTrue(GlassWidgets.visible(draft.getJSONObject(1)));
        assertEquals(27, GlassWidgets.height(draft.getJSONObject(1)));
        assertTrue(GlassWidgets.isBrief(draft.getJSONObject(0)));
        assertThrows(JSONException.class, () -> GlassWidgets.preview(new JSONArray("[[card,0,0,24,false]]")));
    }

    @Test public void invalidIdsAndDuplicatesDoNotCommit() {
        for (String id : new String[]{"card", "card-0", "card-01", "card--1", "card-1000000", "pet-1"})
            assertThrows(JSONException.class, () -> GlassWidgets.layout("[{k:card,id:'"+id+"',row:0}]"));
        assertThrows(JSONException.class, () -> GlassWidgets.layout("[{k:card,row:0}]"));
        assertThrows(JSONException.class, () -> GlassWidgets.layout("[{k:clock,id:card-3,row:0}]"));
        assertThrows(JSONException.class, () -> GlassWidgets.layout("[{k:card,id:card-1,row:0},{k:card,id:card-1,row:1}]"));
    }

    @Test public void perCardRulesRoundTripAndDoNotWakeOtherSlots() throws Exception {
        JSONObject saved = GlassDisplay.normalize(new JSONObject("{mode:event,rules:{"
                + "'card-1':{mode:event,seconds:3},'card-2':{mode:event,seconds:8},'card-0':{mode:pin}}}"));
        assertEquals(2, saved.getJSONObject("rules").length());
        GlassDisplay display = new GlassDisplay();
        display.configure(GlassDisplay.wire(saved), false, false);
        display.trigger("card-1", 10);
        assertTrue(display.showsItem("card-1", 11));
        assertFalse(display.showsItem("card-2", 11));
        display.trigger("card-2", 20);
        assertFalse(display.showsItem("card-1", 3010));
        assertTrue(display.showsItem("card-2", 3010));
        assertFalse(display.visible(8020));
    }

    private static JSONObject frame(long sequence, int value) throws Exception {
        return new JSONObject("{event:card,title:Build,text:Testing,id:card-1}")
                .put("progress", value).put("cardSeq", sequence);
    }

    @Test public void freshContentOnlyAndSessionCleanup() throws Exception {
        GlassCard.Session cards = new GlassCard.Session();
        assertTrue(cards.receive("card-1", frame(2, 0)));
        assertTrue(cards.receive("card-2", frame(1, -1).put("id", "card-2")));
        assertFalse(cards.receive("card-1", frame(3, 0)));
        assertFalse(cards.receive("card-1", frame(2, 100)));
        assertEquals(0, cards.get("card-1").progress);
        assertEquals(3, cards.latest());
        assertEquals(2, cards.count());
        cards.retain(Collections.singleton("card-2"));
        assertNull(cards.get("card-1"));
        assertEquals(-1, cards.get("card-2").progress);
        cards.clear();
        assertEquals(0, cards.count());
        assertEquals(0, cards.latest());
        assertTrue(cards.receive("card-1", frame(1, 100)));
    }

    @Test public void wholeUnicodeLinesAndMalformedUpdates() throws Exception {
        GlassCard.Session cards = new GlassCard.Session();
        String line = String.join("", Collections.nCopies(48, "\uD83D\uDE00"));
        JSONObject full = frame(1, 25).put("title", line).put("text", line)
                .put("session", "12345678-1234-1234-1234-123456789abc");
        assertTrue((GlassWidgets.PREFIX + full).getBytes(StandardCharsets.UTF_8).length <= 1024);
        assertTrue(cards.receive("card-1", full));
        assertFalse(cards.receive("card-1", frame(2, 0).put("text", line+"!")));
        assertFalse(cards.receive("card-1", frame(3, 101)));
        assertFalse(cards.receive("card-1", frame(4, 0).put("progress", 1.5)));
        assertFalse(cards.receive("card-1", frame(5, -2)));
        assertEquals(1, cards.latest());
        assertEquals(25, cards.get("card-1").progress);
    }
}
