package com.rabi.link

import android.content.Context
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabiroute.sdk.RabiLinkPc
import com.rabiroute.sdk.RabiRouteInfo
import com.rabiroute.sdk.RabiRouteSdk
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

object RoleChatCache {
    private val active = ConcurrentHashMap.newKeySet<String>()
    private const val attachmentPrefix = "rabi-role-chat:"
    private val attachmentPath = Regex("^/api/roles/[^/?]+/role-chat/attachments/[a-f0-9]{64}$")

    fun syncNotice(context: Context, relay: RabiLinkRelayConfig, workerId: String, wireRouteId: String, messageId: String,
                   onAssistant: (id: String, conversation: String, text: String) -> Unit): Boolean {
        if (!relay.configured || messageId.isBlank()) return false
        val sdk = RabiRouteSdk()
        val worker = sdk.getMobileState(relay.baseUrl, relay.token).workers.firstOrNull { it.id == workerId } ?: return false
        val route = sdk.getMobileRouteCatalog(relay.baseUrl, relay.token, worker).routes.firstOrNull { it.id == wireRouteId }
            ?: return false
        val role = route.agentRoleId.takeIf { it.isNotBlank() } ?: return false
        val conversation = RabiRouteMetadataCache.conversationId(context, relay, workerId, wireRouteId)
        if (RabiLinkRelaySettings.load(context) != relay) return false
        return RabiManagerHttpTransport(context).use { transport ->
            val target = "/api/roles/${encode(role)}/role-chat?id=${encode(messageId)}"
            val response = transport.request(relay.baseUrl, relay.token, worker, "GET", target,
                mapOf("accept" to "application/json"), ByteArray(0))
            if (response.statusCode != 200 || RabiLinkRelaySettings.load(context) != relay) return false
            recordExactNotice(String(response.body, Charsets.UTF_8), role, messageId) { row, cached ->
                check(RabiLinkRelaySettings.load(context) == relay) { "角色聊天账号已切换" }
                RabiChatStore(context).mergeRoleChatCache(conversation, cached)
                if (row.getString("direction") == "assistant") {
                    onAssistant(messageId, conversation, row.optString("text").ifBlank {
                        "角色发来了 ${row.optJSONArray("attachments")?.length() ?: 0} 个附件"
                    })
                }
            }
        }
    }

    internal fun recordExactNotice(payload: String, role: String, messageId: String,
                                   persist: (JSONObject, JSONArray) -> Unit): Boolean {
        val page = runCatching { JSONObject(payload).getJSONObject("data").getJSONArray("messages") }.getOrNull() ?: return false
        if (page.length() != 1) return false
        val row = page.optJSONObject(0) ?: return false
        if (row.opt("id") != messageId || messageId.isBlank()) return false
        val cached = JSONArray()
        if (!appendCachedMessage(role, row, cached) || cached.length() == 0) return false
        persist(row, cached)
        return true
    }

    internal data class CachedPage(val entries: JSONArray, val cursor: Long, val hasMore: Boolean)

    internal fun readPage(payload: String, role: String, after: Long): CachedPage? = runCatching {
        val data = JSONObject(payload).getJSONObject("data")
        val messages = data.getJSONArray("messages")
        val entries = JSONArray()
        val hasMore = data.getBoolean("hasMore")
        if (messages.length() == 0 && hasMore) return null
        var cursor = after
        for (index in 0 until messages.length()) {
            val row = messages.getJSONObject(index)
            val value = row.opt("cursor")
            if (value !is Int && value !is Long) return null
            val next = (value as Number).toLong()
            if (next <= cursor || next > 9_007_199_254_740_991L || !appendCachedMessage(role, row, entries)) return null
            cursor = next
        }
        CachedPage(entries, cursor, hasMore)
    }.getOrNull()

    fun sync(context: Context, relay: RabiLinkRelayConfig, worker: RabiLinkPc, route: RabiRouteInfo): Boolean {
        val account = synchronized(RabiLinkRelaySettings) {
            RabiLinkRelaySettings.accountId(context).takeIf { RabiLinkRelaySettings.load(context) == relay }
        }.orEmpty()
        val role = route.agentRoleId
        val conversation = route.id
        val key = cursorKey(account, relay, worker, role, conversation) ?: return false
        if (!active.add(key)) return false
        val state = context.getSharedPreferences("role_chat_cursor", Context.MODE_PRIVATE)
        try {
            RabiManagerHttpTransport(context).use { transport ->
                var after = state.getLong(key, 0)
                do {
                    val fromTail = after == 0L
                    val query = if (fromTail) "limit=64" else "after=$after&limit=64"
                    val target = "/api/roles/${encode(role)}/role-chat?$query"
                    val response = transport.request(relay.baseUrl, relay.token, worker, "GET", target,
                        mapOf("accept" to "application/json"), ByteArray(0))
                    if (response.statusCode != 200) return false
                    val page = readPage(String(response.body, Charsets.UTF_8), role, after) ?: return false
                    synchronized(RabiLinkRelaySettings) {
                        if (RabiLinkRelaySettings.load(context) != relay ||
                            RabiLinkRelaySettings.accountId(context) != account) return false
                        if (page.cursor != after) {
                            RabiChatStore(context).mergeRoleChatCache(conversation, page.entries)
                            state.edit().putLong(key, page.cursor).apply()
                        }
                    }
                    after = page.cursor
                } while (!fromTail && page.hasMore)
            }
            return true
        } finally {
            active.remove(key)
        }
    }

    internal fun cursorKey(account: String, relay: RabiLinkRelayConfig, worker: RabiLinkPc,
                           role: String, conversation: String): String? {
        val identity = listOf(account, relay.baseUrl, relay.token, worker.id, worker.guid, role, conversation)
        if (identity.any(String::isBlank)) return null
        val encoded = JSONArray(identity).toString().toByteArray(Charsets.UTF_8)
        return MessageDigest.getInstance("SHA-256").digest(encoded).joinToString("") { "%02x".format(it) }
    }

    private fun appendCachedMessage(role: String, row: JSONObject, cached: JSONArray): Boolean {
        val messageId = (row.opt("id") as? String)?.takeIf(String::isNotBlank) ?: return false
        val direction = row.optString("direction")
        if (direction != "user" && direction != "assistant") return false
        val localId = row.optString("clientMessageId").ifBlank { messageId }
        val time = row.optLong("time", System.currentTimeMillis())
        val text = row.optString("text")
        fun cachedRow(id: String, kind: String, value: String, name: String, path: String) =
            JSONObject().put("id", id).put("role", direction).put("kind", kind).put("text", value)
                .put("fileName", name).put("localPath", path).put("clientMessageId", id)
                .put("deliveryState", if (direction == "user") "sent" else "received").put("createdAt", time)
        if (text.isNotBlank()) cached.put(cachedRow(localId, "text", text, "", ""))
        val attachments = row.optJSONArray("attachments") ?: JSONArray()
        for (index in 0 until attachments.length()) {
            val attachment = attachments.optJSONObject(index) ?: return false
            val url = attachment.optString("url")
            if (!attachmentPath.matches(url) || !url.startsWith("/api/roles/${encode(role)}/role-chat/attachments/")) return false
            val id = if (direction == "user" && localId != messageId && text.isBlank() && index == 0) localId else "$localId:attachment:$index"
            cached.put(cachedRow(id, attachment.optString("kind", "file"), "", attachment.optString("name", "attachment"), attachmentPrefix + url))
        }
        return true
    }

    fun isRemoteAttachment(value: String): Boolean = value.startsWith(attachmentPrefix)

    fun download(context: Context, relay: RabiLinkRelayConfig, worker: RabiLinkPc, marker: String, name: String): File {
        val url = marker.removePrefix(attachmentPrefix)
        require(attachmentPath.matches(url) && RabiLinkRelaySettings.load(context) == relay)
        val identity = "${relay.baseUrl}\u0000${relay.token}\u0000${worker.id}\u0000${worker.guid}\u0000$url"
        val key = MessageDigest.getInstance("SHA-256").digest(identity.toByteArray()).joinToString("") { "%02x".format(it) }
        val directory = File(context.cacheDir, "role-chat-media/$key")
        directory.mkdirs()
        val file = File(directory, name.replace(Regex("[^\\p{L}\\p{N}._-]"), "_").trim('.').take(140).ifBlank { "attachment" })
        if (file.isFile) return file
        RabiManagerHttpTransport(context).use { transport ->
            val response = transport.request(relay.baseUrl, relay.token, worker, "GET", url, emptyMap(), ByteArray(0))
            check(response.statusCode == 200 && RabiLinkRelaySettings.load(context) == relay) { "附件暂时无法获取" }
            android.util.AtomicFile(file).let { atomic ->
                val output = atomic.startWrite()
                try { output.write(response.body); atomic.finishWrite(output) }
                catch (error: Exception) { atomic.failWrite(output); throw error }
            }
        }
        return file
    }

    private fun encode(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
}
