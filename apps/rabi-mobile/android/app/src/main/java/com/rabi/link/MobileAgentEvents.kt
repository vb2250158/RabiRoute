package com.rabi.link

import android.content.Context
import com.rabi.link.transport.RabiSpeechTunnel
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONObject

/** Only event names are needed for invalidation. Do not retain payloads from unrelated Manager events. */
internal class AgentEventDecoder(private val notify: (String) -> Unit) {
    private val line = StringBuilder()
    private var event = ""
    private var ignoreLine = false

    fun accept(bytes: ByteArray) {
        for (byte in bytes) {
            val c = byte.toInt().toChar()
            if (c == '\r') continue
            if (c != '\n') {
                if (line.length < 128) line.append(c) else ignoreLine = true
                continue
            }
            if (!ignoreLine) {
                if (line.isEmpty()) {
                    if (event == "ready" || event == "agent_thread_directory_changed") notify(event)
                    event = ""
                } else if (line.startsWith("event:")) event = line.substring(6).trim()
            }
            line.setLength(0)
            ignoreLine = false
        }
    }
}

internal interface AgentEventStream : AutoCloseable {
    fun listen(notify: (String) -> Unit)
}

/** Use a dedicated event stream, so a long-lived subscription cannot block HTTP on the request tunnel. */
internal class MobileAgentEvents(app: Context, relay: RabiLinkRelayConfig, pc: RabiLinkPc) : AgentEventStream {
    private val tunnel = RabiSpeechTunnel(app, relay, pc, "manager")

    override fun listen(notify: (String) -> Unit) {
        val events = AgentEventDecoder(notify)
        tunnel.streamHttp("GET", "/api/events", JSONObject().put("accept", "text/event-stream"),
            ByteArray(0).inputStream(), false,
            { code, headers ->
                check(code == 200 && headers.optString("content-type").startsWith("text/event-stream", true)) {
                    "Manager event stream unavailable"
                }
            }, events::accept)
    }

    override fun close() = tunnel.close()
}
