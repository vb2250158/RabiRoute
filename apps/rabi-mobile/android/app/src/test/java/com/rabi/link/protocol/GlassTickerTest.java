package com.rabi.link.protocol;

import static org.junit.Assert.*;
import org.junit.Test;

public class GlassTickerTest {
    @Test public void keepsLinesAndUnicodeWithinTransportBudget() {
        assertEquals("前一行 后一行",GlassTicker.dialogue(" 前一行\n 后一行 "));
        String text=new String(new char[100]).replace('\0','字');
        assertEquals(text,GlassTicker.dialogue(text));
        String many=text+text+text.substring(0,38)+"🐈更多";
        assertEquals(text+text+text.substring(0,38)+"🐈…",GlassTicker.dialogue(many));
    }
    @Test public void scrollHoldsBothEndsAndNeverRewinds() {
        for(boolean motion:new boolean[]{true,false}) {
            assertEquals(0,GlassTicker.offset(0,1500,2000,motion,186),0);
            assertEquals(0,GlassTicker.offset(420,100,2000,motion,186),0);
            float previous=0;
            for(int t=0;t<2000;t+=50){
                float next=GlassTicker.offset(420,t,2000,motion,186);
                assertTrue(next>=previous && next<=420);
                previous=next;
            }
            assertEquals(420,previous,0);
        }
    }
}
