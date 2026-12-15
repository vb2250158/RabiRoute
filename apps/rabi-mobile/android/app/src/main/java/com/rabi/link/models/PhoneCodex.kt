package com.rabi.link.models

import com.google.gson.stream.JsonReader
import com.google.gson.stream.JsonToken
import org.json.JSONArray
import org.json.JSONObject
import java.io.StringReader
import java.nio.ByteBuffer
import java.util.Base64
import java.util.UUID

internal class CodexProblem(message: String) : IllegalArgumentException(message)

/** A file explicitly chosen by the user supplies one access session. The PC owns renewal. */
internal object PhoneCodex {
    const val ENDPOINT = "https://chatgpt.com/backend-api/codex/responses"
    const val MAX_FILE_BYTES = 1_048_576
    private const val MAX_TEXT = 24_000
    private const val INVALID = "无法识别 Codex 登录文件，请检查文件内容"
    private const val INCOMPLETE = "未收到完整的 Codex 回答，请检查连接和登录状态"
    private val accountPattern = Regex("[A-Za-z0-9][A-Za-z0-9._:-]{0,255}")
    private val tokenPattern = Regex("[A-Za-z0-9._~+/-]+=*")

    fun parse(bytes: ByteArray): JSONObject {
        if (bytes.size > MAX_FILE_BYTES) throw CodexProblem("登录文件超过 1 MiB，请选择单个账号的登录文件")
        try {
            val document = json(decode(bytes))
            val native = document.has("tokens")
            val dsh = document.has("providers") || document.has("schemaVersion") || document.has("codex")
            require(native != dsh)
            val session = if (native) document.getJSONObject("tokens") else dshSession(document)
            val token = session.opt(if (native) "access_token" else "accessToken") as? String
            val account = session.opt(if (native) "account_id" else "accountId") as? String
            require(token != null && tokenPattern.matches(token))
            require(account != null && accountPattern.matches(account))
            val declared = if (!native && session.has("expiresAt")) positive(session.opt("expiresAt")) else null
            val jwt = tokenExpiry(token, account)
            val expiry = listOfNotNull(declared, jwt).minOrNull()
            if (expiry != null && expiry <= System.currentTimeMillis()) {
                throw CodexProblem("Codex 登录已过期，请在电脑上重新登录后再导入")
            }
            return JSONObject().put("accessToken", token).put("accountId", account).put("expiresAt", expiry ?: 0L)
        } catch (e: CodexProblem) {
            throw e
        } catch (_: Exception) {
            // Parser errors can contain the original JSON, including other accounts' credentials.
            throw CodexProblem(INVALID)
        }
    }

    private fun dshSession(document: JSONObject): JSONObject {
        val bucket = if (document.has("schemaVersion")) {
            require(document.opt("schemaVersion") == 2L && !document.has("codex"))
            document.getJSONObject("providers").getJSONObject("codex")
        } else {
            require(!document.has("providers"))
            document.getJSONObject("codex")
        }
        fun enabled(row: JSONObject): Boolean {
            if (!row.has("enabled")) return true
            return row.opt("enabled") as Boolean
        }
        require(enabled(bucket))
        val disabled = mutableSetOf<String>()
        if (bucket.has("disabled")) {
            val values = bucket.getJSONArray("disabled")
            for (i in 0 until values.length()) disabled.add(values.opt(i) as String)
        }
        val slot = if (bucket.has("accounts")) {
            require(!bucket.has("session") && !bucket.has("accessToken"))
            val accounts = bucket.getJSONObject("accounts")
            val key = if (bucket.has("default")) {
                bucket.opt("default") as String
            } else {
                accounts.keys().asSequence().filter { it !in disabled && enabled(accounts.getJSONObject(it)) }
                    .singleOrNull() ?: throw CodexProblem("请在电脑上选择一个已启用的默认 Codex 账号后再导入")
            }
            require(key.isNotBlank() && key !in disabled)
            accounts.getJSONObject(key)
        } else {
            require("legacy" !in disabled)
            bucket
        }
        require(enabled(slot))
        if (!slot.has("session")) return slot
        require(!slot.has("accessToken"))
        return slot.getJSONObject("session").also { require(enabled(it)) }
    }

    // The unverified JWT can only shorten local validity or detect a mismatch. The server authenticates it.
    private fun tokenExpiry(token: String, account: String): Long? {
        if (token.count { it == '.' } != 2) return null
        val parts = token.split('.')
        require(parts.all { it.isNotEmpty() })
        val claims = json(decode(Base64.getUrlDecoder().decode(parts[1])))
        val auth = claims.optJSONObject("https://api.openai.com/auth")
        if (auth?.has("chatgpt_account_id") == true) require(auth.opt("chatgpt_account_id") == account)
        if (!claims.has("exp")) return null
        return Math.multiplyExact(positive(claims.opt("exp")), 1000L)
    }

    private fun positive(value: Any?): Long = (value as Long).also { require(it > 0) }

    private fun decode(bytes: ByteArray): String =
        Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()

    // Android's JSONObject(String) accepts duplicate keys and trailing text. Reject ambiguous documents.
    private fun json(value: String): JSONObject = JsonReader(StringReader(value)).use { reader ->
        val result = readValue(reader, 0) as JSONObject
        require(reader.peek() == JsonToken.END_DOCUMENT)
        result
    }

    private fun readValue(reader: JsonReader, depth: Int): Any {
        require(depth < 48)
        return when (reader.peek()) {
            JsonToken.BEGIN_OBJECT -> JSONObject().apply {
                reader.beginObject()
                while (reader.hasNext()) {
                    val field = reader.nextName()
                    require(!has(field))
                    put(field, readValue(reader, depth + 1))
                }
                reader.endObject()
            }
            JsonToken.BEGIN_ARRAY -> JSONArray().apply {
                reader.beginArray()
                while (reader.hasNext()) put(readValue(reader, depth + 1))
                reader.endArray()
            }
            JsonToken.STRING -> reader.nextString()
            JsonToken.BOOLEAN -> reader.nextBoolean()
            JsonToken.NUMBER -> reader.nextString().let { it.toLongOrNull() ?: it.toDouble() }
            JsonToken.NULL -> { reader.nextNull(); JSONObject.NULL }
            else -> throw IllegalArgumentException()
        }
    }

    fun headers(accountId: String): Map<String, String> {
        if (!accountPattern.matches(accountId)) throw CodexProblem(INVALID)
        return mapOf(
            "chatgpt-account-id" to accountId,
            "originator" to "RabiLink",
            "User-Agent" to "RabiLink (Android)",
            "session-id" to UUID.randomUUID().toString()
        )
    }

    fun body(model: String, prompt: String): JSONObject {
        if (model.isBlank()) throw CodexProblem("请输入 Codex 模型 ID")
        if (prompt.isBlank()) throw CodexProblem("请输入要发送的内容")
        val part = JSONObject().put("type", "input_text").put("text", prompt)
        val message = JSONObject().put("type", "message").put("role", "user").put("content", JSONArray().put(part))
        return JSONObject().put("model", model).put("input", JSONArray().put(message))
            .put("instructions", "请直接回答用户的问题。")
            .put("store", false).put("stream", true)
    }

    fun read(sse: String): String {
        try {
            val messages = sortedMapOf<Long, StringBuilder>()
            var length = 0
            fun update(index: Long, text: String, append: Boolean = false) {
                val target = messages.getOrPut(index) { StringBuilder() }
                if (!append) {
                    length -= target.length
                    target.setLength(0)
                }
                length += text.length
                if (length > MAX_TEXT) throw CodexProblem("Codex 回答过长，请尝试请求较短的回复")
                target.append(text)
            }
            fun completedItem(index: Long, item: JSONObject?) {
                if (item == null || item.opt("type") != "message") return
                val parts = item.optJSONArray("content") ?: return
                val text = buildString {
                    for (i in 0 until parts.length()) {
                        val part = parts.optJSONObject(i) ?: continue
                        if (part.opt("type") == "output_text") append(part.opt("text") as String)
                    }
                }
                if (text.isNotEmpty()) update(index, text)
            }
            for (line in sse.lineSequence()) {
                if (!line.startsWith("data:")) continue
                val data = line.substring(5).trim()
                if (data == "[DONE]") break
                if (data.isEmpty()) continue
                val event = json(data)
                val index = if (event.has("output_index")) event.opt("output_index") as Long else 0L
                require(index >= 0 && event.isNull("error"))
                when (event.opt("type")) {
                    "response.output_text.delta" -> update(index, event.opt("delta") as String, append = true)
                    "response.output_item.done" -> completedItem(index, event.optJSONObject("item"))
                    "response.failed", "response.incomplete", "error" -> break
                    "response.completed" -> {
                        val response = event.optJSONObject("response")
                        if (response != null) {
                            require(response.isNull("error") && (!response.has("status") || response.opt("status") == "completed"))
                            val output = response.optJSONArray("output")
                            if (output != null) for (i in 0 until output.length()) {
                                completedItem(i.toLong(), output.optJSONObject(i))
                            }
                        }
                        val answer = messages.values.joinToString("")
                        if (answer.isNotBlank()) return answer
                        break
                    }
                }
            }
        } catch (e: CodexProblem) {
            throw e
        } catch (_: Exception) {
            throw CodexProblem(INCOMPLETE)
        }
        throw CodexProblem(INCOMPLETE)
    }
}
