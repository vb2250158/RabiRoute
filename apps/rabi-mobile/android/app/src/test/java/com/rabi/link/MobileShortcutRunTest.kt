package com.rabi.link

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.net.SocketTimeoutException

class MobileShortcutRunTest {
    private val item = MobilePersonaCatalog.Entry("open", "示例", "", "", JSONObject("""
        {"revision":"r1","executable":{"parameters":[{"name":"tag","type":"string","default":"demo"},
          {"name":"count","type":"number"},{"name":"enabled","type":"boolean"},{"name":"shape","type":"json"}]}}
    """))
    private val device = MobileShortcutRun.Device("Example phone", JSONObject("""{"kind":"phone","deviceId":"example"}"""))
    private var pending: String? = null
    private val calls = mutableListOf<String>()
    private val path = "/api/roles/demo/shortcuts/open/runs"
    private fun fixture(respond: (String, String, JSONObject?, String?) -> JSONObject) =
        MobileShortcutRun("demo", item, { url, method, body, id ->
            calls.add("$method $url")
            respond(url, method, body, id)
        }, { pending }, { pending = it })

    private fun receipt(id: String, state: String = "succeeded") = JSONObject().put("data",
        JSONObject().put("roleId","demo").put("shortcutId","open").put("executionId",id)
            .put("state",state).put("completionConfirmed",state == "succeeded"))

    @Test fun readingDevicesNeverRunsAnythingAndOnlyOffersOnlineTargets() {
        val run = fixture { _, _, _, _ -> JSONObject("""{"data":{"targets":[
            {"name":"Offline","online":false,"target":{"kind":"phone","deviceId":"offline"}},
            {"name":"PC","online":true,"target":{"kind":"computer","instanceId":"one"}},
            null,{"name":"Unknown","online":true,"target":{"kind":"phone"}}]}}""") }
        assertEquals("one", run.devices().single().target.getString("instanceId"))
        assertEquals(listOf("GET /api/device-control/targets"), calls)
        val values = run.fields().zip(listOf("demo","1.5","false","[1,2]")).toMap()
        val options = run.parameters(values)
        assertFalse(options.has("tag"))
        assertEquals(1.5, options.getDouble("count"), 0.0)
        assertFalse(options.getBoolean("enabled"))
        assertEquals(2,options.getJSONArray("shape").length())
        assertThrows(MobilePageFailure::class.java) { run.parameters(values.mapValues { "invalid" }) }
        assertNull(pending)
        assertEquals(1,calls.size)
    }

    @Test fun timeoutReconcilesExactOperationNoSecondPost() {
        var id = ""
        val run = fixture { _, method, body, operationId ->
            if (method == "POST") {
                id = requireNotNull(operationId)
                assertEquals(id, pending)
                assertEquals(id,body!!.getString("executionId"))
                assertEquals("r1",body.getString("revision"))
                assertEquals("example",body.getJSONObject("target").getString("deviceId"))
                throw SocketTimeoutException()
            }
            receipt(id)
        }
        assertTrue(run.start(device, JSONObject()).confirmed)
        assertEquals(listOf("POST $path","GET $path/$id"), calls)
        assertNull(pending)
    }

    @Test fun staleOrLostReceiptSurvivesAndOnlyTheOriginalExecutionIsChecked() {
        val lost = fixture { _, _, _, _ -> receipt("unrelated") }
        assertTrue(assertThrows(MobilePageFailure::class.java) { lost.start(device, JSONObject()) }.uncertain)
        val id = requireNotNull(pending)
        val reopened = fixture { _, method, _, _ ->
            assertEquals("GET", method)
            receipt(id, "running")
        }
        assertFalse(reopened.start(device, JSONObject()).terminal)
        assertEquals(id,pending)
        assertEquals(listOf("POST $path","GET $path/$id","GET $path/$id"), calls)
        assertTrue(fixture { _, _, _, _ -> receipt(id) }.check()!!.confirmed)
        assertNull(pending)
    }

    @Test fun aKnownPreconditionFailureDoesNotMarkAnExecutionAsUncertain() {
        val run = fixture { _, _, _, _ -> throw MobilePageFailure("Changed", 412) }
        assertEquals(412, assertThrows(MobilePageFailure::class.java) { run.start(device, JSONObject()) }.status)
        assertNull(pending)
        assertEquals(listOf("POST $path"), calls)
    }
}
