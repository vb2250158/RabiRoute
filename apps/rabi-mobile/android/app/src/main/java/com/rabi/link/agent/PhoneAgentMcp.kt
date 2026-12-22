package com.rabi.link.agent

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.util.UUID

/** Account-scoped, encrypted MCP settings. Call on a worker thread. Never return native credentials. */
internal class PhoneAgentMcp(private val storage: () -> PhoneAgentStore) {
    private val owner = storage()

    private fun checkAccount() {
        check(storage() === owner) { "PHONE_AGENT_ACCOUNT_CHANGED" }
    }

    private fun <T> access(action: (JSONArray) -> T): T = synchronized(owner) {
        checkAccount()
        try {
            action(owner.mcpRecords())
        } catch (error: PhoneAgentMcpProblem) {
            throw error
        } catch (_: Exception) {
            checkAccount()
            throw PhoneAgentMcpProblem("无法访问 MCP 配置，请检查设备解锁状态和存储空间。")
        }
    }

    private fun JSONArray.index(id: String) = (0 until length()).firstOrNull {
        getJSONObject(it).getString("id") == id
    } ?: throw PhoneAgentMcpProblem("MCP 服务已移除，请重新选择。")

    private fun visible(row: JSONObject) = JSONObject()
        .put("id", row.getString("id")).put("name", row.getString("name"))
        .put("url", row.getString("url")).put("hasToken", row.getString("token").isNotEmpty())

    fun services(): JSONArray = access { rows ->
        JSONArray().apply { for (i in 0 until rows.length()) put(visible(rows.getJSONObject(i))) }
    }

    private fun JSONObject.field(key: String): String {
        if (!has(key)) return ""
        return (opt(key) as? String)?.trim() ?: throw PhoneAgentMcpProblem("请检查 MCP 配置的字段格式。")
    }

    /** Omit token to retain it for the same endpoint. Supply an empty token to clear it. */
    fun save(input: JSONObject): JSONObject = access { rows ->
        val id = input.field("id")
        val index = if (id.isEmpty()) rows.length() else rows.index(id)
        val old = rows.optJSONObject(index)
        val name = input.field("name")
        val url = input.field("url")
        val uri = runCatching { URI(url) }.getOrNull()
        if (name.isBlank() || name.length > 120 || name.any { it.isISOControl() })
            throw PhoneAgentMcpProblem("请输入不超过 120 字的 MCP 服务名称。")
        val loopback = uri?.scheme == "http" && uri.host in setOf("127.0.0.1", "localhost")
        if (uri == null || (!uri.scheme.equals("https", true) && !loopback) ||
            uri.host.isNullOrBlank() || uri.port == 0 || uri.port > 65535 ||
            uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null)
            throw PhoneAgentMcpProblem("请填写完整的 HTTPS 服务地址，去掉账号、查询参数和片段。")
        val prior = old?.getString("token").orEmpty()
        if (prior.isNotEmpty() && old?.getString("url") != url && !input.has("token"))
            throw PhoneAgentMcpProblem("更换 MCP 地址后，请重新填写或清除令牌。")
        val token = if (input.has("token")) input.field("token") else prior
        if (token.isNotEmpty()) {
            if (loopback) throw PhoneAgentMcpProblem("携带令牌的 MCP 服务需要 HTTPS 地址。")
            if (token.any { it !in '!'..'~' }) throw PhoneAgentMcpProblem("请只填写令牌本身，不含空格、换行或 Bearer 前缀。")
        }
        if (listOf(name, url, uri.path).any { it.exposesToken(token) || it.exposesToken(prior) })
            throw PhoneAgentMcpProblem("请只在令牌栏填写 MCP 令牌。")
        val row = JSONObject().put("id", id.ifEmpty { UUID.randomUUID().toString() })
            .put("name", name).put("url", url).put("token", token)
        rows.put(index, row)
        checkAccount()
        owner.saveMcpRecords(rows)
        visible(row)
    }

    fun remove(id: String) = access { rows ->
        rows.remove(rows.index(id))
        checkAccount()
        owner.saveMcpRecords(rows)
    }

    private fun service(id: String) = access { it.getJSONObject(it.index(id)) }

    private fun transport(row: JSONObject) =
        PhoneAgentMcpTransport(row.getString("url"), row.getString("token"), ::checkAccount)

    /** A read-only probe. The UI receives tool schemas, never arbitrary server instructions. */
    fun probe(id: String): JSONArray = transport(service(id)).tools()

    /** Only the Agent's permission-checked tool dispatcher may call this. Never expose it to JavaScript. */
    fun call(id: String, name: String, arguments: JSONObject): JSONObject {
        val selected = service(id)
        return transport(selected).call(name, arguments) {
            // Discovery can span several network requests. A removed or edited service revokes this invocation.
            val latest = service(id)
            if (listOf("name","url","token").any { latest.getString(it) != selected.getString(it) })
                throw PhoneAgentMcpProblem("MCP 配置已变更，请重新确认工具。")
        }
    }
}

internal class PhoneAgentMcpProblem(message: String) : IllegalArgumentException(message)

internal fun String.exposesToken(token: String) = token.isNotEmpty() &&
    (this == token || token.length >= 8 && contains(token) || contains("Bearer $token", ignoreCase = true))
