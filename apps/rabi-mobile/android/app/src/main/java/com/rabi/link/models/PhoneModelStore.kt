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

/** Synchronous, for worker threads. Only the native HTTP client sees a saved key. */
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

    fun list(): JSONArray = access { rows ->
        JSONArray().apply { for (row in rows) put(publicFields(row)) }
    }

    fun save(input: JSONObject): JSONObject = access { rows ->
        val id = input.string("id")
        val index = if (id.isEmpty()) rows.size else rows.indexOfModel(id)
        val old = rows.getOrNull(index)
        val name = input.string("name")
        val protocol = input.string("protocol")
        val endpoint = input.string("endpoint")
        val model = input.string("model")
        if (name.isEmpty()) throw Problem("请输入服务名称")
        if (model.isEmpty()) throw Problem("请输入模型 ID")
        if (protocol !in setOf("chat", "responses", "anthropic")) throw Problem("请选择支持的接口协议")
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
            if (old.getString("protocol") != protocol || old.getString("endpoint") != endpoint) {
                throw Problem("更换协议或接口地址后，请重新输入 API Key")
            }
            old.getString("apiKey")
        }
        if (secret.startsWith('{') || secret.startsWith('[')) throw Problem("请填写 API Key，不能导入登录文件")
        if (secret.any { it !in '!'..'~' }) throw Problem("API Key 中不能包含空格、换行或非英文符号")
        if (listOf(name, model, uri.path, endpoint).any { it.exposes(secret) }) {
            throw Problem("请只在 API Key 中填写密钥")
        }
        val row = JSONObject().put("id", id.ifEmpty { UUID.randomUUID().toString() })
            .put("name", name).put("protocol", protocol).put("endpoint", endpoint)
            .put("model", model).put("apiKey", secret)
        if (old == null) rows.add(row) else rows[index] = row
        persist(rows)
        publicFields(row)
    }

    fun remove(id: String) = access { rows ->
        rows.removeAt(rows.indexOfModel(id))
        persist(rows)
    }

    fun ask(id: String, prompt: String): String {
        if (prompt.isBlank()) throw Problem("请输入要发送的内容")
        val row = access { it[it.indexOfModel(id)] }
        // Never hold the store lock while waiting for the provider.
        return try {
            val protocol = row.getString("protocol")
            val secret = row.getString("apiKey")
            val body = JSONObject().put("model", row.getString("model"))
            if (protocol == "responses") {
                body.put("input", prompt).put("store", false)
            } else {
                body.put("messages", JSONArray().put(JSONObject().put("role", "user").put("content", prompt)))
                if (protocol == "anthropic") body.put("max_tokens", 2048)
            }
            val response = post(URL(row.getString("endpoint")), protocol, secret, body)
            val text = readText(protocol, response)
            if (text.isBlank() || text.exposes(secret)) throw Problem("服务没有返回可显示的文本，请检查接口协议和模型 ID")
            text
        } catch (e: Problem) {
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

    private fun post(url: URL, protocol: String, secret: String, body: JSONObject): JSONObject {
        val connection = connect(url)
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 90_000
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            connection.setRequestProperty("Accept", "application/json")
            if (protocol == "anthropic") {
                connection.setRequestProperty("x-api-key", secret)
                connection.setRequestProperty("anthropic-version", "2023-06-01")
            } else connection.setRequestProperty("Authorization", "Bearer $secret")
            val payload = body.toString().toByteArray()
            connection.setFixedLengthStreamingMode(payload.size)
            connection.outputStream.use { it.write(payload) }
            when (val status = connection.responseCode) {
                in 200..299 -> Unit
                in 300..399 -> throw Problem("接口要求重定向，请直接填写最终的 HTTPS 接口地址")
                401, 403 -> throw Problem("模型服务拒绝访问，请检查 API Key 和模型权限")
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
            return JSONObject(result.toString("UTF-8"))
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
