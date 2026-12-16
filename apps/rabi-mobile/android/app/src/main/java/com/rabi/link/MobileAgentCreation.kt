package com.rabi.link

import org.json.JSONObject
import java.util.UUID

/**
 * A single explicit tap freezes both the target and first message. Neither write is replayed
 * on a lost response. WorkBuddy owns both steps in one request.
 */
internal class MobileAgentCreation(
    val owner: MobileAgentDirectory.Endpoint,
    workspace: String,
    private val prompt: String
) {
    data class Response(val status: Int, val body: JSONObject) {
        val ok get() = status in 200..299 && body.optInt("code", -1) == 0
    }
    data class Receipt(val message: String, val thread: String? = null, val sent: Boolean = false,
                       val checkFirst: Boolean = false)

    private val createId = "mobile-" + UUID.randomUUID()
    private val sendId = "webchat-" + UUID.randomUUID().toString().replace("-", "")
    private val cwd = if (workspace.isEmpty()) null else requireNotNull(owner.workspaces[workspace])
    val signature = MobileAgentDirectory.key(owner.key, workspace, prompt)
    init {
        require(owner.canCreate && owner.device != MobileAgentDirectory.PHONE)
        require(prompt.isNotBlank() && prompt.length <= 12_000)
    }

    fun submit(request: (String, JSONObject?) -> Response): Receipt {
        val combined = owner.provider == "workbuddy"
        val label = prompt.lineSequence().first().trim().take(40).trimEnd { it.isHighSurrogate() }
        val title = label + " · " + createId.takeLast(6)
        val payload = JSONObject().put("action", "create").put("agentAdapter", owner.provider)
            .put("agentTargetId", owner.agent).put("deliveryId", createId).put("title", title)
        if (cwd != null) payload.put("cwd", cwd)
        if (combined) payload.put("prompt", prompt)
        val reply = runCatching { request("/api/agent/threads", payload) }.getOrNull()
        val created = reply?.body
        val id = created?.optJSONObject("thread")?.optString("id")?.takeIf { it.isNotBlank() && it.length <= 4096 }
        if (reply?.ok != true || created == null || created.optString("action") != "create" ||
            created.optString("resolution") != "created" || id == null ||
            created.optString("agentAdapter", owner.provider) != owner.provider) {
            if (reply != null && !reply.body.optBoolean("uncertain") && reply.status in listOf(400, 401, 403, 404, 413)) {
                return Receipt(when (reply.status) {
                    401, 403 -> "当前连接没有新建权限，请核对电脑上的授权。"
                    404 -> "电脑暂不支持新建这个 Agent 的会话。"
                    else -> "电脑未接受请求，请检查工作区和第一条消息。"
                })
            }
            if (!combined && created?.optString("resolution") in listOf("existing", "ambiguous", "archived")) {
                return Receipt("电脑上已有同名会话，未发送消息。请打开原会话或修改第一条消息。")
            }
            return Receipt("新建结果待确认。请先在「" + owner.name + "」的会话列表核对「" + title + "」，不要重复新建。",
                checkFirst = true)
        }
        if (combined) return Receipt("已新建会话并发送。", id, sent = true)
        val message = JSONObject().put("agentAdapter", owner.provider).put("threadId", id)
            .put("deliveryId", sendId).put("prompt", prompt)
        val delivery = runCatching { request("/api/agent/webchat", message) }.getOrNull()
        if (delivery?.ok == true && delivery.body.optString("status") == "delivered" &&
            delivery.body.optJSONObject("delivery")?.optString("targetThreadId") == id) {
            return Receipt("已新建会话并发送。", id, sent = true)
        }
        // A different endpoint's receipt can never acknowledge this intent.
        val receipt = runCatching { request("/api/agent/deliveries/caller/" + sendId, null) }.getOrNull()
        val data = receipt?.body?.optJSONObject("data")
        if (receipt?.ok == true && data?.optString("state") == "committed" &&
            data.optJSONObject("receipt")?.optJSONObject("endpoint")?.optString("sessionId") == id) {
            return Receipt("已新建会话并发送。", id, sent = true)
        }
        val notReserved = receipt?.status == 404 && receipt.body.optString("errorCode") == "DELIVERY_NOT_RESERVED" &&
            receipt.body.optBoolean("canSubmitSameIntent")
        val status = if (notReserved) "第一条消息未发送。" else "第一条消息的投递结果待确认。"
        return Receipt("已新建「" + title + "」，" + status + "请打开原会话核对。", id, checkFirst = true)
    }
}
