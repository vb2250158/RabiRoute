package com.rabi.link.protocol;

import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class GlassSessionRowsTest {
    @Test public void sourceReferencesFollowThePageNotTheOrderOfComputers() throws Exception {
        GlassSessionRows[] rows=GlassSessionRows.read(new JSONObject(
                "{titles:[A,B,C,D],index:4,source:other,refs:[1,0,-1,1],"
                +"srcs:[[office,Codex,codex],[laptop,'DeepSeek Harness',dsh]]}"));
        assertEquals("A",rows[0].title);
        assertEquals("laptop",rows[0].pc);
        assertEquals("dsh",rows[0].provider);
        assertEquals("office",rows[1].pc);
        assertEquals("Codex",rows[1].label);
        assertEquals("codex",rows[1].provider);
        assertEquals("",rows[2].pc);
        assertEquals("",rows[2].provider);
        assertEquals("laptop",rows[3].pc);
    }

    @Test public void legacySourceOnlyBelongsToTheFirstEntry() throws Exception {
        GlassSessionRows[] rows=GlassSessionRows.read(new JSONObject(
                "{titles:[A,B,C,D],source:office,refs:[-1,99,0],srcs:[[laptop,Codex,codex]]}"));
        assertEquals("office",rows[0].pc);
        assertEquals("",rows[1].pc);
        assertEquals("laptop",rows[2].pc);
        assertEquals("",rows[3].pc);
        assertEquals("",rows[3].label);
        GlassSessionRows[] single=GlassSessionRows.read(new JSONObject("{text:task,source:studio}"));
        assertEquals(1,single.length);
        assertEquals("task",single[0].title);
        assertEquals("studio",single[0].pc);
    }
}
