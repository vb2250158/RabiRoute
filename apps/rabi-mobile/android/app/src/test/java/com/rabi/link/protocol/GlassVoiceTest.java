package com.rabi.link.protocol;

import org.json.JSONObject;
import org.junit.Test;

import java.util.Arrays;
import java.util.HashSet;

import static org.junit.Assert.*;

public class GlassVoiceTest {
    private static JSONObject event(long seq,String status,String text) throws Exception {
        return new JSONObject().put("seq",seq).put("status",status).put("text",text);
    }

    @Test public void onlySentAudioAnimatesAndAResultReplacesThePenOnce() throws Exception {
        GlassVoice idle=GlassVoice.EMPTY;
        assertSame(idle,idle.receive(event(1,"listening","正在收音"),10,5000,false));
        GlassVoice pen=idle.receive(event(2,"transcribing","private"),20,5000,false);
        assertTrue(pen.writing);
        assertEquals("",pen.text);
        assertSame(pen,pen.receive(event(2,"transcribing",""),30,5000,false));
        GlassVoice text=pen.receive(event(3,"final","渐进显示"),40,5000,false);
        assertFalse(text.writing);
        assertEquals("渐进显示",text.text);
        assertEquals(5040,text.end);
        assertSame(text,text.receive(event(2,"transcribing",""),50,5000,false));
        assertSame(text,text.receive(event(3,"final","渐进显示"),60,5000,false));
        GlassVoice expired=text.expired(5040);
        assertEquals("",expired.text);
        assertSame(expired,expired.receive(event(3,"final","渐进显示"),5050,5000,false));
    }

    @Test public void failedEmptyTimeoutAndIconOnlyLeaveNoText() throws Exception {
        GlassVoice pen=GlassVoice.EMPTY.receive(event(1,"transcribing",""),100,3000,true);
        assertFalse(pen.expired(100+GlassVoice.TIMEOUT).writing);
        assertEquals(120,pen.receive(event(2,"clear",""),120,5000,false).end);
        assertEquals(120,pen.receive(event(2,"final","   "),120,5000,false).end);
        assertEquals("",pen.receive(event(2,"final","hidden"),120,5000,true).text);
        assertEquals("old",GlassVoice.EMPTY.receive(event(0,"final","old"),120,5000,false).text);
    }

    @Test public void penAndTypingUseElapsedTimeWithoutSplittingJoinedEmoji() throws Exception {
        assertEquals(1f,GlassVoice.penX(675),.001f);
        assertEquals(-2f,GlassVoice.penY(675),.001f);
        assertEquals(-1f,GlassVoice.penX(1050),.001f);
        assertEquals(1f,GlassVoice.penY(1050),.001f);
        assertEquals(0f,GlassVoice.penX(1500),.001f);
        GlassVoice v=GlassVoice.EMPTY.receive(event(1,"final","中👩🏽‍💻e\u0301文"),0,5000,false);
        assertEquals(4,v.length());
        assertEquals(1,v.fit(0,2));
        assertEquals("👩🏽‍💻",v.text.substring(v.offset(1),v.offset(v.fit(1,0))));
        assertEquals(1,GlassVoice.shown(4,0,5000,true));
        assertEquals(2,GlassVoice.shown(4,32,5000,true));
        assertEquals(4,GlassVoice.shown(4,96,5000,true));
        assertEquals(48,GlassVoice.shown(48,480,5000,true));
        assertEquals(48,GlassVoice.shown(48,100,300,true));
        assertEquals(48,GlassVoice.shown(48,0,5000,false));
    }

    @Test public void timedVoiceGetsAReadingWindowAndHonorsThePhoneGate() throws Exception {
        GlassDisplay policy=new GlassDisplay();
        JSONObject settings=new JSONObject("{mode:event,onlyOff:true,rules:{voice:3}}");
        policy.setVisibleItems(new HashSet<>(Arrays.asList("voice","completed")));
        policy.configure(settings,false,false);
        policy.voiceStarted(1,true);
        assertFalse(policy.visible(2));
        policy.configure(settings,true,true);
        policy.voiceStarted(100,true);
        assertEquals(GlassVoice.TIMEOUT,policy.remaining(100));
        policy.forget("voice");
        policy.voiceStarted(4100,false);
        assertTrue(policy.showsItem("voice",7099));
        assertFalse(policy.visible(7100));
        policy.trigger("completed",7200);
        policy.configure(settings,true,true);
        assertTrue(policy.showsItem("completed",12199));
        assertFalse(policy.visible(12200));
    }

    @Test public void microphoneFollowsMeasuredVolumeAndStopsWhenSamplesStop() {
        GlassVoiceMeter meter=new GlassVoiceMeter();
        assertFalse(meter.active(0));
        assertTrue(meter.receive(0,100));
        assertFalse(meter.moving(100));
        assertEquals(3f,GlassVoiceMeter.height(2,meter.levelAt(100,true)),.001f);
        assertTrue(meter.receive(10,150));
        assertEquals(10f,meter.levelAt(150,false),.001f);
        assertTrue(meter.levelAt(190,true)>0 && meter.levelAt(190,true)<10);
        assertEquals(24f,GlassVoiceMeter.height(2,meter.levelAt(260,true)),.001f);
        assertFalse(meter.moving(260));
        assertTrue(meter.receive(1,400));
        assertTrue(meter.levelAt(480,true)>1);
        assertFalse(meter.receive(1,15000));
        assertFalse(meter.moving(15000));
        assertTrue(meter.active(37999));
        assertFalse(meter.active(38000));
        assertFalse(meter.receive(11,38000));
        assertTrue(meter.receive(2,39000));
        assertTrue(meter.receive(-1,39001));
        assertFalse(meter.active(39001));
    }

    @Test public void captureNeverBypassesThePhoneScreenOrEventGate() throws Exception {
        GlassDisplay d=new GlassDisplay();
        d.configure(new JSONObject("{mode:always}"),false,false);
        assertTrue(d.showsCapture());
        d.configure(new JSONObject("{mode:off}"),false,false);
        assertFalse(d.showsCapture());
        d.configure(new JSONObject("{mode:off}"),true,true);
        assertTrue(d.showsCapture());
        d.configure(new JSONObject("{mode:event}"),false,false);
        assertFalse(d.showsCapture());
        d.trigger("voice",1);
        assertTrue(d.showsItem("voice",3000));
        assertFalse(d.visible(5001));
    }

    @Test public void questionAnswerDismissesOnlyTheCurrentPrompt() throws Exception {
        JSONObject frame=event(8,"question","接下来先处理哪一项？")
            .put("options",new org.json.JSONArray("['界面','文档','更多']"));
        GlassQuestion prompt=GlassQuestion.EMPTY.receive(frame,100,5000,false);
        assertEquals("界面",prompt.first);
        assertEquals("文档",prompt.second);
        assertEquals(1,prompt.extra);
        assertSame(prompt,prompt.receive(event(7,"clear",""),110,5000,false));
        assertEquals("",prompt.expired(5100).first);
        assertEquals("",GlassQuestion.EMPTY.receive(frame,100,5000,true).title);
        GlassQuestion cleared=prompt.receive(event(9,"clear",""),130,5000,false);
        assertEquals("",cleared.title);
        assertSame(cleared,cleared.receive(frame,160,5000,false));
        assertEquals(64,GlassWidgets.baseHeight(new JSONObject("{k:question}")));
        assertEquals(44,GlassWidgets.baseHeight(new JSONObject("{k:completed}")));
    }

    @Test public void completionIsOneShotWithItsOwnComputerAndNeverExposesBriefText() throws Exception {
        JSONObject msg=event(3,"done","检查页面").put("srcs",new org.json.JSONArray("[['PC','Codex','codex']]"))
            .put("refs",new org.json.JSONArray("[0]"));
        GlassCompletion card=GlassCompletion.EMPTY.receive(msg,100,5000,false);
        assertEquals("PC",card.row.pc);
        assertEquals("codex",card.row.provider);
        assertEquals("检查页面",card.row.title);
        assertSame(card,card.receive(msg,200,5000,false));
        assertSame(card,card.receive(event(4,"waiting",""),210,5000,false));
        assertSame(card,card.expired(5099));
        GlassCompletion expired=card.expired(5100);
        assertNull(expired.row);
        assertSame(expired,expired.receive(msg,5200,5000,false));
        assertNull(card.receive(event(5,"done","private"),5300,5000,true).row);
    }
}
