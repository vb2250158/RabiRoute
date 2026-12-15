package com.rabi.link.models

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.Base64

class PhoneCodexTest {
    private val secret = "fixture-only-access"
    private val future = System.currentTimeMillis() + 600_000
    private fun native(token: String = secret) = JSONObject().put("tokens", JSONObject()
        .put("access_token", token).put("account_id", "account-a")
        .put("refresh_token", "never-refresh").put("id_token", "never-store"))
    private fun session(id: String) = JSONObject().put("accountId", id).put("accessToken", secret)
        .put("refreshToken", "never-refresh").put("expiresAt", future)
    private fun dsh(bucket: JSONObject) = JSONObject().put("schemaVersion", 2)
        .put("providers", JSONObject().put("codex", bucket))
    private fun jwt(payload: String): String {
        val encoded = Base64.getUrlEncoder().withoutPadding().encodeToString(payload.toByteArray())
        return "e30.$encoded.fixture"
    }
    private fun parse(document: JSONObject) = PhoneCodex.parse(document.toString().toByteArray())
    private fun rejects(block: () -> Unit) {
        val error = assertThrows(CodexProblem::class.java) { block() }
        assertNull(error.cause)
        assertFalse(error.message.orEmpty().contains(secret))
        assertFalse(error.message.orEmpty().contains("never-refresh"))
    }

    @Test fun nativeKeepsOnlyTheAccessSession() {
        val result = parse(native())
        assertEquals(setOf("accountId", "accessToken", "expiresAt"), result.keys().asSequence().toSet())
        assertEquals("account-a", result.getString("accountId"))
        assertEquals(secret, result.getString("accessToken"))
        assertEquals(0L, result.getLong("expiresAt"))
        val expiry = future / 1000
        assertEquals(expiry * 1000, parse(native(jwt("""{"exp":$expiry}"""))).getLong("expiresAt"))
        assertEquals(0L, parse(native(jwt("{}"))).getLong("expiresAt"))
        rejects { parse(native(jwt("""{"exp":1}"""))) }
        rejects { parse(native(jwt("""{"exp":"$expiry"}"""))) }
        rejects { parse(native(jwt("""{"exp":9223372036854775807}"""))) }
        rejects { parse(native(jwt("""{"https://api.openai.com/auth":{"chatgpt_account_id":"other"}}"""))) }
    }

    @Test fun acceptsOneSelectedEnabledSubscriptionAndLegacySessions() {
        val accounts = JSONObject().put("a", session("first")).put("b", JSONObject().put("session", session("second")))
        val bucket = JSONObject().put("accounts", accounts)
        rejects { parse(dsh(bucket)) }
        val selected = parse(dsh(bucket.put("default", "b")))
        assertEquals("second", selected.getString("accountId"))
        assertEquals(future, selected.getLong("expiresAt"))
        assertFalse(selected.toString().contains("never-refresh"))
        bucket.put("disabled", org.json.JSONArray().put("b"))
        rejects { parse(dsh(bucket)) }
        bucket.remove("default")
        assertEquals("first", parse(dsh(bucket)).getString("accountId"))
        accounts.getJSONObject("a").put("enabled", false)
        rejects { parse(dsh(bucket)) }
        val legacy = JSONObject().put("codex", session("legacy"))
        assertEquals("legacy", parse(legacy).getString("accountId"))
        rejects { parse(legacy.put("schemaVersion", 1)) }
        rejects { parse(dsh(session("a").put("expiresAt", 1))) }
        rejects { parse(dsh(session("a").put("accessToken", jwt("""{"exp":1}""")))) }
    }

    @Test fun rejectsAmbiguousMalformedOrOversizedFilesWithoutEchoingInput() {
        rejects { PhoneCodex.parse(ByteArray(PhoneCodex.MAX_FILE_BYTES + 1)) }
        rejects { PhoneCodex.parse(byteArrayOf(0xC0.toByte(), 0xAF.toByte())) }
        rejects { PhoneCodex.parse("""{"tokens":{},"tokens":$secret}""".toByteArray()) }
        rejects { PhoneCodex.parse(("{\"tokens\":{}," + native().toString().drop(1)).toByteArray()) }
        rejects { PhoneCodex.parse((native().toString() + " {}").toByteArray()) }
        rejects { parse(native().put("codex", session("other"))) }
        rejects { parse(native("contains whitespace")) }
        rejects { parse(native("invalid\nheader")) }
        rejects { parse(native().apply { getJSONObject("tokens").put("account_id", 123) }) }
        rejects { parse(native().apply { getJSONObject("tokens").remove("account_id") }) }
        rejects { parse(native().apply { getJSONObject("tokens").put("access_token", JSONObject.NULL) }) }
        rejects { parse(JSONObject().put("OPENAI_API_KEY", secret)) }
        rejects { PhoneCodex.headers("account-a\r\n$secret") }
    }

    @Test fun usesFixedEndpointAndIdentifiesThePhone() {
        assertEquals("https://chatgpt.com/backend-api/codex/responses", PhoneCodex.ENDPOINT)
        val headers = PhoneCodex.headers("account-a")
        assertEquals("account-a", headers["chatgpt-account-id"])
        assertEquals("RabiLink", headers["originator"])
        assertNotEquals(headers["session-id"], PhoneCodex.headers("account-a")["session-id"])
        assertTrue(headers.keys.none { it.lowercase() in setOf("authorization", "content-type", "accept") })
        val body = PhoneCodex.body("sample-model", "你好")
        assertFalse(body.getBoolean("store"))
        assertTrue(body.getBoolean("stream"))
        assertEquals("sample-model", body.getString("model"))
        val message = body.getJSONArray("input").getJSONObject(0)
        assertEquals("user", message.getString("role"))
        val part = message.getJSONArray("content").getJSONObject(0)
        assertEquals("input_text", part.getString("type"))
        assertEquals("你好", part.getString("text"))
        rejects { PhoneCodex.body("", "hello") }
        rejects { PhoneCodex.body("demo", " ") }
    }

    @Test fun waitsForCompletionAndUsesFinalOrderedMessageTextOnce() {
        val sse = """
            : keepalive
            data: {"type":"response.output_text.delta","output_index":1,"delta":"尾"}
            data: {"type":"response.output_text.delta","output_index":0,"delta":"草稿"}

            event: response.output_item.done
            data: {"type":"response.output_item.done","output_index":0,"item":{"type":"message","content":[{"type":"output_text","text":"前"}]}}
            data: {"type":"response.completed","response":{"status":"completed"}}

            data: [DONE]
        """.trimIndent().replace("\n", "\r\n")
        assertEquals("前尾", PhoneCodex.read(sse))
        val complete = """
            data: {"type":"response.output_text.delta","delta":"旧"}
            data: {"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"新"},{"type":"output_text","text":"答案"}]},{"type":"reasoning","text":"ignored"}]}}
        """.trimIndent()
        assertEquals("新答案", PhoneCodex.read(complete))
    }

    @Test fun discardsPartialAnswersAndHidesAllBackendErrors() {
        val delta = "data: {\"type\":\"response.output_text.delta\",\"delta\":\"partial\"}\n"
        for (event in listOf("response.failed", "response.incomplete", "error")) {
            rejects { PhoneCodex.read(delta + """data: {"type":"$event","message":"$secret"}""") }
        }
        rejects { PhoneCodex.read(delta) }
        rejects { PhoneCodex.read(delta + "data: [DONE]") }
        rejects { PhoneCodex.read(delta + "data: {bad $secret}") }
        rejects { PhoneCodex.read(delta + """data: {"type":"response.completed","response":{"status":"failed"}}""") }
        rejects { PhoneCodex.read("""data: {"type":"response.completed"}""") }
    }
}
