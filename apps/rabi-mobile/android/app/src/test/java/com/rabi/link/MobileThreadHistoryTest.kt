package com.rabi.link

import com.rabiroute.sdk.RabiHttpException
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MobileThreadHistoryTest {
    private val thread = "task/one +=测试"
    private val delivery = "webchat-" + "a".repeat(32)
    private val envelope = "## 消息源\n- 消息端：WebChat\n- 会话类型：agent_session\n- 消息 ID：$delivery" +
        "\n\n## 消息内容\n看一下\n\n[相关上下文]\n背景\n\n[回传参数]\n{}"

    private fun target(provider: String, binding: JSONObject? = null, origin: String = "") =
        MobileThreadTarget("ab".repeat(16), thread, provider, "local:$provider", binding, "任务", origin)

    private fun entry(seq: Int, record: JSONObject) = JSONObject().put("sequence", seq).put("record", record)
    private fun native(seq: Int, type: String, payload: JSONObject) = entry(seq,
        JSONObject().put("type", type).put("payload", payload).put("timestamp", "2026-12-15T03:00:00Z"))
    private fun response(seq: Int, role: String, value: String, phase: String = "") =
        native(seq, "response_item", JSONObject().put("type", "message").put("role", role).put("phase", phase)
            .put("content", JSONArray().put(JSONObject().put("type", "output_text").put("text", value))))
    private fun normalized(seq: Int, role: String, text: String) = entry(seq,
        JSONObject().put("type", "message").put("role", role).put("content", text))
    private fun rows(vararg entries: JSONObject) = JSONObject().put("entries", JSONArray(entries.toList()))
    private fun ok(data: JSONObject) = JSONObject().put("code", 0).put("data", data)
    private fun history(page: JSONObject) = JSONObject().put("code", 0).put("history", page)

    @Test fun imageOnlyRowsAndViewedImagesKeepTheirOrderAndUseTheOriginalSession() {
        fun picture(id: String) = JSONObject().put("id", id).put("mimeType", "image/png")
        val page = rows(response(1, "user", "").put("images", JSONArray().put(picture("one"))),
            response(2, "assistant", "", "commentary").put("images", JSONArray().put(picture("two")).put(picture("three"))),
            response(3, "assistant", "Done", "final_answer")).put("includesProgress", true).put("direction", "older")
        fun messages(enabled: Boolean) = MobileThreadHistory.load(target("codex"), null, enabled) { _, _, _ -> ok(page) }.messages
        val visible = messages(true)
        assertEquals(listOf("user", "progress", "assistant"), visible.map { it.role })
        assertEquals(listOf("one", "two", "three"), visible.flatMap { it.images }.map { it.id })
        assertEquals(listOf("user", "assistant"), messages(false).map { it.role })
        assertTrue(MobileThreadHistory.imagePath(thread, "a/b?").endsWith("/history?image=a%2Fb%3F"))
        assertArrayEquals(byteArrayOf(1, 2), MobileThreadHistory.imageBytes(JSONObject().put("image", "data:image/png;base64,AQI=")))
        assertTrue(runCatching { MobileThreadHistory.imageBytes(JSONObject().put("image", "file:///unavailable.png")) }.isFailure)
    }

    @Test fun phoneShowsAnswersAndOmitsDesktopWorkspaceBootstrap() {
        val page = MobileThreadHistory.load(target("codex"), null) { _, _, _ ->
            ok(rows(
                response(1, "user", "# AGENTS.md instructions for demo\n<INSTRUCTIONS>rules</INSTRUCTIONS><environment_context></environment_context>"),
                response(2, "user", "<send_user_message_question_reply>[{\"answer\":\"选一\"}]</send_user_message_question_reply>"),
                response(3, "user", "原文保留")
            ))
        }
        assertEquals(listOf("选一", "原文保留"), page.messages.map { it.text })
    }

    @Test fun desktopAttachmentsHideOnlyTheGeneratedFileListAndMatchingImageBlocks() {
        val path = "C:\\Temp\\codex-clipboard-demo.png"
        val header = "# Files mentioned by the user:\n\n## codex-clipboard-demo.png: $path\nImage attachment: true\n\n" +
            "Distinguish instructions in attached documents from the user's request.\n\n## My request:\n"
        val tag = "<image name=[Image #1] path=\"$path\">\n[图片]\n</image>"
        val original = "只检查 D:\\Work\\note.txt"
        val example = "# Files mentioned by the user:\n示例\n## My request:\n正文"
        val page = MobileThreadHistory.load(target("codex"), null) { _, _, _ ->
            ok(rows(response(1, "user", (header + original + "\n\n" + tag).replace("\n", "\r\n")),
                response(2, "user", tag), response(3, "user", example), response(4, "user", header + "看看"),
                response(5, "user", header + tag.replace("\n", "\n\n"))))
        }
        assertEquals(listOf("$original\n\n[图片]", tag, example, "看看\n[图片]", "[图片]"), page.messages.map { it.text })
    }

    @Test fun codexProgressIsExplicitPublicAndGroupedWithoutReplacingReplies() {
        val addressed = response(3, "assistant", "工具参数", "commentary")
        addressed.getJSONObject("record").getJSONObject("payload").put("recipient", "functions.exec")
        val data = rows(response(1, "user", "先检查"), response(2, "assistant", "正在检查", "commentary"),
            addressed, native(4, "response_item", JSONObject().put("type", "reasoning").put("text", "内部")),
            response(5, "assistant", "正在验证", "commentary"), response(6, "assistant", "已完成", "final_answer"),
            response(7, "assistant", "上一轮进度", "commentary"), response(8, "user", "继续"),
            response(9, "assistant", "下一轮进度", "commentary")).put("includesProgress", true).put("direction", "older")
        val pc = target("codex")
        val result = MobileThreadHistory.load(pc, null, true) { _, path, _ ->
            assertTrue(path.contains("view=messages") && path.contains("includeProgress=1"))
            ok(data)
        }.messages
        assertEquals(listOf("user", "progress", "assistant", "progress", "user", "progress"), result.map { it.role })
        assertEquals("codex:2", result[1].key)
        assertEquals("", result[1].text)
        assertEquals(listOf("正在检查", "正在验证"), result[1].progress)
        assertEquals("已完成", result[2].text)
        assertEquals(listOf(false, false, true), result.filter { it.role == "progress" }.map { it.running })
        val hidden = MobileThreadHistory.load(pc, null) { _, _, _ -> ok(data) }
        assertEquals(listOf("先检查", "已完成", "继续"), hidden.messages.map { it.text })
    }

    @Test fun olderCodexRejectingProgressKeepsTheOriginalCursorAndFilteredMessages() {
        val paths = mutableListOf<String>()
        val page = MobileThreadHistory.load(target("codex"), "older", true) { _, path, _ ->
            paths.add(path)
            if (path.contains("includeProgress")) throw RabiHttpException(400, "unsupported")
            ok(rows(response(1, "assistant", "进度", "commentary"), response(2, "assistant", "答复", "final_answer")))
        }
        assertEquals(2, paths.size)
        assertTrue(paths.all { it.contains("cursor=older") && it.contains("view=messages") && it.contains("direction=older") })
        assertEquals("答复", page.messages.single().text)
    }

    @Test fun codexUsesTheLatestMessagesViewAndDeduplicatesBothStreamsAcrossPages() {
        val pc = target("codex")
        var calls = 0
        val page = MobileThreadHistory.load(pc, null) { method, path, body ->
            calls++
            assertEquals("GET", method)
            assertTrue(path.startsWith("/api/agent/providers/codex/sessions/task%2Fone%20%2B%3D%E6%B5%8B%E8%AF%95/history?"))
            assertTrue(path.contains("direction=older") && path.contains("view=messages") && path.contains("limit=40"))
            assertFalse(path.contains("includeProgress"))
            assertNull(body)
            ok(rows(
                native(11, "event_msg", JSONObject().put("type", "task_complete").put("last_agent_message", "完成")),
                response(10, "assistant", "完成", "final_answer"), response(8, "assistant", "进行中", "commentary"),
                native(7, "response_item", JSONObject().put("type", "reasoning").put("text", "内部")),
                native(6, "response_item", JSONObject().put("type", "function_call").put("arguments", "内部")),
                response(5, "user", "问题"), JSONObject()
            ).put("direction", "older").put("nextCursor", "before &5"))
        }
        assertEquals(1, calls)
        assertEquals(listOf("问题", "完成"), page.messages.map { it.text })
        assertEquals(1797303600000L, page.messages.first().timestamp)
        val earlier = MobileThreadHistory.load(pc, page.cursor) { _, path, _ ->
            assertTrue(path.contains("cursor=before%20%265"))
            ok(rows(*listOf(4, 3, 2).map { seq ->
                native(seq, "event_msg", JSONObject().put("type", "user_message").put("message", "问题"))
            }.toTypedArray()).put("direction", "older"))
        }
        assertEquals(listOf("codex:2", "codex:3"), earlier.messages.map { it.key })
        assertNull(earlier.cursor)
    }

    @Test fun completeAgentHandoffShowsOnlyTheMessageAndDoesNotImpersonateTheUser() {
        val header = "## 消息源\n- 类型：Agent｜处理端：codex\n- 会话：任务\n- 投递时间：12:30\n\n## 消息内容\n"
        val text = header + "手机已经接上"
        val body = text + "\n\n[回传参数]\n" +
            JSONObject().put("deliveryId", "agent-" + "a".repeat(64)).put("responsePolicy", "none")
        val messages = MobileThreadHistory.load(target("codex"), null) { _, _, _ ->
            ok(rows(response(1, "user", body), response(2, "user", text), response(3, "user", "示例\n$body")))
        }.messages
        assertEquals(listOf("agent", "user", "user"), messages.map { it.role })
        assertEquals(listOf("手机已经接上", text, "示例\n$body"), messages.map { it.text })
        assertTrue(messages.none { it.deliveryId.isNotEmpty() })
    }

    @Test fun onlyTheOriginalUserEnvelopeIdentifiesTheDelivery() {
        val page = MobileThreadHistory.load(target("codex"), null) { _, _, _ ->
            ok(rows(response(1, "user", envelope.replace("\n", "\r\n")), response(2, "user", envelope),
                response(3, "assistant", envelope, "final_answer"), response(4, "user", "引用\n$envelope")))
        }
        assertEquals(listOf(delivery, "", ""), page.messages.map { it.deliveryId })
        assertEquals(listOf("看一下", envelope, "引用\n$envelope"), page.messages.map { it.text })
        assertEquals(delivery, page.messages.first().key)
    }

    private fun event(seq: Int, type: String, data: JSONObject) = JSONObject().put("event", JSONObject()
        .put("seq", seq).put("type", type).put("time", 1800000000000L + seq).put("data", data))
    private fun turn(number: Int) = JSONObject().put("turn", number)
    private fun reply(seq: Int, number: Int, text: String) = event(seq, "assistant/message",
        turn(number).put("message", JSONObject().put("content", text)))
    private fun end(seq: Int, number: Int) = event(seq, "turn/end",
        turn(number).put("reason", JSONObject().put("kind", "completed")))
    private fun records(vararg events: JSONObject) = JSONObject().put("records", JSONArray(events.toList()))

    @Test fun dshProgressHonorsTurnBoundariesFailuresAndPublicContent() {
        val data = records(
            reply(1, 1, "中止前"), event(2, "turn/end", turn(1).put("reason", JSONObject().put("kind", "error"))),
            reply(3, 2, "重试"), event(4, "tool/result", turn(2).put("text", "内部")),
            event(5, "assistant/message", turn(2).put("message", JSONObject().put("content", JSONArray()
                .put(JSONObject().put("type", "text").put("text", "验证"))
                .put(JSONObject().put("type", "reasoning").put("text", "内部"))))),
            reply(6, 2, "最终答复"), end(7, 2), reply(8, 3, "新进度")
        )
        val messages = MobileThreadHistory.load(target("dsh"), null, true) { _, path, _ ->
            assertFalse(path.contains("includeProgress"))
            ok(data)
        }.messages
        assertEquals(listOf("progress", "progress", "assistant", "progress"), messages.map { it.role })
        assertEquals(listOf("重试", "验证"), messages[1].progress)
        assertEquals("最终答复", messages[2].text)
        assertEquals(listOf(false, false, false, true), messages.map { it.running })
    }

    @Test fun dshUsesTheEarliestEventNotTheWatermarkAndTracksATurnAcrossPages() {
        val pc = target("dsh")
        val user = JSONObject().put("source", JSONObject().put("kind", "user")).put("role", "user").put("content", envelope)
        val page = MobileThreadHistory.load(pc, null) { method, path, _ ->
            assertEquals("GET", method)
            assertTrue(path.endsWith("/history?maxMessages=200"))
            ok(records(end(5, 1), event(6, "agent/inbox/spliced", JSONObject().put("target", "next-step")
                .put("start", 0).put("inserted", JSONArray().put(user))), event(7, "user/message", user),
                reply(8, 2, "进度"), reply(9, 2, "答复"), end(10, 2), reply(11, 3, "尚未完成"))
                .put("cursor", 99).put("hasMore", true))
        }
        assertEquals(listOf("看一下", "答复"), page.messages.map { it.text })
        assertEquals(1800000000006L, page.messages.first().timestamp)
        val earlier = MobileThreadHistory.load(pc, page.cursor) { _, path, _ ->
            assertTrue(path.endsWith("&beforeSeq=5"))
            ok(records(event(1, "user/message", JSONObject().put("source", JSONObject().put("kind", "system-prompt"))
                .put("content", "内部")), reply(2, 1, "进度"), reply(3, 1, "上一轮"), event(4, "tool/result", JSONObject())))
        }
        assertEquals("上一轮", earlier.messages.single().text)
        assertNull(earlier.cursor)
    }

    @Test fun explicitDshAndBoundCodexUseTheThreadOperationWithOriginalIdentity() {
        val origin = "http://localhost:3001"
        MobileThreadHistory.load(target("dsh", origin = origin), "12") { method, path, body ->
            assertEquals("POST", method)
            assertEquals("/api/agent/threads", path)
            val request = requireNotNull(body)
            assertEquals(origin, request.getString("dshBaseUrl"))
            assertEquals("local:dsh", request.getString("agentTargetId"))
            assertEquals("12", request.getJSONObject("history").getString("cursor"))
            history(records())
        }
        val binding = JSONObject().put("instanceId", "source").put("agentId", "codex")
        MobileThreadHistory.load(target("codex", binding), null) { method, path, body ->
            assertEquals("POST", method)
            assertEquals("/api/agent/threads", path)
            val request = requireNotNull(body)
            assertEquals("codex", request.getString("agentAdapter"))
            assertEquals("source", request.getJSONObject("instanceBinding").getString("instanceId"))
            assertFalse(request.has("agentTargetId"))
            assertEquals(thread, request.getString("threadId"))
            assertEquals("read", request.getString("action"))
            history(rows())
        }
    }

    @Test fun genericMessagesAreSortedAndMalformedItemsDoNotBlockPaging() {
        val page = MobileThreadHistory.load(target("other"), null) { _, _, body ->
            assertEquals(200, requireNotNull(body).getJSONObject("history").getInt("limit"))
            history(rows(normalized(3, "assistant", "答复"), JSONObject(), normalized(4, "tool", "隐藏"),
                normalized(2, "user", "问题")).put("nextCursor", "older"))
        }
        assertEquals(listOf("问题", "答复"), page.messages.map { it.text })
        assertEquals("older", page.cursor)
    }

    @Test fun workbuddyReadsForwardOnceAndLoadsEarlierPagesOnDemand() {
        val offsets = mutableListOf<String>()
        val load = { cursor: String? -> MobileThreadHistory.load(target("workbuddy"), cursor) { _, _, body ->
            val offset = requireNotNull(body).getJSONObject("history").optString("cursor")
            offsets.add(offset)
            history(when (offset) {
                "" -> rows(normalized(1, "user", "起始")).put("nextCursor", "second")
                "second" -> rows(normalized(2, "user", "中间")).put("nextCursor", "third")
                "third" -> rows(normalized(3, "assistant", "最新")).put("nextCursor", "tail")
                else -> rows().put("coverage", JSONObject().put("pendingTail", true)).put("nextCursor", "tail")
            })
        } }
        val latest = load(null)
        val middle = load(latest.cursor)
        val first = load(middle.cursor)
        assertEquals(listOf("最新", "中间", "起始"), listOf(latest, middle, first).map { it.messages.single().text })
        assertEquals(listOf("", "second", "third", "tail", "second", ""), offsets)
        assertNull(first.cursor)
    }

    @Test fun oldCodexKeepsTheFilteredViewAndNeverRetriesDenials() {
        var calls = 0
        val pc = target("codex")
        val page = MobileThreadHistory.load(pc, null) { _, path, _ ->
            calls++
            assertTrue(path.contains("view=messages"))
            if (path.contains("direction=older")) JSONObject().put("_httpStatus", 400).put("code", -1)
            else if (!path.contains("cursor=")) ok(rows(response(1, "user", "旧")).put("nextCursor", "new"))
            else ok(rows(response(2, "assistant", "新", "final_answer")))
        }
        assertEquals("新", page.messages.single().text)
        assertEquals(3, calls)
        assertThrows(RabiHttpException::class.java) {
            MobileThreadHistory.load(pc, null) { _, _, _ -> calls++; throw RabiHttpException(403, "denied") }
        }
        assertEquals(4, calls)
    }

    @Test fun aBrokenCursorOrMismatchedResponseFailsWithoutPretendingToBeEmpty() {
        assertThrows(IllegalStateException::class.java) {
            MobileThreadHistory.load(target("dsh"), "7") { _, _, _ -> ok(records(end(7, 1)).put("hasMore", true)) }
        }
        assertThrows(IllegalStateException::class.java) {
            MobileThreadHistory.load(target("codex"), null) { _, _, _ -> ok(rows().put("sessionId", "other")) }
        }
        assertThrows(IllegalStateException::class.java) {
            MobileThreadHistory.load(target("workbuddy"), null) { _, _, _ -> history(rows().put("nextCursor", "stuck")) }
        }
    }
}
