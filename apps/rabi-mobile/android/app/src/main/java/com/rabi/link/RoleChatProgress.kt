package com.rabi.link

import org.json.JSONObject
import java.net.URLEncoder

/** Public progress for the selected role only. No Agent history is written to the phone chat store. */
internal object RoleChatProgress {
    data class Update(val items: List<String>, val running: Boolean)

    /** The caller pins all GETs to one signed-in worker. Null means no supported source. */
    fun load(roleId: String, request: (String, String, JSONObject?) -> JSONObject): Map<String, Update>? =
        load(roleId, null, request)

    /** An existing ledger page must be the same role's latest page, not an incremental sync. */
    fun load(roleId: String, ledger: JSONObject?, request: (String, String, JSONObject?) -> JSONObject): Map<String, Update>? {
        if (roleId.isBlank()) return null
        val path = "/api/roles/" + URLEncoder.encode(roleId, "UTF-8").replace("+", "%20") + "/role-chat?"
        fun get(query: String): JSONObject {
            val result = request("GET", path + query, null)
            check(result.optInt("_httpStatus", 200) in 200..299 && result.optInt("code", -1) == 0) {
                "角色进展读取失败。"
            }
            return result.getJSONObject("data")
        }
        val source = get("progressSource=true").optJSONObject("progressSource") ?: return null
        val provider = source.optString("provider")
        if (provider != "codex" && provider != "dsh") return null
        val sessionId = source.opt("sessionId") as? String ?: return null
        val route = source.opt("routeId") as? String ?: return null
        if (sessionId.isBlank() || route.isBlank()) return null
        val messages = MobileThreadHistory.roleProgressMessages(provider, sessionId, request) ?: return null
        val turns = mutableMapOf<String, Update>()
        for (index in 1 until messages.size) {
            val group = messages[index]
            val previous = messages[index - 1]
            if (group.role != "progress" || previous.role != "user") continue
            val id = ledgerId(previous.text, route) ?: continue
            turns[id] = Update(group.progress, group.running)
        }
        if (turns.isEmpty()) return emptyMap()

        // The relay's task ID differs from the phone's local echo ID. Only the role ledger links them.
        val rows = (ledger ?: get("limit=64")).getJSONArray("messages")
        val answered = mutableSetOf<String>()
        val result = mutableMapOf<String, Update>()
        for (index in rows.length() - 1 downTo 0) {
            val row = rows.optJSONObject(index) ?: continue
            when (row.optString("direction")) {
                "assistant" -> answered.add(row.optString("replyToMessageId"))
                "user" -> {
                    val id = row.optString("id")
                    val update = turns[id] ?: continue
                    val localId = (row.opt("clientMessageId") as? String)?.takeIf { it.isNotBlank() } ?: id
                    val key = if (localId == id && row.optString("text").isBlank() &&
                        (row.optJSONArray("attachments")?.length() ?: 0) > 0) "$id:attachment:0" else localId
                    result[key] = if (id in answered && update.running) update.copy(running = false) else update
                }
            }
        }
        return result
    }

    private fun ledgerId(prompt: String, route: String): String? {
        val normalized = prompt.replace("\r\n", "\n")
        val raw = if (normalized.startsWith("# Files mentioned by the user:"))
            normalized.substringAfter("\n## My request:\n", "").trimStart() else normalized
        if (!raw.startsWith("## 消息源\n")) return null
        val header = raw.substringBefore("\n\n## 消息内容\n", "").lines()
        fun field(name: String): String? {
            val prefix = "- $name："
            return header.singleOrNull { it.startsWith(prefix) }?.removePrefix(prefix)
        }
        if (field("消息路线 ID") != route) return null
        val id = field("消息 ID")?.takeIf { it.isNotBlank() && it.none(Char::isWhitespace) } ?: return null
        return when (field("消息端")) {
            "rolePanel" -> id.takeIf { it.startsWith("web-") && field("会话类型") == "role_panel" }
            "RabiLink", "rabilink" -> "phone-$id"
            else -> null
        }
    }
}
