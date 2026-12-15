package com.rabi.link.protocol;

import static org.junit.Assert.*;
import org.junit.Test;

public class GlassTickerTest {
    @Test public void vectorWaveMovesOnceWithoutChangingItsBaseline() {
        for(int bar=0;bar<5;bar++){
            float previous=0;
            for(long t=-1;t<=GlassTicker.MOTION_MS+1;t++){
                float shift=GlassTicker.barShift(t,bar);
                assertTrue(shift>=-1.5f && shift<=0);
                assertTrue(Math.abs(shift-previous)<.007f);
                if(t<=bar*60 || t>=760+bar*60)assertEquals(0,shift,0);
                previous=shift;
            }
            assertEquals(-1.5f,GlassTicker.barShift(380+bar*60,bar),.0001f);
        }
    }

    @Test public void keepsLinesAndUnicodeWithinTransportBudget() {
        assertEquals("前一行 后一行",GlassTicker.dialogue(" 前一行\n 后一行 "));
        String text=new String(new char[100]).replace('\0','字');
        assertEquals(text,GlassTicker.dialogue(text));
        String many=text+text+text.substring(0,38)+"🐈更多";
        assertEquals(text+text+text.substring(0,38)+"🐈…",GlassTicker.dialogue(many));
    }
    @Test public void bubbleWaitsBeforeScrollingAndSettlesBeforeExpiry(){
        for(boolean motion:new boolean[]{true,false}) {
            for(long duration:new long[]{600,3000,5000,10000,30000}){
                float last=0;
                for(int t=0;t<duration;t+=10){
                    float x=GlassTicker.dialogueOffset(420,t,duration,motion,186);
                    if(t<=Math.min(2100,duration/3))assertEquals(0,x,0);
                    assertTrue(x>=last && x<=420);
                    last=x;
                }
                assertEquals(420,last,0);
            }
        }
        assertEquals(0,GlassTicker.dialogueOffset(-5,3000,5000,true,186),0);
        assertEquals(0,GlassTicker.dialogueOffset(200,2000,10000,true,186),0);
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
