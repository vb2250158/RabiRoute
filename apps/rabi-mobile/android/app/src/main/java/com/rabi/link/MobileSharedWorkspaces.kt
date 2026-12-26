package com.rabi.link

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** Only approved actions reach the account API. Device credentials never enter the page. */
internal object MobileSharedWorkspaces {
    private val actions = setOf("list", "watch", "catalog", "sessions", "read", "send", "receipt", "create", "preview", "join",
        "invite", "revokeInvite", "add", "removeSource", "removeMember", "delete", "leave")
    private val requestId = Regex("[a-f0-9]{32}")

    fun valid(id: String, body: JSONObject) = requestId.matches(id) && body.optString("action") in actions

    fun request(relay: RabiLinkRelayConfig, body: JSONObject): JSONObject {
        val endpoint = URL(relay.baseUrl.trimEnd('/') + "/api/rabilink/agent-workspaces")
        require(endpoint.protocol in listOf("https", "http") && endpoint.userInfo == null &&
            endpoint.query == null && endpoint.ref == null && body.optString("action") in actions)
        val bytes = body.toString().toByteArray(Charsets.UTF_8)
        require(bytes.size <= 250_000)
        val connection = endpoint.openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 10_000
            connection.readTimeout = if (body.optString("action") == "send") 50_000 else 25_000
            connection.requestMethod = "POST"
            connection.setRequestProperty("Content-Type", "application/json")
            connection.setRequestProperty("x-rabilink-token", relay.token)
            connection.doOutput = true
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { it.write(bytes) }
            val ok = connection.responseCode in 200..299
            val stream = if (ok) connection.inputStream else connection.errorStream
            val response = JSONObject(requireNotNull(stream).bufferedReader(Charsets.UTF_8).use { it.readText() })
            if (ok && response.optInt("code", -1) == 0) return JSONObject().put("code", 0).put("data", response.getJSONObject("data"))
            return JSONObject().put("code", -1).put("errorCode", response.optString("errorCode"))
        } finally {
            connection.disconnect()
        }
    }
}
