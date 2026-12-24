package com.rabi.link

import com.rabi.link.MobilePersonaCatalog.Companion.segment
import com.rabi.link.MobilePersonaCatalog.Companion.text
import org.json.JSONObject
import org.json.JSONTokener
import java.util.UUID
import java.util.concurrent.CancellationException

/** A tap confirms one revision on one explicit device. Opening the definition never runs it. */
internal class MobileShortcutRun(
    private val role: String,
    private val entry: MobilePersonaCatalog.Entry,
    private val request: (String, String, JSONObject?, String?) -> JSONObject,
    private val pending: () -> String?,
    private val remember: (String?) -> Unit
) {
    data class Device(val name: String, val target: JSONObject)
    data class Field(val name: String, val label: String, val type: String, val initial: String?)
    data class Receipt(val id: String, val state: String, val confirmed: Boolean) {
        val terminal get() = state in setOf("failed", "cancelled", "succeeded")
    }

    private val revision = entry.raw.getString("revision")
    private val runs = "/api/roles/" + segment(role) + "/shortcuts/" + segment(entry.id) + "/runs"

    fun devices(): List<Device> {
        val array = request("/api/device-control/targets", "GET", null, null)
            .getJSONObject("data").getJSONArray("targets")
        return (0 until array.length()).mapNotNull { i ->
            val item = array.optJSONObject(i) ?: return@mapNotNull null
            if (item.opt("online") != true) return@mapNotNull null
            val target = item.optJSONObject("target") ?: return@mapNotNull null
            val name = item.text("name").takeIf(String::isNotBlank) ?: return@mapNotNull null
            val identifier = when (target.text("kind")) {
                "computer" -> target.text("instanceId")
                "phone" -> target.text("deviceId")
                "android-display" -> target.text("bridgeId")
                else -> return@mapNotNull null
            }
            if (identifier.isBlank()) return@mapNotNull null
            Device("$name · $identifier", target)
        }
    }

    fun fields(): List<Field> {
        val params = entry.raw.getJSONObject("executable").optJSONArray("parameters") ?: return emptyList()
        return List(params.length()) { index ->
            val param = params.getJSONObject(index)
            val name = param.getString("name")
            val type = param.getString("type")
            val value = when {
                !param.has("default") -> null
                type == "json" && param.get("default") is String -> JSONObject.quote(param.getString("default"))
                else -> param.get("default").toString()
            }
            Field(name, param.text("label").ifBlank { name }, type, value)
        }
    }

    fun parameters(values: Map<Field, String>): JSONObject {
        val result = JSONObject()
        for ((field, input) in values) {
            if (field.initial == input) continue
            val value: Any? = when (field.type) {
                "string" -> input
                "number" -> input.toDoubleOrNull()?.takeIf { it.isFinite() }
                "boolean" -> input.trim().toBooleanStrictOrNull()
                "json" -> runCatching {
                    val parser = JSONTokener(input)
                    val next = parser.nextValue()
                    next.takeIf { parser.nextClean() == 0.toChar() }
                }.getOrNull()
                else -> null
            }
            if (value == null || (field.initial == null && input.isBlank()))
                throw MobilePageFailure("请检查「${field.label}」的值。")
            result.put(field.name, value)
        }
        return result
    }

    /** Only reads the saved execution ID. A missing reply cannot start a second run. */
    fun check(): Receipt? {
        val id = pending() ?: return null
        return parse(request("$runs/" + segment(id), "GET", null, null), id)
    }

    fun start(device: Device, values: JSONObject): Receipt {
        check()?.let { return it }
        val id = UUID.randomUUID().toString()
        val payload = JSONObject().put("target", device.target).put("revision", revision).put("executionId", id)
        if (values.length() != 0) payload.put("parameters", values)
        if (payload.toString().toByteArray().size > 8192) throw MobilePageFailure("参数过长，请缩短后重试。")
        remember(id)
        return try {
            parse(request(runs, "POST", payload, id), id)
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (error: Exception) {
            if (error is MobilePageFailure && !error.uncertain && error.status in setOf(400, 401, 403, 404, 412, 413)) {
                if (pending() == id) remember(null)
                throw error
            }
            try {
                check() ?: throw unconfirmed()
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (_: Exception) {
                throw unconfirmed()
            }
        }
    }

    private fun parse(envelope: JSONObject, id: String): Receipt {
        val value = envelope.optJSONObject("data") ?: throw unconfirmed()
        if (value.opt("executionId") != id || value.opt("roleId") != role || value.opt("shortcutId") != entry.id)
            throw unconfirmed()
        val receipt = Receipt(id, value.text("state"), value.optBoolean("completionConfirmed"))
        if (receipt.terminal && pending() == id) remember(null)
        return receipt
    }

    private fun unconfirmed() = MobilePageFailure("执行结果待确认，请打开原快捷操作核对记录。", uncertain = true)
}
