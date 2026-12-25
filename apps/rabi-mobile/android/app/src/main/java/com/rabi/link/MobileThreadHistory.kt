package com.rabi.link

import com.rabiroute.sdk.RabiHttpException
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.time.Instant
import java.util.Base64

/** Mirrors the Web Agent session reader. The caller owns the connection and the selected computer. */
internal object MobileThreadHistory {
    data class Image(val id: String?, val name: String)
    data class Message(
        val key: String, val role: String, val text: String, val deliveryId: String = "", val timestamp: Long = 0L,
        val progress: List<String> = emptyList(), val running: Boolean = false, val turn: String? = null,
        val images: List<Image> = emptyList()
    )
    data class Page(val records: List<Message>, val cursor: String?) {
        val messages get() = groupProgress(records)
    }

    private const val MOBILE_CURSOR = "mobile-history:"
    private val deliveryHeader = Regex("^- 消息 ID：(webchat-[0-9a-f]{32})$", RegexOption.MULTILINE)
    private val metadata = Regex("""\n\n\[(?:相关上下文|WebChat 附件|回传参数)](?:\n|$)""")
    private val relayReceipt = Regex("agent-[a-f0-9]{64}")

    /** Cursors travel only between calls for this thread. Only native positions go on the wire. */
    fun load(target: MobileThreadTarget, cursor: String?, includeProgress: Boolean = false,
             request: (String, String, JSONObject?) -> JSONObject): Page {
        val saved = cursor?.takeIf { it.startsWith(MOBILE_CURSOR) }?.let { JSONObject(it.removePrefix(MOBILE_CURSOR)) }
        val previous = saved?.optJSONArray("previous")
        val position = when {
            previous != null -> previous.remove(previous.length() - 1) as? String
            saved != null -> saved.getString("position")
            else -> cursor
        }
        val provider = target.provider
        val codexProgress = includeProgress && provider == "codex" && target.binding == null
        val first = read(target, position, previous == null, codexProgress, request)
        if (provider == "dsh") return dshPage(first, position, saved?.optJSONArray("completed"), includeProgress)
        val messages = entries(first, provider, codexProgress)
        val edge = saved?.optString("edge").orEmpty()
        if (previous != null) return messages.page(previous, edge, false)
        if (cursor != null || first.optString("direction") == "older" || provider != "codex" && provider != "workbuddy") {
            val next = first.next()
            check(next == null || next != position) { "历史分页位置未前进，请刷新后重试。" }
            return messages.page(next, edge, cursor == null)
        }

        // WorkBuddy and older Codex owners read forwards. Retain positions and one visible page only.
        val positions = JSONArray()
        val seen = hashSetOf<String>()
        var latest = messages
        var page = first
        var at: String? = null
        while (page.optJSONObject("coverage")?.optBoolean("pendingTail") != true) {
            val next = page.next() ?: break
            check(seen.add(next)) { "历史分页位置未前进，请刷新后重试。" }
            if (Thread.currentThread().isInterrupted) throw InterruptedException()
            page = read(target, next, false, codexProgress, request)
            val rows = entries(page, provider, codexProgress)
            if (rows.isNotEmpty()) {
                if (latest.isNotEmpty()) positions.put(at ?: JSONObject.NULL)
                latest = rows
                at = next
            }
        }
        return latest.page(positions, "", true)
    }

    // Role progress is an optional overlay. Never scan a legacy forward-only history to build it.
    fun roleProgressMessages(provider: String, sessionId: String,
                             request: (String, String, JSONObject?) -> JSONObject): List<Message>? {
        val page = nativePage(provider, sessionId, null, true, provider == "codex", request)
        check(page.isNull("sessionId") || page.optString("sessionId") == sessionId) { "会话已变化，请重新打开。" }
        if (provider == "dsh") return dshPage(page, null, null, true, roleChat = true).messages
        if (page.opt("includesProgress") != true || page.optString("direction") != "older") return null
        return groupProgress(records(entries(page, provider, true, roleChat = true), true))
    }

    private fun nativePage(provider: String, sessionId: String, position: String?, backwards: Boolean, progress: Boolean,
                           request: (String, String, JSONObject?) -> JSONObject): JSONObject {
        val path = "/api/agent/providers/$provider/sessions/" + encode(sessionId) + "/history?"
        val query = if (provider == "dsh") {
            "maxMessages=200" + position?.let { "&beforeSeq=" + encode(it) }.orEmpty()
        } else {
            "view=messages&maxBytes=2097152" + (if (backwards) "&limit=40&direction=older" else "&limit=200") +
                position?.let { "&cursor=" + encode(it) }.orEmpty() + (if (progress) "&includeProgress=1" else "")
        }
        return request("GET", path + query, null).checked().getJSONObject("data")
    }

    private fun read(target: MobileThreadTarget, position: String?, newestFirst: Boolean, codexProgress: Boolean,
                     request: (String, String, JSONObject?) -> JSONObject): JSONObject {
        val provider = target.provider
        val native = target.binding == null && (provider == "codex" || provider == "dsh" && target.dshBaseUrl.isEmpty())
        val history = if (native) {
            fun get(backwards: Boolean, progress: Boolean) =
                nativePage(provider, target.threadId, position, backwards, progress, request)
            try {
                try {
                    get(newestFirst, codexProgress)
                } catch (error: RabiHttpException) {
                    // Older owners may support newest-first messages but reject the optional progress field.
                    if (!codexProgress || error.statusCode != 400) throw error
                    get(newestFirst, false)
                }
            } catch (error: RabiHttpException) {
                // A forward cursor cannot safely be substituted for an existing backwards cursor.
                if (provider != "codex" || !newestFirst || position != null || error.statusCode != 400) throw error
                get(false, false)
            }
        } else {
            val body = JSONObject().put("action", "read").put("threadId", target.threadId).put("agentAdapter", provider)
                .put("history", JSONObject().put("limit", 200).put("cursor", position))
            if (target.binding != null) body.put("instanceBinding", target.binding)
            else {
                body.put("agentTargetId", "local:$provider")
                if (target.dshBaseUrl.isNotBlank()) body.put("dshBaseUrl", target.dshBaseUrl)
            }
            val result = request("POST", "/api/agent/threads", body).checked()
            result.optJSONObject("history") ?: error("该 Agent 端尚未提供会话历史读取能力。")
        }
        check(history.isNull("sessionId") || history.optString("sessionId") == target.threadId) { "会话已变化，请重新打开。" }
        return history
    }

    private fun JSONObject.checked(): JSONObject {
        val status = optInt("_httpStatus", 200)
        if (status !in 200..299) throw RabiHttpException(status, "Agent 会话历史读取失败。")
        check(optInt("code", -1) == 0) { "Agent 会话历史读取失败。" }
        return this
    }

    private fun encode(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    // A local path or a Markdown link in message text is never a download capability.
    fun images(entry: JSONObject): List<Image> = entry.optJSONArray("images")?.objects()?.map {
        Image((it.opt("id") as? String)?.takeIf(String::isNotBlank), (it.opt("name") as? String).orEmpty())
    }.orEmpty()

    fun imagePath(thread: String, id: String) =
        "/api/agent/providers/codex/sessions/" + encode(thread) + "/history?image=" + encode(id)

    fun imageBytes(data: JSONObject): ByteArray {
        val uri = data.getString("image")
        val separator = ";base64,"
        val split = uri.indexOf(separator)
        require(uri.startsWith("data:image/") && split > "data:image/".length)
        return Base64.getDecoder().decode(uri.substring(split + separator.length))
    }
    private fun JSONObject.next() = (opt("nextCursor") as? String)?.takeIf { it.isNotEmpty() }
    private fun JSONArray.objects() = (0 until length()).mapNotNull { optJSONObject(it) }
    private fun JSONObject.seq(field: String) = opt(field)?.toString()?.toLongOrNull()

    // Across a Codex page boundary, match the other stream only. Equal consecutive prompts are valid.
    private data class Row(val message: Message, val stream: String = "", val turn: String? = null) {
        fun edge(otherStream: Boolean = false): String {
            val kind = when {
                !otherStream -> stream
                stream == "event_msg" -> "response_item"
                else -> "event_msg"
            }
            return MobileAgentDirectory.key(kind, message.role, message.text, message.deliveryId)
        }
    }

    private fun List<Row>.page(next: Any?, edge: String, newest: Boolean): Page {
        val rows = if (edge.isNotEmpty() && lastOrNull()?.edge() == edge) dropLast(1) else this
        val boundary = rows.firstOrNull()?.takeIf { it.stream.isNotEmpty() }
        val cursor = when {
            next == null || next is JSONArray && next.length() == 0 -> null
            next is String && boundary == null -> next
            else -> MOBILE_CURSOR + JSONObject().put(if (next is JSONArray) "previous" else "position", next)
                .put("edge", boundary?.edge(otherStream = true)).toString()
        }
        return Page(records(rows, newest), cursor)
    }

    // Keep each source sequence until all pages and overlapping refreshes have been reconciled.
    private fun records(rows: List<Row>, newest: Boolean, ended: Set<String> = emptySet()): List<Message> {
        val distinct = rows.distinctBy { it.message.key }
        return distinct.mapIndexed { index, row ->
            if (row.message.role != "progress") row.message
            else row.message.copy(turn = row.turn,
                running = newest && index == distinct.lastIndex && (row.turn == null || row.turn !in ended))
        }
    }

    fun groupProgress(records: List<Message>): List<Message> {
        if (records.none { it.role == "progress" }) return records
        val result = mutableListOf<Message>()
        var index = 0
        while (index < records.size) {
            val first = records[index++]
            if (first.role != "progress") {
                result.add(first)
                continue
            }
            // Keep viewed images in chronological order, visible even when text updates are folded.
            if (first.images.isNotEmpty()) {
                val group = first.images.toMutableList()
                while (index < records.size && first.text.isBlank()) {
                    val next = records[index]
                    if (next.role != "progress" || next.turn != first.turn || next.images.isEmpty() || next.text.isNotBlank()) break
                    group.addAll(next.images)
                    index++
                }
                result.add(first.copy(images = group, running = records[index - 1].running))
                continue
            }
            val updates = mutableListOf(first.text)
            while (index < records.size) {
                val next = records[index]
                if (next.turn != first.turn || next.role != "progress" || next.images.isNotEmpty()) break
                updates.add(next.text)
                index++
            }
            val running = index == records.size && records[index - 1].running
            result.add(first.copy(text = "", progress = updates, running = running))
        }
        return result
    }

    private fun entries(page: JSONObject, provider: String, codexProgress: Boolean, roleChat: Boolean = false): List<Row> {
        val rows = mutableListOf<Row>()
        val showProgress = codexProgress && page.opt("includesProgress") == true
        val entries = page.getJSONArray("entries").objects().sortedBy { it.seq("sequence") }
        for (entry in entries) {
            val sequence = entry.seq("sequence") ?: continue
            val record = entry.optJSONObject("record") ?: continue
            val type = record.optString("type")
            val payload = if (provider == "codex") record.optJSONObject("payload") ?: continue else record
            val role: String
            val content: Any?
            when {
                provider != "codex" && type == "message" -> {
                    role = record.optString("role")
                    if (role != "user" && role != "assistant" || record.optString("phase") == "commentary") continue
                    content = record.opt("content")
                }
                type == "event_msg" && payload.optString("type") == "user_message" -> {
                    role = "user"
                    content = payload.opt("message")
                }
                type == "event_msg" && payload.optString("type") == "task_complete" -> {
                    role = "assistant"
                    content = payload.opt("last_agent_message")
                }
                type == "response_item" && payload.optString("type") == "message" -> {
                    role = when (payload.optString("role")) {
                        "user" -> "user"
                        "assistant" -> when {
                            !payload.isNull("recipient") && payload.optString("recipient") != "all" -> continue
                            payload.optString("phase") == "final_answer" -> "assistant"
                            showProgress && payload.optString("phase") == "commentary" -> "progress"
                            else -> continue
                        }
                        else -> continue
                    }
                    content = payload.opt("content")
                }
                else -> continue
            }
            val images = if (!roleChat && provider == "codex") images(entry) else emptyList()
            val raw = text(content, payload, images.isNotEmpty())
            val text = if (!roleChat && provider == "codex" && role == "user") visiblePrompt(raw) else raw
            if (text.isBlank() && images.isEmpty() && (!roleChat || role == "progress")) continue
            // Raw user envelopes are required for exact role matching. Never unwrap another chat's quoted body.
            val message = if (roleChat) Message("$provider:$sequence", role, text)
                else message("$provider:$sequence", role, text, record.opt("timestamp")).copy(images = images)
            val prior = rows.lastOrNull()
            if (provider == "codex" && prior != null && prior.stream != type && prior.message.role == role &&
                prior.message.text == message.text && prior.message.deliveryId == message.deliveryId) {
                if (images.count { it.id != null } > prior.message.images.count { it.id != null }) {
                    rows[rows.lastIndex] = prior.copy(message = prior.message.copy(images = images))
                }
                continue
            }
            rows.add(Row(message, if (provider == "codex") type else ""))
        }
        return rows
    }

    private val fileHeader = Regex("""^## [^\n]+?: ((?:[a-zA-Z]:[\\/]|/|\\\\)[^\n]+)$""", RegexOption.MULTILINE)
    private val imageBlock = Regex(
        """^<image name=\[Image #\d+\] path="([^"\n]+)">\s*(?:\[图片\]\s*)?</image>[ \t]*$""",
        RegexOption.MULTILINE
    )

    // Desktop stores its workspace bootstrap and structured question replies as user records.
    private fun visiblePrompt(raw: String): String {
        if (raw.startsWith("# AGENTS.md instructions for ") && raw.contains("<INSTRUCTIONS>") &&
            raw.trimEnd().endsWith("</environment_context>")) return ""
        if (raw.startsWith("# Files mentioned by the user:")) {
            val document = raw.replace("\r\n", "\n")
            val separator = "\n## My request:\n"
            val header = document.substringBefore(separator, "")
            if (!header.startsWith("# Files mentioned by the user:\n")) return raw
            val paths = fileHeader.findAll(header).map { it.groupValues[1] }.toSet()
            if (paths.isEmpty()) return raw
            // Only unwrap generated blocks for files declared by this same Desktop prompt.
            val prompt = document.substringAfter(separator).trim()
            val visible = imageBlock.replace(prompt) { block ->
                if (block.groupValues[1] in paths) "[图片]" else block.value
            }
            if ("Image attachment: true" in header && "[图片]" !in visible) return (visible + "\n[图片]").trim()
            return visible
        }
        val tag = "send_user_message_question_reply"
        if (!raw.startsWith("<$tag>") || !raw.trimEnd().endsWith("</$tag>")) return raw
        val body = raw.substringAfter("<$tag>").substringBeforeLast("</$tag>")
        return runCatching { JSONArray(body).objects().mapNotNull { it.opt("answer") as? String }
            .joinToString("\n").ifBlank { raw } }.getOrDefault(raw)
    }

    private fun dshPage(page: JSONObject, position: String?, carried: JSONArray?, includeProgress: Boolean,
                        roleChat: Boolean = false): Page {
        val events = page.getJSONArray("records").objects().mapNotNull { it.optJSONObject("event") }
            .filter { it.seq("seq") != null }.sortedByDescending { it.seq("seq") }
        val completed = mutableSetOf<String>()
        if (carried != null) for (i in 0 until carried.length()) completed.add(carried.getString(i))
        val ended = mutableSetOf<String>()
        val rows = mutableListOf<Row>()
        for (event in events) {
            val data = event.optJSONObject("data") ?: continue
            val turn = data.opt("turn")?.takeUnless { it == JSONObject.NULL }?.toString()
            val key = "dsh:" + event.getLong("seq")
            val time = event.opt("time")
            when (event.optString("type")) {
                "turn/end" -> if (turn != null) {
                    ended.add(turn)
                    if (data.optJSONObject("reason")?.optString("kind") == "completed") completed.add(turn)
                    if (roleChat) rows.add(Row(Message(key, "boundary", "")))
                }
                "turn/start" -> if (turn != null) completed.remove(turn)
                "assistant/message" -> {
                    if (turn == null || data.optBoolean("interrupted")) continue
                    val reply = data.optJSONObject("message") ?: continue
                    if (!reply.isNull("role") && reply.optString("role") != "assistant") continue
                    if (!reply.isNull("recipient") && reply.optString("recipient") != "all") continue
                    val role = if (completed.remove(turn)) "assistant" else if (includeProgress) "progress" else continue
                    val text = text(reply.opt("content"), reply)
                    if (text.isNotBlank()) rows.add(Row(message(key, role, text, time), turn = turn))
                }
                "user/message" -> {
                    if (roleChat) {
                        val visible = data.optJSONObject("source")?.optString("kind") == "user" && !data.optBoolean("interrupted")
                        rows.add(Row(Message(key, "user", if (visible) text(data.opt("content"), data) else "")))
                        continue
                    }
                    if (data.optJSONObject("source")?.optString("kind") != "user" || data.optBoolean("interrupted")) continue
                    val text = text(data.opt("content"), data)
                    if (text.isNotBlank()) rows.add(Row(message(key, "user", text, time)))
                }
                "agent/inbox/spliced" -> {
                    if (roleChat) {
                        rows.add(Row(Message(key, "boundary", "")))
                        continue
                    }
                    val inserted = data.optJSONArray("inserted") ?: continue
                    for (item in inserted.objects().asReversed()) {
                        if (item.optString("role") != "user" || item.optJSONObject("source")?.optString("kind") != "user") continue
                        val queued = message(key, "user", text(item.opt("content"), item), time)
                        if (queued.deliveryId.isNotEmpty()) rows.add(Row(queued))
                    }
                }
            }
        }
        val next = if (page.optBoolean("hasMore")) {
            val earliest = events.lastOrNull()?.seq("seq") ?: error("历史分页未返回下一页位置。")
            check(position == null || earliest < position.toLong()) { "历史分页位置未前进，请刷新后重试。" }
            if (completed.isEmpty()) earliest.toString() else MOBILE_CURSOR + JSONObject()
                .put("position", earliest.toString()).put("completed", JSONArray(completed)).toString()
        } else null
        return Page(records(rows.asReversed(), position == null, ended), next)
    }

    fun text(content: Any?, record: JSONObject, hasImages: Boolean = false): String {
        val text = when (content) {
            is String -> content
            is JSONArray -> content.objects().mapNotNull { part ->
                when (part.optString("type")) {
                    "input_text", "output_text", "text" -> part.opt("text") as? String
                    "image", "input_image", "image_url" -> if (hasImages) null else "[图片]"
                    "file", "input_file" -> "[文件]"
                    else -> null
                }
            }.joinToString("\n")
            else -> ""
        }
        if (text.isNotBlank() || hasImages) return text
        if ((record.optJSONArray("images")?.length() ?: 0) > 0) return "[图片]"
        if ((record.optJSONArray("attachments")?.length() ?: 0) > 0) return "[附件]"
        return ""
    }

    private fun message(key: String, role: String, text: String, time: Any?): Message {
        val timestamp = when (time) {
            is Number -> time.toLong()
            is String -> time.toLongOrNull() ?: runCatching { Instant.parse(time).toEpochMilli() }.getOrDefault(0L)
            else -> 0L
        }
        val plain = Message(key, role, text, timestamp = timestamp)
        if (role != "user" || !text.startsWith("## 消息源")) return plain
        val normalized = text.replace("\r\n", "\n")
        val separator = "\n\n## 消息内容\n"
        val header = normalized.substringBefore(separator, "")
        if (header.startsWith("## 消息源\n- 类型：Agent｜处理端：") &&
            header.lines().any { it.startsWith("- 会话：") } && header.lines().any { it.startsWith("- 投递时间：") }) {
            // Only unwrap a complete internal delivery. A pasted heading or partial example is plain text.
            val body = normalized.substringAfter(separator)
            val boundary = "\n\n[回传参数]\n"
            val receipt = runCatching { JSONObject(body.substringAfterLast(boundary, "")) }.getOrNull()
            val prompt = body.substringBeforeLast(boundary, "").trim()
            if (receipt != null && relayReceipt.matches(receipt.optString("deliveryId")) &&
                receipt.has("responsePolicy") && prompt.isNotEmpty()) return Message(key, "agent", prompt, timestamp = timestamp)
        }
        if (!header.startsWith("## 消息源\n") || "- 消息端：WebChat" !in header.lines() ||
            "- 会话类型：agent_session" !in header.lines()) return plain
        val id = deliveryHeader.find(header)?.groupValues?.get(1) ?: return plain
        val body = normalized.substringAfter(separator)
        val prompt = body.substring(0, metadata.find(body)?.range?.first ?: body.length).trimEnd()
        return Message(id, role, prompt.ifBlank { "[附件]" }, id, timestamp)
    }
}
