package com.rabi.link

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RoleChatNoticeTest {
    private fun payload(vararg rows: JSONObject) = JSONObject().put("data", JSONObject().put("messages", JSONArray(rows.toList()))).toString()
    private fun row(id: String) = JSONObject().put("id", id).put("direction", "assistant").put("text", "fixture")

    @Test fun staleAndUnrelatedRowsCannotConfirmTheOriginalNotification() {
        var writes = 0
        fun accept(body: String) = RoleChatCache.recordExactNotice(body, "Fixture", "reply-exact") { _, _ -> writes++ }
        assertFalse(accept(payload()))
        assertFalse(accept(payload(row("reply-other"))))
        assertFalse(accept(payload(row("reply-other"), row("reply-exact"))))
        assertFalse(accept(payload(row("reply-exact").put("direction", "unknown"))))
        assertTrue(accept(payload(row("reply-exact"))))
        assertEquals(1, writes)
    }

    @Test fun originalAttachmentOnlyMessageStoresItsIdentityAndRoleOwnedPath() {
        val name = "fixture.png"
        val key = "a".repeat(64)
        fun attachment(path: String) = row("reply-exact").put("text", "").put("attachments", JSONArray()
            .put(JSONObject().put("name", name).put("url", path)))
        val expected = "/api/roles/Fixture/role-chat/attachments/$key"
        assertFalse(RoleChatCache.recordExactNotice(payload(attachment(expected.replace("Fixture", "Other"))), "Fixture", "reply-exact") { _, _ ->
            error("Foreign role attachment persisted")
        })
        assertTrue(RoleChatCache.recordExactNotice(payload(attachment(expected)), "Fixture", "reply-exact") { exact, entries ->
            assertEquals("reply-exact", exact.getString("id"))
            val file = entries.getJSONObject(0)
            assertEquals("reply-exact:attachment:0", file.getString("id"))
            assertEquals("rabi-role-chat:$expected", file.getString("localPath"))
        })
    }
}
