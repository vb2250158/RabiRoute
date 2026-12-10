package com.rabi.link.test

import android.app.Activity
import android.app.Instrumentation
import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import com.rabi.link.AiuiGlassesClient
import com.rabi.link.RabiChatStore
import com.rabi.link.RabiLinkRelayConfig
import com.rabi.link.modules.rokid.RabiGlassPcBackend
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/** Exercises the real Android receive worker against a loopback-only Relay fixture. */
class MobileReplyRecoveryInstrumentation : Instrumentation() {
    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        start()
    }

    override fun onStart() {
        val result = Bundle()
        try {
            check(targetContext.packageName.endsWith(".assistantacceptance")) {
                "Reply recovery requires the isolated Android acceptance app"
            }
            exercise()
            result.putString("stream", "Verified reply recovery with missed SSE wake, HTTP 503, cursor reset, " +
                "empty filtered page, duplicate delivery, stalled TTS and network reconnect.\n")
            finish(Activity.RESULT_OK, result)
        } catch (error: Throwable) {
            result.putString("stream", error.stackTraceToString())
            finish(Activity.RESULT_CANCELED, result)
        }
    }

    private fun exercise() {
        val deviceId = "rabi-phone-recovery-${UUID.randomUUID()}"
        val preferences = targetContext.getSharedPreferences("rabi_glass_phone_backend", Context.MODE_PRIVATE)
        check(preferences.edit().putString("cursor:$deviceId", staleCursor).commit())

        ReplyFixture(deviceId).use { fixture ->
            val deliveries = CopyOnWriteArrayList<DeliveredReply>()
            val chatStore = RabiChatStore(targetContext)
            val backend = RabiGlassPcBackend(targetContext, object : RabiGlassPcBackend.Listener {
                override fun onStatus(status: String) {}
                override fun onTranscript(text: String, routeProfileId: String) {}
                override fun onDeliveryState(clientMessageId: String, routeProfileId: String, state: String, failure: String) {}
                override fun onPersonaAvatarChanged(roleId: String, avatarVersion: String, avatarUrl: String) {}
                override fun onError(message: String) {}

                override fun onReply(messageId: String, routeProfileId: String, text: String, pcm: ByteArray, attachments: JSONArray?): RabiGlassPcBackend.ReplyDeliveryResult {
                    chatStore.append(messageId, "assistant", "text", text, "", "text/plain", routeProfileId)
                    deliveries.add(DeliveredReply(messageId, routeProfileId, text))
                    return RabiGlassPcBackend.ReplyDeliveryResult(true, false, false, "phone", "")
                }
            })
            try {
                backend.configure(fixture.baseUrl, "local-recovery-fixture", deviceId)
                backend.start()
                await("initial pull and SSE connection", 15_000) {
                    fixture.initialPulls.get() > 0 && fixture.connections.get() > 0
                }

                SystemClock.sleep(1_500)
                fixture.published.set(true)
                await("both replies without an SSE wake", 100_000) {
                    deliveries.size >= 2 && fixture.cursors.contains(lastPageCursor)
                }
                check(fixture.connections.get() == 1) { "Reply recovery disconnected a healthy SSE stream" }
                check(fixture.failedPulls.get() == 1)
                check(fixture.cursors.containsAll(listOf(staleCursor, resetCursor, secondPageCursor, lastPageCursor)))
                check(deliveries.toList() == fixture.expected.take(2)) { "Missing, duplicated or misrouted reply: $deliveries" }
                check(fixture.ttsStarted.await(5, TimeUnit.SECONDS)) { "Expected the optional TTS request" }
                check(fixture.finishTts.count == 1L) { "TTS should still be stalled while both text replies are visible" }
                val first = fixture.expected.first()
                val firstText = chatStore.listForConversation(first.route).single { it.id == first.id }
                check(firstText.text == first.text && firstText.kind == "text")
                val audioFile = java.io.File(targetContext.cacheDir, "reply-recovery-audio.wav")
                try {
                    audioFile.writeBytes(byteArrayOf(0))
                    check(chatStore.attachReplyAudio(first.id, audioFile.absolutePath))
                    val withAudio = chatStore.listForConversation(first.route).single { it.id == first.id }
                    check(withAudio.text == first.text && withAudio.kind == "tts" && withAudio.localPath == audioFile.absolutePath)
                    check(firstText.createdAt == withAudio.createdAt)
                } finally { audioFile.delete() }
                await("both durable text receipts before TTS completes", 15_000) {
                    fixture.receipts.containsAll(fixture.expected.take(2).map { it.id })
                }
                fixture.finishTts.countDown()

                backend.onNetworkUnavailable()
                fixture.reconnectReply.set(true)
                backend.onNetworkAvailable()
                await("reply after a network transition", 55_000) {
                    deliveries.size >= 3 && fixture.cursors.contains(recoveredCursor) && fixture.connections.get() >= 2
                }
                check(deliveries.toList() == fixture.expected) { "Unexpected delivery after reconnect: $deliveries" }
                await("reconnect reply receipt", 15_000) { fixture.receipts.contains(fixture.expected.last().id) }
                val scope = AiuiGlassesClient.accountScope(RabiLinkRelayConfig(fixture.baseUrl, "local-recovery-fixture", true))
                check(preferences.getString("replyCursor:$scope:$deviceId", "") == recoveredCursor)
            } finally {
                fixture.finishTts.countDown()
                fixture.close()
                backend.stop()
            }
        }
    }

    private fun await(label: String, timeoutMs: Long, condition: () -> Boolean) {
        val end = SystemClock.elapsedRealtime() + timeoutMs
        while (SystemClock.elapsedRealtime() < end) {
            if (condition()) return
            SystemClock.sleep(50)
        }
        check(condition()) { "Timed out waiting for $label" }
    }

    private data class DeliveredReply(val id: String, val route: String, val text: String)

    private class ReplyFixture(private val deviceId: String) : AutoCloseable {
        private val server = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        private val executor = Executors.newCachedThreadPool()
        private val sockets = ConcurrentHashMap.newKeySet<Socket>()
        private val closed = AtomicBoolean(false)
        val baseUrl = "http://127.0.0.1:${server.localPort}"
        val published = AtomicBoolean(false)
        val reconnectReply = AtomicBoolean(false)
        val initialPulls = AtomicInteger(0)
        val failedPulls = AtomicInteger(0)
        val connections = AtomicInteger(0)
        val cursors = CopyOnWriteArrayList<String>()
        val receipts = CopyOnWriteArrayList<String>()
        val ttsStarted = CountDownLatch(1)
        val finishTts = CountDownLatch(1)
        val expected = listOf(
            DeliveredReply("$deviceId-first", "night-report", "First text arrives before optional speech"),
            DeliveredReply("$deviceId-second", "night-report", "Second text catches up without a second notification"),
            DeliveredReply("$deviceId-recovered", "night-report", "Text arrives again after network recovery")
        )

        init {
            executor.execute {
                try {
                    while (!closed.get()) {
                        val socket = server.accept()
                        sockets.add(socket)
                        executor.execute { handle(socket) }
                    }
                } catch (error: IOException) {
                    if (!closed.get()) throw error
                }
            }
        }

        private fun handle(socket: Socket) {
            try {
                socket.use {
                    val input = socket.getInputStream().bufferedReader(Charsets.UTF_8)
                    val request = input.readLine()?.split(' ') ?: return
                    val uri = Uri.parse(request[1])
                    var contentLength = 0
                    while (true) {
                        val line = input.readLine() ?: return
                        if (line.isEmpty()) break
                        if (line.startsWith("Content-Length:", ignoreCase = true)) {
                            contentLength = line.substringAfter(':').trim().toInt()
                        }
                    }
                    when (uri.path) {
                        "/api/rabilink/events" -> eventStream(socket)
                        "/api/rabilink/devices/messages" -> messages(socket, uri.getQueryParameter("after").orEmpty())
                        "/api/rabilink/devices/message-receipts" -> {
                            // All fixture IDs and receipt fields are ASCII.
                            val body = CharArray(contentLength)
                            var offset = 0
                            while (offset < body.size) {
                                val count = input.read(body, offset, body.size - offset)
                                if (count < 0) return
                                offset += count
                            }
                            val receipt = JSONObject(String(body))
                            if (receipt.optString("state") == "delivered" && receipt.optBoolean("terminal")) {
                                receipts.add(receipt.getString("deliveryId"))
                            }
                            json(socket, 200, JSONObject().put("ok", true))
                        }
                        "/api/rabilink/speech/v1/audio/speech" -> {
                            ttsStarted.countDown()
                            finishTts.await(100, TimeUnit.SECONDS)
                            json(socket, 503, JSONObject().put("code", "FIXTURE_TTS_UNAVAILABLE"))
                        }
                        else -> json(socket, 200, JSONObject().put("ok", true))
                    }
                }
            } catch (_: IOException) {
                // Disconnect is expected during the network transition and teardown.
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            } finally {
                sockets.remove(socket)
            }
        }

        private fun eventStream(socket: Socket) {
            val output = socket.getOutputStream()
            output.write(("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n" +
                "Cache-Control: no-cache\r\nConnection: close\r\n\r\nevent: ready\ndata: {}\n\n").toByteArray(Charsets.UTF_8))
            output.flush()
            connections.incrementAndGet()
            while (!closed.get()) {
                Thread.sleep(1000)
                output.write(": fixture keepalive\n\n".toByteArray(Charsets.UTF_8))
                output.flush()
            }
        }

        private fun messages(socket: Socket, cursor: String) {
            cursors.add(cursor)
            if (!published.get()) {
                page(socket, cursor)
                initialPulls.incrementAndGet()
                return
            }
            if (failedPulls.compareAndSet(0, 1)) {
                json(socket, 503, JSONObject().put("code", "FIXTURE_TEMPORARILY_UNAVAILABLE"))
                return
            }
            when (cursor) {
                staleCursor -> page(socket, resetCursor, reset = true)
                resetCursor -> page(socket, secondPageCursor, items = listOf(message(0)))
                secondPageCursor -> page(socket, lastPageCursor, items = listOf(message(0), message(1)))
                lastPageCursor -> if (reconnectReply.get()) page(socket, recoveredCursor, items = listOf(message(2)))
                    else page(socket, cursor)
                else -> page(socket, cursor)
            }
        }

        private fun message(index: Int): JSONObject = expected[index].let { reply ->
            JSONObject().put("id", "${reply.id}-relay").put("deliveryId", reply.id)
                .put("routeProfileId", reply.route).put("text", reply.text)
                .put("presentation", JSONArray(if (index == 0) listOf("text", "tts") else listOf("text")))
        }

        private fun page(socket: Socket, cursor: String, reset: Boolean = false, items: List<JSONObject> = emptyList()) {
            json(socket, 200, JSONObject().put("ok", true).put("messages", JSONArray(items))
                .put("nextCursor", cursor).put("cursorReset", reset))
        }

        private fun json(socket: Socket, status: Int, value: JSONObject) {
            val body = value.toString().toByteArray(Charsets.UTF_8)
            val output = socket.getOutputStream()
            val reason = if (status == 200) "OK" else "Service Unavailable"
            output.write(("HTTP/1.1 $status $reason\r\nContent-Type: application/json\r\n" +
                "Content-Length: ${body.size}\r\nConnection: close\r\n\r\n").toByteArray(Charsets.UTF_8))
            output.write(body)
            output.flush()
        }

        override fun close() {
            if (!closed.compareAndSet(false, true)) return
            finishTts.countDown()
            server.close()
            sockets.forEach { runCatching { it.close() } }
            executor.shutdownNow()
        }
    }

    companion object {
        private const val staleCursor = "oc1.00000000-0000-0000-0000-000000000001.42"
        private const val resetCursor = "oc1.00000000-0000-0000-0000-000000000002.10"
        private const val secondPageCursor = "oc1.00000000-0000-0000-0000-000000000002.11"
        private const val lastPageCursor = "oc1.00000000-0000-0000-0000-000000000002.12"
        private const val recoveredCursor = "oc1.00000000-0000-0000-0000-000000000002.13"
    }
}
