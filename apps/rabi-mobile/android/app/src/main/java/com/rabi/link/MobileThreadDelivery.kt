package com.rabi.link

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.CancellationException

private typealias ThreadRequest = (String, String, JSONObject?) -> JSONObject

/** One caller ID per intent, scoped to the same signed-in connection and original computer. */
internal object MobileThreadDelivery {
    enum class State { SENT, NOT_SENT, UNKNOWN }
    data class Receipt(val state: State, val message: String = "")

    fun id() = "webchat-" + UUID.randomUUID().toString().replace("-", "")

    fun send(target: MobileThreadTarget, deliveryId: String, text: String, attachments: JSONArray,
             request: ThreadRequest): Receipt {
        if (text.isBlank() && attachments.length() == 0) return Receipt(State.NOT_SENT, "请输入消息或添加附件。")
        if (target.threadId.isBlank() || target.provider.isBlank() || deliveryId.isBlank()) {
            return Receipt(State.NOT_SENT, "会话信息不完整，请重新打开会话。")
        }
        if (attachments.length() > 0 && (target.binding != null || !localUploads(target.dshBaseUrl))) {
            return Receipt(State.NOT_SENT, "这个会话不支持附件，请移除附件后发送。")
        }
        val input = JSONObject().put("deliveryId", deliveryId).put("prompt", text.trim())
            .put("threadId", target.threadId).put("agentAdapter", target.provider)
            .put("webChatAttachments", attachments)
        target.binding?.let { input.put("instanceBinding", it) }
        if (target.dshBaseUrl.isNotBlank()) input.put("dshBaseUrl", target.dshBaseUrl)

        val body = try {
            request("POST", "/api/agent/webchat", input)
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            return lookup(target, deliveryId, request)
        }
        val http = body.optInt("_httpStatus", 200)
        val status = body.opt("status")
        val delivery = body.optJSONObject("delivery")
        val error = body.optJSONObject("error")
        val matches = delivery?.opt("targetThreadId") == target.threadId
        if (body.conflictsWith(target, deliveryId) || delivery?.conflictsWith(target, deliveryId) == true) {
            return Receipt(State.UNKNOWN)
        }

        if (body.opt("uncertain") != true && matches) {
            if (http in 200..299 && status == "delivered" && body.optInt("code", 0) == 0) {
                return Receipt(State.SENT)
            }
            if (http == 503 && status == "failed" && delivery?.opt("status") == "prepared" &&
                delivery.opt("retryable") == true && error?.opt("code") == "DELIVERY_NOT_SENT" &&
                error.opt("commitState") == "not_started" && error.opt("retryable") != false) {
                val desktop = target.provider == "codex" && Regex("Codex Desktop (未就绪|IPC pipe is not present)",
                    RegexOption.IGNORE_CASE).containsMatchIn(error.optString("message"))
                return Receipt(State.NOT_SENT, if (desktop) "消息未发送。请在电脑上修复 Codex 直连后重试。"
                    else "目标 Agent 暂未就绪，消息未发送。")
            }
        }
        if (http in setOf(400, 401, 403, 404, 413) && body.opt("uncertain") != true &&
            delivery == null && error?.opt("commitState") != "unknown" &&
            (status == "failed" || status == null)) {
            return Receipt(State.NOT_SENT, when (http) {
                401, 403 -> "请检查这台电脑的登录和访问权限。"
                404 -> "未找到会话或发送服务，请刷新会话列表。"
                413 -> "消息或附件过大，请缩小后再发送。"
                else -> "消息未发送，请检查会话和附件。"
            })
        }
        return lookup(target, deliveryId, request)
    }

    /** Automatic verification is read-only. A missing record can race the original POST. */
    fun lookup(target: MobileThreadTarget, deliveryId: String, request: ThreadRequest) =
        receipt(target, deliveryId, request, reconcile = false)

    /** Explicit verification can ask the original owner to check native evidence without re-sending. */
    fun check(target: MobileThreadTarget, deliveryId: String, request: ThreadRequest) =
        receipt(target, deliveryId, request, reconcile = true)

    private fun receipt(target: MobileThreadTarget, deliveryId: String, request: ThreadRequest,
                        reconcile: Boolean): Receipt {
        val unknown = Receipt(State.UNKNOWN)
        if (deliveryId.isBlank() || target.threadId.isBlank()) return unknown
        val path = "/api/agent/deliveries/caller/" + encode(deliveryId)
        try {
            val body = request("GET", path, null)
            val http = body.optInt("_httpStatus", 200)
            if (body.opt("uncertain") == true || body.conflictsWith(target, deliveryId)) return unknown
            if (reconcile && http == 404 && body.opt("errorCode") == "DELIVERY_NOT_RESERVED" &&
                body.opt("canSubmitSameIntent") == true) return Receipt(State.NOT_SENT)
            if (http !in 200..299 || body.optInt("code", 0) != 0) return unknown
            val data = body.optJSONObject("data") ?: return unknown
            if (data.conflictsWith(target, deliveryId) || data.optJSONObject("target")?.conflictsWith(target, deliveryId) == true) {
                return unknown
            }
            if (committed(data, target)) return Receipt(State.SENT)
            if (data.opt("state") == "prepared" && data.opt("canSubmitSameIntent") == true &&
                data.isNull("receipt") && data.optJSONObject("endpoint")?.conflictsWith(target, deliveryId) != true) {
                return Receipt(State.NOT_SENT)
            }
            if (!reconcile || data.opt("state") != "dispatching") return unknown
            val original = (data.opt("deliveryId") as? String)?.takeIf { it.isNotBlank() } ?: return unknown
            val result = request("POST", "/api/agent/deliveries/" + encode(original) + "/reconcile", JSONObject())
            if (result.optInt("_httpStatus", 200) !in 200..299) return unknown
            val confirmed = request("GET", path, null)
            val after = confirmed.optJSONObject("data") ?: return unknown
            if (confirmed.optInt("_httpStatus", 200) in 200..299 && confirmed.optInt("code", 0) == 0 &&
                !confirmed.conflictsWith(target, deliveryId) && !after.conflictsWith(target, deliveryId) &&
                after.opt("deliveryId") == original && committed(after, target)) return Receipt(State.SENT)
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (_: Exception) {
            return unknown
        }
        return unknown
    }

    private fun JSONObject.conflictsWith(target: MobileThreadTarget, deliveryId: String) =
        has("callerDeliveryId") && opt("callerDeliveryId") != deliveryId ||
            has("threadId") && opt("threadId") != target.threadId ||
            has("targetThreadId") && opt("targetThreadId") != target.threadId ||
            has("sessionId") && opt("sessionId") != target.threadId ||
            has("provider") && opt("provider") != target.provider

    private fun localUploads(baseUrl: String): Boolean {
        if (baseUrl.isBlank()) return true
        val host = runCatching { URI(baseUrl).host?.lowercase() }.getOrNull()
        return host == "localhost" || host == "127.0.0.1" || host == "[::1]" || host == "::1"
    }

    private fun committed(data: JSONObject, target: MobileThreadTarget): Boolean {
        val receipt = data.optJSONObject("receipt") ?: return false
        val endpoint = receipt.optJSONObject("endpoint") ?: return false
        return data.opt("state") == "committed" && receipt.opt("accepted") != false &&
            (!receipt.has("deliveryId") || receipt.opt("deliveryId") == data.opt("deliveryId")) &&
            endpoint.opt("sessionId") == target.threadId &&
            (!endpoint.has("provider") || endpoint.opt("provider") == target.provider)
    }

    private fun encode(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
}
