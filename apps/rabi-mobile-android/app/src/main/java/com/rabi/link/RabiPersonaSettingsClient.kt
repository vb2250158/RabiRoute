package com.rabi.link

import android.net.Uri
import com.rabiroute.sdk.RabiLinkManagerHttpTransport
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal class RabiPersonaSettingsClient(
    val roleId: String,
    private val connection: RabiLinkRelayConfig,
    private val transport: RabiLinkManagerHttpTransport,
    findComputer: () -> RabiLinkPc,
) {
    enum class Field(val path: String, val method: String) {
        KEYWORDS("configuration", "PATCH"),
        DOCUMENT("document", "PUT"),
    }

    data class Snapshot(val revision: String, val text: String, val archived: Boolean)
    class Rejected(val status: Int, message: String) : IllegalStateException(message)

    class Save(val field: Field, revision: String, text: String) {
        val operationId: String = UUID.randomUUID().toString()
        val payload: ByteArray = JSONObject().put("expectedRevision", revision).apply {
            when (field) {
                Field.KEYWORDS -> put("config", JSONObject().put("speechTriggerKeywords",
                    JSONArray(text.lineSequence().map(String::trim).filter(String::isNotEmpty).toList())))
                Field.DOCUMENT -> put("document", text)
            }
        }.toString().toByteArray(Charsets.UTF_8)
    }

    private val computer by lazy(findComputer)
    private val rolePath = "/api/roles/${Uri.encode(roleId)}"

    fun read(field: Field): Snapshot = snapshot(field, request(field, "GET", null))

    fun save(change: Save): Snapshot = snapshot(change.field, request(change.field, change.field.method, change))

    private fun request(field: Field, method: String, change: Save?): JSONObject {
        val target = computer
        val headers = if (change == null) mapOf("accept" to "application/json") else mapOf(
            "accept" to "application/json",
            "content-type" to "application/json",
            "idempotency-key" to change.operationId,
        )
        val reply = transport.request(connection.baseUrl, connection.token, target, method,
            "$rolePath/${field.path}", headers, change?.payload ?: ByteArray(0))
        val body = runCatching { JSONObject(reply.body.toString(Charsets.UTF_8)) }.getOrNull()
        if (reply.statusCode !in 200..299) {
            val message = body?.optString("message").orEmpty().ifBlank { "角色电脑返回 HTTP ${reply.statusCode}。" }
            if (change != null && (body?.optBoolean("uncertain") == true || body?.optString("mutationOutcome") == "unknown"
                    || (reply.statusCode >= 500 && body?.optString("mutationOutcome") != "not_started"))) {
                error(message)
            }
            throw Rejected(reply.statusCode, message)
        }
        check(body != null && body.optInt("code", -1) == 0) { "角色电脑返回了无法识别的结果。" }
        if (change != null) {
            check(body.optString("operationId") == change.operationId && body.optString("state") == "committed") {
                "角色电脑尚未确认原保存操作。"
            }
        }
        return body.getJSONObject("data")
    }

    private fun snapshot(field: Field, data: JSONObject): Snapshot {
        check(data.getString("roleId") == roleId) { "角色电脑返回了不同的角色。" }
        val value = when (field) {
            Field.KEYWORDS -> data.getJSONObject("config").optJSONArray("speechTriggerKeywords")?.let { keywords ->
                (0 until keywords.length()).joinToString("\n") { keywords.getString(it) }
            }.orEmpty()
            Field.DOCUMENT -> data.getString("document")
        }
        return Snapshot(data.getString("revision"), value, !data.isNull("archivedAt"))
    }
}
