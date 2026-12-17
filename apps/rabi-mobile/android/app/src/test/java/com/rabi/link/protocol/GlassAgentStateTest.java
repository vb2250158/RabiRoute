package com.rabi.link.protocol;

import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class GlassAgentStateTest {
    private JSONObject frame(String status,int count, boolean changed) throws Exception {
        return new JSONObject().put("running",true).put("status",status).put("count",count).put("changed",changed);
    }

    @Test public void partialCountKeepsTheRealPageAndDoesNotWakeOnRecovery() throws Exception {
        JSONObject mixed=frame("working",2,false).put("partial",true);
        GlassAgentState state=GlassAgentState.waiting().receive(mixed,10,5000);
        assertEquals("2+",state.total);
        assertEquals(2,state.count);
        JSONObject restored=frame("working",2,false);
        GlassAgentState next=state.receive(restored,500,5000);
        assertEquals("2",next.total);
        assertFalse(next.triggersAfter(state,restored));
        assertEquals("–",state.at(45010).total);
    }

    @Test public void firstAndRepeatedIdlePagesStayVisibleButDoNotTrigger() throws Exception {
        GlassAgentState state=GlassAgentState.waiting();
        assertEquals("–",state.total);
        for(int n=0;n<3;n++){
            JSONObject packet=frame("idle",0,false);
            GlassAgentState previous=state;
            state=state.receive(packet,n*90000L,5000);
            assertEquals("0",state.at(n*90000L+80000).total);
            assertFalse(state.triggersAfter(previous,packet));
        }
        assertEquals("unknown",state.receive(frame("unknown",0,false),200000,5000).status);
    }

    @Test public void expirationAndIncompletePagesDoNotImplyIdleOrInventASecondSession() throws Exception {
        GlassAgentState state=GlassAgentState.waiting().receive(frame("working",8,true).put("index",4),100,5000);
        assertEquals("8",state.at(45099).total);
        assertEquals(4,state.index);
        assertEquals("unknown",state.at(45100).status);
        assertEquals(-1,state.at(45100).count);
        assertEquals("–",state.receive(frame("working",0,false),500,5000).total);
        assertEquals("–",state.receive(new JSONObject().put("running",true).put("status","idle"),500,5000).total);
    }

    @Test public void onlyRealChangesWakeTheDisplay() throws Exception {
        GlassAgentState before=GlassAgentState.waiting();
        JSONObject packet=frame("working",3,true);
        GlassAgentState active=before.receive(packet,100,5000);
        assertTrue(active.triggersAfter(before,packet));
        JSONObject transientEvent=new JSONObject().put("status","working").put("count",1);
        assertSame(active,active.receive(transientEvent,200,5000));
        assertFalse(active.triggersAfter(active,transientEvent));
        JSONObject done=frame("idle",0,true);
        GlassAgentState idle=active.receive(done,1000,5000);
        assertTrue(idle.triggersAfter(active,done));
        assertEquals("0",idle.receive(transientEvent,1001,5000).total);
        JSONObject lost=frame("unknown",0,true);
        assertFalse(idle.receive(lost,1500,5000).triggersAfter(idle,lost));
    }
}
