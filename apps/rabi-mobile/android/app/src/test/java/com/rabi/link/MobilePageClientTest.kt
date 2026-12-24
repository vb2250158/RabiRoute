package com.rabi.link

import com.rabiroute.sdk.RabiLinkManagerHttpResponse
import com.rabiroute.sdk.RabiLinkManagerHttpTransport
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.net.SocketTimeoutException
import java.util.concurrent.CancellationException

class MobilePageClientTest {
    private val pc = RabiLinkPc("worker", "guid", "Test PC", "app", "", true, "", JSONObject())
    private val relay = RabiLinkRelayConfig("https://relay.invalid", "fixture", true)
    private val path = "/api/roles/demo/document"
    private fun response(code: Int, body: String) =
        RabiLinkManagerHttpResponse(code, emptyMap(), body.toByteArray(), "fixture", emptySet())

    @Test fun bindsWorkerAndGuidIncludingOldGuidOnlyRoutes() {
        val target = MobilePageTarget(pc.id, "")
        assertEquals(pc, target.select(listOf(pc)))
        assertEquals(pc, MobilePageTarget(pc.guid, "").select(listOf(pc)))
        val changed = pc.copy(guid = "changed")
        assertTrue(assertThrows(MobilePageFailure::class.java) { target.select(listOf(changed)) }.targetChanged)
        assertThrows(MobilePageFailure::class.java) { MobilePageTarget(pc.id, "other").select(listOf(pc)) }
        assertThrows(MobilePageFailure::class.java) { target.select(listOf(pc, changed)) }
        assertThrows(MobilePageFailure::class.java) { target.select(listOf(pc.copy(online = false))) }
        assertEquals(pc, target.select(listOf(pc)))
    }

    @Test fun readHasNoPageOrCookieTrafficAndCannotPublishAfterAnAccountSwitch() {
        var current = true
        var calls = 0
        val transport = RabiLinkManagerHttpTransport { _, _, target, method, route, headers, body ->
            calls++
            assertEquals(pc, target)
            assertEquals(path, route)
            assertEquals("GET", method)
            assertEquals(mapOf("accept" to "application/json"), headers)
            assertTrue(body.isEmpty())
            current = false
            response(200, """{"code":0,"data":{"roleId":"demo"}}""")
        }
        repeat(2) {
            assertThrows(CancellationException::class.java) {
                MobilePageClient.exchange(transport, relay, pc, path, "GET", null, null, null) { current }
            }
        }
        assertEquals(1, calls)
    }

    @Test fun unconfirmedAndTimedOutCommandsAreNotRepeated() {
        for (status in listOf(0, 202, 503, 200)) {
            var calls = 0
            val transport = RabiLinkManagerHttpTransport { _, _, _, method, _, headers, body ->
                calls++
                assertEquals("PUT", method)
                assertEquals("same-operation", headers["idempotency-key"])
                assertEquals("v1", headers["if-match"])
                assertEquals("示例", JSONObject(String(body)).getString("document"))
                if (status == 0) throw SocketTimeoutException()
                response(status, if (status == 200) """{"uncertain":true}""" else "{}")
            }
            val failure = assertThrows(MobilePageFailure::class.java) {
                MobilePageClient.exchange(transport, relay, pc, path, "PUT", JSONObject().put("document", "示例"),
                    "same-operation", "v1") { true }
            }
            assertTrue(failure.uncertain)
            assertEquals(1, calls)
        }
    }

    @Test fun rejectsUnexpectedHtmlErrorsAndStaleEditsWithoutExposingServerContent() {
        for ((status, raw) in listOf(200 to "<html>private</html>", 403 to "private", 412 to """{"message":"private"}""",
            200 to """{"ok":false,"message":"private"}""", 200 to """{"code":-1}""")) {
            val transport = RabiLinkManagerHttpTransport { _, _, _, _, _, _, _ -> response(status, raw) }
            val error = assertThrows(MobilePageFailure::class.java) {
                MobilePageClient.exchange(transport, relay, pc, path, "GET", null, null, null) { true }
            }
            assertEquals(status, error.status)
            assertFalse(error.message.orEmpty().contains("private"))
        }
    }
}
