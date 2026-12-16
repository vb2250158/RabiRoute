package com.rabi.link.models

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.URL
import java.security.cert.Certificate
import javax.crypto.KeyGenerator
import javax.net.ssl.HttpsURLConnection

class PhoneSpeechTest {
    @get:Rule val folder = TemporaryFolder()
    private val key = KeyGenerator.getInstance("AES").generateKey()
    private val credential = "fixture-key-local-voice"
    private val sent = mutableListOf<Exchange>()
    private var status = 200
    private var reply = """{"text":"识别结果","diagnostics":"private provider data"}""".toByteArray()
    private val store by lazy {
        PhoneModelStore(File(folder.root, "models.bin"), { key }) { url ->
            Exchange(url, status, reply).also { sent.add(it) }
        }
    }
    private class Exchange(url: URL, private val code: Int, private val payload: ByteArray) : HttpsURLConnection(url) {
        val body = ByteArrayOutputStream()
        val expectedSize get() = fixedContentLength
        var closed = false
        override fun connect() {}
        override fun disconnect() { closed = true }
        override fun usingProxy() = false
        override fun getResponseCode() = code
        override fun getOutputStream() = body
        override fun getInputStream(): java.io.InputStream = java.io.ByteArrayInputStream(payload)
        override fun getCipherSuite() = "test"
        override fun getLocalCertificates(): Array<Certificate>? = null
        override fun getServerCertificates(): Array<Certificate> = emptyArray()
    }

    private fun item(kind: String, name: String) = JSONObject().put("category", kind).put("model", name)
    private fun service(host: String = "fixture.invalid") = JSONObject().put("protocol", "chat")
        .put("name", "示例服务").put("endpoint", "https://$host/v1/chat/completions")
        .put("model", "chat").put("apiKey", credential)
        .put("models", JSONArray().put(item("llm", "chat")).put(item("asr", "hear")).put(item("tts", "read")))
    private fun id(index: Int) = store.speech.models().getJSONObject(index).getString("id")
    private val wav = ByteArray(144).apply { "RIFF".toByteArray().copyInto(this); "WAVE".toByteArray().copyInto(this, 8) }
    private fun recognize(selected: String) = store.speech.transcribe(selected, wav.inputStream(), wav.size.toLong())
    private fun rejected(code: String, action: () -> Unit) {
        val error = assertThrows(IllegalStateException::class.java) { action() }
        assertEquals(code, error.message)
        assertNull(error.cause)
    }

    @Test fun modelIdentityIsPerServiceAndDoesNotExposePrivateFields() {
        val first = store.save(service())
        store.save(service("second.invalid").put("name", "另一个服务"))
        val list = store.speech.models()
        assertEquals(4, list.length())
        assertEquals("asr", list.getJSONObject(0).getString("capability"))
        assertEquals("示例服务", list.getJSONObject(0).getString("service"))
        assertEquals("tts", list.getJSONObject(1).getString("capability"))
        assertFalse(list.toString().contains(credential))
        assertFalse(list.toString().contains("invalid"))
        val selected = id(0)
        assertNotEquals(selected, id(2))
        assertFalse(store.speech.available("tts", selected))
        val edit = service().put("id", first.getString("id")).put("name", "重命名").put("apiKey", "rotated-fixture-only")
        store.save(edit)
        assertEquals(selected, id(0))
        recognize(selected)
        assertEquals("Bearer rotated-fixture-only", sent.single().getRequestProperty("Authorization"))
        store.save(edit.put("endpoint", "https://moved.invalid/v1/chat/completions"))
        assertFalse(store.speech.available("asr", selected))
        rejected("PHONE_MODEL_MISSING") { recognize(selected) }
        val updated = id(0)
        store.remove(first.getString("id"))
        rejected("PHONE_MODEL_MISSING") { recognize(updated) }
        assertEquals(1, sent.size)
    }

    @Test fun multipartSpeechCarriesOnlyModelAndWaveAndReturnsOnlyText() {
        store.save(service())
        val result = recognize(id(0))
        assertEquals("识别结果", result.getString("text"))
        assertEquals(1, result.length())
        val request = sent.single()
        assertEquals("https://fixture.invalid/v1/audio/transcriptions", request.url.toString())
        assertEquals("POST", request.requestMethod)
        assertEquals("Bearer $credential", request.getRequestProperty("Authorization"))
        assertTrue(request.getRequestProperty("Content-Type").startsWith("multipart/form-data; boundary="))
        assertFalse(request.instanceFollowRedirects)
        assertTrue(request.closed)
        assertEquals(request.expectedSize, request.body.size())
        val payload = request.body.toString("UTF-8")
        assertTrue(payload.contains("name=\"model\"\r\n\r\nhear\r\n"))
        assertTrue(payload.contains("audio/wav\r\n\r\nRIFF"))
        assertFalse(payload.contains(credential))
        assertFalse(payload.contains("session"))
    }

    @Test fun customEndpointsAreExactAndBadResponsesNeverReachTheWebView() {
        store.save(item("asr", "hear").put("protocol", "custom").put("endpoint", "https://example.invalid/speech/asr")
            .put("apiKey", credential).put("name", "自定义"))
        val selected = id(0)
        recognize(selected)
        assertEquals("/speech/asr", sent.single().url.path)
        reply = JSONObject().put("text", "echo $credential").toString().toByteArray()
        rejected("PHONE_MODEL_RESPONSE") { recognize(selected) }
        for ((code, reason) in listOf(302 to "UNSUPPORTED", 403 to "DENIED", 429 to "QUOTA", 503 to "REQUEST")) {
            status = code
            rejected("PHONE_MODEL_$reason") { recognize(selected) }
        }
        assertTrue(sent.all { it.closed && !it.instanceFollowRedirects })
        assertEquals(6, sent.size)
    }

    @Test fun responsesServiceCanPlayMp3OrWaveAndRejectsNonAudio() {
        store.save(service().put("protocol", "responses").put("endpoint", "https://fixture.invalid/api/v1/responses"))
        val selected = id(1)
        reply = "ID3fixture".toByteArray()
        assertArrayEquals(reply, store.speech.synthesize(selected, "一句话"))
        val request = sent.single()
        assertEquals("/api/v1/audio/speech", request.url.path)
        val body = JSONObject(request.body.toString("UTF-8"))
        assertEquals("read", body.getString("model"))
        assertEquals("一句话", body.getString("input"))
        assertEquals("mp3", body.getString("response_format"))
        assertFalse(body.has("machine"))
        reply = wav
        assertArrayEquals(reply, store.speech.synthesize(selected, "再次朗读"))
        reply = """{"audio":"https://example.invalid/other"}""".toByteArray()
        rejected("PHONE_MODEL_RESPONSE") { store.speech.synthesize(selected, "不可播放") }
        assertEquals(3, sent.size)
    }

    @Test fun regionalSpeechUsesInlineHexAndNeverFollowsReturnedLinks() {
        store.save(service("api.minimax.io"))
        assertFalse(store.speech.available("asr", id(0)))
        val selected = id(1)
        reply = """{"base_resp":{"status_code":0},"data":{"audio":"49443300"}}""".toByteArray()
        assertArrayEquals(byteArrayOf(73,68,51,0), store.speech.synthesize(selected, "测试"))
        assertEquals("https://api.minimax.io/v1/t2a_v2", sent.single().url.toString())
        assertEquals("hex", JSONObject(sent.single().body.toString("UTF-8")).getString("output_format"))
        reply = """{"data":{"audio":"https://example.invalid/secret"}}""".toByteArray()
        rejected("PHONE_MODEL_RESPONSE") { store.speech.synthesize(selected, "测试") }
        assertEquals(2, sent.size)
    }

    @Test fun agentUsesTheChosenServiceAndSystemPersonaWithoutLeakingSecrets() {
        store.save(service())
        val options = store.agentModels()
        assertEquals(1, options.length())
        assertFalse(options.toString().contains(credential))
        assertFalse(options.toString().contains("fixture.invalid"))
        reply = """{"choices":[{"message":{"content":"完成"}}]}""".toByteArray()
        val selected = options.getJSONObject(0).getString("id")
        assertEquals("完成",store.runAgent(selected,"示例人格","请回答"))
        val rows = JSONObject(sent.single().body.toString("UTF-8")).getJSONArray("messages")
        assertEquals("system",rows.getJSONObject(0).getString("role"))
        assertEquals("示例人格",rows.getJSONObject(0).getString("content"))
        assertEquals("user",rows.getJSONObject(1).getString("role"))
        assertEquals("请回答",rows.getJSONObject(1).getString("content"))
        val row = store.list().getJSONObject(0)
        store.save(service("moved.invalid").put("id",row.getString("id")))
        rejected("PHONE_AGENT_MODEL_MISSING") { store.runAgent(selected,"旧人格","请回答") }
        assertEquals(1,sent.size)
    }

    @Test fun onlyBoundedSpeechEstimatesAreAvailableToTheCurrentTurn() {
        store.save(service())
        reply = """{"text":"一段语音","additions":{"emotion":"happy","emotion_vector":[0.3,0.7],"speaker_id":"private","secret":"ignored"}}""".toByteArray()
        val estimates = recognize(id(0)).getJSONObject("additions")
        assertEquals("happy", estimates.getString("emotion"))
        assertEquals(2, estimates.getJSONArray("emotion_vector").length())
        assertFalse(estimates.has("speaker_id"))
        assertFalse(estimates.has("secret"))
        reply = """{"text":"测试","additions":{"emotion_vector":[1,"invalid"]}}""".toByteArray()
        assertFalse(recognize(id(0)).has("additions"))
    }

    @Test fun unsupportedProtocolsAreListedButCannotMakeRequests() {
        store.save(service().put("protocol","anthropic").put("endpoint","https://fixture.invalid/v1/messages"))
        assertFalse(store.speech.models().getJSONObject(0).getBoolean("available"))
        rejected("PHONE_MODEL_UNSUPPORTED") { recognize(id(0)) }
        rejected("PHONE_MODEL_MISSING") { recognize(id(1)) }
        assertTrue(sent.isEmpty())
    }
}
