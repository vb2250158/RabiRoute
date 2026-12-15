package com.rabi.link.transport

import android.content.Context
import com.rabi.link.RabiLinkRelayConfig
import com.rabiroute.sdk.RabiLinkManagerHttpResponse
import com.rabiroute.sdk.RabiLinkManagerHttpTransport
import com.rabiroute.sdk.RabiTimeoutSettings
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** Application-owned manager connections. The stateless SDK does not own sockets. */
class RabiManagerHttpTransport @JvmOverloads constructor(context: Context,private val delegatedFactory: ((RabiLinkPc)->RabiTunnelDeviceDelegation)? = null) : RabiLinkManagerHttpTransport, AutoCloseable {
    private val application = context.applicationContext
    private val tunnels = ConcurrentHashMap<String,RabiSpeechTunnel>()
    private val bufferedRelay = RabiBufferedManagerTransport()
    private val bufferedTargets = ConcurrentHashMap<String,Long>()
    private val timeoutCache = application.getSharedPreferences("manager-timeout-cache", Context.MODE_PRIVATE)
    private val timeouts = ConcurrentHashMap<String, RabiTimeoutSettings>()
    @Volatile private var closed = false
    override fun timeout(relayBaseUrl: String, token: String, key: String, fallback: Long): Long {
        val target = com.rabi.link.recording.TargetWorkerIdentity.load(application,relayBaseUrl,token)
        return ScopedManagerTimeouts(application,com.rabi.link.RabiLinkRelayConfig(relayBaseUrl,token,true),target).get(key,fallback)
    }
    override fun request(relayBaseUrl: String,token: String,target: RabiLinkPc,method: String,path: String,headers: Map<String,String>,body: ByteArray): RabiLinkManagerHttpResponse =
        exchange(relayBaseUrl, token, target, method, path, headers, body)

    fun transcribe(relayBaseUrl: String, token: String, target: RabiLinkPc, contentType: String,
                   audio: java.io.InputStream, length: Long): RabiLinkManagerHttpResponse {
        check(delegatedFactory == null)
        return exchange(relayBaseUrl, token, target, "POST", "/api/speech/asr?computeDeviceId=",
            mapOf("content-type" to contentType), ByteArray(0), audio, length)
    }

    private fun exchange(relayBaseUrl: String, token: String, target: RabiLinkPc, method: String, path: String,
                         headers: Map<String,String>, body: ByteArray, audio: java.io.InputStream? = null,
                         length: Long = 0L): RabiLinkManagerHttpResponse {
        check(!closed)
        val scope = AsrDirectory.accountIdentity(relayBaseUrl,token) + ':' + target.id
        val connection = "$scope:${target.guid}"
        val candidate = if ((bufferedTargets[connection] ?: 0L) > android.os.SystemClock.elapsedRealtime()) null else tunnels.computeIfAbsent(connection) {
            RabiSpeechTunnel(application, RabiLinkRelayConfig(relayBaseUrl,token,true), target, "manager", delegatedFactory?.invoke(target))
        }
        // Select the transport before sending either the lifecycle check or the business request.
        val tunnel = try {
            candidate?.apply { connect() }
        } catch (error: Throwable) {
            if (candidate != null && tunnels.remove(connection, candidate)) candidate.close()
            if (closed || delegatedFactory != null || error !is RabiSpeechTunnel.PeerDescriptionUnavailable) throw error
            null
        }
        val settings = timeouts.computeIfAbsent(scope) {
            runCatching { RabiTimeoutSettings(JSONObject(timeoutCache.getString(scope, "{}") ?: "{}")) }.getOrDefault(RabiTimeoutSettings())
        }
        try {
            val mutation = method !in listOf("GET","HEAD","OPTIONS")
            fun send(verb: String, resource: String, fields: Map<String, String>, payload: ByteArray,
                     timeout: Long, operationId: String? = null): RabiLinkManagerHttpResponse {
                check(!closed)
                val upload = audio?.takeIf { verb == "POST" && resource == path }
                if (tunnel == null) {
                    if (upload != null) return bufferedRelay.transcribe(relayBaseUrl, token, target,
                        fields.getValue("content-type"), upload, length, timeout.toInt())
                    return bufferedRelay.request(relayBaseUrl, token, target, verb, resource,
                        fields, payload, operationId, timeout.toInt())
                }
                val response = if (upload != null) tunnel.requestStream(verb, resource, JSONObject(fields), upload, timeout)
                    else tunnel.requestHttp(verb, resource, JSONObject(fields), payload, timeout)
                val resultHeaders = response.headers.keys().asSequence().associateWith { response.headers.get(it).toString() }
                return RabiLinkManagerHttpResponse(response.status, resultHeaders, response.body, tunnel.transport,
                    setOf("buffered-http","lan","p2p","relay"))
            }
            fun meta(): JSONObject {
                val value = send("GET", "/meta", mapOf("accept" to "application/json"), ByteArray(0), settings.get("android.manager.identity",12000))
                check(value.statusCode == 200) { "Manager identity unavailable" }
                val document = JSONObject(String(value.body,Charsets.UTF_8))
                check(document.optString("applicationGenerationId").isNotBlank() && document.optString("managerInstanceId").isNotBlank()) { "Manager identity unavailable" }
                if (tunnel == null && target.guid.isNotBlank()) {
                    check(document.optString("rabiGuid") == target.guid) { "Manager device identity changed" }
                }
                val next = RabiTimeoutSettings(document.optJSONObject("timeoutOverrides") ?: JSONObject())
                timeouts[scope] = next
                timeoutCache.edit().putString(scope,next.toJson().toString()).apply()
                return document
            }
            val inputHeaders = headers.toMutableMap()
            val before = if(mutation) meta() else null
            if (!mutation && (!timeoutCache.contains(scope) || (tunnel == null && candidate != null))) meta()
            // A cached timeout is not proof of a new relay route's device identity.
            if (tunnel == null && candidate != null) {
                bufferedTargets[connection] = android.os.SystemClock.elapsedRealtime() + 60_000
            }
            val operationId = if (mutation && tunnel == null) {
                inputHeaders.entries.firstOrNull { it.key.equals("idempotency-key", ignoreCase = true) }?.value ?: UUID.randomUUID().toString()
            } else null
            if(before != null) {
                val health = before.getJSONObject("health")
                check(before.optString("applicationGenerationId").isNotBlank() && before.optString("managerInstanceId").isNotBlank()
                    && health.optBoolean("live") && health.optString("state") in listOf("healthy","degraded")) { "Manager is not ready" }
                val delegatedGeneration = tunnel?.delegatedManagerGeneration
                check(delegatedGeneration == null || delegatedGeneration == before.getString("applicationGenerationId")) {"Device delegation Manager generation changed"}
                inputHeaders["x-rabiroute-expected-application-generation-id"] = before.getString("applicationGenerationId")
                inputHeaders["x-rabiroute-expected-manager-instance-id"] = before.getString("managerInstanceId")
            }
            val budget = timeouts[scope] ?: settings
            val timeout = if (method == "POST" && path.substringBefore('?') == "/api/speech/asr")
                budget.get("android.tunnel.request", 190000) else budget.get("android.manager.request",45000)
            val response = send(method, path, inputHeaders, body, timeout, operationId)
            if(before != null) {
                val after = meta()
                check(after.optString("applicationGenerationId") == before.getString("applicationGenerationId") && after.optString("managerInstanceId") == before.getString("managerInstanceId")) { "Write identity is unconfirmed; reconcile the original request" }
            }
            if (tunnel != null) bufferedTargets.remove(connection)
            return response
        } catch(error: Throwable) {
            if (tunnel != null && tunnels.remove(connection, tunnel)) tunnel.close()
            throw error // No replay: a dispatched write may already have committed.
        }
    }
    override fun close() { closed = true; tunnels.values.forEach { it.close() }; tunnels.clear(); timeouts.clear(); bufferedTargets.clear() }
}
