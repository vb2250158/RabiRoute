package com.rabi.link

import android.content.Context
import android.os.SystemClock
import android.util.Log
import com.rabi.link.agent.PhoneAgentController
import com.rabi.link.modules.rokid.GlassDirectoryReader
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONObject

/** Only the signed-in connection may supply data to a session. */
internal interface MobileAgentSource : AutoCloseable {
    val relay: RabiLinkRelayConfig
    val account: String
    val scope: String
    val eventScope: String
    fun current(): Boolean
    fun elapsed(): Long
    fun recent(): String?
    fun save(document: String)
    fun phone(): MobileAgentDirectory.Endpoint
    fun workers(): List<RabiLinkPc>
    fun markUnconfirmed()
    fun invalidate()
    fun forget()
    fun get(pc: RabiLinkPc, path: String): JSONObject
    fun events(pc: RabiLinkPc): AgentEventStream
    fun trace(message: String)
}

internal class AndroidAgentSource(
    private val app: Context,
    override val relay: RabiLinkRelayConfig,
    override val account: String
) : MobileAgentSource {
    override val eventScope = AiuiGlassesClient.accountScope(relay)
    override val scope = RabiComputerDirectoryCache.scope(app, relay)
    private val prefs = app.getSharedPreferences("rabi_agent_services", Context.MODE_PRIVATE)
    private val reader = GlassDirectoryReader(app, relay)

    override fun current() = account == RabiLinkRelaySettings.accountId(app) &&
        relay == RabiLinkRelaySettings.load(app)

    override fun elapsed() = SystemClock.elapsedRealtime()
    override fun recent() = prefs.getString("recent", null)
    override fun save(document: String) {
        if (current()) prefs.edit().putString("recent", document).apply()
    }

    override fun phone() = MobileAgentDirectory.phone(PhoneAgentController.activityDirectory(app))

    override fun workers(): List<RabiLinkPc> {
        val result = mobileWorkers.read(relay)
        check(current())
        if (result.ownerAccountId.isNotBlank() && result.ownerAccountId != account)
            throw RabiHttpException(403, "Computer directory account changed")
        RabiComputerDirectoryCache.save(app, relay, result.workers)
        return result.workers
    }

    override fun invalidate() = mobileWorkers.invalidate()
    override fun markUnconfirmed() = RabiComputerDirectoryCache.forgetPresence(scope)
    override fun forget() {
        invalidate()
        RabiComputerDirectoryCache.clear(app, relay)
        RabiChatAgentActivity.invalidate(eventScope)
    }

    override fun get(pc: RabiLinkPc, path: String): JSONObject {
        val response = reader.get(pc, path)
        if (response.statusCode != 200) throw RabiHttpException(response.statusCode, "Agent directory unavailable")
        check(response.body.size in 1..2_097_152)
        val result = JSONObject(String(response.body, Charsets.UTF_8))
        check(result.optInt("code") == 0 && result.optBoolean("ok", true))
        trace("directory via=" + response.transport + " mode=" +
            (if (path.contains("state=running")) "running" else "overview"))
        return result.getJSONObject("data")
    }

    override fun events(pc: RabiLinkPc) = MobileAgentEvents(app, relay, pc)
    override fun close() = reader.close()

    override fun trace(message: String) {
        if (BuildConfig.DEBUG) Log.d("RabiAgentSync", message)
    }
}
