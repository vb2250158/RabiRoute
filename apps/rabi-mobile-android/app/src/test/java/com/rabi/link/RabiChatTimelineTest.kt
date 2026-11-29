package com.rabi.link

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import java.text.SimpleDateFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import java.util.TimeZone

class RabiChatTimelineTest {
    private val zone = ZoneId.of("Asia/Hong_Kong")
    private val today = LocalDate.of(2026, 11, 29)

    private fun timeline(pattern: String = "HH:mm") = RabiChatTimeline(today,
        SimpleDateFormat(pattern, Locale.US).apply { timeZone = TimeZone.getTimeZone(zone) })

    private fun message(time: String?, role: String = "assistant", state: String = "") = RabiChatStore.Message(JSONObject()
        .put("role", role).put("deliveryState", state).put("createdAt", time?.let { Instant.parse(it).toEpochMilli() } ?: 0L))

    @Test
    fun `joins recent same-sender messages and clocks the group end`() {
        val rows = timeline().rows(listOf(
            message("2026-11-29T01:00:00Z"),
            message("2026-11-29T01:01:00Z"),
            message("2026-11-29T01:02:00Z"),
            message("2026-11-29T01:03:00Z", "user"),
            message("2026-11-29T01:08:00Z", "user"),
            message("2026-11-29T01:38:00Z", "user"),
        ), zone)
        assertEquals(listOf(false, true, true, false, false, false), rows.map { it.joinsPrevious })
        assertEquals(listOf(true, true, false, false, false, false), rows.map { it.joinsNext })
        assertEquals(listOf("今天", "", "", "", "", "09:38"), rows.map { it.separator })
        assertEquals(listOf("", "", "09:02", "09:03", "09:08", ""), rows.map { it.footerTime })
    }

    @Test
    fun `uses device day boundaries and formats the clock independently`() {
        val rows = timeline("h:mm a").rows(listOf(
            message("2025-12-31T07:00:00Z"),
            message("2026-11-27T07:00:00Z"),
            message("2026-11-28T15:59:00Z"),
            message("2026-11-28T16:00:00Z"),
        ), zone)
        assertEquals(listOf("2025年12月31日 3:00 PM", "11月27日 3:00 PM", "昨天", "今天"), rows.map { it.separator })
        assertEquals(listOf("", "", "11:59 PM", "12:00 AM"), rows.map { it.footerTime })
        assertEquals(listOf(false, false, false, false), rows.map { it.joinsPrevious })
    }

    @Test
    fun `historical separators and group times keep their date even within one day`() {
        val rows = timeline().rows(listOf(
            message("2026-11-27T01:00:01Z"),
            message("2026-11-27T01:00:20Z"),
            message("2026-11-27T01:02:00Z", "user"),
            message("2026-11-27T01:03:00Z", "user"),
            message("2026-11-27T01:33:00Z"),
        ), zone)
        assertEquals(listOf("11月27日 09:00", "", "", "", "11月27日 09:33"), rows.map { it.separator })
        assertEquals(listOf("", "", "", "11月27日 09:03", ""), rows.map { it.footerTime })
    }

    @Test
    fun `keeps a pending or failed send apart even beside the same sender`() {
        val messages = listOf("sent", "sent", "queued", "sending", "failed", "sent", "sent", "")
            .mapIndexed { index, state -> message("2026-11-29T01:0${index}:00Z", "user", state) }
        val rows = timeline().rows(messages, zone)
        assertEquals(listOf(true, false, false, false, false, true, false, false), rows.map { it.joinsNext })
        assertEquals(listOf(false, true, false, false, false, false, true, false), rows.map { it.joinsPrevious })
        assertEquals(listOf("", "09:01", "09:02", "09:03", "09:04", "", "09:06", "09:07"), rows.map { it.footerTime })
    }

    @Test
    fun `keeps ledger order and breaks joins around missing or older timestamps`() {
        val messages = listOf(
            message("2026-11-29T01:02:00Z"),
            message(null),
            message("2026-11-29T01:03:00Z"),
            message("2026-11-29T01:01:00Z"),
        )
        val rows = timeline().rows(messages, zone)
        assertEquals(messages, rows.map { it.message })
        assertEquals(listOf(false, false, false, false), rows.map { it.joinsNext })
        assertEquals(listOf("今天", "", "", ""), rows.map { it.separator })
        assertEquals(listOf("09:02", "", "09:03", "09:01"), rows.map { it.footerTime })
    }
}
