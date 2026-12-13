package com.rabi.link.modules.rokid;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;

import org.json.JSONObject;
import org.junit.Test;

public class RoleChatReplyIdentityTest {
    @Test public void roleReplyUsesItsHostLedgerIdWhileQuestionsAndLegacyKeepTransportIdentity() throws Exception {
        String transportId = "stable-wire-delivery";
        JSONObject item = new JSONObject().put("source", "RabiRoute role chat reply").put("deliveryId", transportId);
        String storedId = RabiGlassPcBackend.replyStorageId(item, transportId, false);
        assertEquals("reply-76242ccdab7f7cb566ac6d664f1e6d326baa215899609b749889af7d18b30841", storedId);
        assertNotEquals(transportId, storedId);
        assertEquals(storedId, RabiGlassPcBackend.replyStorageId(item.put("id", "second-relay-id"), transportId, false));
        assertEquals(transportId, RabiGlassPcBackend.replyStorageId(item, transportId, true));
        item.remove("deliveryId");
        assertEquals("legacy-relay-id", RabiGlassPcBackend.replyStorageId(item,
            "legacy-relay-id", false));
    }
}
