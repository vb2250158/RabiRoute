package com.rabiroute.sdk

import android.content.Context
import android.net.wifi.WifiManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.NetworkInterface
import java.net.URL
import java.util.Collections
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class RabiInstance(
    val guid: String,
    val name: String,
    val computerName: String,
    val deviceType: String,
    val baseUrl: String,
    val host: String,
    val port: Int,
    val version: String?,
    val applicationGenerationId: String,
    val managerInstanceId: String
)

data class RabiLinkEndpoint(
    val url: String,
    val host: String,
    val port: Int,
    val ok: Boolean,
    val status: String,
    val error: String? = null
)

data class RabiLinkDeliveryResult(
    val url: String,
    val ok: Boolean,
    val status: String,
    val messageId: String,
    val replyText: String,
    val rawJson: JSONObject
)

data class RabiLinkBidirectionalResult(
    val inbound: RabiLinkDeliveryResult,
    val outboundJson: JSONObject,
    val repliesJson: JSONObject
)

data class RabiLinkRelayTask(
    val id: String,
    val text: String,
    val normalizedText: String,
    val rawJson: JSONObject
)

data class RabiLinkPc(
    val id: String,
    val guid: String,
    val name: String,
    val appId: String,
    val appName: String,
    val online: Boolean,
    val lastSeenAt: String,
    val rawJson: JSONObject
)

data class RabiLinkMobileState(
    val appId: String,
    val appName: String,
    val selectedTargetDeviceId: String,
    val selectedWorker: RabiLinkPc?,
    val workers: List<RabiLinkPc>,
    val rawJson: JSONObject
) {
    val ownerAccountId: String
        get() = rawJson.optJSONObject("app")?.opt("ownerAccountId") as? String ?: ""
}

class RabiLinkAccountApplication internal constructor(val id: String, val name: String, val token: String)

class RabiLinkAccountApplications internal constructor(
    val accountId: String,
    val username: String,
    val applications: List<RabiLinkAccountApplication>
)

data class RabiLinkMobileAccount @JvmOverloads constructor(
    val id: String,
    val username: String,
    val nickname: String,
    val avatarPng: String?,
    val status: RabiLinkMobileAccountStatus? = null,
) {
    val displayName: String get() = nickname.ifBlank { username }
}

enum class RabiLinkMobileAccountStatus(val wireValue: String) {
    ONLINE("online"), AWAY("away"), BUSY("busy"), DO_NOT_DISTURB("do-not-disturb");

    companion object {
        fun fromWireValue(value: String): RabiLinkMobileAccountStatus? = entries.firstOrNull { it.wireValue == value }
    }
}

class RabiHttpException @JvmOverloads constructor(val statusCode: Int, message: String, val errorCode: String = "") : IllegalStateException(message)

data class RabiLinkAsrSettings(val workers: List<RabiLinkPc>, val selectedWorkerId: String)

data class RabiLinkDeviceStatus(
    val batteryLevel: Int,
    val charging: Boolean,
    val observedAt: String,
    val receivedAt: String,
    val stale: Boolean,
    val rawJson: JSONObject
)

data class RabiLinkPortableObservationReceipt(
    val eventId: String,
    val status: String,
    val cursor: String,
    val acceptedAt: Long,
    val rawJson: JSONObject
)

data class RabiLinkPortableMessage(
    val id: String,
    val text: String,
    val createdAt: Long,
    val proactive: Boolean,
    val final: Boolean,
    val targetDeviceIds: List<String>,
    val targetDeviceKinds: List<String>,
    val presentation: List<String>,
    val priority: String,
    val routeProfileId: String,
    val attachments: List<JSONObject>,
    val rawJson: JSONObject
)

data class RabiLinkPortableMessagePage(
    val messages: List<RabiLinkPortableMessage>,
    val nextCursor: String,
    val cursorReset: Boolean,
    val cursorResetReason: String,
    val shouldContinue: Boolean,
    val status: String,
    val rawJson: JSONObject
)

data class RabiRouteInfo(
    val id: String,
    val name: String,
    val configName: String,
    val routeName: String,
    val enabled: Boolean,
    val running: Boolean,
    val agentRoleId: String,
    val personaDisplayName: String,
    val messageAdapters: List<String>,
    val agentAdapters: List<String>,
    val codexCwd: String,
    val codexThreadName: String,
    val avatarConfigured: Boolean,
    val avatarVersion: String,
    val rawJson: JSONObject
)

data class RabiRouteCatalogRevision(
    val contentHash: String,
    val routeConfigHash: String,
    val presentationHash: String,
    val revision: Long,
    val rawJson: JSONObject
) {
    val isStrong: Boolean
        get() = CONTENT_HASH_PATTERN.matches(contentHash)

    private companion object {
        val CONTENT_HASH_PATTERN = Regex("^[a-f0-9]{64}$")
    }
}

class RabiRouteCatalogResult(
    val routes: List<RabiRouteInfo>,
    val routeCatalog: RabiRouteCatalogRevision,
    val rawJson: JSONObject
) : List<RabiRouteInfo> by routes {
    val contentHash: String
        get() = routeCatalog.contentHash
}

data class RabiAgentBinding(
    val agentAdapter: String? = null,
    val codexCwd: String? = null,
    val codexThreadName: String? = null,
    val copilotCwd: String? = null,
    val copilotCliBin: String? = null,
    val marvisAppId: String? = null,
    val astrbotUrl: String? = null,
    val astrbotUsername: String? = null,
    val astrbotPassword: String? = null,
    val astrbotProjectId: String? = null,
    val astrbotSessionId: String? = null
) {
    fun toJson(): JSONObject {
        val json = JSONObject()
        fun putIfPresent(key: String, value: String?) {
            if (value != null) json.put(key, value)
        }
        putIfPresent("agentAdapter", agentAdapter)
        putIfPresent("codexCwd", codexCwd)
        putIfPresent("codexThreadName", codexThreadName)
        putIfPresent("copilotCwd", copilotCwd)
        putIfPresent("copilotCliBin", copilotCliBin)
        putIfPresent("marvisAppId", marvisAppId)
        putIfPresent("astrbotUrl", astrbotUrl)
        putIfPresent("astrbotUsername", astrbotUsername)
        putIfPresent("astrbotPassword", astrbotPassword)
        putIfPresent("astrbotProjectId", astrbotProjectId)
        putIfPresent("astrbotSessionId", astrbotSessionId)
        return json
    }
}

class RabiRouteSdk @JvmOverloads constructor(
    private val managerBaseUrls: List<String> = emptyList(),
    private val rabiLinkPorts: List<Int> = emptyList(),
    private val timeoutMs: Int = 650,
    private val managerTransport: RabiLinkManagerHttpTransport? = null,
    private val discoveryTimeout: (String,Long)->Long = { _, fallback -> fallback }
) {
    private val timeoutSnapshots = java.util.concurrent.ConcurrentHashMap<String, RabiTimeoutSettings>()
    private fun timeoutScope(url: String): String = URL(url).let { "${it.protocol}://${it.host}:${if(it.port < 0) it.defaultPort else it.port}" }
    /** Any current or future public Manager HTTP path; no per-operation Relay adapter. */
    fun requestMobileManager(relayBaseUrl: String, token: String, targetDeviceId: String, path: String,
                             method: String = "GET", body: String? = null, headers: Map<String,String> = emptyMap(),
                             operationId: String? = null): JSONObject {
        val directory = getMobileState(relayBaseUrl,token)
        val id = targetDeviceId.ifBlank { directory.selectedTargetDeviceId }
        val target = directory.workers.firstOrNull { it.id == id || it.guid == id } ?: error("Target PC is not in the authenticated connection directory")
        return requestMobileWorker(relayBaseUrl, token, target, path, method, body, headers, operationId)
    }

    private fun requestMobileWorker(relayBaseUrl: String, token: String, target: RabiLinkPc, path: String,
                                    method: String = "GET", body: String? = null, headers: Map<String, String> = emptyMap(),
                                    operationId: String? = null): JSONObject {
        require(path.startsWith("/") && !path.startsWith("//") && !path.contains('\\') && !path.contains('\r') && !path.contains('\n'))
        val requestHeaders = headers.toMutableMap()
        requestHeaders.putIfAbsent("content-type","application/json; charset=utf-8")
        val mutation = method !in listOf("GET","HEAD","OPTIONS")
        if(mutation) {
            require(!operationId.isNullOrBlank()) { "A caller-owned original operationId is required" }
            requestHeaders.putIfAbsent("idempotency-key",operationId)
        }
        if(managerTransport != null) {
            val response = managerTransport.request(relayBaseUrl,token,target,method,path,requestHeaders,body?.toByteArray(Charsets.UTF_8) ?: ByteArray(0))
            if (response.statusCode !in 200..299) {
                val errorCode = runCatching { JSONObject(String(response.body, Charsets.UTF_8)).optString("errorCode") }.getOrDefault("")
                throw RabiHttpException(response.statusCode, "Manager HTTP ${response.statusCode}; a dispatched write may need readback", errorCode)
            }
            val json = JSONObject(String(response.body,Charsets.UTF_8))
            requireManagerBusinessSuccess(json)
            return json
        }
        // A platform without an injected native transport has buffered HTTP Relay
        // capability only. This is an explicit downgrade, never a simulated P2P path.
        val request = JSONObject().put("method",method).put("path",path).put("headers",JSONObject().apply { requestHeaders.forEach { (key,value) -> put(key,value) } })
        body?.let { request.put("bodyBase64",java.util.Base64.getEncoder().encodeToString(it.toByteArray(Charsets.UTF_8))) }
        operationId?.let { request.put("operationId",it) }
        val envelope = requestJson("${relayBaseUrl.trimEnd('/')}/api/rabilink/device/api","POST",
            JSONObject().put("targetDeviceId",target.id).put("request",request).toString(),mapOf("X-RabiLink-Token" to token),readTimeoutMs=45000)
        val result = envelope.getJSONObject("data").getJSONObject("structuredContent")
        check(result.optBoolean("ok") && !result.optBoolean("uncertain")) { "Manager request unconfirmed; inspect the original request before retrying" }
        return result.getJSONObject("data").also(::requireManagerBusinessSuccess)
    }

    private fun requireManagerBusinessSuccess(json: JSONObject) {
        val code = json.opt("code")
        check((!json.has("code") || code is Number && code.toDouble() == 0.0) && json.optBoolean("ok",true)) {
            "Manager business response did not confirm the operation: ${json.optString("code")}"
        }
    }

    private fun mobileRouteTarget(relayBaseUrl: String,token: String,targetDeviceId: String): RabiLinkPc {
        val state=getMobileState(relayBaseUrl,token); val target=targetDeviceId.ifBlank { state.selectedTargetDeviceId }
        return state.workers.firstOrNull { it.id == target || it.guid == target } ?: error("Route target is not connected")
    }
    fun scanLan(context: Context): List<RabiInstance> {
        val discoveredEndpoints = RabiRouteNsdDiscovery(context, timeoutMs, discoveryTimeout).discoverManagerEndpoints()
        val discoveredInstances = discoveredEndpoints.map { endpoint ->
            val verified = readIdentityDocument(endpoint.baseUrl)
            RabiRouteDiscoveryContract.requireMatchingIdentity(
                advertised = endpoint.lifecycleIdentity,
                observed = verified.lifecycleIdentity
            )
            verified.instance
        }
        val discoveredBaseUrls = discoveredEndpoints.mapTo(HashSet()) { it.baseUrl }
        val configuredBaseUrls = managerBaseUrls
            .map(::normalizeManagerBaseUrl)
            .distinct()
            .filterNot(discoveredBaseUrls::contains)
        val configuredInstances = scanManagerBaseUrls(configuredBaseUrls)
        val instancesByGuid = LinkedHashMap<String, RabiInstance>()
        for (instance in configuredInstances) instancesByGuid[instance.guid] = instance
        for (instance in discoveredInstances) instancesByGuid[instance.guid] = instance
        return instancesByGuid.values.sortedBy { it.name }
    }

    fun scanManagerBaseUrls(baseUrls: List<String>): List<RabiInstance> {
        val targets = baseUrls.map(::normalizeManagerBaseUrl).distinct()
        if (targets.isEmpty()) return emptyList()
        val executor = Executors.newFixedThreadPool(targets.size.coerceAtMost(32))
        val results = Collections.synchronizedMap(LinkedHashMap<String, RabiInstance>())
        for (baseUrl in targets) {
            executor.submit {
                val instance = runCatching { readIdentity(baseUrl) }.getOrNull()
                if (instance != null) results[instance.guid] = instance
            }
        }
        executor.shutdown()
        val completed = executor.awaitTermination(
            discoveryTimeout("android.discovery.scan",(timeoutMs.toLong() * targets.size / 8L).coerceAtLeast(1500L)),
            TimeUnit.MILLISECONDS
        )
        if (!completed) executor.shutdownNow()
        return results.values.sortedBy { it.name }
    }

    fun scanRabiLinkCallbacks(context: Context): List<RabiLinkEndpoint> {
        val managers = if (rabiLinkPorts.isEmpty()) scanLan(context)
            else runCatching { scanLan(context) }.getOrDefault(emptyList())
        val published = managers.flatMap(::discoverRabiLinkCallbacks)
        if (rabiLinkPorts.isEmpty()) return published.distinctBy { it.url }
        // Existing explicit scan ports remain a caller-selected compatibility path.
        require(rabiLinkPorts.size <= 32 && rabiLinkPorts.all { it in 1..65535 }) { "Explicit callback scan ports are invalid" }
        val hosts = candidateHosts(context)
        val executor = Executors.newFixedThreadPool(32)
        val results = Collections.synchronizedList(ArrayList<RabiLinkEndpoint>())
        results.addAll(published)
        for (host in hosts) for (port in rabiLinkPorts.distinct()) {
            executor.submit { probeRabiLinkCallback(host, port)?.let { results.add(it) } }
        }
        executor.shutdown()
        val completed = executor.awaitTermination(discoveryTimeout("android.discovery.scan",
            (timeoutMs.toLong() * hosts.size.coerceAtMost(254) / 8L).coerceAtLeast(1500L)), TimeUnit.MILLISECONDS)
        if (!completed) executor.shutdownNow()
        return results.distinctBy { it.url }.sortedWith(compareBy<RabiLinkEndpoint> { !it.ok }.thenBy { it.host }.thenBy { it.port })
    }

    fun discoverRabiLinkCallbacks(instance: RabiInstance): List<RabiLinkEndpoint> {
        var snapshot: String? = null
        var cursor = ""
        val cursors = HashSet<String>()
        val urls = LinkedHashSet<String>()
        for (pageNumber in 0 until 16) {
            val query = "method=GET&limit=200" + if (cursor.isEmpty()) "" else "&cursor=" + encodeQuery(cursor)
            val response = getManagerJson(instance, instance.baseUrl + "/api/agent/help?" + query)
            val page = RabiLinkCallbackDiscovery.readPage(instance.baseUrl, instance.applicationGenerationId,
                instance.managerInstanceId, response, snapshot)
            snapshot = page.snapshot
            urls.addAll(page.urls)
            require(urls.size <= 64) { "Callback discovery exceeds its endpoint limit" }
            cursor = page.nextCursor
            if (cursor.isEmpty()) return urls.map { probeRabiLinkCallback(it) }
            require(cursors.add(cursor)) { "Callback catalog repeated a pagination cursor" }
        }
        error("Callback catalog exceeds its pagination limit")
    }

    fun probeRabiLinkCallback(baseUrl: String): RabiLinkEndpoint {
        val parsed = RabiLinkCallbackDiscovery.callbackUrl(baseUrl)
        val port = if (parsed.port == -1) parsed.defaultPort else parsed.port
        return probeCallbackAt(parsed)
            ?: RabiLinkEndpoint(parsed.toExternalForm(), parsed.host, port, false, "unreachable", "No response")
    }

    fun readIdentity(baseUrl: String): RabiInstance {
        return readIdentityDocument(baseUrl).instance
    }

    private fun readIdentityDocument(baseUrl: String): VerifiedManagerIdentity {
        val normalizedBaseUrl = normalizeManagerBaseUrl(baseUrl)
        val parsedBaseUrl = URL(normalizedBaseUrl)
        val response = requestJson(
            "$normalizedBaseUrl${RabiRouteDiscoveryContract.WELL_KNOWN_PATH}",
            "GET",
            null,
            maxResponseBytes = 64 * 1024
        )
        require(response.optInt("code", -1) == 0) {
            "RabiRoute discovery document returned a non-success code."
        }
        val data = response.getJSONObject("data")
        val lifecycleIdentity = RabiRouteDiscoveryContract.requireValidIdentity(
            protocolVersion = data.optInt("protocolVersion", -1),
            applicationGenerationId = data.optString("applicationGenerationId"),
            managerInstanceId = data.optString("managerInstanceId"),
            guid = data.optString("guid")
        )
        timeoutSnapshots[timeoutScope(normalizedBaseUrl)] = RabiTimeoutSettings(data.optJSONObject("timeoutOverrides") ?: JSONObject())
        return VerifiedManagerIdentity(
            instance = RabiInstance(
                guid = data.optString("guid"),
                name = data.optString("name", data.optString("computerName", "RabiRoute")),
                computerName = data.optString("computerName"),
                deviceType = data.optString("deviceType", "RabiRoute Manager"),
                baseUrl = normalizedBaseUrl,
                host = parsedBaseUrl.host,
                port = parsedBaseUrl.port,
                version = data.optString("version").ifBlank { null },
                applicationGenerationId = lifecycleIdentity.applicationGenerationId,
                managerInstanceId = lifecycleIdentity.managerInstanceId
            ),
            lifecycleIdentity = lifecycleIdentity
        )
    }

    private fun normalizeManagerBaseUrl(value: String): String {
        val parsed = URL(value.trim())
        require(parsed.protocol == "http" && parsed.host.isNotBlank()) {
            "Manager base URL must be an explicit HTTP address."
        }
        require(parsed.userInfo == null && parsed.query == null && parsed.ref == null && (parsed.path.isEmpty() || parsed.path == "/")) {
            "Manager base URL must not contain credentials, a path, query, or fragment."
        }
        val port = if (parsed.port == -1) parsed.defaultPort else parsed.port
        require(port in 1..65535) { "Manager base URL must include a valid port." }
        return RabiRouteDiscoveryContract.managerBaseUrl(parsed.host, port)
    }

    fun getRoutes(instance: RabiInstance): List<RabiRouteInfo> =
        getRouteCatalog(instance).routes

    fun getRouteCatalog(instance: RabiInstance): RabiRouteCatalogResult {
        val url = "${instance.baseUrl}/api/rabi/instances/${encodePath(instance.guid)}/routes"
        return routeCatalogResult(getManagerJson(instance, url))
    }

    fun getAgentOptions(instance: RabiInstance, routeId: String): JSONObject {
        val url = "${instance.baseUrl}/api/rabi/instances/${encodePath(instance.guid)}/routes/${encodePath(routeId)}/agent-options"
        return getManagerJson(instance, url).getJSONObject("data")
    }

    fun setAgentBinding(
        instance: RabiInstance,
        routeId: String,
        binding: RabiAgentBinding,
        operationId: String,
        expectedContentHash: String
    ): JSONObject {
        val url = "${instance.baseUrl}/api/rabi/instances/${encodePath(instance.guid)}/routes/${encodePath(routeId)}/agent-binding"
        val response = requestManagerJson(
            instance,
            url,
            "PATCH",
            binding.toJson().toString(),
            routeMutationHeaders(operationId, expectedContentHash)
        )
        requireCommittedMutationReceipt(response, operationId)
        return response.getJSONObject("data")
    }

    @Deprecated(
        message = "Legacy route mutation is disabled: a verified lifecycle lease, caller-owned operationId, and current strong route catalog content hash are required."
    )
    fun setAgentBinding(
        instance: RabiInstance,
        routeId: String,
        binding: RabiAgentBinding
    ): JSONObject = throw UnsupportedOperationException(LEGACY_ROUTE_MUTATION_MESSAGE)

    fun deliverRabiLinkMessage(callbackUrl: String, text: String, routeId: String? = null): RabiLinkDeliveryResult {
        val url = RabiLinkCallbackDiscovery.callbackUrl(callbackUrl).toExternalForm()
        val payload = JSONObject()
            .put("type", "rabilink")
            .put("source", "rabilink-phone-probe")
            .put("sender", "RabiLink 手机测试")
            .put("message", text)
            .put("text", text)
            .put("messageId", "rabilink-phone-probe-${System.currentTimeMillis()}")
        if (!routeId.isNullOrBlank()) payload.put("routeId", routeId)
        val json = requestJson(url, "POST", payload.toString())
        return RabiLinkDeliveryResult(
            url = url,
            ok = json.optBoolean("ok"),
            status = json.optString("status", "unknown"),
            messageId = json.optString("messageId"),
            replyText = json.optString("text", json.optString("reply", json.optString("answer"))),
            rawJson = json
        )
    }

    fun sendRabiLinkReply(instance: RabiInstance, routeId: String, messageId: String, text: String): JSONObject {
        val payload = JSONObject()
            .put("deliveryId", "rabilink-$routeId-$messageId-${text.hashCode()}")
            .put("routeId", routeId)
            .put("channel", "rabilink")
            .put("params", JSONObject()
                .put("proactive", false)
                .put("sourceMessageId", messageId)
                .put("targetDeviceKinds", JSONArray().put("phone")))
            .put("payload", JSONObject()
                .put("type", "text")
                .put("text", text))
        return requestManagerJson(instance, "${instance.baseUrl}/api/agent/send", "POST", payload.toString())
    }

    fun getRabiLinkReplies(instance: RabiInstance, routeId: String, limit: Int = 10, afterId: String = ""): JSONObject {
        val safeLimit = limit.coerceIn(1, 100)
        val after = if (afterId.isBlank()) "" else "&afterId=${encodeQuery(afterId)}"
        val url = "${instance.baseUrl}/api/rabi/instances/${encodePath(instance.guid)}/routes/${encodePath(routeId)}/rabilink-replies?limit=$safeLimit$after"
        return getManagerJson(instance, url).getJSONObject("data")
    }

    fun getRabiLinkReplies(callbackUrl: String, routeId: String, limit: Int = 10, afterId: String = ""): JSONObject {
        val safeLimit = limit.coerceIn(1, 100)
        val base = RabiLinkCallbackDiscovery.callbackUrl(callbackUrl).toExternalForm()
        val after = if (afterId.isBlank()) "" else "&afterId=${encodeQuery(afterId)}"
        val route = if (routeId.isBlank()) "" else "&routeId=${encodeQuery(routeId)}"
        val json = getJson("$base/replies?limit=$safeLimit$route$after")
        return json.optJSONObject("data") ?: json
    }

    fun runRabiLinkBidirectionalSmoke(instance: RabiInstance, routeId: String, callbackUrl: String): RabiLinkBidirectionalResult {
        val inbound = deliverRabiLinkMessage(
            callbackUrl,
            "RabiLink 双向烟测：手机投递到 Codex，请忽略。",
            routeId
        )
        val outbound = sendRabiLinkReply(
            instance,
            routeId,
            inbound.messageId,
            "RabiLink 双向烟测回包：Codex 到电脑端 worker，请忽略。"
        )
        val replies = getRabiLinkReplies(instance, routeId, 10)
        return RabiLinkBidirectionalResult(inbound, outbound, replies)
    }

    fun claimRabiLinkRelayTasks(
        relayBaseUrl: String,
        token: String,
        deviceId: String,
        waitMs: Int = 0,
        limit: Int = 1
    ): List<RabiLinkRelayTask> {
        val url = "${relayBaseUrl.trimEnd('/')}/worker/tasks" +
            "?limit=${limit.coerceIn(1, 10)}" +
            "&waitMs=${waitMs.coerceIn(0, 60000)}" +
            "&deviceId=${encodeQuery(deviceId)}"
        val json = requestJson(
            url,
            "GET",
            null,
            mapOf("X-RabiLink-Token" to token),
            readTimeoutMs = waitMs.coerceAtLeast(1000) + 8000
        )
        val tasks = json.optJSONArray("tasks") ?: return emptyList()
        return (0 until tasks.length()).mapNotNull { index ->
            val item = tasks.optJSONObject(index) ?: return@mapNotNull null
            val id = item.optString("id")
            if (id.isBlank()) return@mapNotNull null
            RabiLinkRelayTask(
                id = id,
                text = item.optString("text"),
                normalizedText = item.optString("normalizedText"),
                rawJson = item
            )
        }
    }

    fun appendRabiLinkRelayMessage(relayBaseUrl: String, token: String, taskId: String, text: String, final: Boolean = false): JSONObject {
        val payload = JSONObject()
            .put("text", text)
            .put("final", final)
        return requestJson(
            "${relayBaseUrl.trimEnd('/')}/worker/tasks/${encodePath(taskId)}/messages",
            "POST",
            payload.toString(),
            mapOf("X-RabiLink-Token" to token),
            readTimeoutMs = 10000
        )
    }

    fun finishRabiLinkRelayTask(relayBaseUrl: String, token: String, taskId: String, text: String = "", ok: Boolean = true): JSONObject {
        val payload = JSONObject()
            .put("ok", ok)
            .put("final", true)
        if (text.isNotBlank()) payload.put("text", text)
        return requestJson(
            "${relayBaseUrl.trimEnd('/')}/worker/tasks/${encodePath(taskId)}/finish",
            "POST",
            payload.toString(),
            mapOf("X-RabiLink-Token" to token),
            readTimeoutMs = 10000
        )
    }

    /** Exchange the current Relay connection for a WebView session scoped to this computer. */
    @JvmOverloads
    fun openMobileSettingsSession(relayBaseUrl: String, token: String, targetDeviceId: String,
                                  targetDeviceGuid: String? = null): JSONObject {
        require(targetDeviceGuid == null || targetDeviceGuid.isNotBlank())
        val payload = JSONObject().put("targetDeviceId", targetDeviceId).put("targetDeviceGuid", targetDeviceGuid)
        val session = requestJson("${relayBaseUrl.trimEnd('/')}/api/rabilink/mobile/web-session", "POST",
            payload.toString(), mapOf("X-RabiLink-Token" to token), maxResponseBytes = 4096).getJSONObject("data")
        if (targetDeviceGuid != null) {
            check(session.opt("targetDeviceId") == targetDeviceId && session.opt("targetDeviceGuid") == targetDeviceGuid) {
                "The Relay did not confirm the selected device. Refresh the device list or update the Relay."
            }
        }
        return session
    }

    /** Authenticated connection roster only; profiles and personas are PC-owned. */
    fun getDeviceConnections(relayBaseUrl: String, token: String): JSONObject {
        val reply = requestJson("${relayBaseUrl.trimEnd('/')}/api/rabilink/devices/connections", "GET", null,
            mapOf("X-RabiLink-Token" to token), readTimeoutMs = 10000)
        return reply.optJSONObject("data") ?: error("Invalid device connection directory")
    }

    fun getMobileState(relayBaseUrl: String, token: String): RabiLinkMobileState {
        val json = requestJson(
            "${relayBaseUrl.trimEnd('/')}/api/rabilink/mobile/state",
            "GET",
            null,
            mapOf("X-RabiLink-Token" to token),
            readTimeoutMs = 10000
        )
        return mobileStateFromJson(json)
    }

    /** Reads the applications owned by a Relay account using the existing integration API. */
    fun getMobileAccountApplications(relayBaseUrl: String, username: String, password: String): RabiLinkAccountApplications {
        val url = java.net.URI(relayBaseUrl)
        require(url.host != null && url.rawUserInfo == null && url.rawQuery == null && url.rawFragment == null &&
            (url.scheme == "https" || (url.scheme == "http" && url.host in setOf("localhost", "127.0.0.1", "[::1]")))) {
            "请填写 HTTPS 的 RabiLink 服务器地址"
        }
        val credentials = android.util.Base64.encodeToString(
            "$username:$password".toByteArray(Charsets.UTF_8), android.util.Base64.NO_WRAP
        )
        val response = requestJson(
            "${relayBaseUrl.trimEnd('/')}/manage/api/state?integration=1", "GET", null,
            mapOf("X-RabiLink-Admin-Auth" to credentials), readTimeoutMs = 10000
        )
        val account = response.optJSONObject("account")
        val accountId = account?.optString("id").orEmpty()
        check(accountId.isNotBlank()) { "服务器未确认账号" }
        val rows = response.getJSONArray("apps")
        val applications = (0 until rows.length()).mapNotNull { index ->
            val row = rows.optJSONObject(index) ?: return@mapNotNull null
            val id = row.optString("id")
            val token = row.opt("token") as? String ?: return@mapNotNull null
            if (row.optString("ownerAccountId") != accountId || !row.optBoolean("enabled") || id.isBlank() || token.isBlank())
                return@mapNotNull null
            RabiLinkAccountApplication(id, row.optString("name").ifBlank { id }, token)
        }
        return RabiLinkAccountApplications(accountId, account?.optString("username").orEmpty(), applications)
    }

    /** Reads only the account that owns the authenticated mobile connection. */
    fun getMobileAccount(relayBaseUrl: String, token: String): RabiLinkMobileAccount =
        requestMobileAccount(relayBaseUrl, token, "GET", null)

    /** Updates only the provided profile fields. An empty nickname restores the username display. */
    fun updateMobileAccountProfile(
        relayBaseUrl: String, token: String, accountId: String, nickname: String?, avatarPng: String?,
    ): RabiLinkMobileAccount {
        require(nickname != null || avatarPng != null)
        val body = JSONObject().put("accountId", accountId).put("nickname", nickname).put("avatar", avatarPng)
        return requestMobileAccount(relayBaseUrl, token, "PATCH", body.toString()).also { saved ->
            check(saved.id == accountId && (nickname == null || saved.nickname == nickname) &&
                (avatarPng == null || saved.avatarPng == avatarPng)) { "Mobile account profile was not confirmed" }
        }
    }

    private fun requestMobileAccount(relayBaseUrl: String, token: String, method: String, body: String?): RabiLinkMobileAccount {
        val data = requestJson(
            "${relayBaseUrl.trimEnd('/')}/api/rabilink/mobile/account", method, body,
            mapOf("X-RabiLink-Token" to token), readTimeoutMs = 10000, maxResponseBytes = 512 * 1024
        ).getJSONObject("data")
        val account = data.getJSONObject("account")
        return RabiLinkMobileAccount(account.getString("id"), account.getString("username"),
            account.opt("nickname") as? String ?: "", data.opt("avatar") as? String,
            RabiLinkMobileAccountStatus.fromWireValue(account.optString("status")))
    }

    fun setMobileAccountStatus(relayBaseUrl: String, token: String, accountId: String, status: RabiLinkMobileAccountStatus): RabiLinkMobileAccountStatus {
        val data = requestJson(
            "${relayBaseUrl.trimEnd('/')}/api/rabilink/mobile/account/status", "PATCH",
            JSONObject().put("status", status.wireValue).toString(),
            mapOf("X-RabiLink-Token" to token), readTimeoutMs = 10000
        ).getJSONObject("data")
        check(data.getString("id") == accountId && data.getString("status") == status.wireValue) {
            "Mobile account status was not confirmed"
        }
        return status
    }

    @JvmOverloads
    fun publishPortableObservation(
        relayBaseUrl: String,
        token: String,
        text: String,
        sourceDeviceId: String,
        sourceDeviceKind: String,
        sourceDeviceName: String = "",
        transport: String = "phone-companion",
        clientMessageId: String = "portable-${System.currentTimeMillis()}",
        capturedAt: Long = System.currentTimeMillis(),
        sessionId: String = ""
    ): RabiLinkPortableObservationReceipt {
        val payload = JSONObject()
            .put("text", text)
            .put("type", "rabilink.observation")
            .put("deliveryMode", "observe")
            .put("source", "rabilink-portable-device")
            .put("sourceDeviceId", sourceDeviceId)
            .put("sourceDeviceKind", sourceDeviceKind)
            .put("transport", transport)
            .put("clientMessageId", clientMessageId)
            .put("capturedAt", capturedAt)
        if (sourceDeviceName.isNotBlank()) payload.put("sourceDeviceName", sourceDeviceName)
        if (sessionId.isNotBlank()) payload.put("sessionId", sessionId)
        val json = requestJson(
            "${relayBaseUrl.trimEnd('/')}/api/rabilink/devices/input",
            "POST",
            payload.toString(),
            mapOf("X-RabiLink-Token" to token),
            readTimeoutMs = 10000
        )
        return RabiLinkPortableObservationReceipt(
            eventId = json.optString("eventId"),
            status = json.optString("status"),
            cursor = json.optString("nextCursor", json.optString("cursor")),
            acceptedAt = json.optLong("acceptedAt"),
            rawJson = json
        )
    }

    @JvmOverloads
    fun getPortableMessages(
        relayBaseUrl: String,
        token: String,
        deviceId: String,
        deviceKind: String,
        after: String = "",
        waitMs: Int = 0,
        continuous: Boolean = true
    ): RabiLinkPortableMessagePage {
        val query = listOf(
            "deviceId=${encodeQuery(deviceId)}",
            "deviceKind=${encodeQuery(deviceKind)}",
            "after=${encodeQuery(after)}",
            "waitMs=${waitMs.coerceIn(0, 60000)}",
            "stream=${if (continuous) 1 else 0}"
        ).joinToString("&")
        val json = requestJson(
            "${relayBaseUrl.trimEnd('/')}/api/rabilink/devices/messages?$query",
            "GET",
            null,
            mapOf("X-RabiLink-Token" to token),
            readTimeoutMs = waitMs.coerceAtLeast(1000) + 8000
        )
        val items = json.optJSONArray("messages")
        val messages = (0 until (items?.length() ?: 0)).mapNotNull { index ->
            items?.optJSONObject(index)?.let { portableMessageFromJson(it) }
        }
        return RabiLinkPortableMessagePage(
            messages = messages,
            nextCursor = json.optString("nextCursor", json.optString("cursor")),
            cursorReset = json.optBoolean("cursorReset"),
            cursorResetReason = json.optString("cursorResetReason"),
            shouldContinue = json.optBoolean("shouldContinue"),
            status = json.optString("status"),
            rawJson = json
        )
    }

    fun publishMobileDeviceStatus(
        relayBaseUrl: String,
        token: String,
        batteryLevel: Int,
        charging: Boolean,
        observedAt: String
    ): RabiLinkDeviceStatus {
        val payload = JSONObject()
            .put("batteryLevel", batteryLevel.coerceIn(0, 100))
            .put("charging", charging)
            .put("observedAt", observedAt)
        val json = requestMobileManager(relayBaseUrl,token,mobileBusinessOwner(relayBaseUrl,token),"/api/rabilink/mobile/device-status","POST",payload.toString(),
            operationId="device-status:" + observedAt.replace(Regex("[^A-Za-z0-9:._-]"),"_"))
        val status = json.getJSONObject("deviceStatus")
        return RabiLinkDeviceStatus(
            batteryLevel = status.getInt("batteryLevel"),
            charging = status.optBoolean("charging"),
            observedAt = status.optString("observedAt"),
            receivedAt = status.optString("receivedAt"),
            stale = status.optBoolean("stale"),
            rawJson = status
        )
    }

    fun selectMobileRabiPc(relayBaseUrl: String, token: String, targetDeviceId: String): RabiLinkMobileState {
        val payload = JSONObject().put("targetDeviceId", targetDeviceId)
        val json = requestJson(
            "${relayBaseUrl.trimEnd('/')}/api/rabilink/mobile/target",
            "PATCH",
            payload.toString(),
            mapOf("X-RabiLink-Token" to token),
            readTimeoutMs = 10000
        )
        return mobileStateFromJson(json)
    }

    private fun mobileBusinessOwner(relayBaseUrl: String, token: String): String =
        getMobileState(relayBaseUrl, token).rawJson.optString("connectionOwnerDeviceId").ifBlank { error("MOBILE_OWNER_PC_NOT_CONFIGURED") }

    fun mobileAsrSettings(relayBaseUrl: String, token: String, priority: List<String>? = null): RabiLinkAsrSettings {
        val json = requestMobileManager(relayBaseUrl,token,mobileBusinessOwner(relayBaseUrl,token),"/api/rabilink/mobile/asr-settings",
            if(priority == null) "GET" else "PATCH",priority?.let { JSONObject().put("priority",JSONArray(it)).toString() },
            operationId=priority?.let { "asr-priority:" + java.util.UUID.randomUUID() })
        val rows = json.getJSONArray("workers")
        return RabiLinkAsrSettings((0 until rows.length()).map { rabiLinkPcFromJson(rows.getJSONObject(it)) }, json.optString("selectedWorkerId"))
    }

    fun getMobileRoutes(relayBaseUrl: String, token: String, targetDeviceId: String = ""): List<RabiRouteInfo> =
        getMobileRouteCatalog(relayBaseUrl, token, targetDeviceId).routes.filter { route ->
            !route.rawJson.optBoolean("isPersonaOnly") && route.enabled &&
                route.messageAdapters.any { it.equals("rabilink", ignoreCase = true) } &&
                !(route.rawJson.optJSONArray("messageAdaptersDisabled")?.let { disabled ->
                    (0 until disabled.length()).any { disabled.optString(it).equals("rabilink", ignoreCase = true) }
                } ?: false)
        }

    fun getMobileRouteCatalog(
        relayBaseUrl: String,
        token: String,
        targetDeviceId: String = ""
    ): RabiRouteCatalogResult {
        val worker = mobileRouteTarget(relayBaseUrl,token,targetDeviceId)
        return getMobileRouteCatalog(relayBaseUrl, token, worker)
    }

    /** Reads a PC obtained from this connection's authenticated mobile directory. */
    fun getMobileRouteCatalog(relayBaseUrl: String, token: String, worker: RabiLinkPc): RabiRouteCatalogResult {
        val json = requestMobileWorker(relayBaseUrl,token,worker,"/api/rabi/instances/${encodePath(worker.guid.ifBlank { worker.id })}/routes?includeProfiles=true&presentation=mobile")
        return routeCatalogResult(json)
    }

    fun getMobileRouteAgentActivity(relayBaseUrl: String, token: String, worker: RabiLinkPc, routeId: String): String {
        val path = "/api/rabi/instances/${encodePath(worker.guid.ifBlank { worker.id })}/routes/${encodePath(routeId)}/agent-activity"
        return requestMobileWorker(relayBaseUrl, token, worker, path).getJSONObject("data").getString("status")
    }

    fun getMobileAgentOptions(relayBaseUrl: String, token: String, routeId: String, targetDeviceId: String = ""): JSONObject {
        val worker = mobileRouteTarget(relayBaseUrl,token,targetDeviceId)
        return requestMobileManager(relayBaseUrl,token,worker.id,"/api/rabi/instances/${encodePath(worker.guid.ifBlank { worker.id })}/routes/${encodePath(routeId)}/agent-options").getJSONObject("data")
    }

    fun setMobileAgentBinding(
        relayBaseUrl: String,
        token: String,
        routeId: String,
        binding: RabiAgentBinding,
        operationId: String,
        expectedContentHash: String,
        targetDeviceId: String = ""
    ): JSONObject {
        val worker = mobileRouteTarget(relayBaseUrl,token,targetDeviceId)
        val response = requestMobileManager(relayBaseUrl,token,worker.id,"/api/rabi/instances/${encodePath(worker.guid.ifBlank { worker.id })}/routes/${encodePath(routeId)}/agent-binding",
            "PATCH",binding.toJson().toString(),routeMutationHeaders(operationId,expectedContentHash),operationId)
        requireCommittedMutationReceipt(response, operationId)
        return response.getJSONObject("data")
    }

    @Deprecated(
        message = "Legacy route mutation is disabled: a verified lifecycle lease, caller-owned operationId, and current strong route catalog content hash are required."
    )
    fun setMobileAgentBinding(
        relayBaseUrl: String,
        token: String,
        routeId: String,
        binding: RabiAgentBinding,
        targetDeviceId: String = ""
    ): JSONObject = throw UnsupportedOperationException(LEGACY_ROUTE_MUTATION_MESSAGE)

    private fun managerLifecycleHeaders(instance: RabiInstance): Map<String, String> {
        require(instance.applicationGenerationId.isNotBlank() && instance.managerInstanceId.isNotBlank()) {
            "Manager operations require a complete lifecycle lease."
        }
        return mapOf(
            "x-rabiroute-expected-application-generation-id" to instance.applicationGenerationId,
            "x-rabiroute-expected-manager-instance-id" to instance.managerInstanceId
        )
    }

    private fun getManagerJson(instance: RabiInstance, url: String): JSONObject =
        requestJson(url, "GET", null, managerLifecycleHeaders(instance))

    private fun requestManagerJson(
        instance: RabiInstance,
        url: String,
        method: String,
        body: String?,
        headers: Map<String, String> = emptyMap()
    ): JSONObject = requestJson(url, method, body, managerLifecycleHeaders(instance) + headers)

    private fun routeCatalogResult(json: JSONObject): RabiRouteCatalogResult {
        val data = json.optJSONObject("data") ?: JSONObject()
        val items = data.optJSONArray("routes") ?: json.optJSONArray("routes") ?: JSONArray()
        val routes = (0 until items.length()).mapNotNull { index ->
            items.optJSONObject(index)?.let { routeInfoFromJson(it) }
        }
        val catalog = json.optJSONObject("routeCatalog")
            ?: data.optJSONObject("routeCatalog")
            ?: JSONObject()
        val contentHash = catalog.optString("contentHash").trim().lowercase()
        val routeConfigHash = catalog.optString("routeConfigHash", contentHash).trim().lowercase()
        val presentationHash = catalog.optString("presentationHash").trim().lowercase()
        return RabiRouteCatalogResult(
            routes = routes,
            routeCatalog = RabiRouteCatalogRevision(
                contentHash = contentHash,
                routeConfigHash = routeConfigHash,
                presentationHash = presentationHash,
                revision = catalog.optLong("revision", 0L),
                rawJson = catalog
            ),
            rawJson = json
        )
    }

    private fun routeMutationHeaders(operationId: String, expectedContentHash: String): Map<String, String> {
        val normalizedOperationId = operationId.trim()
        val normalizedContentHash = expectedContentHash.trim().lowercase()
        require(OPERATION_ID_PATTERN.matches(normalizedOperationId)) {
            "Route mutation requires a caller-owned stable operationId."
        }
        require(CONTENT_HASH_PATTERN.matches(normalizedContentHash)) {
            "Route mutation requires the current strong route catalog content hash."
        }
        return mapOf(
            "Idempotency-Key" to normalizedOperationId,
            "If-Match" to normalizedContentHash
        )
    }

    private fun requireCommittedMutationReceipt(json: JSONObject, expectedOperationId: String) {
        val data = json.optJSONObject("data")
        val receipt = json.optJSONObject("receipt")
            ?: json.optJSONObject("mutationReceipt")
            ?: data?.optJSONObject("receipt")
            ?: throw IllegalStateException("Route mutation response is missing an explicit committed receipt.")
        val operationId = receipt.optString("operationId").trim()
        val status = receipt.optString("status", receipt.optString("state")).trim().lowercase()
        val contentHash = receipt.optString("contentHash", receipt.optString("routeConfigHash"))
            .trim()
            .lowercase()
            .ifBlank {
                val catalog = json.optJSONObject("routeCatalog")
                catalog?.let { it.optString("routeConfigHash", it.optString("contentHash")) }
                    ?.trim()
                    ?.lowercase()
                    .orEmpty()
        }
        require(operationId == expectedOperationId.trim()) {
            "Route mutation receipt does not match the caller-owned operationId."
        }
        require(status == "committed") {
            "Route mutation response is not an explicit committed receipt."
        }
        require(CONTENT_HASH_PATTERN.matches(contentHash)) {
            "Route mutation receipt is missing a strong committed content hash."
        }
    }

    private fun getJson(url: String): JSONObject = requestJson(url, "GET", null)

    private fun probeRabiLinkCallback(host: String, port: Int): RabiLinkEndpoint? =
        probeCallbackAt(URL("http", host, port, "/rabilink"))

    private fun probeCallbackAt(parsed: URL): RabiLinkEndpoint? {
        val url = parsed.toExternalForm()
        val port = if (parsed.port == -1) parsed.defaultPort else parsed.port
        return try {
            val json = getJson(url)
            val ok = json.optBoolean("ok") && json.optString("adapterType") == "rabilink"
            RabiLinkEndpoint(
                url = url,
                host = parsed.host,
                port = port,
                ok = ok,
                status = json.optString("status", if (ok) "ready" else "unexpected")
            )
        } catch (error: Throwable) {
            null
        }
    }

    internal fun requestJson(
        url: String,
        method: String,
        body: String?,
        headers: Map<String, String> = emptyMap(),
        readTimeoutMs: Int = timeoutMs,
        maxResponseBytes: Int = 4 * 1024 * 1024
    ): JSONObject {
        val timeouts = timeoutSnapshots[timeoutScope(url)] ?: RabiTimeoutSettings()
        fun configured(key: String, fallback: Long): Int {
            val direct = timeouts.get(key,discoveryTimeout(key,fallback))
            val token = headers.entries.firstOrNull { it.key.equals("X-RabiLink-Token",true) }?.value.orEmpty()
            return (managerTransport?.timeout(URL(url).let { "${it.protocol}://${it.authority}" },token,key,direct) ?: direct).toInt()
        }
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = configured("android.sdk.connect", timeoutMs.toLong())
            readTimeout = configured("android.sdk.read", readTimeoutMs.toLong())
            instanceFollowRedirects = false
            setRequestProperty("accept", "application/json")
            setRequestProperty("X-Rabi-Timeout-Ms", readTimeout.toString())
            for ((key, value) in headers) setRequestProperty(key, value)
            if (body != null) {
                doOutput = true
                setRequestProperty("content-type", "application/json; charset=utf-8")
            }
        }
        try {
            if (body != null) connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val responseCode = connection.responseCode
            val stream = if (responseCode in 200..299) connection.inputStream else connection.errorStream
            if (connection.contentLengthLong > maxResponseBytes) {
                throw IllegalStateException("JSON response exceeds the bounded client size.")
            }
            val text = stream?.use { readBoundedUtf8(it, maxResponseBytes) }.orEmpty()
            if (responseCode !in 200..299) {
                val message = runCatching { JSONObject(text).optString("message") }.getOrNull().orEmpty()
                throw RabiHttpException(responseCode, message.ifBlank { "HTTP $responseCode" })
            }
            return JSONObject(text.ifBlank { "{}" })
        } finally {
            connection.disconnect()
        }
    }

    private fun candidateHosts(context: Context): List<String> {
        val hosts = LinkedHashSet<String>()
        for (address in localIpv4Addresses()) {
            hosts.add(address)
            val prefix = address.substringBeforeLast('.', "")
            if (prefix.isNotBlank()) for (i in 1..254) hosts.add("$prefix.$i")
        }
        wifiIpv4(context)?.let { address ->
            hosts.add(address)
            val prefix = address.substringBeforeLast('.', "")
            if (prefix.isNotBlank()) for (i in 1..254) hosts.add("$prefix.$i")
        }
        return hosts.toList()
    }

    private fun localIpv4Addresses(): List<String> {
        val result = ArrayList<String>()
        val interfaces = NetworkInterface.getNetworkInterfaces() ?: return result
        for (networkInterface in interfaces) {
            val addresses = networkInterface.inetAddresses
            for (address in addresses) {
                val text = address.hostAddress ?: continue
                if (!address.isLoopbackAddress && text.count { it == '.' } == 3) result.add(text)
            }
        }
        return result.distinct()
    }

    private fun wifiIpv4(context: Context): String? {
        val manager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager ?: return null
        val value = manager.connectionInfo?.ipAddress ?: return null
        if (value == 0) return null
        return listOf(
            value and 0xff,
            value shr 8 and 0xff,
            value shr 16 and 0xff,
            value shr 24 and 0xff
        ).joinToString(".")
    }

    private fun encodePath(value: String): String =
        java.net.URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    private fun encodeQuery(value: String): String =
        java.net.URLEncoder.encode(value, "UTF-8")

    private fun targetQuery(targetDeviceId: String): String =
        if (targetDeviceId.isBlank()) "" else "?targetDeviceId=${encodeQuery(targetDeviceId)}"

    private fun routeInfoFromJson(item: JSONObject): RabiRouteInfo =
        RabiRouteInfo(
            id = item.optString("id"),
            name = item.optString("name"),
            configName = item.optString("configName"),
            routeName = item.optString("routeName"),
            enabled = item.optBoolean("enabled"),
            running = item.optBoolean("running"),
            agentRoleId = item.optString("agentRoleId"),
            personaDisplayName = item.optString("personaDisplayName"),
            messageAdapters = item.optJSONArray("messageAdapters").toStringList(),
            agentAdapters = item.optJSONArray("agentAdapters").toStringList(),
            codexCwd = item.optString("codexCwd"),
            codexThreadName = item.optString("codexThreadName"),
            avatarConfigured = item.optBoolean("avatarConfigured"),
            avatarVersion = item.optString("avatarVersion"),
            rawJson = item
        )

    private fun rabiLinkPcFromJson(item: JSONObject): RabiLinkPc =
        RabiLinkPc(
            id = item.optString("id"),
            guid = item.optString("guid"),
            name = item.optString("name", item.optString("id", "Rabi PC")),
            appId = item.optString("appId"),
            appName = item.optString("appName"),
            online = item.optBoolean("online"),
            lastSeenAt = item.optString("lastSeenAt"),
            rawJson = item
        )

    private fun mobileStateFromJson(json: JSONObject): RabiLinkMobileState {
        val workersJson = json.optJSONArray("workers")
        val workers = (0 until (workersJson?.length() ?: 0)).mapNotNull { index ->
            workersJson?.optJSONObject(index)?.let { rabiLinkPcFromJson(it) }
        }
        val app = json.optJSONObject("app") ?: JSONObject()
        return RabiLinkMobileState(
            appId = app.optString("id"),
            appName = app.optString("name"),
            selectedTargetDeviceId = json.optString("selectedTargetDeviceId"),
            selectedWorker = json.optJSONObject("selectedWorker")?.let { rabiLinkPcFromJson(it) },
            workers = workers,
            rawJson = json
        )
    }

    private fun portableMessageFromJson(item: JSONObject): RabiLinkPortableMessage =
        RabiLinkPortableMessage(
            id = item.optString("id"),
            text = item.optString("text"),
            createdAt = item.optLong("createdAt"),
            proactive = item.optBoolean("proactive"),
            final = item.optBoolean("final"),
            targetDeviceIds = item.optJSONArray("targetDeviceIds").toStringList(),
            targetDeviceKinds = item.optJSONArray("targetDeviceKinds").toStringList(),
            presentation = item.optJSONArray("presentation").toStringList(),
            priority = item.optString("priority", "normal"),
            routeProfileId = item.optString("routeProfileId"),
            attachments = item.optJSONArray("attachments").toObjectList(),
            rawJson = item
        )

    private fun JSONArray?.toStringList(): List<String> {
        if (this == null) return emptyList()
        return (0 until length()).map { optString(it) }.filter { it.isNotBlank() }
    }

    private fun JSONArray?.toObjectList(): List<JSONObject> {
        if (this == null) return emptyList()
        return (0 until length()).mapNotNull { optJSONObject(it) }
    }

    private companion object {
        val CONTENT_HASH_PATTERN = Regex("^[a-f0-9]{64}$")
        val OPERATION_ID_PATTERN = Regex("^[A-Za-z0-9:._-]{1,256}$")
        const val LEGACY_ROUTE_MUTATION_MESSAGE =
            "Legacy route mutation is disabled: a verified lifecycle lease, caller-owned operationId, and current strong route catalog content hash are required."
    }

    private fun readBoundedUtf8(stream: InputStream, maxBytes: Int): String {
        val output = ByteArrayOutputStream(minOf(maxBytes, 16 * 1024))
        val buffer = ByteArray(8 * 1024)
        while (true) {
            val read = stream.read(buffer)
            if (read < 0) break
            if (output.size() + read > maxBytes) throw IllegalStateException("JSON response exceeds the bounded client size.")
            output.write(buffer, 0, read)
        }
        return output.toByteArray().toString(Charsets.UTF_8)
    }

    private data class VerifiedManagerIdentity(
        val instance: RabiInstance,
        val lifecycleIdentity: RabiRouteManagerLifecycleIdentity
    )
}
