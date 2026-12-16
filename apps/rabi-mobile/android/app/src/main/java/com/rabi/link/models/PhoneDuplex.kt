package com.rabi.link.models

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.net.URLEncoder

/** A public choice identifies one saved service/model. Resolve the latest native key only at call time. */
internal class PhoneDuplex(private val load: () -> List<JSONObject>) {
    internal class Endpoint(val url: URI, val secret: String)

    companion object {
        fun isRealtime(row: JSONObject, item: JSONObject): Boolean {
            val kind = item.optString("category", "llm")
            if (kind == "realtime") return true
            if (kind != "llm" || row.optString("protocol") !in setOf("chat", "responses")) return false
            val name = item.optString("model").lowercase()
            return ("realtime" in name || "real-time" in name) &&
                listOf("transcribe", "whisper", "translat").none { it in name }
        }

        private fun endpoint(row: JSONObject, model: String): URI? {
            val uri = runCatching { URI(row.getString("endpoint")) }.getOrNull() ?: return null
            if (!uri.scheme.equals("https", true) || uri.host.isNullOrBlank() || uri.rawUserInfo != null ||
                uri.rawQuery != null || uri.rawFragment != null || uri.port == 0 || uri.port > 65535) return null
            val path = uri.rawPath.trimEnd('/')
            val route = when (row.optString("protocol")) {
                "custom" -> path.removeSuffix("/realtime")
                "chat" -> if (path.endsWith("/chat/completions")) path.removeSuffix("/chat/completions") else return null
                "responses" -> if (path.endsWith("/responses")) path.removeSuffix("/responses") else return null
                else -> return null
            }
            val encoded = URLEncoder.encode(model, "UTF-8").replace("+", "%20")
            return URI("wss://${uri.rawAuthority}$route/realtime?model=$encoded")
        }
    }

    private class Choice(val row: JSONObject, val name: String) {
        val id = PhoneSpeech.modelId(row, "realtime", name)
        val url = endpoint(row, name)
    }

    private fun choices() = sequence {
        for (row in load()) {
            if (row.optString("protocol") == "codex" || row.optString("apiKey").isBlank()) continue
            val entries = row.optJSONArray("models") ?: JSONArray().put(row)
            for (i in 0 until entries.length()) {
                val entry = entries.optJSONObject(i) ?: continue
                val name = entry.optString("model").trim()
                if (name.isBlank() || name.any { it.isISOControl() } || !isRealtime(row, entry)) continue
                yield(Choice(row, name))
            }
        }
    }

    fun models() = JSONArray().apply {
        for (choice in choices()) put(JSONObject().put("id", choice.id).put("name", choice.name)
            .put("service", choice.row.getString("name")).put("available", choice.url != null))
    }

    internal fun resolve(id: String): Endpoint? {
        val choice = choices().singleOrNull { it.id == id } ?: return null
        return Endpoint(choice.url ?: return null, choice.row.getString("apiKey"))
    }

    fun newCall(current: () -> Boolean, emit: (JSONObject) -> Unit): PhoneDuplexCall =
        PhoneDuplexCall(::resolve, current, emit)
}
