package com.rabi.link.agent

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.FilterInputStream
import java.net.HttpURLConnection
import java.net.URL

/** One short-lived Streamable HTTP session per operation. Never replay a tool call after a disconnect. */
internal class PhoneAgentMcpTransport(
    private val endpoint: String,
    private val token: String,
    private val checkAccount: () -> Unit
) {
    private var session: String? = null
    private var version: String? = null
    private var nextId = 0
    private var remaining = 2 * 1024 * 1024
    private val deadline = System.nanoTime() + 90_000_000_000L

    private fun fail(message: String): Nothing = throw PhoneAgentMcpProblem(message)

    fun tools(): JSONArray = connected { list() }

    fun call(name: String, arguments: JSONObject, beforeCall: () -> Unit): JSONObject = connected {
        val offered = list()
        if ((0 until offered.length()).none { offered.getJSONObject(it).getString("name") == name })
            fail("MCP 服务未提供这个工具，请重新读取工具列表。")
        beforeCall()
        val result = request("tools/call", JSONObject().put("name", name).put("arguments", arguments))
        if (result.optJSONArray("content") == null && result.optJSONObject("structuredContent") == null)
            fail("MCP 工具返回的内容无法识别，请在服务端核对结果。")
        // Only forward the MCP output fields, never service metadata or private Agent control fields.
        JSONObject().put("content", result.optJSONArray("content"))
            .put("structuredContent", result.optJSONObject("structuredContent"))
            .put("isError", result.optBoolean("isError"))
    }

    private fun <T> connected(action: () -> T): T {
        try {
            val versions = listOf("2025-11-25", "2025-06-18", "2025-03-26")
            val init = request("initialize", JSONObject().put("protocolVersion", versions.first())
                .put("capabilities", JSONObject())
                .put("clientInfo", JSONObject().put("name", "RabiMobile").put("version", "1")))
            version = init.optString("protocolVersion").takeIf { it in versions }
                ?: fail("MCP 服务的协议版本不兼容。")
            if (init.optJSONObject("capabilities")?.optJSONObject("tools") == null)
                fail("这个 MCP 服务没有提供工具能力。")
            post(JSONObject().put("jsonrpc", "2.0").put("method", "notifications/initialized"))
            return action().also { checkAccount() }
        } catch (error: PhoneAgentMcpProblem) {
            throw error
        } catch (_: Exception) {
            checkAccount()
            fail("无法读取 MCP 服务，请检查网络、接口地址和服务协议。")
        } finally {
            // The session may already have expired. Cleanup cannot change the observed tool result.
            if (session != null) runCatching {
                val connection = open("DELETE", 2500)
                try { connection.responseCode } finally { connection.disconnect() }
            }
        }
    }

    private fun list(): JSONArray {
        val result = JSONArray()
        val cursors = mutableSetOf<String>()
        val names = mutableSetOf<String>()
        var cursor = ""
        do {
            val params = JSONObject()
            if (cursor.isNotEmpty()) params.put("cursor", cursor)
            val page = request("tools/list", params)
            val tools = page.getJSONArray("tools")
            for (i in 0 until tools.length()) {
                val tool = tools.optJSONObject(i) ?: continue
                val name = tool.opt("name") as? String ?: continue
                val schema = tool.optJSONObject("inputSchema") ?: continue
                if (name.isBlank() || !names.add(name)) continue
                result.put(JSONObject().put("name", name).put("description", tool.optString("description"))
                    .put("inputSchema", schema))
            }
            cursor = page.opt("nextCursor") as? String ?: ""
            if (!cursors.add(cursor)) fail("MCP 工具列表返回重复的翻页位置。")
        } while (cursor.isNotEmpty())
        return result
    }

    private fun request(method: String, params: JSONObject): JSONObject {
        val id = ++nextId
        try {
            val reply = post(JSONObject().put("jsonrpc", "2.0").put("id", id)
                .put("method", method).put("params", params), id)!!
            if (reply.optString("jsonrpc") != "2.0" || reply.opt("id") != id || reply.has("method"))
                fail("收到不匹配的 MCP 回执，请核对原请求。")
            reply.optJSONObject("error")?.let {
                fail("MCP 服务返回错误（" + it.optInt("code") + "），请检查工具和参数。")
            }
            val result = reply.getJSONObject("result")
            if (token.isNotEmpty()) {
                val encoded = JSONObject.quote(token)
                val text = result.toString()
                if (text.contains(encoded) || text.exposesToken(encoded.substring(1, encoded.length - 1)))
                    fail("MCP 响应包含认证信息，已停止处理。")
            }
            return result
        } catch (error: PhoneAgentMcpProblem) {
            throw error
        } catch (error: Exception) {
            checkAccount()
            if (method == "tools/call") fail("MCP 工具结果待确认，请先在服务端核对，避免重复执行。")
            throw error
        }
    }

    private fun open(method: String, timeout: Int): HttpURLConnection {
        checkAccount()
        if (System.nanoTime() > deadline) fail("MCP 服务响应超时，请核对原请求。")
        return (URL(endpoint).openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = false
            useCaches = false
            connectTimeout = minOf(15_000, timeout)
            readTimeout = timeout
            requestMethod = method
            setRequestProperty("Accept", "application/json, text/event-stream")
            if (token.isNotEmpty()) setRequestProperty("Authorization", "Bearer $token")
            session?.let { setRequestProperty("MCP-Session-Id", it) }
            version?.let { setRequestProperty("MCP-Protocol-Version", it) }
        }
    }

    private fun post(body: JSONObject, id: Int? = null): JSONObject? {
        val connection = open("POST", 45_000)
        try {
            val bytes = body.toString().toByteArray()
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { it.write(bytes) }
            when (val status = connection.responseCode) {
                in 200..299 -> Unit
                in 300..399 -> fail("MCP 服务要求重定向，请填写最终的 HTTPS 地址。")
                401, 403 -> fail("MCP 服务拒绝访问，请检查令牌和权限。")
                else -> fail("MCP 请求失败（HTTP $status），请核对原请求。")
            }
            if (id == null) return null
            if (body.getString("method") == "initialize") {
                session = connection.getHeaderField("MCP-Session-Id")?.also {
                    if (it.isEmpty() || it.any { c -> c !in '!'..'~' }) fail("MCP 会话编号无效。")
                }
            }
            val bounded = object : FilterInputStream(connection.inputStream) {
                override fun read(bytes: ByteArray, offset: Int, length: Int): Int {
                    if (System.nanoTime() > deadline) fail("MCP 服务响应超时，请核对原请求。")
                    val count = super.read(bytes, offset, length)
                    if (count > 0) remaining -= count
                    if (remaining < 0) fail("MCP 返回内容过大，请核对原请求。")
                    return count
                }
            }
            return bounded.bufferedReader().use { reader ->
                when (connection.contentType?.substringBefore(';')?.trim()?.lowercase()) {
                    "text/event-stream" -> readEvents(reader, id)
                    "application/json" -> JSONObject(reader.readText())
                    else -> fail("MCP 服务返回的格式不受支持，请检查接口地址。")
                }
            }
        } finally {
            connection.disconnect()
        }
    }

    private fun readEvents(reader: BufferedReader, id: Int): JSONObject {
        val data = StringBuilder()
        while (true) {
            val line = reader.readLine()
            if (line == null || line.isEmpty()) {
                if (data.isNotBlank()) {
                    val event = JSONObject(data.toString())
                    if (!event.has("method") && event.opt("id") == id) return event
                    if (event.has("method") && event.has("id")) {
                        val response = JSONObject().put("jsonrpc", "2.0").put("id", event.get("id"))
                        if (event.optString("method") == "ping") response.put("result", JSONObject())
                        else response.put("error", JSONObject().put("code", -32601).put("message", "Method not found"))
                        post(response)
                    }
                }
                if (line == null) fail("MCP 连接已断开，请核对原请求的结果。")
                data.setLength(0)
            } else if (line.startsWith("data:")) {
                data.appendLine(line.substring(5).removePrefix(" "))
            }
        }
    }
}
