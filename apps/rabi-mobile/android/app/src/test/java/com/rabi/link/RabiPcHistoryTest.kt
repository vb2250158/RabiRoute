package com.rabi.link

import com.rabi.link.RabiPcHistory.Channel
import com.rabi.link.RabiPcHistory.Source
import com.rabiroute.sdk.RabiLinkManagerHttpResponse
import com.rabiroute.sdk.RabiLinkManagerHttpTransport
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RabiPcHistoryTest {
    private val target = RabiLinkPc("pc", "", "PC", "app", "App", true, "", JSONObject())
    private val calls = mutableListOf<String>()

    @Test
    fun readsDesktopMessageSourcesWithTheSameScopeAndClockUnits() {
        val history = fixture(
            "message-endpoint-timeline" to """{"entries":[{"time":100.5,"adapter":"rabilink","id":"e","text":"手机消息"},{"id":"bad"}],"nextCursor":"a+b","coverage":{"indexCoverage":"partial"}}""",
            "chat-history" to """{"entries":[{"id":"c","receivedAt":"1970-01-01T00:01:40Z","sourceLabel":"角色面板","text":"预览","textTruncated":true}],"nextCursor":null}""",
        )
        val endpoint = history.page(target, "角色 A", Source.ENDPOINT, Channel(Source.ENDPOINT, "rabilink", "移动端"), "a+b")
        val chat = history.page(target, "角色 A", Source.CHAT, Channel(Source.CHAT, "panel", "角色面板"), null)
        assertEquals(100_500L, endpoint.events.single().time)
        assertEquals("a+b", endpoint.cursor)
        assertTrue(endpoint.indexPending)
        assertEquals(100_000L, chat.events.single().time)
        assertEquals("c", chat.events.single().fullTextId)
        assertTrue(calls[0].startsWith("/api/roles/%E8%A7%92%E8%89%B2%20A/message-endpoint-timeline?"))
        assertTrue(calls[0].endsWith("&adapter=rabilink&cursor=a%2Bb"))
        assertTrue(calls[1].endsWith("&category=panel"))
    }

    @Test
    fun readsImageEventsWithoutMixingAudioOrFollowingOtherPaths() {
        val file = "media/2026-11-29/${"a".repeat(64)}.jpg"
        val history = fixture("all-day-recording/page" to """
            {"events":[{"id":"ok","kind":"image","startedAt":130,"media":"$file"},
            {"id":"audio","kind":"audio","startedAt":125,"media":"$file"},{"id":"invalid","kind":"image","startedAt":120,"media":"../../secret"}],
            "cursor":{"time":120,"id":"invalid"},"hasMore":true,"loading":false}
        """.trimIndent())
        val page = history.page(target, "Role", Source.CAPTURE, null, """{"time":140,"id":"later id"}""")
        assertEquals(file, page.events.single().imagePath)
        assertEquals(130, page.events.single().time.toInt())
        assertEquals("invalid", JSONObject(page.cursor!!).getString("id"))
        assertTrue(calls.single().endsWith("direction=older&type=image&time=140&id=later%20id"))
    }

    @Test
    fun separatesDesktopChannelsAndKeepsConversationQueriesScoped() {
        val role = "Fixture"
        val channel = Channel(Source.CHAT, "agent", "Agent 间投递")
        val history = fixture(
            "chat-history/tasks" to """{"items":[{"key":"task+pc","title":"往来任务","receivedAt":"2026-11-29T10:00:00Z"}],"nextCursor":"older"}""",
            "chat-history" to """{"entries":[],"nextCursor":null}""",
            "message-history-conversations" to """{"conversations":[{"conversationKey":"endpoint-key","title":"会话","time":123}],"nextConversationCursor":"next"}""",
            "message-endpoint-timeline" to """{"entries":[],"nextCursor":null}""",
        )
        val task = history.conversations(target, role, channel, null, "")
        assertEquals("task+pc", task.rows.single().key)
        history.conversationMessages(target, role, channel, task.rows.single().key, null)
        history.conversations(target, role, channel, null, "", task.rows.single().key)
        val endpoint = Channel(Source.ENDPOINT, "rabilink", "移动端")
        val conversation = history.conversations(target, role, endpoint, null, "")
        history.conversationMessages(target, role, endpoint, conversation.rows.single().key, null)
        assertEquals("next", conversation.cursor)
        assertTrue(calls[1].contains("category=agent&taskKey=task%2Bpc"))
        assertTrue(calls[2].contains("category=agent&peerOf=task%2Bpc"))
        assertTrue(calls[4].contains("adapter=rabilink&conversationKey=endpoint-key"))
        assertEquals(listOf("agent", RabiPcHistory.AGENT_SESSIONS, "panel", "replies", "system", "rabilink"),
            RabiPcHistory.historyChannels(listOf(endpoint)).map { it.id })
    }

    @Test
    fun keepsInlineImagesAndOnlyVisibleProgressFromTheSelectedSession() {
        val channel = Channel(Source.CHAT, RabiPcHistory.AGENT_SESSIONS, "Agent 会话")
        val history = fixture("history" to """
            {"sessionId":"a+b","includesProgress":true,"entries":[
              {"sequence":1,"record":{"type":"event_msg","payload":{"type":"user_message","message":"看截图"}}},
              {"sequence":2,"images":[{"id":"a"}],"record":{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"看截图"}]}}},
              {"sequence":3,"images":[{"id":"b"},{}],"record":{"type":"response_item","payload":{"type":"message","role":"user","content":[]}}},
              {"sequence":4,"images":[{"id":"hidden"}],"record":{"type":"response_item","payload":{"type":"message","role":"assistant","phase":"commentary","recipient":"tool","content":[]}}},
              {"sequence":5,"images":[{"id":"c"},{"id":"d"}],"record":{"type":"response_item","payload":{"type":"message","role":"assistant","phase":"commentary","content":[]}}},
              {"sequence":6,"record":{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"完成"}}}
            ]}
        """)
        val ordinary = history.conversationMessages(target, "Fixture", channel, "a+b", null)
        assertEquals(listOf("看截图", "", "完成"), ordinary.events.map { it.text })
        assertEquals(listOf("a", "b", null), ordinary.events.flatMap { it.images }.map { it.id })
        val progress = history.conversationMessages(target, "Fixture", channel, "a+b", null, viewedImages = true)
        assertEquals(listOf("c", "d"), progress.events[2].images.map { it.id })
        assertEquals("已查看 2 张图片", progress.events[2].title)
        assertEquals(2, calls.size)
        assertTrue(calls.last().contains("includeProgress=1"))
        val media = fixture("history" to """{"image":"data:image/png;base64,AQID"}""")
        assertEquals(listOf<Byte>(1, 2, 3), media.sessionImage(target, "a+b", "x&y").toList())
        assertEquals("/api/agent/providers/codex/sessions/a%2Bb/history?image=x%26y", calls.last())
    }

    @Test
    fun opensNewestCodexPageAndLoadsEarlierConversationsInReversePageOrder() {
        val channel = Channel(Source.CHAT, RabiPcHistory.AGENT_SESSIONS, "Agent 会话")
        val transport = RabiLinkManagerHttpTransport { _, _, _, _, path, _, _ ->
            val second = path.endsWith("&cursor=next")
            val number = if (second) 2 else 1
            calls.add(path)
            val data = """
                {"entries":[{"sequence":$number,"record":{"type":"event_msg","timestamp":"2026-11-29T10:00:00Z","payload":{"type":"user_message","message":"第 $number 条"}}}],
                "nextCursor":${if (second) "null" else "\"next\""}}
            """.trimIndent()
            RabiLinkManagerHttpResponse(200, emptyMap(), """{"code":0,"data":$data}""".toByteArray(), "fixture", emptySet())
        }
        val history = RabiPcHistory(RabiLinkRelayConfig("http://127.0.0.1", "fixture", true), transport)
        val latest = history.conversationMessages(target, "Fixture", channel, "thread-id", null)
        assertEquals("第 2 条", latest.events.single().text)
        val older = history.conversationMessages(target, "Fixture", channel, "thread-id", latest.cursor!!)
        assertEquals("第 1 条", older.events.single().text)
        assertEquals(null, older.cursor)
        assertTrue(calls.all { it.startsWith("/api/agent/providers/codex/sessions/thread-id/history?") })
    }

    private fun fixture(vararg replies: Pair<String, String>): RabiPcHistory {
        val transport = RabiLinkManagerHttpTransport { _, _, computer, method, path, _, _ ->
            assertEquals(target.id, computer.id)
            assertEquals("GET", method)
            calls.add(path)
            val data = replies.single { path.substringBefore('?').endsWith(it.first) }.second
            RabiLinkManagerHttpResponse(200, emptyMap(), """{"code":0,"data":$data}""".toByteArray(), "fixture", emptySet())
        }
        return RabiPcHistory(RabiLinkRelayConfig("http://127.0.0.1", "fixture", true), transport)
    }
}
