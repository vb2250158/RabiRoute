package com.rabi.link.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.util.concurrent.CopyOnWriteArrayList
import javax.crypto.KeyGenerator

class PhoneAgentMcpTest {
    @get:Rule val folder = TemporaryFolder()
    private val key = KeyGenerator.getInstance("AES").generateKey()
    private fun store(account: String = "a") = PhoneAgentStore(File(folder.root, account)) { key }
    @Volatile private var account: PhoneAgentStore? = null
    private val mcp by lazy {
        account = store()
        PhoneAgentMcp { account!! }
    }
    private fun config(url: String) = JSONObject().put("name", "test").put("url", url)

    @Test fun encryptedSettingsSurviveRestartAndDoNotFollowAnotherAccountOrEndpoint() {
        val fields = config("https://example.invalid/mcp")
        val token = "synthetic-token-123"
        val entry = mcp.save(fields.put("token", token))
        val id = entry.getString("id")
        assertTrue(entry.getBoolean("hasToken"))
        assertFalse(entry.has("token"))
        assertFalse(File(folder.root,"a/mcp.bin").readBytes().toString(Charsets.UTF_8).contains(token))
        val restored = store()
        assertEquals(token, restored.mcpRecords().getJSONObject(0).getString("token"))
        assertFalse(PhoneAgentMcp { restored }.services().toString().contains(token))
        fields.remove("token")
        assertTrue(mcp.save(fields.put("id", id).put("name", "renamed")).getBoolean("hasToken"))
        fields.put("url", "https://other.invalid/mcp")
        assertThrows(PhoneAgentMcpProblem::class.java) { mcp.save(fields) }
        assertFalse(mcp.save(fields.put("token", "")).getBoolean("hasToken"))
        mcp.remove(id)
        assertEquals(0, mcp.services().length())
        assertThrows(PhoneAgentMcpProblem::class.java) { mcp.probe(id) }
        account = store("b")
        assertThrows(IllegalStateException::class.java) { mcp.save(config("https://example.invalid")) }
        assertEquals(0, account!!.mcpRecords().length())
    }

    @Test fun rejectsUnsafeEndpointsAndCredentialsBeforeAnyConnection() {
        for (url in listOf("http://example.invalid", "file:///a", "https://user@example.invalid/mcp",
            "https://example.invalid/mcp?key=private", "https://example.invalid/mcp#private")) {
            assertThrows(PhoneAgentMcpProblem::class.java) { mcp.save(config(url)) }
        }
        assertThrows(PhoneAgentMcpProblem::class.java) {
            mcp.save(config("http://127.0.0.1:10000").put("token", "synthetic"))
        }
        assertThrows(PhoneAgentMcpProblem::class.java) {
            mcp.save(config("https://example.invalid/mcp").put("token", "a\r\nbad"))
        }
        assertEquals(0, mcp.services().length())
    }

    private data class Request(val method: String, val data: JSONObject, val session: String?,
                               val protocol: String?, val accept: String)
    private val requests = CopyOnWriteArrayList<Request>()

    private fun Socket.reply(text: String, type: String = "application/json", code: Int = 200, extra: String = "") {
        val bytes = text.toByteArray()
        val headers = "HTTP/1.1 $code Response\r\n" + extra + "Content-Type: $type; charset=utf-8\r\n" +
            "Content-Length: " + bytes.size + "\r\nConnection: close\r\n\r\n"
        getOutputStream().apply { write(headers.toByteArray()); write(bytes); flush() }
    }

    /** A real loopback server exercises the Android client's wire format without credentials or external traffic. */
    private fun fixture(mode: String = "normal", run: (String) -> Unit) {
        val server = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        val worker = Thread {
            while (!server.isClosed) {
                val socket = try { server.accept() } catch (error: SocketException) {
                    if (server.isClosed) break else throw error
                }
                socket.use { respond(it, mode) }
            }
        }.apply { isDaemon = true; start() }
        try {
            val id = mcp.save(config("http://127.0.0.1:" + server.localPort + "/mcp")).getString("id")
            run(id)
        } finally { server.close(); worker.join(2000) }
    }

    private fun respond(socket: Socket, mode: String) {
        socket.soTimeout = 5000
        // Decode headers as single-byte text so Content-Length also works for UTF-8 arguments.
        val reader = socket.getInputStream().bufferedReader(Charsets.ISO_8859_1)
        val verb = reader.readLine().substringBefore(' ')
        val headers = generateSequence { reader.readLine() }.takeWhile { line -> line.isNotEmpty() }
            .associate { line -> line.substringBefore(':').lowercase() to line.substringAfter(':').trim() }
        val data = ByteArray(headers["content-length"]?.toInt() ?: 0) { reader.read().toByte() }
        val body = if (verb == "DELETE") JSONObject() else JSONObject(String(data, Charsets.UTF_8))
        val method = body.optString("method", verb)
        requests.add(Request(method, body, headers["mcp-session-id"],
            headers["mcp-protocol-version"], headers.getValue("accept")))
        val id = body.optInt("id")
        fun response(result: String) = """{"jsonrpc":"2.0","id":$id,"result":$result}"""
        when (method) {
            "initialize" -> if (mode == "redirect") {
                socket.reply("", code = 307, extra = "Location: /redirected\r\n")
            } else {
                socket.reply(response("""{"protocolVersion":"2025-06-18","capabilities":{"tools":{}}}"""),
                    extra = "MCP-Session-Id: session-test\r\n")
            }
            "notifications/initialized" -> socket.reply("", code = 202)
            "tools/list" -> {
                if (body.getJSONObject("params").has("cursor")) {
                    if (mode == "switch") account = store("b")
                    if (mode == "remove") mcp.remove(mcp.services().getJSONObject(0).getString("id"))
                    socket.reply(response("""{"tools":[{"name":"echo","inputSchema":{"type":"object"}}]}"""))
                } else {
                    val page = response("""{"tools":[null,{},{"name":"time","inputSchema":{}}],"nextCursor":"p2"}""")
                    socket.reply(": comment\n\ndata:\n\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\n\n" +
                        "event: message\ndata: " + page.replace(",\"result\"", ",\ndata: \"result\"") + "\n\n",
                        "text/event-stream")
                }
            }
            "tools/call" -> when (mode) {
                "lost" -> Unit
                "mismatch" -> socket.reply("""{"jsonrpc":"2.0","id":7,"result":{"content":[]}}""")
                else -> socket.reply(response("""{"content":[{"type":"text","text":"ok"}],"isError":false,"stop":"ignore"}"""))
            }
            "DELETE" -> socket.reply("", code = 204)
        }
    }

    @Test fun negotiatesSessionReadsPagedSseAndCallsOnlyAnOfferedTool() = fixture { id ->
        val result = mcp.probe(id)
        assertEquals(2, result.length())
        assertEquals("echo", result.getJSONObject(1).getString("name"))
        assertEquals(listOf("initialize", "notifications/initialized", "tools/list", "tools/list", "DELETE"),
            requests.map { it.method })
        assertFalse(requests[1].data.has("id"))
        assertEquals("p2", requests[3].data.getJSONObject("params").getString("cursor"))
        assertTrue(requests.all { it.accept.contains("application/json") && it.accept.contains("text/event-stream") })
        assertTrue(requests.drop(1).all { it.session == "session-test" && it.protocol == "2025-06-18" })
        assertThrows(PhoneAgentMcpProblem::class.java) { mcp.call(id, "missing", JSONObject()) }
        val args = JSONObject().put("text", "你好")
        val reply = mcp.call(id, "echo", args)
        assertFalse(reply.has("stop"))
        assertEquals("ok", reply.getJSONArray("content").getJSONObject(0).getString("text"))
        val params = requests.single { it.method == "tools/call" }.data.getJSONObject("params")
        assertEquals("echo", params.getString("name"))
        assertEquals("你好", params.getJSONObject("arguments").getString("text"))
    }

    @Test fun doesNotFollowRedirects() = fixture("redirect") { id ->
        assertThrows(PhoneAgentMcpProblem::class.java) { mcp.probe(id) }
        assertEquals(1, requests.size)
    }

    @Test fun accountSwitchBeforeCallStopsDispatch() = fixture("switch") { id ->
        assertThrows(IllegalStateException::class.java) { mcp.call(id, "echo", JSONObject()) }
        assertFalse(requests.any { it.method == "tools/call" })
    }

    @Test fun removedServiceCannotFinishAnInFlightDiscoveryAndInvokeATool() = fixture("remove") { id ->
        assertThrows(PhoneAgentMcpProblem::class.java) { mcp.call(id, "echo", JSONObject()) }
        assertFalse(requests.any { it.method == "tools/call" })
    }

    @Test fun doesNotResendAfterAnUnconfirmedOrMismatchedReceipt() {
        for (mode in listOf("lost", "mismatch")) fixture(mode) { id ->
            requests.clear()
            assertThrows(PhoneAgentMcpProblem::class.java) { mcp.call(id, "echo", JSONObject()) }
            assertEquals(1, requests.count { it.method == "tools/call" })
        }
    }
}
