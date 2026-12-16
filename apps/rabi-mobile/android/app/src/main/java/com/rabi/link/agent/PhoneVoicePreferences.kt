package com.rabi.link.agent

import org.json.JSONObject

/** Whitelist persisted realtime settings. Service credentials stay in PhoneModelStore. */
internal object PhoneVoicePreferences {
    private val voices = setOf("marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse")

    fun duplex(body: JSONObject): JSONObject {
        val id = body.getString("model")
        val voice = body.getString("voice")
        val silence = body.getInt("silenceMs")
        require(id.length in 1..256 && voice in voices && silence in 200..2000)
        require(body.get("interrupt") is Boolean)
        return JSONObject().put("model", id).put("voice", voice)
            .put("silenceMs", silence).put("interrupt", body.getBoolean("interrupt"))
            .put("subtitles", body.optBoolean("subtitles", true))
    }
}
