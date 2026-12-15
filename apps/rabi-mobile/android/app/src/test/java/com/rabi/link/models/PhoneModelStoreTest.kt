package com.rabi.link.models

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.URL
import java.security.cert.Certificate
import java.util.concurrent.Executors
import javax.crypto.KeyGenerator
import javax.net.ssl.HttpsURLConnection

class PhoneModelStoreTest {
    @get:Rule val folder = TemporaryFolder()
    private val file get() = File(folder.root, "models.bin")
    private val key = KeyGenerator.getInstance("AES").generateKey()
    private val credential = "fixture-secret"
    private val endpoint = "https://fixture.invalid/v1/model"
    private val sent = mutableListOf<Exchange>()
    private var status = 200
    private var reply = """{"choices":[{"message":{"content":"回复"}}]}"""

    private class Exchange(url: URL, val code: Int, val reply: String) : HttpsURLConnection(url) {
        val bytes = ByteArrayOutputStream()
        val body get() = JSONObject(bytes.toString("UTF-8"))
        var closed = false
        override fun connect() {}
        override fun disconnect() { closed = true }
        override fun usingProxy() = false
        override fun getResponseCode() = code
        override fun getOutputStream() = bytes
        override fun getInputStream() = reply.byteInputStream()
        override fun getCipherSuite() = "test"
        override fun getLocalCertificates(): Array<Certificate>? = null
        override fun getServerCertificates(): Array<Certificate> = emptyArray()
    }

    private fun store() = PhoneModelStore(file, { key }) { url ->
        Exchange(url, status, reply).also { sent.add(it) }
    }

    private fun input(protocol: String = "chat") = JSONObject()
        .put("name", "测试服务").put("endpoint", endpoint).put("model", "sample-model")
        .put("protocol", protocol).put("apiKey", credential)

    private fun rejected(action: () -> Unit) {
        val problem = assertThrows(IllegalArgumentException::class.java) { action() }
        assertFalse(problem.message.orEmpty().contains(credential))
        assertNull(problem.cause)
    }

    @Test fun encryptedStorageAndPublicReadbackSurviveFreshInstances() {
        val row = store().save(input().put("unknown", credential))
        assertEquals(5, row.length())
        assertFalse(row.has("apiKey"))
        assertFalse(row.has("unknown"))
        assertFalse(file.readText().contains(credential))
        assertFalse(file.readText().contains("sample-model"))
        val list = store().list()
        assertEquals(row.getString("id"), list.getJSONObject(0).getString("id"))
        assertFalse(list.toString().contains(credential))
        val id = row.getString("id")
        store().save(row.put("name", "改名").put("apiKey", ""))
        assertEquals("改名", store().list().getJSONObject(0).getString("name"))
        assertEquals("回复", store().ask(id, "你好"))
        assertEquals("Bearer $credential", sent.single().getRequestProperty("Authorization"))
        store().remove(id)
        assertEquals(0, store().list().length())
        rejected { store().ask(id, "hello") }
        rejected { store().save(row.put("apiKey", credential)) }
        assertEquals(1, sent.size)
    }

    @Test fun concurrentAddsDoNotOverwriteEachOtherAndTamperingFailsClosed() {
        val pool = Executors.newFixedThreadPool(4)
        try {
            val saved = (1..10).map { pool.submit<String> { store().save(input().put("name", "服务$it")).getString("id") } }
            assertEquals(10, saved.map { it.get() }.distinct().size)
        } finally { pool.shutdownNow() }
        assertEquals(10, store().list().length())
        val bytes = file.readBytes()
        bytes[bytes.lastIndex] = (bytes.last().toInt() xor 1).toByte()
        file.writeBytes(bytes)
        rejected { store().list() }
        rejected { store().save(input()) }
        assertArrayEquals(bytes, file.readBytes())
    }

    @Test fun onlyExplicitNewKeysCanMoveAcrossDestinationsOrProtocols() {
        val store = store()
        rejected { store.save(input().put("apiKey", "")) }
        rejected { store.save(input().put("apiKey", "$credential\r\nheader")) }
        rejected { store.save(input("other")) }
        for (bad in listOf("http://fixture.invalid/model", "https://user:pass@fixture.invalid/model",
            "$endpoint?token=$credential", "$endpoint#$credential", "$endpoint/$credential", "https://fixture.invalid")) {
            rejected { store.save(input().put("endpoint", bad)) }
        }
        val row = store.save(input())
        val id = row.getString("id")
        rejected { store.save(row.put("protocol", "responses")) }
        rejected { store.save(row.put("protocol", "chat").put("endpoint", "$endpoint/new")) }
        assertEquals(endpoint, store.list().getJSONObject(0).getString("endpoint"))
        store.save(row.put("apiKey", "replacement"))
        store.ask(id, "hello")
        assertEquals("$endpoint/new", sent.single().url.toString())
        assertEquals("Bearer replacement", sent.single().getRequestProperty("Authorization"))
    }

    @Test fun protocolsUseTheirOwnHeadersAndOnlyReturnAnswerText() {
        val store = store()
        val prompt = "测试问题"
        for (protocol in listOf("chat", "anthropic", "responses")) {
            val id = store.save(input(protocol)).getString("id")
            reply = when (protocol) {
                "anthropic" -> """{"content":[{"type":"thinking","text":"hidden"},{"type":"text","text":"回复"}]}"""
                "responses" -> """{"output":[{"type":"reasoning"},{"type":"message","content":[{"type":"output_text","text":"回"},{"type":"output_text","text":"复"}]}]}"""
                else -> """{"choices":[{"message":{"content":"回复"}}]}"""
            }
            assertEquals("回复", store.ask(id, prompt))
            val request = sent.last()
            assertTrue(request.closed)
            assertFalse(request.instanceFollowRedirects)
            assertFalse(request.useCaches)
            assertEquals("POST", request.requestMethod)
            assertEquals(endpoint, request.url.toString())
            assertFalse(request.body.toString().contains(credential))
            assertEquals("sample-model", request.body.getString("model"))
            if (protocol == "anthropic") {
                assertEquals(credential, request.getRequestProperty("x-api-key"))
                assertNotNull(request.getRequestProperty("anthropic-version"))
                assertNull(request.getRequestProperty("Authorization"))
                assertTrue(request.body.getInt("max_tokens") > 0)
            } else {
                assertEquals("Bearer $credential", request.getRequestProperty("Authorization"))
                assertNull(request.getRequestProperty("x-api-key"))
            }
            if (protocol == "responses") {
                assertEquals(prompt, request.body.getString("input"))
                assertFalse(request.body.getBoolean("store"))
                assertFalse(request.body.has("messages"))
            } else {
                val message = request.body.getJSONArray("messages").getJSONObject(0)
                assertEquals("user", message.getString("role"))
                assertEquals(prompt, message.getString("content"))
            }
        }
    }

    @Test fun shortTestKeyDoesNotHideOrdinaryWords() {
        val store = store()
        val id = store.save(input().put("apiKey", "a")).getString("id")
        reply = """{"choices":[{"message":{"content":"a cat"}}]}"""
        assertEquals("a cat", store.ask(id, "hello"))
        reply = """{"choices":[{"message":{"content":"Bearer a"}}]}"""
        rejected { store.ask(id, "hello") }
    }

    @Test fun noRedirectionOrSecretDisclosureViaFailuresOrEchoes() {
        val store = store()
        val id = store.save(input()).getString("id")
        rejected { store.ask(id, " ") }
        assertTrue(sent.isEmpty())
        reply = """{"choices":[{"message":{"content":"$credential"}}]}"""
        for (code in listOf(301, 307, 401, 429, 500, 200)) {
            status = code
            rejected { store.ask(id, "hello") }
        }
        assertEquals(6, sent.size)
        assertTrue(sent.all { !it.instanceFollowRedirects && it.closed })
        reply = """{"error":{"message":"$credential"}}"""
        rejected { store.ask(id, "hello") }
        reply = "invalid $credential"
        rejected { store.ask(id, "hello") }
        reply = "x".repeat(2 * 1024 * 1024 + 1)
        rejected { store.ask(id, "hello") }
        val broken = PhoneModelStore(file, { key }) { throw IllegalArgumentException(credential) }
        rejected { broken.ask(id, "hello") }
    }
}
