package com.rabi.link

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabiroute.sdk.RabiLinkManagerHttpTransport
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.time.Instant

internal class RabiPcHistory(
    private val connection: RabiLinkRelayConfig,
    private val transport: RabiLinkManagerHttpTransport,
) : AutoCloseable {
    constructor(context: Context, connection: RabiLinkRelayConfig) : this(connection, RabiManagerHttpTransport(context))
    enum class Source(val label: String) { ENDPOINT("消息渠道"), CHAT("角色消息"), CAPTURE("画面采集") }
    data class Persona(val id: String, val name: String)
    data class Channel(val source: Source, val id: String, val label: String)
    data class Event(
        val id: String, val time: Long, val source: Source, val title: String, val text: String,
        val imagePath: String = "", val fullTextId: String = "",
        val outgoing: Boolean = false,
        val images: List<MobileThreadHistory.Image> = emptyList(),
    )
    data class Page(val events: List<Event>, val cursor: String?, val indexPending: Boolean = false, val pendingTail: Boolean = false)
    data class Conversation(val key: String, val title: String, val subtitle: String, val preview: String, val time: Long)
    data class ConversationPage(val rows: List<Conversation>, val cursor: String?, val partial: Boolean = false)
    data class CatalogInvalidation(val accountScope: String, val workerId: String, val workerGuid: String) {
        fun matches(visible: Boolean, expectedAccount: String, owner: RabiLinkPc?) =
            visible && accountScope.isNotBlank() && accountScope == expectedAccount &&
                workerId.isNotBlank() && workerGuid.isNotBlank() && owner?.id == workerId && owner.guid == workerGuid
    }
    class AccessDenied : IllegalStateException("当前账号无法读取这台电脑的记录")


    fun directory() = mobileWorkers.read(connection)

    fun personas(computer: RabiLinkPc): List<Persona> =
        json(computer, "/api/personas").optJSONArray("personas").objects().mapNotNull {
            val id = it.optString("personaId")
            if (id.isBlank()) null else Persona(id, it.optString("name").ifBlank { id })
        }

    /** Calls may inspect the Rabi capability directory, never task tools or their receipts. */
    fun agentCapabilities(computer: RabiLinkPc, query: String): JSONObject {
        val result = json(computer, "/api/search?scope=operations&limit=8&q=" + encode(query))
        val rows = result.optJSONArray("items").objects().map {
            JSONObject().put("label", it.optString("label").take(100)).put("excerpt", it.optString("excerpt").take(400))
        }
        return JSONObject().put("items", JSONArray(rows))
    }

    fun channels(computer: RabiLinkPc, roleId: String): List<Channel> {
        val result = json(computer, rolePath(roleId, "message-history-channels"))
        return result.optJSONArray("adapters").strings().map { Channel(Source.ENDPOINT, it, adapterName(it)) } +
            result.optJSONArray("chatCategories").strings().map { Channel(Source.CHAT, it, chatName(it)) }
    }

    fun page(computer: RabiLinkPc, roleId: String, source: Source, channel: Channel?, cursor: String?, conversation: String? = null): Page {
        val cursorQuery = cursor?.let { "&cursor=" + encode(it) }.orEmpty()
        return when (source) {
            Source.ENDPOINT -> {
                val filter = channel?.let { "&adapter=" + encode(it.id) }.orEmpty()
                val scope = conversation?.let { "&conversationKey=" + encode(it) }.orEmpty()
                val result = json(computer, rolePath(roleId, "message-endpoint-timeline?includeArchives=1&limit=50" + filter + scope + cursorQuery))
                val entries = result.optJSONArray("entries").objects().mapNotNull { row ->
                    val time = (row.optDouble("time", 0.0) * 1000).toLong()
                    val id = row.optString("id").ifBlank { row.optString("messageId").ifBlank { row.optString("sequence") } }
                    if (time <= 0 || id.isBlank()) return@mapNotNull null
                    val adapter = row.optString("adapter")
                    Event("endpoint:$adapter:${row.optString("conversationKey")}:$id", time, source,
                        listOf(adapterName(adapter), row.optString("sender")).filter(String::isNotBlank).joinToString(" · "),
                        row.optString("text"), outgoing = row.optString("direction") == "outbound")
                }
                Page(entries, result.nextCursor(), result.optJSONObject("coverage")?.optString("indexCoverage") == "partial")
            }
            Source.CHAT -> {
                val filter = channel?.let { "&category=" + encode(it.id) }.orEmpty()
                val scope = conversation?.let { "&taskKey=" + encode(it) }.orEmpty()
                val result = json(computer, rolePath(roleId, "chat-history?summary=true&metadata=recorded&limit=50" + filter + scope + cursorQuery))
                val entries = result.optJSONArray("entries").objects().mapNotNull { row ->
                    val time = runCatching { Instant.parse(row.optString("receivedAt")).toEpochMilli() }.getOrNull() ?: return@mapNotNull null
                    val id = row.optString("id").takeIf(String::isNotBlank) ?: return@mapNotNull null
                    val label = row.optString("sourceLabel").ifBlank { row.optString("sessionTitle") }.ifBlank { source.label }
                    Event("chat:$id", time, source, label, row.optString("text"),
                        fullTextId = id.takeIf { row.optBoolean("textTruncated") }.orEmpty(),
                        outgoing = row.optString("targetSessionId").isNotBlank() || row.optString("kind") in setOf("user", "aiui_user"))
                }
                Page(entries, result.nextCursor())
            }
            Source.CAPTURE -> {
                val anchor = cursor?.let { JSONObject(it) } ?: JSONObject().put("time", System.currentTimeMillis() + 1)
                val time = anchor.getLong("time")
                val id = encode(anchor.optString("id"))
                val result = json(computer, rolePath(roleId, "all-day-recording/page?direction=older&type=image&time=$time&id=$id"))
                check(result.optString("readError").isBlank()) { "画面索引暂不可用" }
                val rows = result.optJSONArray("events").objects()
                val next = result.optJSONObject("cursor")?.takeIf { rows.isNotEmpty() && result.optBoolean("hasMore") }?.toString()
                val entries = rows.mapNotNull { row ->
                    val started = row.optLong("startedAt")
                    val eventId = row.optString("id")
                    val media = row.optString("media")
                    if (row.optString("kind") != "image" || started <= 0 || eventId.isBlank() || !isCaptureImage(media)) return@mapNotNull null
                    Event("capture:$eventId", started, source, source.label, row.optString("text"), media)
                }
                Page(entries, next, result.optBoolean("loading"))
            }
        }
    }

    fun conversations(computer: RabiLinkPc, roleId: String, channel: Channel, cursor: String?, search: String, relatedTo: String? = null): ConversationPage {
        val cursorQuery = cursor?.let { "&cursor=" + encode(it) }.orEmpty()
        if (channel.id == AGENT_SESSIONS) {
            val scope = relatedTo?.let { "parentSessionId=" + encode(it) } ?: "view=roots"
            val offset = cursor?.toIntOrNull() ?: 0
            val result = json(computer, "/api/agent/providers/codex/sessions?$scope&offset=$offset&limit=30&query=" + encode(search))
            val rows = result.optJSONArray("items").objects().mapNotNull { row ->
                val id = row.optString("id").takeIf(String::isNotBlank) ?: return@mapNotNull null
                Conversation(id, row.optString("title").ifBlank { id }, row.optString("cwd"), row.optString("preview"), timestamp(row.opt("updatedAt")))
            }
            return ConversationPage(rows, result.cursor("nextOffset"))
        }
        if (channel.source == Source.CHAT) {
            val scope = relatedTo?.let { "&peerOf=" + encode(it) } ?: "&query=" + encode(search)
            val result = json(computer, rolePath(roleId, "chat-history/tasks?metadata=recorded&limit=50&category=" + encode(channel.id) + scope + cursorQuery))
            val rows = result.optJSONArray("items").objects().mapNotNull { row ->
                val key = row.optString("key").takeIf(String::isNotBlank) ?: return@mapNotNull null
                val subtitle = row.optJSONObject("owner")?.optString("nodeName").orEmpty()
                Conversation(key, row.optString("title").ifBlank { row.optString("sessionId").ifBlank { key } },
                    subtitle, row.optString("preview"), timestamp(row.opt("receivedAt")))
            }
            return ConversationPage(rows, result.nextCursor(), result.optBoolean("partial"))
        }
        require(channel.source == Source.ENDPOINT && relatedTo == null)
        val result = json(computer, rolePath(roleId, "message-history-conversations?adapter=" + encode(channel.id) + cursorQuery))
        val rows = result.optJSONArray("conversations").objects().mapNotNull { row ->
            val key = row.optString("conversationKey").takeIf(String::isNotBlank) ?: return@mapNotNull null
            Conversation(key, row.optString("title").ifBlank { row.optString("target").ifBlank { key } },
                row.optString("instanceId"), row.optString("preview"), timestamp(row.opt("time")))
        }
        return ConversationPage(rows, result.cursor("nextConversationCursor"), result.optJSONObject("coverage")?.optString("indexCoverage") == "partial")
    }

    fun conversationMessages(computer: RabiLinkPc, roleId: String, channel: Channel, key: String, cursor: String?,
                             viewedImages: Boolean = false, current: () -> Boolean = { true }): Page {
        if (channel.id != AGENT_SESSIONS) return page(computer, roleId, channel.source, channel, cursor, key)
        if (cursor != null) {
            val positions = JSONArray(cursor)
            val position = positions.length() - 1
            val nativeCursor = if (positions.isNull(position)) null else positions.getString(position)
            val page = codexPage(computer, key, nativeCursor, viewedImages)
            positions.remove(position)
            return page.copy(cursor = positions.toString().takeUnless { positions.length() == 0 })
        }
        // Native Codex history reads forward. Keep page positions so Back in time reads
        // from newest to oldest without retaining the full transcript.
        val previous = JSONArray()
        var position: String? = null
        var latest = Page(emptyList(), null)
        var partial = false
        do {
            check(current() && !Thread.currentThread().isInterrupted) { "会话已切换" }
            val page = codexPage(computer, key, position, viewedImages)
            partial = partial || page.indexPending
            if (page.events.isNotEmpty()) {
                previous.put(position ?: JSONObject.NULL)
                latest = page
            }
            val next = page.cursor
            if (page.pendingTail || next == null) break
            check(next != position) { "历史分页位置未前进" }
            position = next
        } while (true)
        if (previous.length() > 0) previous.remove(previous.length() - 1)
        return latest.copy(cursor = previous.toString().takeUnless { previous.length() == 0 }, indexPending = partial)
    }

    private fun codexPage(computer: RabiLinkPc, key: String, cursor: String?, viewedImages: Boolean): Page {
        val continuation = cursor?.let { "&cursor=" + encode(it) }.orEmpty()
        val path = "/api/agent/providers/codex/sessions/" + encode(key) + "/history?view=messages&limit=200&maxBytes=1048576" + continuation
        val result = if (viewedImages) json(computer, "$path&includeProgress=1", legacyPath = path) else json(computer, path)
        check(result.isNull("sessionId") || result.optString("sessionId") == key) { "会话已变化，请重新打开。" }
        val events = mutableListOf<Event>()
        var lastStream = ""
        for (entry in result.optJSONArray("entries").objects().sortedBy { it.optLong("sequence") }) {
            val record = entry.optJSONObject("record") ?: continue
            val payload = record.optJSONObject("payload") ?: continue
            val stream = record.optString("type")
            val type = payload.optString("type")
            val role = payload.optString("role")
            val user = stream == "event_msg" && type == "user_message" || stream == "response_item" && type == "message" && role == "user"
            val finalReply = stream == "event_msg" && type == "task_complete" ||
                stream == "response_item" && type == "message" && role == "assistant" && payload.optString("phase") == "final_answer"
            val images = MobileThreadHistory.images(entry)
            val viewed = viewedImages && result.optBoolean("includesProgress") && images.isNotEmpty() &&
                stream == "response_item" && type == "message" && role == "assistant" &&
                payload.optString("phase") == "commentary" && (payload.isNull("recipient") || payload.optString("recipient") == "all")
            if (!user && !finalReply && !viewed || !entry.has("sequence")) continue
            val message = when {
                stream == "response_item" -> MobileThreadHistory.text(payload.opt("content"), payload, images.isNotEmpty())
                user -> payload.optString("message")
                else -> payload.optString("last_agent_message")
            }
            if (message.isBlank() && images.isEmpty()) continue
            val prior = events.lastOrNull()
            if (!viewed && lastStream.isNotEmpty() && lastStream != stream && prior != null && prior.outgoing == user && prior.text == message) {
                if (images.count { it.id != null } > prior.images.count { it.id != null }) {
                    events[events.lastIndex] = prior.copy(images = images)
                }
                continue
            }
            events.add(Event("session:${entry.optLong("sequence")}", timestamp(record.opt("timestamp")), Source.CHAT,
                when { user -> "用户"; viewed -> "已查看 ${images.size} 张图片"; else -> "最终回复" },
                message, outgoing = user, images = images))
            lastStream = if (viewed) "" else stream
        }
        val coverage = result.optJSONObject("coverage")
        return Page(events, result.nextCursor(), coverage?.optBoolean("partial") == true ||
            (result.optJSONArray("warnings")?.length() ?: 0) > 0, coverage?.optBoolean("pendingTail") == true)
    }

    fun messageText(computer: RabiLinkPc, roleId: String, event: Event): String {
        val data = json(computer, rolePath(roleId, "chat-history?id=" + encode(event.fullTextId) + "&limit=1&metadata=recorded"))
        return data.optJSONArray("entries").objects().firstOrNull { it.optString("id") == event.fullTextId }?.optString("text")
            ?: error("全文暂不可用")
    }

    fun captureImage(computer: RabiLinkPc, roleId: String, imagePath: String): Bitmap {
        require(isCaptureImage(imagePath))
        val reply = transport.request(connection.baseUrl, connection.token, computer, "GET",
            rolePath(roleId, "all-day-recording/" + imagePath), mapOf("accept" to "image/*"), ByteArray(0))
        check(reply.statusCode == 200 && reply.body.size <= 8 * 1024 * 1024) { "画面暂不可用" }
        val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(reply.body, 0, reply.body.size, size)
        check(size.outWidth > 0 && size.outHeight > 0) { "画面暂不可用" }
        val sample = BitmapFactory.Options().apply {
            while (maxOf(size.outWidth, size.outHeight) / inSampleSize.coerceAtLeast(1) > 1440) {
                inSampleSize = inSampleSize.coerceAtLeast(1) * 2
            }
        }
        return checkNotNull(BitmapFactory.decodeByteArray(reply.body, 0, reply.body.size, sample)) { "画面暂不可用" }
    }

    fun sessionImage(computer: RabiLinkPc, session: String, image: String): ByteArray {
        val data = json(computer, MobileThreadHistory.imagePath(session, image), maxBytes = 16 * 1024 * 1024 + 1024)
        return MobileThreadHistory.imageBytes(data)
    }

    private fun json(computer: RabiLinkPc, path: String, maxBytes: Int = 2 * 1024 * 1024, legacyPath: String? = null): JSONObject {
        val response = transport.request(connection.baseUrl, connection.token, computer, "GET", path, mapOf("accept" to "application/json"), ByteArray(0))
        if (response.statusCode == 400 && legacyPath != null) return json(computer, legacyPath)
        if (response.statusCode in setOf(401, 403)) throw AccessDenied()
        check(response.statusCode in 200..299 && response.body.size <= maxBytes) { "电脑记录读取失败（HTTP ${response.statusCode}）" }
        val reply = JSONObject(String(response.body, Charsets.UTF_8))
        check(reply.optInt("code", 0) == 0 && reply.optBoolean("ok", true)) { "电脑记录暂不可用" }
        return reply.optJSONObject("data") ?: reply
    }

    override fun close() { (transport as? AutoCloseable)?.close() }

    companion object {
        const val AGENT_SESSIONS = "agent-sessions"
        fun historyChannels(catalog: List<Channel>): List<Channel> = listOf(
            Channel(Source.CHAT, "agent", "Agent 间投递"),
            Channel(Source.CHAT, AGENT_SESSIONS, "Agent 会话"),
            Channel(Source.CHAT, "panel", "角色面板"),
            Channel(Source.CHAT, "replies", "任务回复"),
            Channel(Source.ENDPOINT, "system", "系统消息"),
        ) + catalog.filter { it.source == Source.ENDPOINT && it.id !in setOf("system", "disabled") }.distinctBy { it.id }

        private fun timestamp(value: Any?): Long = when (value) {
            is Number -> if (value.toLong() >= 100_000_000_000L) value.toLong() else (value.toDouble() * 1000).toLong()
            is String -> runCatching { Instant.parse(value).toEpochMilli() }.getOrDefault(0)
            else -> 0
        }
        val imagePathPattern = Regex("""media/\d{4}-\d{2}-\d{2}/[a-fA-F0-9]+\.(jpg|jpeg|png|webp)""")
        fun encode(value: String) = URLEncoder.encode(value, Charsets.UTF_8.name()).replace("+", "%20")
        fun rolePath(role: String, suffix: String) = "/api/roles/" + encode(role) + "/" + suffix
        fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull(::optJSONObject)
        fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else (0 until length()).map { optString(it) }.filter(String::isNotBlank)
        fun JSONObject.cursor(key: String) = if (isNull(key)) null else optString(key).takeIf(String::isNotBlank)
        fun JSONObject.nextCursor() = cursor("nextCursor")
        fun isCaptureImage(value: String) = imagePathPattern.matches(value)
        fun adapterName(value: String) = when (value) {
            "rabilink" -> "移动端"
            "napcat" -> "QQ（NapCat）"
            "qqbot" -> "QQ 机器人"
            "weixin" -> "微信"
            "wecom" -> "企业微信"
            "feishu" -> "飞书"
            "speech" -> "语音"
            "webhook" -> "Webhook"
            "heartbeat" -> "定时触发"
            else -> value.ifBlank { "消息" }
        }
        fun chatName(value: String) = when (value) {
            "agent" -> "Agent 间投递"
            "panel" -> "角色面板"
            "replies" -> "任务回复"
            "aiui" -> "AIUI"
            else -> value
        }
    }
}
