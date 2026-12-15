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
import java.util.ArrayDeque
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.HttpsURLConnection

class PhoneModelStoreTest {
    @get:Rule val folder = TemporaryFolder()
    private val file get() = File(folder.root, "models.bin")
    private val key = KeyGenerator.getInstance("AES").generateKey()
    private val credential = "fixture-secret"
    private val account = "fixture-account"
    private val refresh = "never-store-refresh"
    private val endpoint = "https://fixture.invalid/v1/model"
    private val sent = mutableListOf<Exchange>()
    private val queuedReplies = ArrayDeque<String>()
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
        Exchange(url, status, queuedReplies.pollFirst() ?: reply).also { sent.add(it) }
    }

    private fun input(protocol: String = "chat") = JSONObject()
        .put("name", "测试服务").put("endpoint", endpoint).put("model", "sample-model")
        .put("protocol", protocol).put("apiKey", credential)

    private fun rejected(action: () -> Unit) {
        val problem = assertThrows(IllegalArgumentException::class.java) { action() }
        for (value in listOf(credential, account, refresh)) assertFalse(problem.message.orEmpty().contains(value))
        assertNull(problem.cause)
    }

    private fun writeFixture(row: JSONObject) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        file.writeBytes(cipher.iv + cipher.doFinal(JSONArray().put(row).toString().toByteArray()))
    }

    private fun readFixture(): JSONObject {
        val bytes = file.readBytes()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, 0, 12))
        return JSONArray(String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8)).getJSONObject(0)
    }

    private fun login() = JSONObject().put("tokens", JSONObject()
        .put("account_id", account).put("access_token", credential).put("refresh_token", refresh))
        .toString().toByteArray()

    private fun stream(text: String) =
        """data: {"type":"response.output_text.delta","delta":"$text"}

data: {"type":"response.completed","response":{"status":"completed"}}

data: [DONE]
"""

    @Test fun encryptedStorageAndPublicReadbackSurviveFreshInstances() {
        val row = store().save(input().put("unknown", credential))
        assertEquals(6, row.length())
        assertEquals("llm", row.getString("category"))
        assertFalse(row.has("models"))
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

    @Test fun oldEncryptedRowsDefaultToTextAndKeepTheKeyWhenEdited() {
        writeFixture(input().put("id", "legacy"))
        val row = store().list().getJSONObject(0)
        assertEquals("llm", row.getString("category"))
        assertFalse(row.has("models"))
        assertFalse(row.has("apiKey"))
        assertEquals("回复", store().ask("legacy", "你好"))
        store().save(row.put("name", "新名称"))
        assertEquals("llm", readFixture().getString("category"))
        assertEquals("回复", store().ask("legacy", "你好"))
        assertTrue(sent.all { it.getRequestProperty("Authorization") == "Bearer $credential" })
    }

    @Test fun codexPickerPinsTheEndpointAndDoesNotPersistRenewalOrExposeIdentity() {
        val details = input("codex").put("apiKey", "").put("endpoint", "https://wrong.invalid/api")
        rejected { store().save(details) }
        val row = store().importCodex(details, login())
        val id = row.getString("id")
        assertEquals(PhoneCodex.ENDPOINT, row.getString("endpoint"))
        assertEquals("llm", row.getString("category"))
        assertEquals(0L, row.getLong("expiresAt"))
        for (value in listOf(credential, account, refresh)) {
            assertFalse(row.toString().contains(value))
            assertFalse(store().list().toString().contains(value))
            assertFalse(file.readText().contains(value))
        }
        assertFalse(readFixture().toString().contains(refresh))
        for ((field, value) in mapOf("endpoint" to endpoint, "protocol" to "chat", "category" to "tts",
            "apiKey" to credential, "name" to "account $account", "model" to credential)) {
            rejected { store().save(JSONObject(row.toString()).put(field, value)) }
        }
        store().save(row.put("name", "改名").put("model", "new-model"))
        reply = stream("完成")
        assertEquals("完成", store().ask(id, "你好"))
        val request = sent.single()
        assertEquals(PhoneCodex.ENDPOINT, request.url.toString())
        assertEquals("POST", request.requestMethod)
        assertFalse(request.instanceFollowRedirects)
        assertEquals("text/event-stream", request.getRequestProperty("Accept"))
        assertEquals("Bearer $credential", request.getRequestProperty("Authorization"))
        assertEquals(account, request.getRequestProperty("chatgpt-account-id"))
        assertEquals("RabiLink", request.getRequestProperty("originator"))
        assertEquals("new-model", request.body.getString("model"))
        assertTrue(request.body.getBoolean("stream"))
        assertFalse(request.body.getBoolean("store"))
        assertFalse(request.body.toString().contains(credential))
        assertEquals(id, store().importCodex(row, login()).getString("id"))
        assertEquals(1, store().list().length())
    }

    @Test fun codexRejectsStaleOrUnauthorizedSessionsWithoutRetryAndHidesEchoes() {
        val row = store().importCodex(input("codex"), login())
        val id = row.getString("id")
        val record = readFixture()
        writeFixture(record.put("expiresAt", System.currentTimeMillis() - 1))
        rejected { store().ask(id, "hello") }
        assertTrue(sent.isEmpty())
        store().importCodex(row, login())
        status = 401
        reply = stream(credential)
        rejected { store().ask(id, "hello") }
        assertEquals(1, sent.size)
        status = 200
        for (response in listOf(stream(credential), stream(account), stream("partial").substringBefore("data: {\"type\":\"response.completed"),
            """data: {"type":"response.failed","error":{"message":"$credential"}}""")) {
            reply = response
            rejected { store().ask(id, "hello") }
        }
        assertEquals(5, sent.size)
        assertTrue(sent.all { it.closed && it.url.toString() == PhoneCodex.ENDPOINT })
        val other = store().save(input())
        rejected { store().importCodex(other, login()) }
    }

    @Test fun customCategoriesCanBeEditedButCannotSendOrReuseKeysAcrossCategories() {
        for (category in listOf("asr", "speaker", "tts", "image", "video")) {
            val row = store().save(input("custom").put("category", category))
            val edited = store().save(row.put("name", "编辑 $category").put("apiKey", ""))
            assertEquals(category, edited.getString("category"))
            assertEquals("编辑 $category", edited.getString("name"))
            assertFalse(edited.has("apiKey"))
            rejected { store().ask(edited.getString("id"), "test") }
            rejected { store().videoStatus(edited.getString("id"), "123") }
            rejected { store().save(edited.put("category", if (category == "asr") "tts" else "asr")) }
        }
        assertEquals(5, store().list().length())
        assertTrue(sent.isEmpty())
    }

    private fun mini(category: String, path: String, region: String = "cn") =
        input("minimax").put("category", category).put("endpoint", "https://api.minimax.$region/v1/$path")

    @Test fun discoveryWorksBeforeSelectingModelsAndDoesNotSilentlyActivateSuggestions() {
        val base = "https://fixture.invalid:8443/team/v1"
        val service = store().save(input().put("endpoint", "$base/chat/completions/")
            .put("model", "").put("models", JSONArray()))
        val id = service.getString("id")
        assertEquals(0, service.getJSONArray("models").length())
        assertFalse(service.toString().contains(credential))
        rejected { store().ask(id, "hi") }
        assertTrue(sent.isEmpty())
        reply = JSONObject().put("data", JSONArray().apply {
            put(JSONObject().put("id", " alpha ").put("description", credential))
            put(JSONObject().put("id", "alpha"))
            put(JSONObject().put("id", ""))
            put(JSONObject().put("id", credential))
            put(JSONObject().put("id", "Bearer $credential"))
            put(JSONObject().put("id", 123))
            put(JSONObject().put("id", "x".repeat(257)))
            put("ignored")
            put(JSONObject().put("id", "beta"))
        }).toString()
        val models = store().discover(id)
        assertEquals(2, models.length())
        assertEquals("alpha", models.getString(0))
        assertEquals("beta", models.getString(1))
        assertFalse(models.toString().contains(credential))
        val request = sent.single()
        assertEquals("$base/models", request.url.toString())
        assertEquals("GET", request.requestMethod)
        assertEquals("Bearer $credential", request.getRequestProperty("Authorization"))
        assertEquals(0, request.bytes.size())
        assertFalse(request.instanceFollowRedirects)
        assertTrue(request.closed)
        val unchanged = store().list().getJSONObject(0)
        assertEquals(0, unchanged.getJSONArray("models").length())
        rejected { store().ask(id, "未选模型", "alpha", "llm") }
        unchanged.put("model", "alpha").put("models", JSONArray().put(
            JSONObject().put("model", "alpha").put("category", "llm")))
        store().save(unchanged)
        reply = """{"choices":[{"message":{"content":"已选"}}]}"""
        assertEquals("已选", store().ask(id, "你好"))
        assertEquals(2, sent.size)
        assertEquals("alpha", sent.last().body.getString("model"))
        assertEquals("Bearer $credential", sent.last().getRequestProperty("Authorization"))
    }

    @Test fun discoveryUsesProtocolHeadersAndRejectsRedirectsAndUnusableResults() {
        val base = "https://fixture.invalid/v1"
        for ((protocol, suffix) in mapOf("anthropic" to "messages", "responses" to "responses")) {
            val id = store().save(input(protocol).put("endpoint", "$base/$suffix")).getString("id")
            reply = """{"data":[{"id":"example"}]}"""
            assertEquals("example", store().discover(id).getString(0))
            val request = sent.last()
            assertEquals("$base/models", request.url.toString())
            if (protocol == "anthropic") {
                assertEquals(credential, request.getRequestProperty("x-api-key"))
                assertNotNull(request.getRequestProperty("anthropic-version"))
                assertNull(request.getRequestProperty("Authorization"))
            } else {
                assertEquals("Bearer $credential", request.getRequestProperty("Authorization"))
            }
            status = 307
            rejected { store().discover(id) }
            status = 200
            for (response in listOf("""{"data":[]}""", """{"data":[{"id":"$credential"}]}""",
                """{"error":{"message":"$credential"}}""", "bad $credential")) {
                reply = response
                rejected { store().discover(id) }
            }
        }
        assertEquals(12, sent.size)
        assertTrue(sent.all { it.url.toString() == "$base/models" && it.requestMethod == "GET" &&
            !it.instanceFollowRedirects && it.closed })
    }

    @Test fun discoveryCannotBeUsedToRedirectSavedKeysOrProbeCodex() {
        val codex = store().importCodex(input("codex"), login())
        rejected { store().discover(codex.getString("id")) }
        val unknown = store().save(input())
        rejected { store().discover(unknown.getString("id")) }
        val service = store().save(input().put("endpoint", "https://fixture.invalid/v1/chat/completions"))
        val id = service.getString("id")
        rejected { store().save(service.put("endpoint", "https://wrong.invalid/v1/chat/completions")) }
        rejected { store().discover("not-saved") }
        assertTrue(sent.isEmpty())
        reply = """{"data":[{"id":"first"}]}"""
        assertEquals("first", store().discover(id).getString(0))
        assertEquals("https://fixture.invalid/v1/models", sent.single().url.toString())
        val bytes = file.readBytes()
        bytes[bytes.lastIndex] = (bytes.last().toInt() xor 1).toByte()
        file.writeBytes(bytes)
        rejected { store().discover(id) }
        assertEquals(1, sent.size)
    }

    @Test fun miniMaxH3SelectsRegionalVideoV2AndQueriesTheSameTaskWithoutResubmitting() {
        val base = "https://api.minimax.io"
        val model = "MiniMax-H3"
        val row = store().save(input().put("endpoint", "$base/v1/chat/completions")
            .put("models", JSONArray()
                .put(JSONObject().put("model", "sample-model").put("category", "llm"))
                .put(JSONObject().put("model", model).put("category", "video"))))
        val id = row.getString("id")
        val taskId = "h3_task-001"
        reply = """{"task_id":"$taskId"}"""
        assertEquals(taskId, store().ask(id, "海浪", model, "video"))
        val request = sent.single()
        assertEquals("POST", request.requestMethod)
        assertEquals("$base/v2/video_generation", request.url.toString())
        assertEquals(model, request.body.getString("model"))
        assertEquals("海浪", request.body.getJSONArray("content").getJSONObject(0).getString("text"))
        assertFalse(request.body.has("prompt"))
        rejected { store().videoStatus(id, "../other", model, "video") }
        assertEquals(1, sent.size)
        reply = """{"task":{"id":"other","status":"running"}}"""
        rejected { store().videoStatus(id, taskId, model, "video") }
        val media = "https://media.invalid/h3"
        reply = """{"task":{"id":"$taskId","status":"succeeded","content":{"url":"$media"}}}"""
        assertEquals(media, store().videoStatus(id, taskId, model, "video"))
        assertEquals(3, sent.size)
        assertTrue(sent.drop(1).all { it.requestMethod == "GET" &&
            it.url.toString() == "$base/v2/query/video_generation/$taskId" })
        assertTrue(sent.all { it.getRequestProperty("Authorization") == "Bearer $credential" &&
            !it.instanceFollowRedirects && it.closed })
    }

    @Test fun oneMiniMaxConnectionCanSelectOnlyItsConfiguredModelsInTheSameRegion() {
        val textModel = "MiniMax-M2"
        val textEndpoint = "https://api.minimax.cn/v1/chat/completions"
        val models = JSONArray()
            .put(JSONObject().put("model", textModel).put("category", "llm"))
            .put(JSONObject().put("model", "image-01").put("category", "image"))
        val row = store().save(input("chat").put("category", "llm").put("endpoint", textEndpoint)
            .put("model", textModel).put("models", models))
        val id = row.getString("id")
        val list = store().list()
        assertEquals(1, list.length())
        for (view in listOf(row, list.getJSONObject(0))) {
            assertEquals(id, view.getString("id"))
            assertEquals(textModel, view.getString("model"))
            assertEquals("llm", view.getString("category"))
            assertEquals(2, view.getJSONArray("models").length())
            assertEquals("image-01", view.getJSONArray("models").getJSONObject(1).getString("model"))
            assertFalse(view.toString().contains(credential))
            assertFalse(view.has("apiKey"))
        }
        rejected { store().ask(id, "画图", "image-not-configured", "image") }
        rejected { store().ask(id, "试用", "image-01", "llm") }
        assertTrue(sent.isEmpty())
        assertEquals("回复", store().ask(id, "你好"))
        assertEquals(textEndpoint, sent.single().url.toString())
        assertEquals(textModel, sent.single().body.getString("model"))
        val media = "https://media.invalid/sample"
        reply = """{"data":{"image_urls":["$media"]}}"""
        assertEquals(media, store().ask(id, "画图", "image-01", "image"))
        assertEquals(2, sent.size)
        val request = sent.last()
        assertEquals("https://api.minimax.cn/v1/image_generation", request.url.toString())
        assertEquals("image-01", request.body.getString("model"))
        assertEquals("画图", request.body.getString("prompt"))
        assertEquals("Bearer $credential", request.getRequestProperty("Authorization"))
        assertFalse(request.body.toString().contains(credential))
    }

    @Test fun rejectsMismatchedCategoriesAndUntrustedMiniMaxDestinations() {
        for ((category, protocol) in listOf("llm" to "custom", "image" to "chat", "asr" to "minimax",
            "speaker" to "minimax", "video" to "anthropic", "llm" to "minimax", "unknown" to "custom")) {
            rejected { store().save(input(protocol).put("category", category)) }
        }
        rejected { store().save(mini("image", "video_generation")) }
        rejected { store().save(mini("tts", "t2a_v2", "cn.fake.invalid")) }
        rejected { store().save(mini("video", "video_generation?key=$credential")) }
        assertEquals(0, store().list().length())
        assertTrue(sent.isEmpty())
    }

    @Test fun miniMaxSendsMediaPayloadsAndOnlyReturnsValidatedMediaOrTaskIds() {
        val media = "https://media.invalid/sample"
        val tts = store().save(mini("tts", "t2a_v2")).getString("id")
        reply = """{"base_resp":{"status_code":0},"data":{"audio":"$media"}}"""
        assertEquals(media, store().ask(tts, "播报"))
        assertEquals("播报", sent.last().body.getString("text"))
        assertEquals("url", sent.last().body.getString("output_format"))
        assertFalse(sent.last().body.getBoolean("stream"))
        val image = store().save(mini("image", "image_generation", "io")).getString("id")
        reply = """{"data":{"image_urls":["$media"]}}"""
        assertEquals(media, store().ask(image, "画图"))
        assertEquals("画图", sent.last().body.getString("prompt"))
        assertEquals("url", sent.last().body.getString("response_format"))
        val video = store().save(mini("video", "video_generation")).getString("id")
        reply = """{"task_id":"123"}"""
        assertEquals("123", store().ask(video, "视频"))
        assertEquals("视频", sent.last().body.getString("prompt"))
        assertTrue(sent.all { it.requestMethod == "POST" && it.closed && !it.instanceFollowRedirects &&
            it.getRequestProperty("Authorization") == "Bearer $credential" && !it.body.toString().contains(credential) })
        reply = """{"data":{"audio":"$media/$credential"}}"""
        rejected { store().ask(tts, "hi") }
        reply = """{"data":{"image_urls":["http://insecure.invalid/file"]}}"""
        rejected { store().ask(image, "hi") }
        reply = """{"task_id":"123","base_resp":{"status_code":9,"status_msg":"$credential"}}"""
        rejected { store().ask(video, "hi") }
        assertEquals(6, sent.size)
    }

    @Test fun videoStatusUsesOnlyRegionalGetRequestsAndChecksTaskFileAndSecret() {
        val video = store().save(mini("video", "video_generation", "io")).getString("id")
        val root = "https://api.minimax.io/v1/"
        val success = """{"status":"Success","task_id":"123","file_id":"456"}"""
        val download = "https://media.invalid/result"
        rejected { store().videoStatus(video, "123&other=1") }
        assertTrue(sent.isEmpty())
        reply = """{"status":"Processing","task_id":"123"}"""
        assertTrue(store().videoStatus(video, "123").contains("生成中"))
        assertEquals(1, sent.size)
        queuedReplies.add(success)
        reply = """{"file":{"file_id":456,"download_url":"$download"}}"""
        assertEquals(download, store().videoStatus(video, "123"))
        assertEquals(root + "query/video_generation?task_id=123", sent[1].url.toString())
        assertEquals(root + "files/retrieve?file_id=456", sent[2].url.toString())
        reply = """{"status":"Success","task_id":"999","file_id":"456"}"""
        rejected { store().videoStatus(video, "123") }
        assertEquals(4, sent.size)
        for (response in listOf("""{"file":{"file_id":789,"download_url":"$download"}}""",
            """{"file":{"file_id":456,"download_url":"$download/$credential"}}""")) {
            queuedReplies.add(success)
            reply = response
            rejected { store().videoStatus(video, "123") }
        }
        assertEquals(8, sent.size)
        assertTrue(sent.all { it.requestMethod == "GET" && it.bytes.size() == 0 && it.closed &&
            !it.instanceFollowRedirects && it.url.host == "api.minimax.io" &&
            it.getRequestProperty("Authorization") == "Bearer $credential" })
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
