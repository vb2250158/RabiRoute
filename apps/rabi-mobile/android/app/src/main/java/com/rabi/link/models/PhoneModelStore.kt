package com.rabi.link.models

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URL
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.HttpsURLConnection

/** Synchronous, for worker threads. Saved keys remain with the native clients. */
internal class PhoneModelStore(
    private val file: File,
    private val key: (create: Boolean) -> SecretKey,
    private val connect: (URL) -> HttpsURLConnection
) {
    constructor(context: Context) : this(
        File(context.noBackupFilesDir, "phone-models-v1.bin"),
        ::deviceKey,
        { it.openConnection() as HttpsURLConnection }
    )

    private companion object {
        const val ALIAS = "rabilink_phone_models_v1"
        const val IV_SIZE = 12
        const val MAX_RESPONSE_BYTES = 2 * 1024 * 1024
        // All app entry points run in one process. Always reload under the shared lock.
        val lock = Any()

        fun deviceKey(create: Boolean): SecretKey {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
            check(create)
            val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build()
            return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
                .apply { init(spec) }.generateKey()
        }
    }

    private class Problem(message: String) : IllegalArgumentException(message)

    val speech = PhoneSpeech({ access { it } }, connect)
    val duplex = PhoneDuplex { access { it } }

    fun list(): JSONArray = access { rows ->
        JSONArray().apply { for (row in rows) put(publicFields(row)) }
    }

    // A file can only enter here from the native document picker, never via a bridge payload.
    fun importCodex(input: JSONObject, bytes: ByteArray): JSONObject {
        val session = PhoneCodex.parse(bytes)
        return access { rows ->
            val id = input.string("id")
            val index = if (id.isBlank()) rows.size else rows.indexOfModel(id)
            if (index < rows.size && rows[index].getString("protocol") != "codex") {
                throw Problem("请选择要更新的 Codex 服务")
            }
            val row = JSONObject().put("id", id.ifEmpty { UUID.randomUUID().toString() })
                .put("protocol", "codex").put("category", "llm").put("endpoint", PhoneCodex.ENDPOINT)
                .put("apiKey", session.getString("accessToken")).put("accountId", session.getString("accountId"))
                .put("expiresAt", session.getLong("expiresAt"))
            saveCodex(rows, index, row, input)
        }
    }

    private fun saveCodex(rows: MutableList<JSONObject>, index: Int, row: JSONObject, input: JSONObject): JSONObject {
        for (field in listOf("name", "model")) {
            val value = input.string(field)
            if (value.isBlank()) throw Problem("请输入服务名称和模型 ID")
            if (value.exposes(row.getString("apiKey")) || value.exposes(row.getString("accountId"))) {
                throw Problem("请勿在服务名称和模型 ID 中填写登录信息")
            }
            row.put(field, value)
        }
        return write(rows, index, row)
    }

    fun save(input: JSONObject): JSONObject = access { rows ->
        val id = input.string("id")
        val index = if (id.isEmpty()) rows.size else rows.indexOfModel(id)
        val old = rows.getOrNull(index)
        val name = input.string("name")
        val protocol = input.string("protocol")
        val category = if (input.has("category")) input.string("category") else "llm"
        val endpoint = input.string("endpoint")
        val model = input.string("model")
        if (name.isEmpty()) throw Problem("请输入服务名称")
        val catalog = if (input.has("models")) input.optJSONArray("models") ?: throw Problem("请检查模型列表") else null
        if (model.isEmpty() && catalog?.length() != 0) throw Problem("请输入模型 ID")
        if (old?.getString("protocol") == "codex" || protocol == "codex") {
            if (old == null || old.getString("protocol") != "codex" || protocol != "codex" ||
                endpoint != PhoneCodex.ENDPOINT || category != "llm" || input.string("apiKey").isNotEmpty()) {
                throw Problem("请通过登录文件导入 Codex，不能更改授权接口")
            }
            return@access saveCodex(rows, index, old, input)
        }
        val supported = when (category) {
            "llm" -> protocol in setOf("chat", "responses", "anthropic")
            "asr", "speaker", "realtime" -> protocol == "custom"
            "tts", "image", "video" -> protocol == "custom" || protocol == "minimax"
            else -> false
        }
        if (!supported) throw Problem("请选择与模型分类匹配的接口协议")
        if (protocol == "minimax") {
            PhoneMiniMax.validate(category, endpoint)
            if (model.startsWith("MiniMax-H3")) throw Problem("请通过 MiniMax 服务添加 H3 模型")
        }
        val uri = try { URI(endpoint) } catch (_: Exception) { null }
        if (uri == null || !uri.scheme.equals("https", true) || uri.host.isNullOrBlank() ||
            uri.port == 0 || uri.port > 65535 || uri.rawPath.isNullOrBlank() || uri.rawPath == "/") {
            throw Problem("请输入完整的 HTTPS 接口地址，包含接口路径")
        }
        if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) {
            throw Problem("接口地址不能包含账号、查询参数或片段，请把密钥填在 API Key 中")
        }
        val secret = input.string("apiKey").ifEmpty {
            if (old == null) throw Problem("请输入 API Key")
            if (old.getString("protocol") != protocol || old.getString("endpoint") != endpoint ||
                old.optString("category", "llm") != category) {
                throw Problem("更换分类、协议或接口地址后，请重新输入 API Key")
            }
            old.getString("apiKey")
        }
        if (secret.startsWith('{') || secret.startsWith('[')) throw Problem("请填写 API Key，登录文件请从 Codex 入口导入")
        if (secret.any { it !in '!'..'~' }) throw Problem("API Key 中不能包含空格、换行或非英文符号")
        if (listOf(name, model, uri.path, endpoint).any { it.exposes(secret) }) {
            throw Problem("请只在 API Key 中填写密钥")
        }
        val row = JSONObject().put("id", id.ifEmpty { UUID.randomUUID().toString() })
            .put("name", name).put("protocol", protocol).put("endpoint", endpoint)
            .put("model", model).put("apiKey", secret).put("category", category)
        if (catalog != null) {
            if (category != "llm" || catalog.length() > 256) throw Problem("每个 API 最多保存 256 个模型")
            val entries = JSONArray()
            val unique = mutableSetOf<String>()
            for (i in 0 until catalog.length()) {
                val entry = catalog.optJSONObject(i) ?: throw Problem("请检查模型列表")
                val identifier = entry.string("model")
                val kind = entry.string("category")
                if (identifier.isBlank() || identifier.length > 256 || identifier.any { it.isISOControl() } || identifier.exposes(secret) ||
                    !unique.add(identifier) || kind !in setOf("llm","tts","asr","speaker","image","video","music","realtime")) {
                    throw Problem("请检查模型分类和 ID，不能包含密钥或重复的模型")
                }
                entries.put(JSONObject().put("model", identifier).put("category", kind))
            }
            if ((entries.optJSONObject(0)?.getString("model") ?: "") != model) throw Problem("请检查首个模型 ID")
            row.put("models", entries)
        }
        write(rows, index, row)
    }

    private fun write(rows: MutableList<JSONObject>, index: Int, row: JSONObject): JSONObject {
        if (index == rows.size) rows.add(row) else rows[index] = row
        persist(rows)
        return publicFields(row)
    }

    fun remove(id: String) = access { rows ->
        rows.removeAt(rows.indexOfModel(id))
        persist(rows)
    }

    fun discover(id: String): JSONArray {
        val row = access { it[it.indexOfModel(id)] }
        val protocol = row.getString("protocol")
        val suffix = when (protocol) {
            "chat" -> "/chat/completions"
            "anthropic" -> "/messages"
            "responses" -> "/responses"
            else -> throw Problem("此服务不支持读取模型列表")
        }
        val endpoint = row.getString("endpoint").trimEnd('/')
        if (!endpoint.endsWith(suffix)) throw Problem("无法确定模型列表地址，请手动添加模型")
        val secret = row.getString("apiKey")
        try {
            val response = request(endpoint.removeSuffix(suffix) + "/models", protocol, secret, null)
            val data = JSONObject(response).getJSONArray("data")
            val names = linkedSetOf<String>()
            for (i in 0 until data.length()) {
                val name = (data.optJSONObject(i)?.opt("id") as? String)?.trim() ?: continue
                if (name.isNotBlank() && name.length <= 256 && name.none { it.isISOControl() } && !name.exposes(secret)) names.add(name)
                if (names.size >= 256) break
            }
            if (names.isEmpty()) throw Problem("接口没有返回可用的模型 ID，请手动添加")
            return JSONArray(names)
        } catch (e: Problem) {
            throw e
        } catch (_: Exception) {
            throw Problem("无法读取模型列表，请检查接口或手动添加模型")
        }
    }

    private fun selected(row: JSONObject, model: String, category: String): Pair<String, String> {
        val models = row.optJSONArray("models")
        val choice = if (model.isBlank() && category.isBlank()) {
            row.getString("model") to (models?.optJSONObject(0) ?: row).optString("category", "llm")
        } else model to category
        val available = models ?: JSONArray().put(row)
        for (i in 0 until available.length()) {
            val item = available.getJSONObject(i)
            if (item.getString("model") == choice.first && item.optString("category", "llm") == choice.second) return choice
        }
        throw Problem("此服务中没有该模型，请重新选择")
    }

    private class AgentModel(val service: String, val key: String, val name: String, val label: String, val ready: Boolean)
    private fun agentCatalog(): List<AgentModel> = access { rows ->
        buildList {
            for (row in rows) {
                if (row.getString("protocol") !in setOf("chat", "responses", "anthropic", "codex")) continue
                val models = row.optJSONArray("models") ?: JSONArray().put(row)
                for (i in 0 until models.length()) {
                    val item = models.getJSONObject(i)
                    val name = item.getString("model")
                    if (item.optString("category", "llm") != "llm" || name.isBlank() || PhoneDuplex.isRealtime(row, item)) continue
                    val expires = row.optLong("expiresAt")
                    add(AgentModel(row.getString("id"), PhoneSpeech.modelId(row, "llm", name),
                        name, row.getString("name"), expires <= 0 || expires > System.currentTimeMillis()))
                }
            }
        }
    }

    fun agentModels() = JSONArray().apply {
        for (model in agentCatalog()) put(JSONObject().put("id", model.key).put("name", model.name)
            .put("service", model.label).put("available", model.ready))
    }

    fun runAgent(modelKey: String, instructions: String, input: String): String {
        val selection = agentCatalog().singleOrNull { it.key == modelKey && it.ready } ?: error("PHONE_AGENT_MODEL_MISSING")
        return complete(selection.service, input, selection.name, "llm", instructions, modelKey)
    }

    fun ask(id: String, prompt: String, requestedModel: String = "", requestedCategory: String = ""): String =
        complete(id, prompt, requestedModel, requestedCategory, "", "")

    private fun complete(id: String, prompt: String, requestedModel: String, requestedCategory: String,
                         instructions: String, modelKey: String): String {
        if (prompt.isBlank()) throw Problem("请输入要发送的内容")
        return invokeModel(id) { row, secret ->
            val protocol = row.getString("protocol")
            val (model, category) = selected(row, requestedModel, requestedCategory)
            if (instructions.isNotEmpty() && (category != "llm" || modelKey != PhoneSpeech.modelId(row, category, model))) {
                throw Problem("手机 Agent 模型已变更，请重新选择")
            }
            val endpoint = row.getString("endpoint")
            if (category != "llm") {
                val url = when (protocol) {
                    "minimax" -> endpoint.also { PhoneMiniMax.validate(category, it) }
                    "chat" -> PhoneMiniMax.mediaEndpoint(endpoint, category, model)
                    else -> throw Problem("此接口目前仅支持保存配置")
                }
                val body = PhoneMiniMax.body(category, model, prompt)
                return@invokeModel PhoneMiniMax.read(category, JSONObject(request(url, "minimax", secret, body)), model)
            }
            when (protocol) {
                "codex" -> {
                    val expires = row.getLong("expiresAt")
                    if (expires > 0 && expires <= System.currentTimeMillis()) throw Problem("Codex 登录已过期，请重新导入")
                    val account = row.getString("accountId")
                    val body = PhoneCodex.body(model, prompt)
                    if (instructions.isNotEmpty()) body.put("instructions", instructions)
                    val sse = request(PhoneCodex.ENDPOINT, protocol, secret, body, PhoneCodex.headers(account))
                    PhoneCodex.read(sse).also {
                        if (it.exposes(account)) throw Problem("回复中包含登录信息，已隐藏")
                    }
                }
                "chat", "anthropic", "responses" -> {
                    val body = JSONObject().put("model", model)
                    if (protocol == "responses") {
                        body.put("input", prompt).put("store", false)
                        if (instructions.isNotEmpty()) body.put("instructions", instructions)
                    } else {
                        val messages = JSONArray()
                        if (instructions.isNotEmpty()) {
                            if (protocol == "anthropic") body.put("system", instructions)
                            else messages.put(JSONObject().put("role", "system").put("content", instructions))
                        }
                        body.put("messages", messages.put(JSONObject().put("role", "user").put("content", prompt)))
                        if (protocol == "anthropic") body.put("max_tokens", 2048)
                    }
                    readText(protocol, JSONObject(request(endpoint, protocol, secret, body)))
                }
                else -> throw Problem("此接口目前仅支持保存配置")
            }
        }
    }

    fun videoStatus(id: String, taskId: String, model: String = "", category: String = "") = invokeModel(id) { row, secret ->
        val (name, kind) = selected(row, model, category)
        if (kind != "video") throw Problem("请选择 MiniMax 视频服务")
        val endpoint = row.getString("endpoint")
        val target = when (row.getString("protocol")) {
            "minimax" -> endpoint
            "chat" -> PhoneMiniMax.mediaEndpoint(endpoint, kind, name)
            else -> throw Problem("请选择 MiniMax 视频服务")
        }
        fun get(url: String) = JSONObject(request(url, "minimax", secret, null))
        if (target.endsWith("/v2/video_generation")) PhoneMiniMax.h3Status(target, taskId, ::get)
        else PhoneMiniMax.videoStatus(target, taskId, ::get)
    }

    private fun invokeModel(id: String, action: (JSONObject, String) -> String): String {
        val row = access { it[it.indexOfModel(id)] }
        // Never hold the store lock while waiting for the provider.
        return try {
            val secret = row.getString("apiKey")
            val text = action(row, secret)
            if (text.isBlank() || text.exposes(secret)) throw Problem("服务没有返回可显示的文本，请检查接口协议和模型 ID")
            text
        } catch (e: Problem) {
            throw e
        } catch (e: CodexProblem) {
            throw e
        } catch (e: MiniMaxProblem) {
            throw e
        } catch (_: SocketTimeoutException) {
            throw Problem("等待模型响应超时，服务可能已收到请求")
        } catch (_: Exception) {
            throw Problem("无法获取模型回复，请检查网络、接口地址和协议")
        }
    }

    private fun String.exposes(secret: String) =
        trim() == secret || (secret.length >= 8 && contains(secret)) || contains("Bearer $secret", ignoreCase = true)

    private fun JSONObject.string(field: String): String {
        val value = opt(field) ?: return ""
        if (value !is String) throw Problem("请检查模型配置的字段格式")
        return value.trim()
    }

    private fun List<JSONObject>.indexOfModel(id: String): Int =
        indexOfFirst { it.getString("id") == id }.takeIf { it >= 0 } ?: throw Problem("该模型已移除，请刷新列表")

    private fun publicFields(row: JSONObject) = JSONObject().apply {
        for (field in listOf("id", "name", "protocol", "endpoint", "model")) put(field, row.getString(field))
        put("category", row.optString("category", "llm"))
        row.optJSONArray("models")?.let { put("models", it) }
        if (row.getString("protocol") == "codex") put("expiresAt", row.getLong("expiresAt"))
    }

    private fun <T> access(action: (MutableList<JSONObject>) -> T): T = synchronized(lock) {
        try {
            val rows = if (Files.notExists(file.toPath())) mutableListOf() else {
                val bytes = file.readBytes()
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes, 0, IV_SIZE))
                val data = JSONArray(String(cipher.doFinal(bytes, IV_SIZE, bytes.size - IV_SIZE), Charsets.UTF_8))
                MutableList(data.length()) { data.getJSONObject(it) }
            }
            action(rows)
        } catch (e: Problem) {
            throw e
        } catch (e: MiniMaxProblem) {
            throw e
        } catch (_: Exception) {
            // An unreadable encrypted file must never become an empty list on the next save.
            throw Problem("无法访问本机模型配置，请检查设备解锁状态和存储空间")
        }
    }

    private fun persist(rows: List<JSONObject>) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        check(cipher.iv.size == IV_SIZE)
        val encrypted = cipher.doFinal(JSONArray(rows).toString().toByteArray())
        val pending = File(file.parentFile, file.name + ".new")
        try {
            pending.outputStream().use { it.write(cipher.iv); it.write(encrypted); it.fd.sync() }
            Files.move(pending.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } finally {
            pending.delete()
        }
    }

    private fun request(url: String, protocol: String, secret: String, body: JSONObject?, headers: Map<String, String> = emptyMap()): String {
        val connection = connect(URL(url))
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 90_000
            connection.requestMethod = if (body == null) "GET" else "POST"
            connection.setRequestProperty("Accept", if (protocol == "codex") "text/event-stream" else "application/json")
            headers.forEach { (key, value) -> connection.setRequestProperty(key, value) }
            if (protocol == "anthropic") {
                connection.setRequestProperty("x-api-key", secret)
                connection.setRequestProperty("anthropic-version", "2023-06-01")
            } else connection.setRequestProperty("Authorization", "Bearer $secret")
            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                val payload = body.toString().toByteArray()
                connection.setFixedLengthStreamingMode(payload.size)
                connection.outputStream.use { it.write(payload) }
            }
            when (val status = connection.responseCode) {
                in 200..299 -> Unit
                in 300..399 -> throw Problem("接口要求重定向，请直接填写最终的 HTTPS 接口地址")
                401, 403 -> throw Problem(if (protocol == "codex") "Codex 拒绝访问，请检查模型权限或重新导入登录文件"
                    else "模型服务拒绝访问，请检查 API Key 和模型权限")
                429 -> throw Problem("请求过于频繁或额度不足，请检查服务额度")
                else -> throw Problem("模型请求失败（HTTP $status），请检查接口地址和模型 ID")
            }
            val result = ByteArrayOutputStream()
            connection.inputStream.use { input ->
                val buffer = ByteArray(8192)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    if (result.size() + count > MAX_RESPONSE_BYTES) throw Problem("模型响应过大，请尝试请求较短的回复")
                    result.write(buffer, 0, count)
                }
            }
            return result.toString("UTF-8")
        } finally {
            connection.disconnect()
        }
    }

    private fun readText(protocol: String, response: JSONObject): String {
        fun blocks(parts: JSONArray?, type: String): String = buildString {
            if (parts != null) for (i in 0 until parts.length()) {
                val part = parts.optJSONObject(i) ?: continue
                if (part.optString("type") == type) append(part.opt("text") as? String ?: continue)
            }
        }
        if (!response.isNull("error")) throw Problem("服务返回错误，请检查模型 ID 和访问权限")
        return when (protocol) {
            "anthropic" -> blocks(response.optJSONArray("content"), "text")
            "responses" -> {
                val output = response.optJSONArray("output")
                buildString {
                    if (output != null) for (i in 0 until output.length()) {
                        val item = output.optJSONObject(i) ?: continue
                        if (item.optString("type") == "message") append(blocks(item.optJSONArray("content"), "output_text"))
                    }
                }.ifBlank { response.opt("output_text") as? String ?: "" }
            }
            else -> {
                val message = response.optJSONArray("choices")?.optJSONObject(0)?.optJSONObject("message")
                message?.opt("content") as? String ?: blocks(message?.optJSONArray("content"), "text")
            }
        }
    }
}
