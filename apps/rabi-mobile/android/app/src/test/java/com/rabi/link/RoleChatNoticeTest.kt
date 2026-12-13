package com.rabi.link

import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RoleChatNoticeTest {
    private fun payload(vararg rows: JSONObject, hasMore: Boolean = false) = JSONObject().put("data",
        JSONObject().put("messages", JSONArray(rows.toList())).put("hasMore", hasMore)).toString()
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

    @Test fun historyCursorDoesNotCrossConversationsAccountsOrReplacementWorkers() {
        val relay = RabiLinkRelayConfig("https://relay.example", "fixture", true)
        val worker = RabiLinkPc("pc", "worker-guid", "PC", "", "", true, "", JSONObject())
        val key = RoleChatCache.cursorKey("account", relay, worker, "Fixture", "conversation-a")
        assertEquals(key, RoleChatCache.cursorKey("account", relay, worker, "Fixture", "conversation-a"))
        assertNotEquals(key, RoleChatCache.cursorKey("account", relay, worker, "Fixture", "conversation-b"))
        assertNotEquals(key, RoleChatCache.cursorKey("other", relay, worker, "Fixture", "conversation-a"))
        assertNotEquals(key, RoleChatCache.cursorKey("account", relay, worker.copy(guid = "replacement"), "Fixture", "conversation-a"))
        assertNull(RoleChatCache.cursorKey("account", relay, worker.copy(guid = ""), "Fixture", "conversation-a"))
    }

    @Test fun historyCursorAdvancesOnlyWithACompleteOrderedRolePage() {
        val first = row("first").put("cursor", 11)
        val second = row("second").put("cursor", 12)
        val accepted = requireNotNull(RoleChatCache.readPage(payload(first, second, hasMore = true), "Fixture", 10))
        assertEquals(12L, accepted.cursor)
        assertTrue(accepted.hasMore)
        assertEquals(2, accepted.entries.length())
        assertNull(RoleChatCache.readPage(payload(second, first), "Fixture", 10))
        assertNull(RoleChatCache.readPage(payload(first), "Fixture", 11))
        assertNull(RoleChatCache.readPage(payload(hasMore = true), "Fixture", 11))
        second.put("attachments", JSONArray().put(JSONObject().put("url", "/api/roles/Other/role-chat/attachments/" + "a".repeat(64))))
        assertNull(RoleChatCache.readPage(payload(first, second), "Fixture", 10))
    }
}
