package com.rabi.link.models

import android.content.Context
import com.rabi.link.RabiLinkRelayConfig
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabiroute.sdk.RabiLinkPc
import com.rabiroute.sdk.RabiRouteSdk
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI

/** One picker session. Choosing a source must not change the phone's active computer. */
internal class PhoneModelSource(private val context: Context) {
    private val transferPath = "/api/model-services/transfer/mobile"
    private var session: RabiLinkRelayConfig? = null
    private var computers = emptyList<RabiLinkPc>()
    private var catalogPc: RabiLinkPc? = null
    private var choices = emptyList<JSONObject>()

    fun computers(): JSONArray {
        session = null
        catalogPc = null
        val relay = RabiLinkRelaySettings.load(context)
        require(relay.configured) { "请先在设置中连接 RabiLink，或返回手动添加" }
        computers = remote("无法读取电脑，请检查 RabiLink 连接") {
            RabiRouteSdk().getMobileState(relay.baseUrl, relay.token).workers.filter {
                it.online && it.id.isNotBlank() && it.guid.isNotBlank()
            }
        }
        session = relay
        return JSONArray(computers.map { JSONObject().put("id", it.id).put("name", it.name) })
    }

    private fun connection(): RabiLinkRelayConfig {
        val current = RabiLinkRelaySettings.load(context)
        require(current == session) { "连接已变化，请重新选择电脑" }
        return current
    }

    fun catalog(computerId: String): JSONArray {
        catalogPc = null
        val relay = connection()
        val pc = requireNotNull(computers.singleOrNull { it.id == computerId }) { "请重新选择在线电脑" }
        val rows = try {
            RabiManagerHttpTransport(context).use { transport ->
                val listing = transport.request(relay.baseUrl, relay.token, pc, "GET", transferPath,
                    mapOf("accept" to "application/json"), ByteArray(0))
                if (listing.statusCode == 200) phoneCatalog(listing.body, true)
                else {
                    android.util.Log.i("PhoneModels", "Transfer listing HTTP ${listing.statusCode}")
                    null
                }
            }
        } catch (error: Exception) {
            android.util.Log.i("PhoneModels", "Transfer listing unavailable: ${error.javaClass.simpleName}")
            null
        } ?: run {
            connection()
            readSettings(relay, pc)
        }
        connection()
        choices = rows
        catalogPc = pc
        return JSONArray(rows)
    }

    // Read-only device requests work with Relays that predate GUID-bound web sessions.
    // Never send the transfer POST or key material through this path.
    private fun readSettings(relay: RabiLinkRelayConfig, pc: RabiLinkPc): List<JSONObject> =
        remote("无法读取电脑的模型配置，请确认电脑在线并重新选择") {
            val transport = com.rabi.link.transport.RabiBufferedManagerTransport()
            readPhoneSettings(pc.guid) { path ->
                val response = transport.request(relay.baseUrl, relay.token, pc, "GET", path,
                    mapOf("accept" to "application/json"), ByteArray(0), null, 45_000)
                if (response.statusCode != 200) {
                    android.util.Log.w("PhoneModels", "Settings GET $path HTTP ${response.statusCode}")
                    error("Settings unavailable")
                }
                JSONObject(String(response.body, Charsets.UTF_8))
            }
        }

    fun importModel(input: JSONObject, store: PhoneModelStore): JSONObject {
        val relay = connection()
        val pc = requireNotNull(catalogPc?.takeIf { it.id == input.getString("computerId") }) { "请重新选择电脑" }
        val selected = requireNotNull(choices.singleOrNull {
            it.optBoolean("encrypted") && it.getString("id") == input.getString("id")
        }) { "请重新选择要导入的服务" }
        val model = remote("加密导入未完成，请刷新电脑上的服务后重试") {
            val transfer = PhoneModelTransfer(selected)
            RabiManagerHttpTransport(context).use { transport ->
                val response = transport.request(relay.baseUrl, relay.token, pc, "POST", transferPath,
                    mapOf("content-type" to "application/json"), transfer.request().toString().toByteArray())
                check(response.statusCode == 200)
                val document = JSONObject(String(response.body, Charsets.UTF_8))
                check(document.getInt("code") == 0)
                transfer.decrypt(document.getJSONObject("data"))
            }
        }
        connection()
        return store.save(model)
    }

    private fun <T> remote(message: String, fetch: () -> T): T = try {
        fetch()
    } catch (error: Exception) {
        android.util.Log.w("PhoneModels", "$message (${error.javaClass.simpleName})")
        throw IllegalArgumentException(message)
    }
}

internal fun readPhoneSettings(guid: String, get: (String) -> JSONObject): List<JSONObject> {
    fun identity(): Pair<String, String> {
        val meta = get("/meta")
        check(guid.isNotBlank() && meta.optString("rabiGuid") == guid)
        val health = meta.getJSONObject("health")
        check(health.optBoolean("live") && health.optString("state") in setOf("healthy", "degraded"))
        val generation = meta.getString("applicationGenerationId")
        val manager = meta.getString("managerInstanceId")
        check(generation.isNotBlank() && manager.isNotBlank())
        return generation to manager
    }
    val before = identity()
    val settings = get("/api/model-services/api-models?view=configured")
    check(identity() == before)
    return phoneCatalog(settings, false)
}

// Project just the fields the phone can display. Never serialize a Manager response to the WebView.
internal fun phoneCatalog(bytes: ByteArray, encrypted: Boolean) =
    phoneCatalog(JSONObject(String(bytes, Charsets.UTF_8)), encrypted)

private fun phoneCatalog(document: JSONObject, encrypted: Boolean): List<JSONObject> {
    check(document.getInt("code") == 0)
    val rows = document.getJSONObject("data").getJSONArray("services")
    return (0 until rows.length()).mapNotNull { i ->
        val row = rows.optJSONObject(i) ?: return@mapNotNull null
        val output = JSONObject().put("encrypted", encrypted)
        for (name in listOf("id", "name", "model", "provider")) {
            val value = row.opt(name) as? String ?: return@mapNotNull null
            if (value.isBlank()) return@mapNotNull null
            output.put(name, value)
        }
        if (!encrypted) {
            if (row.optString("kind") != "llm") return@mapNotNull null
            val endpoint = row.optString("endpoint")
            val uri = runCatching { URI(endpoint) }.getOrNull() ?: return@mapNotNull null
            if (uri.scheme != "https" || uri.host.isNullOrBlank() || uri.userInfo != null ||
                uri.query != null || uri.fragment != null) return@mapNotNull null
            output.put("endpoint", endpoint)
        }
        output
    }
}
