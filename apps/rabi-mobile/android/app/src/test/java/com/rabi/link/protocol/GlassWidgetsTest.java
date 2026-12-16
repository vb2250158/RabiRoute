package com.rabi.link.protocol;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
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
            +"{k:voice,x:45,y:-64},{k:question,x:-304,y:300},{k:delivery,x:140,y:640}]");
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

    @Test public void standardVoiceFitsBetweenLowerCornerMeters() throws Exception {
        JSONObject voice=GlassWidgets.layout("[{k:voice,x:138,y:540}]").getJSONObject(0);
        assertEquals(230,GlassWidgets.width(voice));
        assertTrue(voice.getInt("x")+GlassWidgets.width(voice)<376);
    }

    @Test public void scaleSurvivesLayoutPreviewAndLegacyRightAlignment() throws Exception {
        JSONObject legacy=GlassWidgets.preview(new JSONArray("[[reply,12,80,24,false]]")).getJSONObject(0);
        assertEquals(100,legacy.getInt("scale"));
        assertEquals(304,GlassWidgets.width(legacy));
        assertEquals(64,GlassWidgets.height(legacy));
        for (int scale:new int[]{75,90,100,115,130}) {
            JSONObject saved=GlassWidgets.layout("[{k:reply,row:0,right:true,scale:"+scale+"}]").getJSONObject(0);
            JSONObject preview=GlassWidgets.preview(new JSONArray("[[reply,12,80,24,false,"+scale+"]]")).getJSONObject(0);
            int width=Math.round((scale==75?56:scale==130?328:304)*scale/100f);
            assertEquals(468-width,saved.getInt("x"));
            assertEquals(width,GlassWidgets.width(preview));
            int height=scale==75?40:scale==90?44:scale==130?90:64;
            assertEquals(Math.round(height*scale/100f),GlassWidgets.height(saved));
            assertEquals(GlassWidgets.height(saved),GlassWidgets.height(preview));
            assertEquals(24,saved.getInt("size"));
            assertFalse(saved.getBoolean("brief"));
            assertEquals(scale,GlassWidgets.layout("["+saved+"]").getJSONObject(0).getInt("scale"));
        }
    }

    @Test public void compactSizePreservesDetailsAndLargeSizeAddsOnlySupportedRows() throws Exception {
        int[] compact={40,40,40,40,40,40,40,36,48,36,40};
        int[] detailed={210,120,90,64,90,64,66,52,48,52,90};
        int[] brief={40,40,40,40,40,40,66,52,48,52,40};
        for (int n=0;n<GlassWidgets.KEYS.length;n++) {
            String key=GlassWidgets.KEYS[n];
            JSONObject item=GlassWidgets.preview(new JSONArray("[["+key+",0,0,24,false,75]]")).getJSONObject(0);
            assertEquals(!"pet".equals(key),GlassWidgets.isBrief(item));
            assertFalse(item.getBoolean("brief"));
            assertEquals(key,compact[n],GlassWidgets.baseHeight(item));
            if ("pet".equals(key)) assertEquals(42,GlassWidgets.width(item));
            item.put("scale",130);
            assertFalse(GlassWidgets.isBrief(item));
            assertEquals(key,detailed[n],GlassWidgets.baseHeight(item));
            assertEquals(key,Math.round(detailed[n]*1.3f),GlassWidgets.height(item));
            if ("pet".equals(key)) assertEquals(276,GlassWidgets.width(item));
            item.put("brief",true);
            assertEquals(key,brief[n],GlassWidgets.baseHeight(item));
        }
    }

    @Test public void visibilityUsesScaledBounds() throws Exception {
        JSONArray items=GlassWidgets.preview(new JSONArray("[[pet,-42,0,24,true,75],[clock,0,-85,24,false,130],"
                +"[agent,0,-175,24,false,115],[voice,0,-29,24,false,75],[reply,-425,0,24,false,130]]"));
        assertFalse(GlassWidgets.visible(items.getJSONObject(0)));
        assertTrue(GlassWidgets.visible(items.getJSONObject(1)));
        assertFalse(GlassWidgets.visible(items.getJSONObject(2)));
        assertTrue(GlassWidgets.visible(items.getJSONObject(3)));
        assertTrue(GlassWidgets.visible(items.getJSONObject(4)));
    }

    @Test public void bothFormatsRejectInvalidScales() {
        for (String bad:new String[]{"-1","0","80","100.5","130.1","4294967396","null","true","'100'"}) {
            assertThrows(JSONException.class,()->GlassWidgets.layout("[{k:clock,row:0,scale:"+bad+"}]"));
            assertThrows(JSONException.class,()->GlassWidgets.preview(new JSONArray("[[clock,0,0,24,false,"+bad+"]]")));
        }
        assertThrows(JSONException.class,()->GlassWidgets.preview(new JSONArray("[[clock,0,0,24,false,100,90]]")));
    }

    @Test public void agentRowsAreAutomaticUnlessExplicitAndCompactKeepsPreferences() throws Exception {
        JSONObject agent=GlassWidgets.layout(GlassWidgets.DEFAULT).getJSONObject(0);
        assertTrue(agent.getBoolean("rotate"));
        assertEquals(0,agent.getInt("rows"));
        assertEquals(1,GlassWidgets.agentRows(agent));
        assertEquals(2,GlassWidgets.agentRows(agent.put("scale",115)));
        assertEquals(3,GlassWidgets.agentRows(agent.put("scale",130)));
        for(int rows=1;rows<=5;rows++) {
            JSONObject draft=GlassWidgets.preview(new JSONArray("[[agent,0,0,24,false,130,"+rows+"]]")).getJSONObject(0);
            assertFalse(draft.has("rotate"));
            assertEquals(rows,GlassWidgets.agentRows(draft));
            assertEquals(36+58*rows,GlassWidgets.baseHeight(draft));
            assertEquals(36+62*rows,GlassWidgets.baseHeight(draft.put("size",28)));
        }
        agent=GlassWidgets.layout("[{k:agent,x:0,y:-326,rows:5,rotate:false,scale:75}]").getJSONObject(0);
        assertFalse(agent.getBoolean("rotate"));
        assertEquals(5,agent.getInt("rows"));
        assertEquals(0,GlassWidgets.agentRows(agent));
        assertEquals(30,GlassWidgets.height(agent));
        assertFalse(GlassWidgets.visible(agent.put("scale",100)));
        assertTrue(GlassWidgets.visible(agent.put("y",-325)));
        assertEquals(0,GlassWidgets.agentRows(agent.put("brief",true)));
    }

    @Test public void rejectMalformedAgentOptions() {
        for(String bad:new String[]{"-1","1.5","6","4294967297","null","'1'"}) {
            assertThrows(JSONException.class,()->GlassWidgets.layout("[{k:agent,row:0,rows:"+bad+"}]"));
            assertThrows(JSONException.class,()->GlassWidgets.preview(new JSONArray("[[agent,0,0,24,false,100,"+bad+"]]")));
        }
        for(String bad:new String[]{"null","1","'true'"})
            assertThrows(JSONException.class,()->GlassWidgets.layout("[{k:agent,row:0,rotate:"+bad+"}]"));
    }

    @Test public void onlyPetsSupportMultipleInstances() throws Exception {
        JSONArray draft=GlassWidgets.preview(new JSONArray("[[pet,0,0,24,true],[pet,2,0,24,false,90,0,pet-1],"
                +"[agent,0,0,24,false,115,4,agent]]"));
        assertEquals("pet",GlassWidgets.id(draft.getJSONObject(0)));
        assertEquals("pet-1",GlassWidgets.id(draft.getJSONObject(1)));
        assertEquals("agent",GlassWidgets.id(draft.getJSONObject(2)));
        assertEquals(4,GlassWidgets.agentRows(draft.getJSONObject(2)));
        for(String bad:new String[]{"null","1","pet-","pet-1000000000","pet-a","agent","pet-1x"})
            assertThrows(JSONException.class,()->GlassWidgets.preview(new JSONArray("[[pet,0,0,24,true,100,0,"+bad+"]]")));
        for(String bad:new String[]{"[pet,0,0,24,true,100,0,pet]","[clock,0,0,24,true,100,0,pet-2]",
                "[pet,0,0,24,true,100,0,pet-1,extra]"})
            assertThrows(JSONException.class,()->GlassWidgets.preview(new JSONArray("[[pet,0,0,24,true],"+bad+"]")));
    }

    @Test public void allPetStylesRoundTripWithIndependentScaleAndBubbleVisibility() throws Exception {
        JSONObject legacy=GlassWidgets.preview(new JSONArray("[[pet,0,0,24,false,75,0,pet]]")).getJSONObject(0);
        assertEquals(48,legacy.getInt("petSize"));
        assertEquals("simple",legacy.getString("bubble"));
        int[] sizes={36,48,64,80};
        for(int style=0;style<8;style++) {
            int size=sizes[style%4];
            boolean desktop=style>=4;
            JSONObject draft=GlassWidgets.preview(new JSONArray("[[pet,0,0,24,false,75,0,pet-1,"+style+"]]")).getJSONObject(0);
            assertEquals(size,draft.getInt("petSize"));
            assertEquals(desktop?"desktop":"simple",draft.getString("bubble"));
            assertFalse(GlassWidgets.isBrief(draft));
            assertFalse(GlassWidgets.petBubble(draft));
            assertEquals(size+8,GlassWidgets.baseWidth(draft));
            assertEquals(size,GlassWidgets.baseHeight(draft));
            draft.put("binding","aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
            JSONObject saved=GlassWidgets.layout("["+draft+"]").getJSONObject(0);
            assertEquals(Math.round((size+8)*.75f),GlassWidgets.width(saved));
            assertEquals(Math.round(size*.75f),GlassWidgets.height(saved));
            saved.put("scale",100);
            assertTrue(GlassWidgets.petBubble(saved));
            assertEquals(desktop?208:size+164,GlassWidgets.width(saved));
            assertEquals(desktop?size+72:size,GlassWidgets.height(saved));
            saved.put("brief",true);
            assertEquals(size+8,GlassWidgets.baseWidth(saved));
            assertEquals(size,GlassWidgets.baseHeight(saved));
        }
    }

    @Test public void petStyleRejectsInvalidSizesCodesAndOtherWidgetKinds() {
        String pet="[{k:pet,row:0,binding:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',";
        for(String bad:new String[]{"petSize:47","petSize:48.1","petSize:'48'","petSize:null","bubble:bad","bubble:null"})
            assertThrows(JSONException.class,()->GlassWidgets.layout(pet+bad+"}]"));
        for(String bad:new String[]{"-1","8","3.1","'5'","4294967297","null","true","1,0"})
            assertThrows(JSONException.class,()->GlassWidgets.preview(new JSONArray("[[pet,0,0,24,true,100,0,pet,"+bad+"]]")));
        assertThrows(JSONException.class,()->GlassWidgets.preview(new JSONArray("[[clock,0,0,24,true,100,0,clock,1]]")));
    }

    @Test public void maxDraftFitsLiveFrameWithRoomForEnvelope() throws Exception {
        JSONArray rows=new JSONArray("[[phoneBattery,-4096,-4096,28,false,130,0,phoneBattery]]");
        for (int i=1;i<GlassWidgets.MAX_ITEMS;i++)
            rows.put(new JSONArray("[pet,-4096,-4096,28,false,130,0,pet-"+(100000000+i)+",7]"));
        assertEquals(855,rows.toString().length());
        assertEquals(GlassWidgets.MAX_ITEMS,GlassWidgets.preview(rows).length());
        rows.put(new JSONArray("[pet,0,0,24,false]"));
        assertThrows(JSONException.class,()->GlassWidgets.preview(rows));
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
            assertFalse(items.getJSONObject(i).getBoolean("brief"));
        }
        assertTrue(items.getJSONObject(0).getInt("y")+GlassWidgets.height(items.getJSONObject(0))<=232);
        int question=items.getJSONObject(1).getInt("y"), reply=items.getJSONObject(2).getInt("y");
        assertTrue(question>=408 && question+GlassWidgets.height(items.getJSONObject(1))<=reply);
        assertTrue(reply+GlassWidgets.height(items.getJSONObject(2))<=640);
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
    @org.junit.Test public void anchorsMatchTheNineDesktopPositions() {
        for(int i=-1;i<=1;i++){
            org.junit.Assert.assertEquals(i,GlassWidgets.anchor(120*(i+1),240,480));
            org.junit.Assert.assertEquals(i,GlassWidgets.anchor(240*(i+1),160,640));
        }
        org.junit.Assert.assertEquals(-1,GlassWidgets.anchor(60,240,480));
        org.junit.Assert.assertEquals(0,GlassWidgets.anchor(180,240,480));
        org.junit.Assert.assertEquals(1,GlassWidgets.anchor(400,240,480));
        org.junit.Assert.assertEquals(-1,GlassWidgets.anchor(-50,240,480));
    }
}
