package com.rabi.link.modules.rokid

import com.rabi.link.protocol.GlassWidgets
import org.json.JSONArray
import org.json.JSONObject

/** Phone session owner. A heartbeat confirms each card independently, including after lost packets. */
internal class GlassCardFeed {
    private class Frame(val body: String, val sequence: Long, var confirmed: Boolean = false)
    private var sequence = 0L
    private val slots = linkedSetOf<String>()
    private val sent = mutableMapOf<String, Frame>()
    val empty get() = slots.isEmpty()

    fun clear() {
        slots.clear()
        sent.clear()
        sequence = 0
    }

    fun bind(items: JSONArray) {
        slots.clear()
        for (i in 0 until items.length()) {
            val item = items.getJSONObject(i)
            if (item.optString("k") == "card" && GlassWidgets.visible(item)) slots.add(GlassWidgets.id(item))
        }
        sent.keys.retainAll(slots)
    }

    fun acknowledge(acks: JSONObject?) {
        for ((id, frame) in sent) {
            frame.confirmed = acks?.optLong(id, -1) == frame.sequence
        }
    }

    fun publish(library: GlassCardLibrary, inputs: GlassCardProgram.Inputs, send: (JSONObject) -> Boolean) {
        for (id in slots) {
            val data = library.cards[id]?.frame(id, inputs) ?: continue
            val body = data.toString()
            val frame = sent[id]?.takeIf { it.body == body } ?: Frame(body, ++sequence).also { sent[id] = it }
            if (!frame.confirmed) send(data.put("cardSeq", frame.sequence))
        }
    }
}
