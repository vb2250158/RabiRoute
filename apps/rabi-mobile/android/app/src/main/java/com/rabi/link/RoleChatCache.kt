package com.rabi.link

import android.content.Context
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabiroute.sdk.RabiLinkPc
import com.rabiroute.sdk.RabiRouteSdk
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.security.MessageDigest

object RoleChatCache {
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
        val direction = row.optString("direction")
        if (direction != "user" && direction != "assistant") return false
        val localId = row.optString("clientMessageId").ifBlank { messageId }
        val time = row.optLong("time", System.currentTimeMillis())
        val text = row.optString("text")
        val cached = JSONArray()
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
            cached.put(cachedRow(id, attachment.optString("kind", "file"), "",
                attachment.optString("name", "attachment"), attachmentPrefix + url))
        }
        if (cached.length() == 0) return false
        persist(row, cached)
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
