package com.rabi.link.models

import org.java_websocket.WebSocketImpl
import org.java_websocket.client.WebSocketClient
import org.java_websocket.drafts.Draft_6455
import org.java_websocket.handshake.ServerHandshake
import java.nio.ByteBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException

/** One authenticated, single-use Realtime socket. No redirects, rediscovery or automatic retries. */
internal interface PhoneDuplexSocket : AutoCloseable {
    interface Listener {
        fun opened()
        fun received(json: String)
        fun failed(code: String)
    }
    fun connect()
    fun send(event: String)
}

internal class PhoneDuplexWebSocket(endpoint: PhoneDuplex.Endpoint, listener: PhoneDuplexSocket.Listener) : PhoneDuplexSocket {
    @Volatile private var stopped = false
    private val disconnected = CountDownLatch(1)
    private val client = object : WebSocketClient(
        endpoint.url, Draft_6455(emptyList(), 2 * 1024 * 1024),
        mapOf("Authorization" to "Bearer " + endpoint.secret), 12_000
    ) {
        override fun onOpen(handshake: ServerHandshake) {
            if (stopped) closeConnection(1000, "") else listener.opened()
        }

        override fun onMessage(message: String) {
            if (!stopped) listener.received(message)
        }

        override fun onMessage(bytes: ByteBuffer) {
            if (!stopped) listener.failed("PROTOCOL")
        }

        override fun onClose(code: Int, reason: String?, remote: Boolean) {
            disconnected.countDown()
            if (stopped) return
            // Never surface provider messages. A handshake or close reason may echo a credential.
            val status = reason?.let { Regex("""\b(401|403|404|429)\b""").find(it)?.value }
            listener.failed(when {
                status == "401" || status == "403" || code == 1008 -> "DENIED"
                status == "404" -> "MODEL"
                status == "429" -> "QUOTA"
                else -> "DISCONNECTED"
            })
        }

        override fun onError(error: Exception?) {
            if (!stopped) listener.failed(if (error is SSLException) "TLS" else "NETWORK")
        }
    }

    init {
        require(endpoint.url.scheme == "wss")
        client.connectionLostTimeout = 15
        client.isTcpNoDelay = true
    }

    override fun connect() = client.connect()

    override fun send(event: String) {
        // The library queues sends without a bound. Fail a stalled connection before voice gets stale.
        check(!stopped && client.isOpen && (client.connection as WebSocketImpl).outQueue.size < 64)
        client.send(event)
    }

    override fun close() {
        stopped = true
        try {
            if (client.isOpen) {
                // Discard queued speech, then give a reachable peer its WebSocket close frame.
                (client.connection as WebSocketImpl).outQueue.clear()
                client.close()
                disconnected.await(600, TimeUnit.MILLISECONDS)
            }
        } finally {
            if (!client.isClosed) client.closeConnection(1000, "")
            client.socket?.close()
        }
    }
}
