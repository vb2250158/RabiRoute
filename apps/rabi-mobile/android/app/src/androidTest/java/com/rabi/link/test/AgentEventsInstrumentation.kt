package com.rabi.link.test

import android.app.Activity
import android.app.Instrumentation
import android.os.Bundle
import android.os.SystemClock
import com.rabi.link.MobileAgentEvents
import com.rabi.link.RabiLinkRelayConfig
import com.rabi.link.transport.PeerLanSignal
import com.rabi.link.transport.RabiSpeechTunnel
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONArray
import org.json.JSONObject

/** Isolated phone + local test PC. Never read the installed user's account or contact a real relay. */
class AgentEventsInstrumentation : Instrumentation() {
    private lateinit var args: Bundle

    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        args = arguments
        start()
    }

    override fun onStart() {
        val answer = Bundle()
        val started = SystemClock.elapsedRealtime()
        val code = try {
            check(targetContext.packageName == "com.rabi.link.assistantacceptance")
            val hosts = JSONArray().put(args.getString("fixture"))
            check(PeerLanSignal.candidates(hosts).single().local)
            val credential = requireNotNull(args.getString("fixtureCredential"))
            require(credential.matches(Regex("[a-f0-9]{48}")))
            val config = RabiLinkRelayConfig("https://fixture.invalid", credential, true)
            val pc = RabiLinkPc("test-pc", "fixture", "Fixture PC", "", "", true, "",
                JSONObject().put("peerUrls", hosts))
            RabiSpeechTunnel(targetContext, config, pc, "manager").use { reader ->
                fun state(): String {
                    val response = reader.requestHttp("GET", "/api/agent/thread-directory?scope=local",
                        JSONObject(), ByteArray(0), 8_000)
                    check(response.status == 200)
                    return JSONObject(String(response.body)).getString("state")
                }
                check(state() == "waiting")
                answer.putLong("initialMs", SystemClock.elapsedRealtime() - started)
                val transport = reader.transport
                check(transport == args.getString("expectedTransport"))
                answer.putString("transport", transport)
                val events = mutableListOf<String>()
                MobileAgentEvents(targetContext, config, pc).use { stream ->
                    stream.listen { event ->
                        events.add(event)
                        if (event == "agent_thread_directory_changed") {
                            check(state() == "running")
                            check(reader.transport == transport)
                        }
                    }
                }
                check(events == listOf("ready", "agent_thread_directory_changed"))
                answer.putString("events", events.joinToString(","))
            }
            Activity.RESULT_OK
        } catch (error: Throwable) {
            answer.putString("error", error.javaClass.simpleName)
            answer.putString("at", error.stackTrace.filter { it.className.startsWith("com.rabi.link.") }
                .take(6).joinToString(",") { it.fileName + ":" + it.lineNumber })
            Activity.RESULT_CANCELED
        }
        answer.putLong("elapsedMs", SystemClock.elapsedRealtime() - started)
        finish(code, answer)
    }
}
