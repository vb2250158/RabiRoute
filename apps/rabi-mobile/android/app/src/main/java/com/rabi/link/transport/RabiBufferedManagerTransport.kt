package com.rabi.link.transport

import com.rabiroute.sdk.RabiLinkManagerHttpResponse
import com.rabiroute.sdk.RabiLinkPc
import com.rabiroute.sdk.RabiRouteSdk
import org.json.JSONObject
import java.util.Base64

/** Calls the authenticated Relay before any Manager request has been sent on the native tunnel. */
internal class RabiBufferedManagerTransport(private val sdk: RabiRouteSdk = RabiRouteSdk()) {

    // Older peers can reject the native handshake. Keep binary audio out of the JSON queue.
    fun transcribe(base: String, token: String, target: RabiLinkPc, contentType: String,
                   audio: java.io.InputStream, length: Long, timeout: Int): RabiLinkManagerHttpResponse {
        val url = java.net.URL("${base.trimEnd('/')}/api/rabilink/speech/v1/audio/transcriptions")
        val connection = url.openConnection() as java.net.HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.requestMethod = "POST"
            connection.connectTimeout = minOf(timeout, 15000)
            connection.readTimeout = timeout
            connection.setRequestProperty("X-RabiLink-Token", token)
            connection.setRequestProperty("X-RabiLink-Portable-Target", target.id)
            connection.setRequestProperty("X-RabiLink-Expected-Worker-Id", target.id)
            connection.setRequestProperty("X-Rabi-Timeout-Ms", timeout.toString())
            connection.setRequestProperty("Content-Type", contentType)
            connection.doOutput = true
            connection.setFixedLengthStreamingMode(length)
            connection.outputStream.use { output -> check(audio.copyTo(output, 12000) == length) }
            val status = connection.responseCode
            val response = if (status == 200) connection.inputStream else connection.errorStream
            val bytes = response?.use { input ->
                val result = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                while (true) {
                    val size = input.read(buffer)
                    if (size < 0) break
                    check(result.size() + size <= 8 * 1024 * 1024)
                    result.write(buffer, 0, size)
                }
                result.toByteArray()
            } ?: ByteArray(0)
            return RabiLinkManagerHttpResponse(status, emptyMap(), bytes, "relay", setOf("buffered-http"))
        } finally {
            connection.disconnect()
        }
    }

    fun request(relayBaseUrl: String, token: String, target: RabiLinkPc, method: String, path: String,
                headers: Map<String, String>, body: ByteArray, operationId: String?, readTimeoutMs: Int): RabiLinkManagerHttpResponse {
        val request = JSONObject().put("method", method).put("path", path).put("headers", JSONObject(headers))
        if (body.isNotEmpty()) request.put("bodyBase64", Base64.getEncoder().encodeToString(body))
        if (operationId != null) request.put("operationId", operationId)
        fun send() = sdk.requestJson(
            "${relayBaseUrl.trimEnd('/')}/api/rabilink/device/api", "POST",
            JSONObject().put("targetDeviceId", target.id).put("request", request).toString(),
            mapOf("X-RabiLink-Token" to token), readTimeoutMs = readTimeoutMs, maxResponseBytes = 12 * 1024 * 1024
        )
        // A handshake failure precedes HTTP delivery. Keep the original operation ID.
        val envelope = try { send() } catch (_: javax.net.ssl.SSLHandshakeException) { send() }
        val result = envelope.getJSONObject("data").getJSONObject("structuredContent")
        val status = result.optInt("statusCode")
        if (method == "GET" && status == 0 && result.optString("code") == "API_TRANSPORT_UNCONFIRMED")
            throw java.net.SocketTimeoutException("Manager read not confirmed")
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
