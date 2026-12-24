package com.rabi.link

import com.rabi.link.MobileThreadHistory.Message
import com.rabi.link.MobileThreadHistory.Page
import org.junit.Assert.*
import org.junit.Test

class MobileThreadTimelineTest {
    @Test fun echoesResolveOnlyWithMatchingDeliveryId() {
        val timeline = MobileThreadTimeline()
        timeline.delivered("id1", "again")
        timeline.accept(Page(listOf(Message("id2", "user", "again", "id2")), null), false)
        assertFalse(timeline.contains("id1"))
        assertEquals(listOf("id2", "id1"), timeline.rows.map { it.key })
        timeline.accept(Page(listOf(Message("id1", "user", "again", "id1")), null), false)
        assertTrue(timeline.contains("id1"))
        assertEquals(1, timeline.rows.size)
    }

    @Test fun refreshRetainsTheOlderPagesAndCursor() {
        val timeline = MobileThreadTimeline()
        val messages = (1..5).map { Message("m$it", "assistant", "answer $it") }
        timeline.accept(Page(messages.subList(2, 4), "second"), false)
        timeline.accept(Page(messages.subList(0, 3), "third"), true)
        timeline.accept(Page(messages.subList(3, 5), "second"), false)
        assertEquals(messages, timeline.rows)
        assertEquals("third", timeline.cursor)
    }

    @Test fun instanceBindingIsTakenFromTheSelectedLocalDirectory() {
        val owner = MobileAgentDirectory.Endpoint("pc", "a".repeat(32), "codex", "Agent", "instance",
            "agent", false, true, emptyList())
        val target = MobileThreadTarget.from(owner, "thread", "title")
        assertEquals("instance", target.binding?.getString("instanceId"))
        assertEquals("agent", target.binding?.getString("agentId"))
        assertFalse(target.binding!!.has("ownerDeviceId"))
        assertNull(MobileThreadTarget.from(owner.copy(host = true, agent = "local:codex"), "thread", "title").binding)
        assertThrows(IllegalArgumentException::class.java) {
            MobileThreadTarget.from(owner.copy(live = false), "thread", "title")
        }
    }

    @Test fun joinsOneTurnAcrossPagesAndRefreshesWithoutDuplicatingRepeatedText() {
        val timeline = MobileThreadTimeline()
        fun step(id: Int) = Message("codex:$id", "progress", "检查", running = id == 9)
        timeline.accept(Page((5..9).map(::step), "preceding"), false, true)
        timeline.accept(Page((1..4).map(::step), "prior"), true, true)
        assertEquals(9, timeline.rows.single().progress.size)
        assertTrue(timeline.rows.single().running)
        val done = Message("codex:10", "assistant", "已完成")
        timeline.accept(Page((6..9).map(::step) + done, "other"), false, true)
        assertEquals(9, timeline.rows.first().progress.size)
        assertFalse(timeline.rows.first().running)
        assertEquals(done, timeline.rows.last())
        assertEquals("prior", timeline.cursor)
        timeline.accept(Page(listOf(done), null), false, false)
        assertEquals(listOf(done), timeline.rows)
    }

    @Test fun adjacentDshTurnsStaySeparateAcrossPages() {
        val timeline = MobileThreadTimeline()
        timeline.accept(Page(listOf(Message("dsh:2", "progress", "后", turn = "two")), "2"), false, true)
        timeline.accept(Page(listOf(Message("dsh:1", "progress", "前", turn = "one")), null), true, true)
        assertEquals(listOf(listOf("前"), listOf("后")), timeline.rows.map { it.progress })
    }
}
