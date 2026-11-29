package com.rabi.link

import java.text.DateFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date

internal class RabiChatTimeline(private val today: LocalDate, private val clock: DateFormat) {
    private val yesterday = today.minusDays(1)

    data class Row(
        val message: RabiChatStore.Message,
        val joinsPrevious: Boolean,
        val joinsNext: Boolean,
        val separator: String,
        val footerTime: String,
    )

    fun rows(messages: List<RabiChatStore.Message>, zone: ZoneId): List<Row> {
        val days = messages.map { message ->
            message.createdAt.takeIf { it > 0 }?.let { Instant.ofEpochMilli(it).atZone(zone).toLocalDate() }
        }
        var lastDatedIndex: Int? = null
        var joinsPrevious = false
        var groupStartStamp = ""
        return messages.mapIndexed { index, message ->
            val day = days[index]
            val lastDated = lastDatedIndex
            val startsDay = day != null && day != lastDated?.let(days::get)
            val followsPause = day != null && lastDated != null &&
                message.createdAt - messages[lastDated].createdAt >= SEPARATOR_GAP_MS
            val next = messages.getOrNull(index + 1)
            val joinsNext = next != null && day != null && day == days[index + 1] &&
                message.role == next.role && next.createdAt - message.createdAt in 0 until GROUP_GAP_MS &&
                joinsDelivery(message, next)
            val separatorHasClock = if (startsDay) day != today && day != yesterday else followsPause
            val separator = when {
                separatorHasClock -> timeLabel(message.createdAt, requireNotNull(day))
                startsDay -> dayLabel(requireNotNull(day))
                else -> ""
            }
            if (!joinsPrevious) groupStartStamp = if (separatorHasClock) separator else ""
            val footerTime = if (day != null && !joinsNext) {
                timeLabel(message.createdAt, day).takeUnless { it == groupStartStamp }.orEmpty()
            } else ""
            Row(message, joinsPrevious, joinsNext, separator, footerTime).also {
                joinsPrevious = joinsNext
                if (day != null) lastDatedIndex = index
            }
        }
    }

    private fun joinsDelivery(message: RabiChatStore.Message, next: RabiChatStore.Message): Boolean {
        if (message.role != "user") return true
        return message.deliveryState !in STANDALONE_DELIVERY_STATES && next.deliveryState !in STANDALONE_DELIVERY_STATES &&
            (message.deliveryState != "sent" || next.deliveryState == "sent")
    }

    private fun dayLabel(day: LocalDate): String = when {
        day == today -> "今天"
        day == yesterday -> "昨天"
        day.year == today.year -> day.format(MONTH_DAY)
        else -> day.format(YEAR_MONTH_DAY)
    }

    private fun timeLabel(time: Long, day: LocalDate): String {
        val timeOfDay = clock.format(Date(time))
        return if (day == today || day == yesterday) timeOfDay else "${dayLabel(day)} $timeOfDay"
    }

    private companion object {
        const val GROUP_GAP_MS = 5 * 60_000L
        const val SEPARATOR_GAP_MS = 30 * 60_000L
        val STANDALONE_DELIVERY_STATES = setOf("queued", "sending", "failed")
        val MONTH_DAY: DateTimeFormatter = DateTimeFormatter.ofPattern("M月d日")
        val YEAR_MONTH_DAY: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy年M月d日")
    }
}
