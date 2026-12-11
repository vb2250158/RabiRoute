package com.rabi.link.transport

import com.rabiroute.sdk.RabiLinkManagerHttpResponse
import com.rabiroute.sdk.RabiLinkPc
import com.rabiroute.sdk.RabiRouteSdk
import org.json.JSONObject
import java.util.Base64

/** Calls the authenticated Relay before any Manager request has been sent on the native tunnel. */
internal class RabiBufferedManagerTransport {
    private val sdk = RabiRouteSdk()

    fun request(relayBaseUrl: String, token: String, target: RabiLinkPc, method: String, path: String,
                headers: Map<String, String>, body: ByteArray, operationId: String?, readTimeoutMs: Int): RabiLinkManagerHttpResponse {
        val request = JSONObject().put("method", method).put("path", path).put("headers", JSONObject(headers))
        if (body.isNotEmpty()) request.put("bodyBase64", Base64.getEncoder().encodeToString(body))
        if (operationId != null) request.put("operationId", operationId)
        val envelope = sdk.requestJson(
            "${relayBaseUrl.trimEnd('/')}/api/rabilink/device/api", "POST",
            JSONObject().put("targetDeviceId", target.id).put("request", request).toString(),
            mapOf("X-RabiLink-Token" to token), readTimeoutMs = readTimeoutMs, maxResponseBytes = 12 * 1024 * 1024
        )
        val result = envelope.getJSONObject("data").getJSONObject("structuredContent")
        val status = result.optInt("statusCode")
        check(!result.optBoolean("uncertain") && status in 100..599) {
            "Manager request unconfirmed; inspect the original request before retrying"
        }
        val data = result.opt("data")
        val binary = (data as? JSONObject)?.takeIf { it.has("bodyBase64") && it.has("contentType") }
        val responseBody = when {
            binary != null -> Base64.getDecoder().decode(binary.getString("bodyBase64"))
            data == null -> ByteArray(0)
            data is String -> JSONObject.quote(data).toByteArray(Charsets.UTF_8)
            else -> data.toString().toByteArray(Charsets.UTF_8)
        }
        val responseHeaders = result.optJSONObject("headers")?.let { raw ->
            raw.keys().asSequence().associateWith(raw::getString)
        }.orEmpty()
        return RabiLinkManagerHttpResponse(status, responseHeaders, responseBody, "relay", setOf("buffered-http"))
    }
}
