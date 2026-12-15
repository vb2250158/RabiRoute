package com.rabi.link.protocol;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import static org.junit.Assert.*;

public class WidgetDeltaTest {
    private static final String BASE = "[{k:agent,x:3,y:1},{k:voice,x:1,y:7}]";

    private static JSONObject roundTrip(String before, String after) throws JSONException {
        JSONArray source = new JSONArray(before), target = new JSONArray(after);
        String initial = source.toString(), expected = target.toString();
        JSONObject delta = WidgetDelta.diff(source, target);
        JSONArray result = WidgetDelta.apply(source, new JSONObject(delta.toString()));
        assertEquals(0, WidgetDelta.diff(result, target).length());
        assertEquals(initial, source.toString());
        assertEquals(expected, target.toString());
        return delta;
    }

    @Test public void unchangedLayoutIgnoresObjectFieldOrder() throws Exception {
        JSONArray source = new JSONArray(BASE);
        JSONObject delta = roundTrip(BASE, "[{y:1,x:3,k:agent},{k:voice,y:7,x:1}]");
        assertEquals(0, delta.length());
        WidgetDelta.apply(source, delta).getJSONObject(0).put("x", 18);
        assertEquals(3, source.getJSONObject(0).getInt("x"));
    }

    @Test public void onlyChangedRowsAndRemovedKeysTravel() throws Exception {
        JSONObject delta = roundTrip(BASE, "[{k:agent,x:-56,y:1},{k:clock,x:320,y:1}]");
        assertFalse(delta.has("order"));
        assertEquals(2, delta.getJSONArray("put").length());
        assertEquals(24, delta.getJSONArray("put").getJSONObject(0).getInt("size"));
        assertEquals("voice", delta.getJSONArray("drop").getString(0));
        delta = roundTrip(BASE, "[{k:agent,x:3,y:1},{k:voice,x:1,y:7,brief:true}]");
        assertEquals(1, delta.getJSONArray("put").length());
        assertEquals(0, delta.getJSONArray("drop").length());
        assertEquals(2, roundTrip(BASE, "[]").getJSONArray("drop").length());
    }

    @Test public void orderOnlyWhenNeeded() throws Exception {
        JSONObject delta = roundTrip(BASE, "[{k:voice,x:1,y:7},{k:agent,x:3,y:1}]");
        assertEquals(0, delta.getJSONArray("put").length());
        assertEquals("voice", delta.getJSONArray("order").getString(0));
        delta = roundTrip(BASE, "[{k:agent,x:3,y:1},{k:clock,row:2},{k:voice,x:1,y:7}]");
        assertEquals(1, delta.getJSONArray("put").length());
        assertEquals(3, delta.getJSONArray("order").length());
        assertFalse(roundTrip("[]", BASE).has("order"));
    }

    @Test public void invalidPatchCannotChangeSavedRows() throws Exception {
        JSONArray source = new JSONArray(BASE);
        String initial = source.toString();
        for (String invalid : new String[]{
                "{drop:[]}", "{put:[],drop:[],x:1}", "{put:[],drop:[clock]}",
                "{put:[],drop:[voice,voice]}", "{put:[{k:voice,row:1}],drop:[voice]}",
                "{put:[{k:voice,row:1},{k:voice,row:2}],drop:[]}",
                "{put:[{k:bad,row:1}],drop:[]}", "{put:[{k:agent,x:4097,y:1}],drop:[voice]}",
                "{put:[{k:pet,row:1}],drop:[]}", "{put:[],drop:[],order:[voice]}",
                "{put:[],drop:[],order:[agent,battery]}", "{put:[],drop:[],order:[agent,agent]}"}) {
            assertThrows(JSONException.class, () -> WidgetDelta.apply(source, new JSONObject(invalid)));
            assertEquals(initial, source.toString());
        }
    }

    private static String pet(String id, int x) {
        return "{k:pet,id:'"+id+"',x:"+x+",y:1,binding:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'}";
    }

    @Test public void individualPetsMoveReorderAndDisappearIndependently() throws Exception {
        String initial="["+pet("pet",0)+","+pet("pet-1",20)+"]";
        String moved="["+pet("pet-1",40)+","+pet("pet",0)+"]";
        String single="["+pet("pet-1",40)+"]";
        JSONObject patch=roundTrip(initial,moved);
        assertEquals("pet-1",patch.getJSONArray("order").getString(0));
        assertEquals(1,patch.getJSONArray("put").length());
        assertEquals("pet-1",patch.getJSONArray("put").getJSONObject(0).getString("id"));
        assertEquals("pet",roundTrip(moved,single).getJSONArray("drop").getString(0));
        JSONArray before=GlassWidgets.layout(initial), after=GlassWidgets.layout(single);
        assertTrue(WidgetDelta.samePet(before,after,"pet-1"));
        assertFalse(WidgetDelta.samePet(before,after));
        assertFalse(WidgetDelta.samePet(before,after,"pet-2"));
        assertThrows(JSONException.class,()->GlassWidgets.layout("["+pet("pet-1",1)+","+pet("pet-1",2)+"]"));
    }

    @Test public void petStyleChangesPreservePlaybackAndOnlyUpdateThatPet() throws Exception {
        String initial="["+pet("pet",0)+","+pet("pet-1",20)+"]";
        JSONArray target=new JSONArray(initial);
        JSONObject second=target.getJSONObject(1);
        second.put("petSize",48).put("bubble","simple");
        assertEquals(0,roundTrip(initial,target.toString()).length());
        second.put("petSize",80).put("bubble","desktop").put("scale",75);
        JSONObject patch=roundTrip(initial,target.toString());
        assertEquals(1,patch.getJSONArray("put").length());
        assertEquals("pet-1",patch.getJSONArray("put").getJSONObject(0).getString("id"));
        assertTrue(WidgetDelta.samePet(GlassWidgets.layout(initial),GlassWidgets.layout(target.toString()),"pet-1"));
    }

    @Test public void maximumAppliesToCombinedPatchResult() throws Exception {
        JSONArray before=new JSONArray();
        for(int i=0;i<GlassWidgets.MAX_ITEMS;i++) before.put(new JSONObject(pet("pet-"+i,i)));
        JSONObject patch=new JSONObject("{put:[{k:agent,row:0}],drop:[]}");
        assertThrows(JSONException.class,()->WidgetDelta.apply(before,patch));
        before.put(new JSONObject("{k:agent,row:0}"));
        assertThrows(JSONException.class,()->GlassWidgets.layout(before.toString()));
    }

    @Test public void petReuseRequiresVisibleMatchingIdentityAndMode() throws Exception {
        String identity = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        String other = identity.replace('a', 'b');
        String pet = "[{k:pet,x:3,y:7,binding:'" + identity + "',computer:'" + identity + "'}]";
        JSONArray before = GlassWidgets.layout(pet), after = GlassWidgets.layout(pet);
        JSONObject item = after.getJSONObject(0);
        item.put("x", -1).put("y", 639);
        assertTrue(WidgetDelta.samePet(before, after));
        item.put("y", 640);
        assertFalse(WidgetDelta.samePet(before, after));
        assertFalse(WidgetDelta.samePet(after, before));
        item.put("y", 7).put("computer", other);
        assertFalse(WidgetDelta.samePet(before, after));
        item.put("computer", identity).put("binding", other);
        assertFalse(WidgetDelta.samePet(before, after));
        item.put("binding", identity).put("brief", true);
        assertFalse(WidgetDelta.samePet(before, after));
        assertFalse(WidgetDelta.samePet(before, new JSONArray()));
        assertFalse(WidgetDelta.samePet(new JSONArray(), new JSONArray()));
    }
}
