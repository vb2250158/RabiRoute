package com.rabi.link.models

import org.json.JSONArray
import org.json.JSONObject
import java.util.Base64

/** Realtime GA events. No URL, credential, local ASR result or TTS request is sent through the WebView. */
internal object PhoneDuplexProtocol {
    fun event(type: String) = JSONObject().put("type", type)

    fun configure(voice: String, instructions: String, silenceMs: Int, interrupt: Boolean, transcriptionModel: String): JSONObject {
        require(instructions.isNotBlank() && silenceMs in 200..2000)
        require(voice.isNotBlank() && voice.none { it.isISOControl() })
        require(transcriptionModel.none { it.isISOControl() })
        val format = event("audio/pcm").put("rate", DUPLEX_RATE)
        val turn = event("server_vad").put("silence_duration_ms", silenceMs)
            .put("create_response", true).put("interrupt_response", interrupt)
        val input = JSONObject().put("format", format).put("turn_detection", turn)
        if (transcriptionModel.isNotBlank()) input.put("transcription", JSONObject().put("model", transcriptionModel))
        else input.put("transcription", JSONObject.NULL)
        val output = JSONObject().put("format", format).put("voice", voice)
        val session = event("realtime").put("instructions", instructions)
            .put("output_modalities", JSONArray().put("audio"))
            .put("audio", JSONObject().put("input", input).put("output", output))
        return event("session.update").put("session", session)
    }

    fun accepts(session: JSONObject, expected: JSONObject): Boolean {
        if (session.optString("type") != "realtime") return false
        if (session.has("instructions") && session.optString("instructions") != expected.getString("instructions")) return false
        val modes = session.optJSONArray("output_modalities")
        if (modes != null && (0 until modes.length()).none { modes.optString(it) == "audio" }) return false
        val audio = session.optJSONObject("audio") ?: return true
        val input = audio.optJSONObject("input")
        val expectedInput = expected.getJSONObject("audio").getJSONObject("input")
        if (input != null && expectedInput.isNull("transcription") && !input.isNull("transcription")) return false
        if (input?.has("turn_detection") == true && input.optJSONObject("turn_detection")?.optString("type") != "server_vad")
            return false
        for (direction in listOf("input", "output")) {
            val format = audio.optJSONObject(direction)?.optJSONObject("format") ?: continue
            if (format.optString("type") != "audio/pcm" || format.optInt("rate") != DUPLEX_RATE) return false
        }
        return true
    }

    fun append(bytes: ByteArray) = event("input_audio_buffer.append").put("audio", Base64.getEncoder().encodeToString(bytes))

    fun text(id: String, text: String): JSONObject {
        val content = event("input_text").put("text", text)
        val item = event("message").put("role", "user").put("id", id).put("content", JSONArray().put(content))
        return event("conversation.item.create").put("item", item)
    }

    fun truncate(cut: PhoneDuplexPlayback.Cut) = event("conversation.item.truncate")
        .put("item_id", cut.part.itemId).put("content_index", cut.part.index).put("audio_end_ms", cut.audioEndMs)

    fun error(error: JSONObject?): String = when (error?.optString("code")) {
        "invalid_api_key", "permission_denied", "insufficient_permissions" -> "DENIED"
        "rate_limit_exceeded", "insufficient_quota", "billing_hard_limit_reached" -> "QUOTA"
        "model_not_found", "invalid_model", "model_not_supported" -> "MODEL"
        "session_expired" -> "DISCONNECTED"
        else -> "PROTOCOL"
    }
}

/** Transcripts can finish out of order, even after the next response starts. Never merge by arrival order. */
internal class PhoneDuplexMessages(private val secret: String, private val emit: (JSONObject) -> Unit) {
    private val fragments = mutableMapOf<String, String>()
    private val completed = linkedSetOf<String>()
    private val estimates = mutableMapOf<String, JSONObject>()

    fun transcript(event: JSONObject, role: String, final: Boolean) {
        val id = event.getString("item_id")
        if (id in completed) return
        val text = if (final) event.opt("transcript") as? String ?: event.opt("text") as? String ?: fragments[id].orEmpty()
            else fragments[id].orEmpty() + event.optString("delta")
        if (role == "user") PhoneSpeech.estimates(event, secret)?.let { estimates[id] = it }
        message(id, role, text, final)
    }

    fun message(id: String, role: String, text: String, final: Boolean) {
        if (id in completed) return
        require(id.length in 1..256 && text.length <= 65_536)
        require(listOf(id, text).none { it == secret || secret.length >= 8 && it.contains(secret) })
        val observation = estimates[id]
        if (final) {
            completed.add(id)
            if (completed.size > 256) completed.remove(completed.first())
            fragments.remove(id)
            estimates.remove(id)
        } else {
            fragments[id] = text
            require(fragments.size <= 64)
        }
        if (text.isNotBlank()) emit(PhoneDuplexProtocol.event("message").put("id", id).put("role", role)
            .put("text", text).put("final", final).put("observation", observation))
    }

    fun finishInterrupted(id: String) {
        message(id, "assistant", fragments[id].orEmpty(), true)
    }
}
