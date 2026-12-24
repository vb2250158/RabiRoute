package com.rabi.link

import com.rabi.link.MobileThreadDelivery.State
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.net.SocketTimeoutException

class MobileThreadDeliveryTest {
    private val target = MobileThreadTarget("source", "session/原", "codex", "local:codex", null, "test")
    private val caller = "webchat-" + "a".repeat(32)
    private val callerPath = "/api/agent/deliveries/caller/$caller"
    private val sendPath = "/api/agent/webchat"
    private val original = "manager/id +"

    private fun delivered(thread: String = target.threadId) = JSONObject()
        .put("_httpStatus", 200).put("code", 0).put("status", "delivered")
        .put("delivery", JSONObject().put("status", "accepted").put("targetThreadId", thread))

    private fun callerRecord(state: String, retry: Boolean = false) = JSONObject()
        .put("_httpStatus", 200).put("code", 0).put("data", JSONObject().put("deliveryId", original)
            .put("state", state).put("canSubmitSameIntent", retry))

    private fun committed(thread: String = target.threadId) = callerRecord("committed").apply {
        getJSONObject("data").put("receipt", JSONObject().put("accepted", true).put("deliveryId", original)
            .put("endpoint", JSONObject().put("sessionId", thread).put("provider", target.provider)))
    }

    @Test fun sendsOneIntentToExistingThreadWithWebAttachments() {
        val id = MobileThreadDelivery.id()
        assertTrue(id.matches(Regex("webchat-[a-f0-9]{32}")))
        assertNotEquals(id, MobileThreadDelivery.id())
        val attachments = JSONArray().put(JSONObject().put("name", "test.png").put("contentBase64", "AQI="))
        for (text in listOf("  你好  ", "")) {
            var count = 0
            val result = MobileThreadDelivery.send(target, id, text, attachments) { method, path, input ->
                count++
                assertEquals("POST", method)
                assertEquals(sendPath, path)
                val body = requireNotNull(input)
                assertEquals(id, body.getString("deliveryId"))
                assertEquals("codex", body.getString("agentAdapter"))
                assertEquals(target.threadId, body.getString("threadId"))
                assertEquals(text.trim(), body.getString("prompt"))
                assertEquals(attachments.toString(), body.getJSONArray("webChatAttachments").toString())
                assertEquals(5, body.length())
                delivered()
            }
            assertEquals(State.SENT, result.state)
            assertEquals(1, count)
        }
        assertEquals(State.NOT_SENT, MobileThreadDelivery.send(target, id, " ", JSONArray()) { _, _, _ ->
            throw AssertionError("Empty draft dispatched")
        }.state)
    }

    @Test fun preservesInstanceBindingAndDshAddress() {
        val binding = JSONObject().put("instanceId", "device").put("agentId", "dsh-agent")
        val remote = MobileThreadTarget("source", target.threadId, "dsh", "dsh-agent", binding, "test", "http://localhost:12000")
        val result = MobileThreadDelivery.send(remote, caller, "hello", JSONArray()) { _, _, input ->
            val body = requireNotNull(input)
            assertEquals("dsh", body.getString("agentAdapter"))
            assertEquals(binding.toString(), body.getJSONObject("instanceBinding").toString())
            assertEquals(remote.dshBaseUrl, body.getString("dshBaseUrl"))
            assertFalse(body.has("agentTargetId"))
            delivered()
        }
        assertEquals(State.SENT, result.state)
    }

    @Test fun attachmentsStayOnTheLocalOwner() {
        val binding = JSONObject().put("instanceId", "device").put("agentId", "dsh-agent")
        val uploads = JSONArray().put(JSONObject().put("name", "a.png").put("contentBase64", "AQI="))
        for (remote in listOf(
            MobileThreadTarget("source", target.threadId, "dsh", "dsh-agent", binding, "test"),
            MobileThreadTarget("source", target.threadId, "dsh", "dsh-agent", null, "test", "https://example.invalid")
        )) {
            val receipt = MobileThreadDelivery.send(remote, caller, "x", uploads) { _, _, _ ->
                throw AssertionError("Remote attachment reached transport")
            }
            assertEquals(State.NOT_SENT, receipt.state)
        }
    }

    @Test fun onlyProvenPreDispatchFailureIsRetryableOn503() {
        fun unavailable() = JSONObject().put("_httpStatus", 503).put("status", "failed")
            .put("delivery", JSONObject().put("targetThreadId", target.threadId).put("status", "prepared").put("retryable", true))
            .put("error", JSONObject().put("code", "DELIVERY_NOT_SENT").put("commitState", "not_started"))
        fun outcome(reply: JSONObject) = MobileThreadDelivery.send(target, caller, "hello", JSONArray()) { method, _, _ ->
            if (method == "GET") callerRecord("dispatching") else reply
        }.state
        assertEquals(State.NOT_SENT, outcome(unavailable()))
        val missingPipe = unavailable().apply { getJSONObject("error").put("message", "Codex Desktop IPC pipe is not present") }
        val offline = MobileThreadDelivery.send(target, caller, "hello", JSONArray()) { _, _, _ -> missingPipe }
        assertTrue(offline.message.contains("Codex 直连"))
        assertEquals(State.UNKNOWN, outcome(unavailable().put("uncertain", true)))
        assertEquals(State.UNKNOWN, outcome(unavailable().apply { getJSONObject("delivery").put("targetThreadId", "other") }))
        assertEquals(State.UNKNOWN, outcome(unavailable().apply { getJSONObject("error").put("retryable", false) }))
        assertEquals(State.UNKNOWN, outcome(unavailable().apply { getJSONObject("error").put("commitState", "unknown") }))
        assertEquals(State.UNKNOWN, outcome(unavailable().apply { getJSONObject("error").put("code", "OTHER") }))
        assertEquals(State.NOT_SENT, outcome(JSONObject().put("_httpStatus", 413)))
    }

    @Test fun lostAcknowledgementReadsOriginalCallerExactlyOnceWithoutResending() {
        val calls = mutableListOf<String>()
        val result = MobileThreadDelivery.send(target, caller, "hello", JSONArray()) { method, path, _ ->
            calls.add("$method $path")
            if (method == "POST") throw SocketTimeoutException()
            committed()
        }
        assertEquals(State.SENT, result.state)
        assertEquals(listOf("POST $sendPath", "GET $callerPath"), calls)
    }

    @Test fun unconfirmedSendsNeverReplayOrTreatAnOrdinary404AsProof() {
        for (status in listOf(202, 408, 409, 500, 503)) {
            val calls = mutableListOf<String>()
            val result = MobileThreadDelivery.send(target, caller, "hello", JSONArray()) { method, path, _ ->
                calls.add("$method $path")
                if (method == "POST") JSONObject().put("_httpStatus", status).put("status", "delivery_unconfirmed")
                else JSONObject().put("_httpStatus", 404).put("errorCode", "DELIVERY_NOT_RESERVED").put("canSubmitSameIntent", true)
            }
            assertEquals(State.UNKNOWN, result.state)
            assertEquals(listOf("POST $sendPath", "GET $callerPath"), calls)
        }
    }

    @Test fun mismatchedSessionCannotConfirmDelivery() {
        for (reply in listOf(delivered("other"), delivered().put("threadId", "other"), delivered().put("callerDeliveryId", "other"))) {
            assertEquals(State.UNKNOWN, MobileThreadDelivery.send(target, caller, "x", JSONArray()) { _, _, _ -> reply }.state)
        }
        for (reply in listOf(committed("other"), committed().apply {
            getJSONObject("data").getJSONObject("receipt").put("deliveryId", "other")
        }, committed().apply { getJSONObject("data").getJSONObject("receipt").put("accepted", false) })) {
            assertEquals(State.UNKNOWN, MobileThreadDelivery.check(target, caller) { _, _, _ -> reply }.state)
        }
    }

    @Test fun onlyManualCheckCanUseProvenAbsentReservation() {
        fun checked(body: JSONObject) = MobileThreadDelivery.check(target, caller) { method, path, input ->
            assertEquals("GET", method)
            assertEquals(callerPath, path)
            assertNull(input)
            body
        }.state
        val missing = JSONObject().put("_httpStatus", 404).put("errorCode", "DELIVERY_NOT_RESERVED")
        assertEquals(State.UNKNOWN, checked(missing))
        assertEquals(State.NOT_SENT, checked(missing.put("canSubmitSameIntent", true)))
        assertEquals(State.UNKNOWN, checked(missing.put("errorCode", "OTHER")))
        assertEquals(State.NOT_SENT, checked(callerRecord("prepared", true)))
        for (state in listOf("queued", "blocked", "cancelled", "prepared", "committed")) {
            assertEquals(State.UNKNOWN, checked(callerRecord(state)))
        }
        assertEquals(State.UNKNOWN, MobileThreadDelivery.check(target, caller) { _, _, _ -> throw SocketTimeoutException() }.state)
    }

    @Test fun preparedWithContradictoryTargetOrExistingReceiptMustStayUnknown() {
        for (field in listOf("threadId", "targetThreadId", "target", "endpoint", "receipt")) {
            val body = callerRecord("prepared", true)
            val wrong = JSONObject().put("sessionId", "other")
            val data = body.getJSONObject("data")
            when (field) {
                "target", "endpoint" -> data.put(field, wrong)
                "receipt" -> data.put(field, JSONObject().put("endpoint", wrong))
                else -> data.put(field, "other")
            }
            assertEquals(State.UNKNOWN, MobileThreadDelivery.check(target, caller) { _, _, _ -> body }.state)
        }
    }

    @Test fun manualVerificationReconcilesOriginalOwnerAndRechecksCaller() {
        val pending = callerRecord("dispatching")
        assertEquals(State.UNKNOWN, MobileThreadDelivery.lookup(target, caller) { method, _, _ ->
            assertEquals("GET", method)
            pending
        }.state)
        for (confirmed in listOf(true, false)) {
            val calls = mutableListOf<String>()
            val result = MobileThreadDelivery.check(target, caller) { method, path, input ->
                calls.add("$method $path")
                when (calls.size) {
                    1 -> pending
                    2 -> {
                        assertEquals("{}", input.toString())
                        JSONObject().put("_httpStatus", 200)
                    }
                    3 -> if (confirmed) committed() else committed("other")
                    else -> throw AssertionError("Unexpected dispatch")
                }
            }
            assertEquals(if (confirmed) State.SENT else State.UNKNOWN, result.state)
            assertEquals(listOf("GET $callerPath", "POST /api/agent/deliveries/manager%2Fid%20%2B/reconcile", "GET $callerPath"), calls)
        }
    }
}
