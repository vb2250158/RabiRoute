package com.rabi.link.assistant

import com.rabi.link.models.PhoneDuplex
import com.rabi.link.models.PhoneDuplexCall
import com.rabi.link.models.PhoneDuplexSocket
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.net.URI
import java.util.concurrent.CountDownLatch
import java.util.concurrent.FutureTask
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Exercise the real call worker, but never a device microphone, WebView or network service. */
class MobileDuplexTest {
    private class Wire(private val server: PhoneDuplexSocket.Listener) : PhoneDuplexSocket {
        val sent = LinkedBlockingQueue<JSONObject>()
        override fun connect() = server.opened()
        override fun send(event: String) { sent.add(JSONObject(event)) }
        override fun close() {}
        fun acknowledge() {
            val config = sent.poll(5, TimeUnit.SECONDS) ?: error("Missing session.update")
            assertEquals("session.update", config.getString("type"))
            assertTrue(config.getJSONObject("session").getJSONObject("audio").getJSONObject("input").isNull("transcription"))
            server.received(config.put("type", "session.updated").toString())
        }
        fun disconnect() = server.failed("DISCONNECTED")
    }

    private class Fixture : AutoCloseable {
        val transfers = AtomicInteger()
        val microphones = AtomicInteger()
        val wires = LinkedBlockingQueue<Wire>()
        val events = LinkedBlockingQueue<Pair<String, () -> Boolean>>()
        @Volatile var enabled = true
        var readContext: () -> Unit = {}
        var createCall: () -> Unit = {}
        val bridge = MobileDuplex(
            allowed = { enabled },
            context = {
                readContext()
                JSONObject().put("model", "realtime").put("voice", "cedar").put("silenceMs", 600)
                    .put("interrupt", true).put("subtitles", false) to "Continue as the selected character."
            },
            newCall = { current, emit ->
                createCall()
                PhoneDuplexCall(
                    resolve = { PhoneDuplex.Endpoint(URI("wss://voice.example.invalid/v1/realtime"), "fixture") },
                    current = current, emit = emit,
                    dial = { _, listener -> Wire(listener).also { wires.add(it) } },
                    subscribe = { microphones.incrementAndGet(); AutoCloseable { microphones.decrementAndGet() } },
                    now = { 1_000L },
                )
            },
            emit = { _, value, current -> events.add(value.getString("type") to current) },
        )
        fun send(op: String = "direct-start", stamp: Long = bridge.epoch) = bridge.command(
            op, JSONObject().put("callId", "same-id").put("text", "test").put("muted", true), stamp
        ) { transfers.incrementAndGet() }

        fun event(type: String): () -> Boolean {
            val result = events.poll(5, TimeUnit.SECONDS) ?: error("Missing $type")
            assertEquals(type, result.first)
            return result.second
        }

        fun start(): Wire {
            assertTrue(send().getBoolean("accepted"))
            assertTrue(event("connecting")())
            assertEquals(0, microphones.get())
            val wire = wires.poll(5, TimeUnit.SECONDS) ?: error("Missing socket")
            wire.acknowledge()
            return wire
        }

        override fun close() = bridge.close()
    }

    @Test fun cancelledOrDeniedStartCannotTakeOverNewRecognition() = Fixture().use { f ->
        val stamp = f.bridge.epoch
        f.bridge.close()
        assertTrue(f.bridge.startSimulated { true })
        assertThrows(IllegalStateException::class.java) { f.send(stamp = stamp) }
        f.enabled = false
        assertThrows(IllegalStateException::class.java) { f.send() }
        f.enabled = true
        f.readContext = { error("PHONE_AGENT_ROLE_UNAVAILABLE") }
        assertThrows(IllegalStateException::class.java) { f.send() }
        assertEquals(0, f.transfers.get())
        assertFalse(f.bridge.active)
        assertTrue(f.wires.isEmpty())
    }

    @Test fun newerRecognitionWinsWhileLoadingPersonaOrConstructingCall() {
        for (duringContext in listOf(true, false)) Fixture().use { f ->
            val waiting = CountDownLatch(1)
            val resume = CountDownLatch(1)
            val block: () -> Unit = {
                waiting.countDown()
                check(resume.await(5, TimeUnit.SECONDS))
            }
            if (duringContext) f.readContext = block else f.createCall = block
            val worker = FutureTask { runCatching { f.send() }.exceptionOrNull() }
            Thread(worker, "Delayed-duplex-test").start()
            try {
                assertTrue(waiting.await(5, TimeUnit.SECONDS))
                assertTrue(f.bridge.startSimulated { true })
            } finally { resume.countDown() }
            assertEquals("ASSISTANT_VOICE_DISABLED", worker.get(5, TimeUnit.SECONDS)?.message)
            assertFalse(f.bridge.active)
            assertEquals(0, f.transfers.get())
            assertTrue(f.wires.isEmpty())
        }
    }

    @Test fun busyCallOwnsMicrophoneUntilHangupAndQueuedUiIsFenced() = Fixture().use { f ->
        val stamp = f.bridge.epoch
        f.start()
        val ready = f.event("ready")
        assertTrue(ready())
        assertEquals(1, f.microphones.get())
        assertFalse(f.bridge.startSimulated { error("Must not start parallel ASR") })
        assertThrows(IllegalStateException::class.java) { f.send() }
        assertEquals(1, f.transfers.get())
        f.bridge.close()
        assertEquals(0, f.microphones.get())
        assertFalse(ready())
        assertThrows(IllegalStateException::class.java) { f.send(stamp = stamp) }
        assertTrue(f.bridge.startSimulated { true })
    }

    @Test fun disconnectRetiresQueuedCommandsEvenWhenNextCallHasSameId() = Fixture().use { f ->
        val stamp = f.bridge.epoch
        val old = f.start()
        val ready = f.event("ready")
        old.disconnect()
        val error = f.event("error")
        assertFalse(f.bridge.active)
        assertFalse(ready())
        assertTrue(error())
        assertEquals(0, f.microphones.get())
        assertThrows(IllegalStateException::class.java) { f.send(stamp = stamp) }
        val next = f.start()
        assertTrue(f.event("ready")())
        assertFalse(error())
        old.disconnect()
        for (op in listOf("direct-mute", "direct-interrupt", "direct-text")) {
            assertThrows(IllegalStateException::class.java) { f.send(op, stamp) }
        }
        assertTrue(next.sent.isEmpty())
        assertTrue(f.send("direct-text").getBoolean("accepted"))
        assertEquals("conversation.item.create", next.sent.poll(5, TimeUnit.SECONDS)?.getString("type"))
        assertTrue(f.bridge.active)
        assertEquals(1, f.microphones.get())
    }

    @Test fun failedTransferReleasesReservationAndRejectedAsrLeavesEpochUnchanged() = Fixture().use { f ->
        val stamp = f.bridge.epoch
        assertFalse(f.bridge.startSimulated { false })
        assertEquals(stamp, f.bridge.epoch)
        val request = JSONObject().put("callId", "handoff")
        assertThrows(IllegalStateException::class.java) {
            f.bridge.command("direct-start", request, stamp) { error("handoff failed") }
        }
        assertFalse(f.bridge.active)
        assertTrue(f.wires.isEmpty())
        assertTrue(f.bridge.startSimulated { true })
    }
}
