package com.rabi.link.modules.rokid;

import static org.junit.Assert.*;
import org.json.JSONObject;
import org.junit.Test;

public final class PhoneSpeechRouteTest {
    @Test public void phoneOnlyReceivesNewAssistantCaptures() throws Exception {
        JSONObject pc = new JSONObject().put("machine", "fixture").put("model","old");
        JSONObject phone = new JSONObject().put("machine","@phone").put("model","phone-model")
            .put("previousComputer", pc).put("selectedAt", 200L);
        assertSame(phone, RabiEventAsrUploader.eventChoice(phone, "assistant_a", 200L));
        assertSame(pc, RabiEventAsrUploader.eventChoice(phone, "assistant_a", 199L));
        assertSame(pc, RabiEventAsrUploader.eventChoice(phone, "manual_a", 250L));
        assertSame(pc, RabiEventAsrUploader.eventChoice(pc, "assistant_a", 250L));
        assertNull(RabiEventAsrUploader.eventChoice(phone, "call_a", 250L));
        phone.remove("previousComputer");
        assertNull(RabiEventAsrUploader.eventChoice(phone, "assistant_a", 199L));
        assertSame(phone, RabiEventAsrUploader.eventChoice(phone, "assistant_a", 201L));
    }
}
