package com.rabi.link

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RoleChatProgressTest {
    private fun ok(data: JSONObject) = JSONObject().put("code", 0).put("data", data)
    private fun source(provider: String = "codex") = ok(JSONObject().put("progressSource", JSONObject()
        .put("routeId", "route-one").put("provider", provider).put("sessionId", "session-one")))
    private fun envelope(id: String, adapter: String = "rolePanel", route: String = "route-one") =
        "## 消息源\n- 消息端：$adapter\n- 会话类型：role_panel\n- 消息 ID：$id\n- 消息路线 ID：$route\n\n## 消息内容\n内容"
    private fun user(id: String) = JSONObject().put("id", id).put("direction", "user").put("text", "内容")
    private fun ledger(vararg rows: JSONObject) = JSONObject().put("messages", JSONArray(rows.toList()))
    private fun response(seq: Int, role: String, value: String, phase: String = "") = JSONObject().put("sequence", seq)
        .put("record", JSONObject().put("type", "response_item").put("payload", JSONObject().put("type", "message")
            .put("role", role).put("phase", phase).put("content", value)))
    private fun progress(seq: Int, value: String) = response(seq, "assistant", value, "commentary")
    private fun codex(vararg entries: JSONObject) = JSONObject().put("entries", JSONArray(entries.toList()))
        .put("includesProgress", true).put("direction", "older").put("nextCursor", "earlier")

    @Test fun phoneAndPanelUseExactIdsAndOnlyRequestTheMostRecentPage() {
        val hidden = progress(3, "工具")
        hidden.getJSONObject("record").getJSONObject("payload").put("recipient", "functions.exec")
        val latest = codex(
            response(1, "user", envelope("web-one")), progress(2, "核对"), hidden, progress(4, "排版"),
            response(5, "assistant", "正文", "final_answer"), progress(6, "其他更新"),
            response(7, "user", envelope("task-a", "RabiLink")), progress(8, "进展")
        )
        val paths = mutableListOf<String>()
        val result = RoleChatProgress.load("Fixture One") { method, path, body ->
            assertEquals("GET", method)
            assertNull(body)
            paths.add(path)
            when (path) {
                "/api/roles/Fixture%20One/role-chat?progressSource=true" -> source()
                "/api/roles/Fixture%20One/role-chat?limit=64" -> ok(ledger(
                    user("web-one"), user("phone-task-a").put("clientMessageId", "local-echo")))
                else -> {
                    assertTrue(path.startsWith("/api/agent/providers/codex/sessions/session-one/history?"))
                    assertTrue(path.contains("includeProgress=1") && path.contains("direction=older"))
                    ok(latest)
                }
            }
        }
        assertEquals(3, paths.size)
        assertEquals(mapOf("web-one" to RoleChatProgress.Update(listOf("核对", "排版"), false),
            "local-echo" to RoleChatProgress.Update(listOf("进展"), true)), result)
    }

    @Test fun rejectWrongRouteQuotedHeadersAndOrphanProgressWithoutALedgerRead() {
        val wrapped = envelope("web-one", "WebChat").replace("web-one", "webchat-" + "a".repeat(32))
            .replace("role_panel", "agent_session").substringBefore("## 消息内容") + "## 消息内容\n" + envelope("web-one")
        val latest = codex(progress(1, "开头孤立"), response(2, "user", "引用\n" + envelope("web-one")),
            progress(3, "引用"), response(4, "user", envelope("web-one", route = "other")), progress(5, "其他角色"),
            response(6, "user", wrapped), progress(7, "另一个会话"),
            response(8, "user", envelope("web-one")), response(9, "user", "另一条提问"), progress(10, "后续"))
        val result = RoleChatProgress.load("Fixture") { _, path, _ ->
            when {
                path.contains("progressSource") -> source()
                path.contains("/history?") -> ok(latest)
                else -> error("Unnecessary request")
            }
        }
        assertTrue(result!!.isEmpty())
    }

    @Test fun reuseLedgerForAttachmentAndMarkRepliedEvenWhenTheHistoryIsDelayed() {
        val attachment = user("web-file").put("text", "").put("attachments", JSONArray().put(JSONObject()))
        val answered = JSONObject().put("direction", "assistant").put("replyToMessageId", "web-file")
        val prompt = "# Files mentioned by the user:\r\n## My request:\r\n" + envelope("web-file").replace("\n", "\r\n")
        val latest = codex(response(1, "user", envelope("web-absent")), progress(2, "不属于账本"),
            response(3, "user", prompt), progress(4, "读图"))
        val result = RoleChatProgress.load("Fixture", ledger(attachment, answered)) { _, path, _ ->
            if (path.contains("progressSource")) source() else {
                assertTrue(path.contains("/history?"))
                ok(latest)
            }
        }
        assertEquals(mapOf("web-file:attachment:0" to RoleChatProgress.Update(listOf("读图"), false)), result)
    }

    @Test fun dshDoesNotCrossTurnBoundariesOrShowTheFinalAnswer() {
        fun event(seq: Int, type: String, turn: Int, data: JSONObject = JSONObject()) =
            JSONObject().put("event", JSONObject().put("seq", seq).put("type", type).put("data", data.put("turn", turn)))
        fun question(seq: Int, id: String) = event(seq, "user/message", 1, JSONObject()
            .put("source", JSONObject().put("kind", "user")).put("content", envelope(id)))
        fun reply(seq: Int, turn: Int, text: String) = event(seq, "assistant/message", turn,
            JSONObject().put("message", JSONObject().put("content", text)))
        val page = JSONObject().put("records", JSONArray()
            .put(question(1, "web-1")).put(reply(2, 1, "核对")).put(reply(3, 1, "答复"))
            .put(event(4, "turn/end", 1, JSONObject().put("reason", JSONObject().put("kind", "completed"))))
            .put(question(5, "web-2")).put(event(6, "turn/end", 2)).put(reply(7, 3, "另一轮")))
        val result = RoleChatProgress.load("Fixture", ledger(user("web-1"), user("web-2"))) { _, path, _ ->
            if (path.contains("progressSource")) source("dsh") else {
                assertEquals("/api/agent/providers/dsh/sessions/session-one/history?maxMessages=200", path)
                ok(page)
            }
        }
        assertEquals(mapOf("web-1" to RoleChatProgress.Update(listOf("核对"), false)), result)
    }

    @Test fun unsupportedOrLegacyOwnerDoesNotScanHistory() {
        assertNull(RoleChatProgress.load("Fixture") { _, _, _ -> ok(JSONObject()) })
        var reads = 0
        assertNull(RoleChatProgress.load("Fixture") { _, path, _ ->
            if (path.contains("progressSource")) source() else {
                reads++
                ok(codex().put("direction", "newer"))
            }
        })
        assertEquals(1, reads)
    }

    @Test(expected = IllegalStateException::class)
    fun rejectsHistoryForAnotherSession() {
        RoleChatProgress.load("Fixture") { _, path, _ ->
            if (path.contains("progressSource")) source() else ok(codex().put("sessionId", "another"))
        }
    }
}
