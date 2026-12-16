package com.rabi.link.assistant

import com.rabi.link.models.PhoneDuplexCall
import org.json.JSONObject

/** One Activity owns both microphone consumers. The lock covers handoff, never persona or model I/O. */
internal class MobileDuplex(
    private val allowed: () -> Boolean,
    private val context: (JSONObject) -> Pair<JSONObject, String>,
    private val newCall: (() -> Boolean, (JSONObject) -> Unit) -> PhoneDuplexCall,
    private val emit: (String, JSONObject, () -> Boolean) -> Unit,
) {
    private class Live(val id: String, val call: PhoneDuplexCall)
    @Volatile private var live: Live? = null
    @Volatile private var generation = 0L

    val epoch get() = generation
    val active get() = live != null

    @Synchronized fun close() {
        generation++
        val previous = live
        live = null
        previous?.call?.close()
    }

    /** A successful switch back to wake/ASR also invalidates any still-queued direct start. */
    @Synchronized fun startSimulated(start: () -> Boolean): Boolean {
        if (active || !start()) return false
        generation++
        return true
    }

    @Synchronized private fun publish(entry: Live, revision: Long, event: JSONObject) {
        if (live !== entry || generation != revision) return
        val type = event.optString("type")
        if (type == "error" || type == "closed") {
            live = null
            generation++
        }
        // The UI may dispatch after a hang-up, even when a new screen reuses the same call ID.
        val expected = live
        val version = generation
        emit(entry.id, event) { generation == version && live === expected }
    }

    fun command(operation: String, body: JSONObject, revision: Long, takeMicrophone: () -> Unit): JSONObject {
        val id = body.getString("callId")
        require(id.matches(Regex("[a-zA-Z0-9-]{1,80}")))
        fun current() = generation == revision && allowed()
        check(current()) { "ASSISTANT_VOICE_DISABLED" }
        if (operation == "direct-start") {
            check(!active) { "PHONE_AGENT_BUSY" }
            val (config, instructions) = context(body)
            val model = config.getString("model")
            val voice = config.getString("voice")
            val silence = config.getInt("silenceMs")
            val interrupt = config.getBoolean("interrupt")
            val captions = if (config.optBoolean("subtitles", true)) "gpt-4o-mini-transcribe" else ""
            check(current()) { "ASSISTANT_VOICE_DISABLED" }
            lateinit var next: Live
            val client = newCall({ current() && live === next }) { event -> publish(next, revision, event) }
            next = Live(id, client)
            synchronized(this) {
                try {
                    check(current()) { "ASSISTANT_VOICE_DISABLED" }
                    check(!active) { "PHONE_AGENT_BUSY" }
                    live = next
                    takeMicrophone()
                    check(current() && live === next) { "ASSISTANT_VOICE_DISABLED" }
                    client.mute(body.optBoolean("muted"))
                    client.start(model, voice, instructions, silence, interrupt, captions)
                } catch (error: Exception) {
                    if (live === next) close() else client.close()
                    throw error
                }
            }
        } else synchronized(this) {
            val entry = live
            check(current() && entry != null && entry.id == id) { "ASSISTANT_CONTEXT_CHANGED" }
            when (operation) {
                "direct-mute" -> entry.call.mute(body.getBoolean("muted"))
                "direct-interrupt" -> entry.call.interrupt()
                "direct-text" -> {
                    val text = body.getString("text").trim()
                    require(text.length in 1..6000)
                    check(entry.call.sendText(text)) { "PHONE_DUPLEX_NOT_READY" }
                }
                else -> error("MOBILE_REQUEST_INVALID")
            }
        }
        return JSONObject().put("accepted", true)
    }
}
