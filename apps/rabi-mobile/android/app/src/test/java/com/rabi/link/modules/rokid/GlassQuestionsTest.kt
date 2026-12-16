package com.rabi.link.modules.rokid

import com.rabi.link.protocol.GlassQuestion
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class GlassQuestionsTest {
    private fun offer(vararg choices: String) = JSONObject().put("deliveryId", "secret-delivery")
        .put("questionOptions", JSONArray().apply {
            choices.forEachIndexed { i, label -> put(JSONObject().put("id", "secret-option-$i").put("label", label)) }
        })

    private fun item(id: String) = GlassQuestions.parse(id, "哪一项？", offer("方案一", "方案二"))!!

    @Test fun forwardsOnlyDisplayFieldsInTheOriginalOrder() {
        val envelope = offer("备份", "稍后", "其他")
        val item = GlassQuestions.parse("secret-question", "开始\n备份吗？", envelope)!!
        envelope.getJSONArray("questionOptions").getJSONObject(0).put("label", "mutated")
        val frame = item.packet(4, false)
        assertEquals(4, frame.length())
        assertFalse(frame.toString().contains("secret-"))
        assertEquals("其他", frame.getJSONArray("options").getString(2))
        val viewed = GlassQuestion.EMPTY.receive(frame, 10L, 5000L, false)
        assertEquals("开始 备份吗？", viewed.title)
        assertEquals("备份", viewed.first)
        assertEquals("稍后", viewed.second)
        assertEquals(5010L, viewed.end)
        val clear = JSONObject().put("seq", 5).put("status", "clear")
        assertEquals(0L, viewed.receive(clear, 60L, 5000L, false).end)
    }

    @Test fun aBriefQuestionNeverExposesContentOrOptionIdentifiers() {
        val frame = item("secret-id").packet(1, true)
        assertEquals("", frame.getString("text"))
        assertEquals(0, frame.getJSONArray("options").length())
        assertFalse(frame.toString().contains("secret-id"))
    }

    @Test fun suppressesAnsweredAndMalformedOffers() {
        assertNull(GlassQuestions.parse("id","title",offer("one").put("questionAnswered", true)))
        assertNull(GlassQuestions.parse("id","title",offer("")))
        assertNull(GlassQuestions.parse("id","title",offer()))
        assertNull(GlassQuestions.parse("id","title",offer("1","2","3","4","5","6","7")))
        assertNull(GlassQuestions.parse("id","title",JSONObject().put("questionOptions",JSONArray().put("one"))))
    }

    @Test fun answersAndDuplicateDeliveriesCannotInterruptANewerQuestion() {
        val queue = GlassQuestions()
        assertTrue(queue.offer(item("a")))
        assertFalse(queue.offer(item("a")))
        assertFalse(queue.offer(item("b")))
        assertFalse(queue.offer(item("c")))
        assertFalse(queue.dismiss("b"))
        assertEquals("a", queue.first?.id)
        assertTrue(queue.dismiss("a"))
        assertEquals("c", queue.first?.id)
        assertFalse(queue.dismiss("a"))
        assertFalse(queue.offer(item("b")))
        assertTrue(queue.dismiss("c"))
        assertNull(queue.first)
        assertFalse(queue.dismiss("early"))
        assertFalse(queue.offer(item("early")))
        queue.reset()
        assertTrue(queue.offer(item("new")))
    }

    @Test fun sixLongLabelsFitOneFrameWithoutDroppingChoicesOrSplittingSurrogates() {
        for (fragment in listOf("选项", "😀", "\u0001x", "\\\"")) {
            val long = fragment.repeat(90)
            val labels = Array(6) { "$it $long" }
            val item = GlassQuestions.parse("id", long, offer(*labels))!!
            val wire = item.packet(Long.MAX_VALUE, false).put("event", "question").put("session", "0".repeat(36))
            assertTrue(wire.toString().toByteArray().size <= 1024)
            assertEquals(6, item.options.size)
            item.options.forEachIndexed { index, value ->
                assertTrue(value.startsWith("$index "))
                assertFalse(value.removeSuffix("…").last().isHighSurrogate())
            }
        }
    }
}
