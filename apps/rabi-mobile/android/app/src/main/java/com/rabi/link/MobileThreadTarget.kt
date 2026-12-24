package com.rabi.link

import com.rabi.link.MobileThreadHistory.Message
import com.rabi.link.MobileThreadHistory.Page
import org.json.JSONObject

/** A local directory is already scoped to one authenticated PC, even for a bound instance. */
internal data class MobileThreadTarget(
    val sourceId: String, val threadId: String, val provider: String, val agentId: String,
    val binding: JSONObject?, val title: String, val dshBaseUrl: String = ""
) {
    companion object {
        fun from(endpoint: MobileAgentDirectory.Endpoint, thread: String, title: String): MobileThreadTarget {
            require(endpoint.live && endpoint.device != MobileAgentDirectory.PHONE)
            require(MobileAgentDirectory.SOURCE_ID.matches(endpoint.source) && thread.isNotBlank() && thread.length <= 4096)
            val binding = if (endpoint.host) null else JSONObject()
                .put("instanceId", endpoint.instance).put("agentId", endpoint.agent)
            return MobileThreadTarget(endpoint.source, thread, endpoint.provider, endpoint.agent, binding, title)
        }
    }
}

/** Keep older pages and reconcile the local echo with its exact WebChat ID, never by body text. */
internal class MobileThreadTimeline {
    private val history = linkedMapOf<String, Message>()
    private val sent = linkedMapOf<String, Message>()
    var cursor: String? = null
        private set
    private var expanded = false
    private var includedProgress = false
    val rows get() = MobileThreadHistory.groupProgress(history.values + sent.values)

    fun accept(page: Page, earlier: Boolean, progress: Boolean = false) {
        if (progress != includedProgress) {
            expanded = false
            includedProgress = progress
        }
        if (earlier) {
            val newer = history.toMap()
            history.clear()
            page.records.forEach { history[it.key] = it }
            history.putAll(newer)
            expanded = true
        } else if (!expanded) history.clear()
        if (earlier || !expanded) cursor = page.cursor
        for (message in page.records) {
            history[message.key] = message
            if (message.role == "user") sent.remove(message.deliveryId)
        }
    }

    fun delivered(id: String, text: String) {
        if (history.values.none { it.deliveryId == id }) sent[id] = Message(id, "user", text, id, System.currentTimeMillis())
    }

    fun contains(id: String) = history.values.any { it.role == "user" && it.deliveryId == id }
}
