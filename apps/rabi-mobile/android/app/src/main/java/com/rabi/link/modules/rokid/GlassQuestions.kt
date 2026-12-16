package com.rabi.link.modules.rokid

import com.rabi.link.protocol.GlassTicker
import org.json.JSONArray
import org.json.JSONObject

/** One-way display of RabiLink offers. IDs stay on the phone for deduplication and dismissal. */
internal class GlassQuestions {
    class Item(val id: String, val text: String, val options: List<String>) {
        fun packet(seq: Long, brief: Boolean): JSONObject {
            val frame = JSONObject().put("status", "question").put("seq", seq)
            if (brief) return frame.put("text", "").put("options", JSONArray())
            return frame.put("text", text).put("options", JSONArray(options))
        }
    }

    private val pending = linkedMapOf<String, Item>()
    private val retired = linkedSetOf<String>()
    val first get() = pending.values.firstOrNull()

    /** True only when the visible question changes. A new offer never interrupts a prior one. */
    fun offer(item: Item): Boolean {
        if (item.id in retired || item.id in pending) return false
        pending[item.id] = item
        return pending.size == 1
    }

    fun dismiss(id: String): Boolean {
        val visible = first?.id == id
        pending.remove(id)
        retired.add(id)
        if (retired.size > 128) retired.remove(retired.first())
        return visible
    }

    fun reset() {
        pending.clear()
        retired.clear()
    }

    companion object {
        fun parse(id: String, text: String, envelope: JSONObject): Item? {
            if (id.isBlank() || text.isBlank() || envelope.optBoolean("questionAnswered")) return null
            val options = envelope.optJSONArray("questionOptions") ?: return null
            if (options.length() !in 1..6) return null
            val labels = (0 until options.length()).map { i ->
                val label = options.optJSONObject(i)?.opt("label") as? String ?: return null
                GlassTicker.dialogue(label).takeIf { it.isNotBlank() } ?: return null
            }
            val title = GlassTicker.dialogue(text)
            // Allow space for JSON punctuation, session UUID, event name and sequence in the 1 KiB packet.
            // Shorten the labels only when needed, preserving the number and order of choices.
            if (bytes(title) + labels.sumOf(::bytes) <= 820) return Item(id, title, labels)
            val compact = fit(title, 340)
            val limit = (820 - bytes(compact)) / labels.size
            return Item(id, compact, labels.map { fit(it, limit) })
        }

        private fun bytes(value: String) = JSONObject.quote(value).toByteArray().size

        private fun fit(value: String, budget: Int): String {
            if (bytes(value) <= budget) return value
            var low = 0
            var high = value.codePointCount(0, value.length)
            while (low + 1 < high) {
                val n = (low + high) / 2
                val prefix = value.substring(0, value.offsetByCodePoints(0, n))
                if (bytes(prefix) + 3 <= budget) low = n else high = n
            }
            return value.substring(0, value.offsetByCodePoints(0, low)) + "…"
        }
    }
}
