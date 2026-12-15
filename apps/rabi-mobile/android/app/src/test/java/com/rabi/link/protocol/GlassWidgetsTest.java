package com.rabi.link.protocol;

import org.json.JSONArray;
import org.json.JSONException;
import org.junit.Test;
import static org.junit.Assert.*;

public class GlassWidgetsTest {
    @Test public void legacyAndExplicitCoordinatesRoundTrip() throws Exception {
        JSONArray items=GlassWidgets.layout("[{k:clock,x:14,y:103},{k:battery,x:170,y:103},{k:reply,row:4,right:true}]");
        assertEquals(103,items.getJSONObject(0).getInt("y"));
        assertEquals(170,items.getJSONObject(1).getInt("x"));
        assertEquals(460,items.getJSONObject(2).getInt("y"));
        assertEquals(468-GlassWidgets.width(items.getJSONObject(2)),items.getJSONObject(2).getInt("x"));
        assertEquals(items.toString(),GlassWidgets.layout(items.toString()).toString());
    }

    @Test public void freePlacementPreservesOverlapAndEdges() throws Exception {
        JSONArray items=GlassWidgets.layout("[{k:agent,x:195,y:296},{k:clock,x:195,y:296},"
            +"{k:reply,x:-120,y:-23},{k:battery,x:470,y:639},{k:record,x:480,y:200},"
            +"{k:voice,x:45,y:-48},{k:question,x:-296,y:300},{k:delivery,x:140,y:640}]");
        for (int i=0;i<items.length();i++)
            assertEquals(i<4,GlassWidgets.visible(items.getJSONObject(i)));
        assertEquals(-120,items.getJSONObject(2).getInt("x"));
        assertEquals(296,items.getJSONObject(1).getInt("y"));
        assertEquals(items.toString(),GlassWidgets.layout(items.toString()).toString());
    }

    @Test public void rejectMalformedCoordinates() {
        for(String invalid:new String[]{"[{k:reply,x:26}]","[{k:reply,x:1.5,y:0}]",
                "[{k:agent,x:0,y:null}]","[{k:battery,x:4294967296,y:100}]",
                "[{k:agent,x:0,y:-4097}]"}) {
            assertThrows(JSONException.class,()->GlassWidgets.layout(invalid));
        }
    }

    @Test public void draftGeometryNeverRelaxesStorageChecks() throws Exception {
        JSONArray draft=GlassWidgets.preview(new JSONArray("[[pet,-9,302,24,false],[agent,-9,302,20,true]]"));
        assertEquals(-9,draft.getJSONObject(0).getInt("x"));
        assertThrows(JSONException.class,()->GlassWidgets.layout(draft.toString()));
        assertEquals(0,GlassWidgets.preview(new JSONArray()).length());
        for(String invalid:new String[]{"[[agent,0,0,24,true],[agent,1,2,24,false]]","[[bad,0,0,24,false]]",
            "[[pet,0,0,24,false,extra]]","[[pet,0,0,40,true]]","[[clock,9000,0,24,false]]"})
            assertThrows(JSONException.class,()->GlassWidgets.preview(new JSONArray(invalid)));
    }

    @Test public void profilesRequireKnownNames() {
        assertEquals("mono", GlassWidgets.profile("Rokid Glasses 2"));
        assertEquals("color", GlassWidgets.profile("Rokid Color"));
        assertEquals("color", GlassWidgets.profile("乐奇全彩眼镜"));
        assertEquals("", GlassWidgets.profile(null));
        assertEquals("", GlassWidgets.profile("Unknown Color Device"));
    }

    @Test public void defaultsKeepTheCenterClear() throws Exception {
        JSONArray items=GlassWidgets.layout(GlassWidgets.DEFAULT);
        assertEquals(3,items.length());
        for(int i=0;i<items.length();i++) {
            assertEquals(24,items.getJSONObject(i).getInt("size"));
            assertEquals(5,items.getJSONObject(i).getInt("seconds"));
            assertEquals(i==0,items.getJSONObject(i).getBoolean("brief"));
        }
        for(int y:GlassWidgets.ROWS) assertTrue(y+48<=232 || y>=408);
    }

    @Test public void rejectDuplicatesAndUnknownOrPersistentEvents() {
        for(String value:new String[]{
                "[{k:agent,row:1},{k:agent,row:2}]",
                "[{k:delivery,row:1,seconds:0}]",
                "[{k:reply,row:6}]","[{k:xx,row:0}]"}) {
            assertThrows(JSONException.class,()->GlassWidgets.layout(value));
        }
    }

    @Test public void independentPhoneAndGlassesBattery() throws Exception {
        JSONArray items=GlassWidgets.layout("[{k:phoneBattery,x:210,y:80},{k:battery,x:348,y:80}]");
        assertEquals(2,items.length());
        assertEquals(0,items.getJSONObject(0).getInt("seconds"));
        assertEquals(0,items.getJSONObject(1).getInt("seconds"));
        assertThrows(JSONException.class,()->GlassWidgets.layout("[{k:phoneBattery,row:0},{k:phoneBattery,row:1}]"));
    }

    @Test public void clockAndBatteryCanStayVisible() throws Exception {
        JSONArray items=GlassWidgets.layout("[{k:clock,row:1},{k:battery,row:2}]");
        assertEquals(0,items.getJSONObject(0).getInt("seconds"));
        assertEquals(0,items.getJSONObject(1).getInt("seconds"));
    }
}
