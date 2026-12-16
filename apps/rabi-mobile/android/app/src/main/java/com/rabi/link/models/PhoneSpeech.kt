package com.rabi.link.models

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URL
import java.security.MessageDigest
import java.util.UUID
import javax.net.ssl.HttpsURLConnection

/** A phone choice names a stored API and model, never a URL or key supplied by a WebView. */
internal class PhoneSpeech(
    private val load: () -> List<JSONObject>,
    private val connect: (URL) -> HttpsURLConnection
) {
    companion object {
        const val MACHINE = "@phone"
        fun modelId(row: JSONObject, kind: String, name: String): String {
            val identity = JSONArray().put(row.getString("id")).put(row.getString("protocol"))
                .put(row.getString("endpoint")).put(kind).put(name).toString()
            return MessageDigest.getInstance("SHA-256").digest(identity.toByteArray())
                .joinToString("") { (it.toInt() and 255).toString(16).padStart(2, '0') }
        }
        private const val MAX_AUDIO = 8 * 1024 * 1024

        /** Only recognizer estimates, never provider diagnostics or credentials, reach the view. */
        fun estimates(result: JSONObject, secret: String): JSONObject? {
            val fields = result.optJSONObject("additions") ?: result.optJSONObject("observation") ?: result
            val estimates = JSONObject()
            for (key in listOf("emotion", "gender", "language", "age", "confidence", "emotion_score", "emotion_degree", "emotion_degree_score")) {
                val value = fields.opt(key)
                if (value is Number && value.toDouble().isFinite() ||
                    value is String && value.length in 1..80 && !value.contains(secret)) estimates.put(key, value)
            }
            val vector = fields.optJSONArray("emotion_vector") ?: fields.optJSONArray("emotionVector")
            if (vector != null && vector.length() in 1..32 && (0 until vector.length()).all {
                    val component = vector.opt(it)
                    component is Number && component.toDouble().isFinite()
                }) estimates.put("emotion_vector", vector)
            return estimates.takeIf { it.length() > 0 }
        }
    }

    private class Model(val row: JSONObject, val kind: String, val name: String, val url: String?, val mini: Boolean) {
        // Renaming a service or rotating its key preserves the choice. Repointing an API requires a new selection.
        val id: String by lazy { modelId(row, kind, name) }
    }

    private fun catalog() = sequence {
        for (row in load()) {
            val list = row.optJSONArray("models") ?: JSONArray().put(row)
            val endpoint = row.getString("endpoint").trimEnd('/')
            val protocol = row.getString("protocol")
            if (protocol == "codex") continue
            for (i in 0 until list.length()) {
                val item = list.getJSONObject(i)
                val kind = item.optString("category")
                val name = item.getString("model")
                if (kind !in setOf("asr", "tts") || name.isBlank() || name.any { it.isISOControl() }) continue
                val mini = protocol == "minimax" || protocol == "chat" && PhoneMiniMax.isOfficialChat(endpoint)
                val suffix = when (protocol) {
                    "chat" -> "/chat/completions"
                    "responses" -> "/responses"
                    else -> null
                }
                val url = when {
                    mini && kind != "tts" -> null
                    mini && protocol == "chat" -> runCatching { PhoneMiniMax.mediaEndpoint(endpoint, kind, name) }.getOrNull()
                    mini -> runCatching { PhoneMiniMax.validate(kind, endpoint); endpoint }.getOrNull()
                    protocol == "custom" -> row.getString("endpoint")
                    suffix != null && endpoint.endsWith(suffix) -> endpoint.removeSuffix(suffix) +
                        if (kind == "asr") "/audio/transcriptions" else "/audio/speech"
                    else -> null
                }
                yield(Model(row, kind, name, url, mini))
            }
        }
    }

    fun models(): JSONArray = JSONArray().apply {
        for (model in catalog()) put(JSONObject().put("id", model.id).put("capability", model.kind)
            .put("name", model.name).put("service", model.row.getString("name")).put("available", model.url != null))
    }

    fun available(kind: String, id: String) = catalog().any { it.kind == kind && it.url != null && it.id == id }

    private fun <T> useModel(kind: String, id: String, block: (Model, HttpsURLConnection) -> T): T {
        try {
            val model = catalog().firstOrNull { it.kind == kind && it.id == id } ?: error("PHONE_MODEL_MISSING")
            val uri = URI(model.url ?: error("PHONE_MODEL_UNSUPPORTED"))
            if (!uri.scheme.equals("https", true) || uri.host.isNullOrBlank() || uri.rawUserInfo != null ||
                uri.rawQuery != null || uri.rawFragment != null) error("PHONE_MODEL_UNSUPPORTED")
            val connection = connect(uri.toURL())
            try {
                connection.instanceFollowRedirects = false
                connection.useCaches = false
                connection.connectTimeout = 15_000
                connection.readTimeout = 90_000
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setRequestProperty("Authorization", "Bearer " + model.row.getString("apiKey"))
                return block(model, connection)
            } finally {
                connection.disconnect()
            }
        } catch (e: IllegalStateException) {
            if (e.message in setOf("PHONE_MODEL_MISSING", "PHONE_MODEL_UNSUPPORTED", "PHONE_MODEL_DENIED",
                    "PHONE_MODEL_QUOTA", "PHONE_MODEL_RESPONSE", "PHONE_MODEL_REQUEST", "PHONE_MODEL_CHANGED")) throw e
            error("PHONE_MODEL_REQUEST")
        } catch (_: SocketTimeoutException) {
            error("PHONE_MODEL_TIMEOUT")
        } catch (_: Exception) {
            error("PHONE_MODEL_REQUEST")
        }
    }

    private fun read(connection: HttpsURLConnection, max: Int): ByteArray {
        when (connection.responseCode) {
            in 200..299 -> Unit
            401, 403 -> error("PHONE_MODEL_DENIED")
            429 -> error("PHONE_MODEL_QUOTA")
            400, 404, 422, in 300..399 -> error("PHONE_MODEL_UNSUPPORTED")
            else -> error("PHONE_MODEL_REQUEST")
        }
        val result = ByteArrayOutputStream()
        connection.inputStream.use { input ->
            val buffer = ByteArray(8192)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                if (result.size() + count > max) error("PHONE_MODEL_RESPONSE")
                result.write(buffer, 0, count)
            }
        }
        return result.toByteArray()
    }

    fun transcribe(id: String, wave: InputStream, size: Long): JSONObject = useModel("asr", id) { model, connection ->
        require(size in 44L..64L * 1024 * 1024)
        val boundary = "phone-" + UUID.randomUUID()
        val prefix = ("--$boundary\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n" + model.name +
            "\r\n--$boundary\r\nContent-Disposition: form-data; name=\"response_format\"\r\n\r\njson" +
            "\r\n--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\n" +
            "Content-Type: audio/wav\r\n\r\n").toByteArray()
        val suffix = "\r\n--$boundary--\r\n".toByteArray()
        connection.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
        connection.setFixedLengthStreamingMode((prefix.size + size + suffix.size).toInt())
        connection.outputStream.use {
            it.write(prefix)
            check(wave.copyTo(it) == size) { "PHONE_MODEL_CHANGED" }
            it.write(suffix)
        }
        val result = JSONObject(String(read(connection, 1024 * 1024), Charsets.UTF_8))
        val text = result.opt("text") as? String ?: error("PHONE_MODEL_RESPONSE")
        val secret = model.row.getString("apiKey")
        if (text == secret || secret.length >= 8 && text.contains(secret)) error("PHONE_MODEL_RESPONSE")
        // Keep bounded recognizer estimates for a spoken turn. Provider diagnostics never cross the bridge.
        val output = JSONObject().put("text", text)
        estimates(result, secret)?.let { output.put("additions", it) }
        output
    }

    fun synthesize(id: String, text: String): ByteArray = useModel("tts", id) { model, connection ->
        require(text.isNotBlank() && text.length <= 16_000)
        val body = if (model.mini) PhoneMiniMax.body("tts", model.name, text)
            .put("output_format", "hex").put("audio_setting", JSONObject().put("format", "mp3"))
        else JSONObject().put("model", model.name).put("input", text).put("voice", "alloy").put("response_format", "mp3")
        val payload = body.toString().toByteArray()
        connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
        connection.setFixedLengthStreamingMode(payload.size)
        connection.outputStream.use { it.write(payload) }
        val audio = if (model.mini) {
            val response = JSONObject(String(read(connection, MAX_AUDIO * 2 + 65536), Charsets.UTF_8))
            PhoneMiniMax.checkResult(response)
            val hex = response.optJSONObject("data")?.opt("audio") as? String ?: error("PHONE_MODEL_RESPONSE")
            if (hex.length > MAX_AUDIO * 2 || hex.length % 2 != 0) error("PHONE_MODEL_RESPONSE")
            ByteArray(hex.length / 2) { i ->
                val a = Character.digit(hex[2 * i], 16)
                val b = Character.digit(hex[2 * i + 1], 16)
                if (a < 0 || b < 0) error("PHONE_MODEL_RESPONSE")
                (a * 16 + b).toByte()
            }
        } else read(connection, MAX_AUDIO)
        val wav = audio.size >= 44 && String(audio, 0, 4, Charsets.US_ASCII) == "RIFF" &&
            String(audio, 8, 4, Charsets.US_ASCII) == "WAVE"
        val mp3 = audio.size >= 4 && (String(audio, 0, 3, Charsets.US_ASCII) == "ID3" ||
            audio[0].toInt() == -1 && (audio[1].toInt() and 0xe0) == 0xe0)
        if (!wav && !mp3) error("PHONE_MODEL_RESPONSE")
        audio
    }
}
