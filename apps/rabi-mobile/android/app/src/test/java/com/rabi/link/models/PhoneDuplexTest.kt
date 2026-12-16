package com.rabi.link.models

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.net.URI
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import javax.crypto.KeyGenerator

class PhoneDuplexTest {
    @get:Rule val folder = TemporaryFolder()
    private val secret = "fixture-credential"
    private val model = "gpt-realtime"
    private val address = "https://voice.example.invalid/v1"
    private val key = KeyGenerator.getInstance("AES").generateKey()
    private val store by lazy {
        PhoneModelStore(File(folder.root, "models.bin"), { key }) { error("A duplex call must not use the text client") }
    }

    private fun entry(kind: String, protocol: String, endpoint: String, name: String = model) =
        JSONObject().put("name", "对话服务").put("category", kind).put("protocol", protocol)
            .put("endpoint", endpoint).put("model", name).put("apiKey", secret)

    @Test fun savedChoicesKeepTheirIdentityAcrossKeyRotationButNotEndpointChanges() {
        val input = entry("realtime", "custom", address, "custom/voice + 2")
        val row = store.save(input)
        val choice = store.duplex.models().getJSONObject(0)
        val id = choice.getString("id")
        assertEquals(64, id.length)
        assertTrue(choice.getBoolean("available"))
        assertEquals("custom/voice + 2", choice.getString("name"))
        assertFalse(choice.toString().contains(secret))
        assertFalse(choice.toString().contains("voice.example.invalid"))
        assertEquals("wss://voice.example.invalid/v1/realtime?model=custom%2Fvoice%20%2B%202",
            store.duplex.resolve(id)?.url.toString())
        assertEquals(0, store.agentModels().length())
        assertEquals(0, store.speech.models().length())
        input.put("id", row.getString("id")).put("apiKey", "new-fixture-key")
        store.save(input)
        assertEquals("new-fixture-key", store.duplex.resolve(id)?.secret)
        store.save(input.put("endpoint", "https://voice.example.invalid:9443/api/v1/realtime/"))
        assertNull(store.duplex.resolve(id))
        val newId = store.duplex.models().getJSONObject(0).getString("id")
        assertEquals("wss://voice.example.invalid:9443/api/v1/realtime?model=custom%2Fvoice%20%2B%202",
            store.duplex.resolve(newId)?.url.toString())
        store.remove(row.getString("id"))
        assertNull(store.duplex.resolve(newId))
    }

    @Test fun compatibleCatalogsAreSplitBetweenTextVoiceAndDuplexWithoutSendingCredentialsToAnotherHost() {
        val models = JSONArray()
        for ((name, type) in listOf(model to "llm", "studio-omni" to "realtime",
            "gpt-realtime-whisper" to "asr", "default" to "llm", "speak" to "tts")) {
            models.put(JSONObject().put("model", name).put("category", type))
        }
        store.save(entry("llm", "chat", "$address/chat/completions").put("models", models))
        store.save(entry("llm", "responses", "$address/responses", "other-realtime"))
        store.save(entry("llm", "responses", "$address/not-a-known-path", "broken-realtime"))
        val options = store.duplex.models()
        assertEquals(4, options.length())
        for (i in 0..2) {
            val item = options.getJSONObject(i)
            assertEquals("wss://voice.example.invalid/v1/realtime?model=" + item.getString("name"),
                store.duplex.resolve(item.getString("id"))?.url.toString())
        }
        assertFalse(options.getJSONObject(3).getBoolean("available"))
        assertNull(store.duplex.resolve(options.getJSONObject(3).getString("id")))
        assertEquals(1, store.agentModels().length())
        assertEquals(2, store.speech.models().length())
        for (invalid in listOf("http://voice.example.invalid/v1", "https://user@voice.example.invalid/v1",
            "$address?token=value", "$address#secret")) {
            assertThrows(IllegalArgumentException::class.java) { store.save(entry("realtime", "custom", invalid)) }
        }
    }

    private class Sink : PhoneDuplexSink {
        @Volatile var head = 0L
        @Volatile var closed = false
        @Volatile var muted = false
        @Volatile var written = 0
        override fun write(bytes: ByteArray, offset: Int): Int {
            val size = minOf(512, bytes.size - offset)
            written += size
            return size
        }
        override fun playedFrames() = head
        override fun mute(value: Boolean) { muted = value }
        override fun close() { closed = true }
    }

    private inner class Fixture : AutoCloseable, PhoneDuplexSocket {
        private val events = LinkedBlockingQueue<JSONObject>()
        private val sent = LinkedBlockingQueue<JSONObject>()
        private val sinks = LinkedBlockingQueue<Sink>()
        @Volatile var current = true
        @Volatile var time = 1_000L
        @Volatile var observer: ((ByteArray) -> Unit)? = null
        @Volatile var stopped = false
        @Volatile var attempts = 0
        lateinit var server: PhoneDuplexSocket.Listener
        val call = PhoneDuplexCall(
            resolve = { if (it == "model-id") PhoneDuplex.Endpoint(URI("wss://voice.example.invalid/v1/realtime"), secret) else null },
            current = { current }, emit = { events.add(it) },
            dial = { _, listener -> server = listener; attempts++; this },
            subscribe = { receive -> observer = receive; AutoCloseable { observer = null } },
            createSink = { Sink().also { sinks.add(it) } }, now = { time })
        override fun connect() = server.opened()
        override fun send(event: String) { sent.add(JSONObject(event)) }
        override fun close() { stopped = true }
        private fun next(queue: LinkedBlockingQueue<JSONObject>, type: String): JSONObject {
            val event = queue.poll(5, TimeUnit.SECONDS) ?: error("Missing $type")
            assertEquals("Unexpected event $event", type, event.getString("type"))
            assertFalse(event.toString().contains(secret))
            return event
        }
        fun event(type: String) = next(events, type)
        fun request(type: String) = next(sent, type)
        fun sink(): Sink = sinks.poll(5, TimeUnit.SECONDS) ?: error("no audio sink")
        fun server(type: String, fields: JSONObject = JSONObject()) = server.received(fields.put("type", type).toString())
        fun response(id: String = "reply") = server("response.created", JSONObject().put("response", JSONObject().put("id", id)))
        fun output(id: String = "reply", item: String = "part") =
            server("response.output_audio.delta", JSONObject().put("item_id", item).put("response_id", id)
                .put("content_index", 0).put("delta", Base64.getEncoder().encodeToString(ByteArray(24_000))))
        fun begin(autoInterrupt: Boolean = true, captions: Boolean = true): JSONObject {
            call.start("model-id", "cedar", "扮演当前角色。唤醒前文是整理行程。", 800, autoInterrupt,
                if (captions) "gpt-4o-mini-transcribe" else "")
            event("connecting")
            return request("session.update").getJSONObject("session")
        }
        fun acknowledge(session: JSONObject) {
            server("session.updated", JSONObject().put("session", session))
            event("ready")
            assertNotNull(observer)
        }
        fun hangUp() {
            call.close()
            event("closed")
            assertReleased()
        }
        fun assertReleased() {
            assertNull(observer)
            assertTrue(stopped)
            assertEquals(1, attempts)
            assertQuiet()
        }
        fun assertQuiet() {
            assertTrue("unexpected outbound event", sent.isEmpty())
            assertTrue("unexpected user notification", events.isEmpty())
        }
    }

    private fun withCall(test: Fixture.() -> Unit) {
        val fixture = Fixture()
        try { fixture.test() } finally { fixture.call.close() }
    }

    @Test fun noFrameIsSentUntilTheCurrentRoleIsAcceptedAndNoFrameIsReplayedAfterClosing() = withCall {
        val session = begin()
        assertEquals("扮演当前角色。唤醒前文是整理行程。", session.getString("instructions"))
        val config = session.getJSONObject("audio")
        assertEquals("cedar", config.getJSONObject("output").getString("voice"))
        assertEquals(800, config.getJSONObject("input").getJSONObject("turn_detection").getInt("silence_duration_ms"))
        assertEquals("gpt-4o-mini-transcribe", config.getJSONObject("input").getJSONObject("transcription").getString("model"))
        assertNull(observer)
        assertFalse(call.sendText("等待连接"))
        acknowledge(session)
        val listen = checkNotNull(observer)
        listen(ByteArray(640))
        assertEquals(960, Base64.getDecoder().decode(request("input_audio_buffer.append").getString("audio")).size)
        hangUp()
        listen(ByteArray(640))
        server("input_audio_buffer.speech_started")
        server.failed("NETWORK")
        assertFalse(call.sendText("挂断后"))
        assertQuiet()
    }

    @Test fun captionEventsRespectItemIdentityAndOnlyExposeBoundedObservations() = withCall {
        acknowledge(begin())
        val first = JSONObject().put("item_id", "first")
        val second = JSONObject().put("item_id", "second")
        server("conversation.item.input_audio_transcription.delta", first.put("delta", "明"))
        assertEquals("明", event("message").getString("text"))
        server("conversation.item.input_audio_transcription.completed", second.put("transcript", "第二句"))
        assertEquals("second", event("message").getString("id"))
        server("conversation.item.input_audio_transcription.completed", first.put("transcript", "明天")
            .put("additions", JSONObject().put("emotion", "happy").put("gender", secret)
                .put("emotionVector", JSONArray().put(0.1).put(0.9)).put("diagnostics", secret)))
        val final = event("message")
        assertEquals("user", final.getString("role"))
        assertTrue(final.getBoolean("final"))
        assertEquals("明天", final.getString("text"))
        assertEquals("happy", final.getJSONObject("observation").getString("emotion"))
        assertEquals(2, final.getJSONObject("observation").getJSONArray("emotion_vector").length())
        server("conversation.item.input_audio_transcription.delta", first)
        server("conversation.item.input_audio_transcription.failed")
        event("caption-unavailable")
        hangUp()
    }

    @Test fun typedMessagesUseTheLiveSocketAndAnAssistantTranscriptIsUpsertedNotDuplicated() = withCall {
        acknowledge(begin(captions = false).also { assertTrue(it.getJSONObject("audio").getJSONObject("input").isNull("transcription")) })
        assertTrue(call.sendText("周末呢？"))
        assertFalse(call.sendText("重复"))
        val item = request("conversation.item.create").getJSONObject("item")
        assertEquals("周末呢？", item.getJSONArray("content").getJSONObject(0).getString("text"))
        request("response.create")
        assertEquals(item.getString("id"), event("message").getString("id"))
        response()
        val fields = JSONObject().put("item_id", "reply-id").put("response_id", "reply")
        for (piece in listOf("可以", "出门")) server("response.output_audio_transcript.delta", fields.put("delta", piece))
        assertEquals("可以", event("message").getString("text"))
        assertEquals("可以出门", event("message").getString("text"))
        server("response.output_audio_transcript.done", fields.put("transcript", "可以出门。"))
        assertTrue(event("message").getBoolean("final"))
        server("response.done", JSONObject().put("response", JSONObject().put("id", "reply").put("status", "completed")))
        server("input_audio_buffer.speech_stopped")
        event("listening")
        hangUp()
    }

    @Test fun manualInterruptionBeforeTheFirstAudioDeltaCancelsThatReplyOnly() = withCall {
        acknowledge(begin())
        assertTrue(call.sendText("第一句"))
        request("conversation.item.create")
        request("response.create")
        event("message")
        call.interrupt()
        response()
        assertEquals("reply", request("response.cancel").getString("response_id"))
        output()
        response("second")
        output("second", "second-part")
        event("playing")
        hangUp()
    }

    @Test fun disabledCaptionsRejectIgnoredSettingsAndDoNotDisplayUnrequestedProviderTranscripts() {
        withCall {
            val session = begin(captions = false)
            session.getJSONObject("audio").getJSONObject("input").put("transcription", JSONObject().put("model", "other"))
            server("session.updated", JSONObject().put("session", session))
            assertEquals("PHONE_DUPLEX_PROTOCOL", event("error").getString("code"))
            assertReleased()
        }
        withCall {
            acknowledge(begin(captions = false))
            server("conversation.item.input_audio_transcription.completed",
                JSONObject().put("item_id", "unrequested").put("transcript", "隐藏"))
            server("input_audio_buffer.speech_started")
            event("speaking")
            hangUp()
        }
    }

    @Test fun userSpeechCutsAudioAtThePlayedPositionAndDropsLateDeltas() = withCall {
        acknowledge(begin())
        response()
        output()
        event("playing")
        val track = sink()
        track.head = 2_400
        server("input_audio_buffer.speech_started")
        val cut = request("conversation.item.truncate")
        assertEquals(100, cut.getInt("audio_end_ms"))
        assertEquals("part", cut.getString("item_id"))
        assertEquals(0, cut.getInt("content_index"))
        event("speaking")
        assertTrue(track.closed)
        output()
        server("input_audio_buffer.speech_stopped")
        event("listening")
        response("next")
        output("next","new")
        event("playing")
        val next = sink()
        hangUp()
        assertTrue(next.closed)
    }

    @Test fun disablingVoiceInterruptionPreservesManualCancellationAndMute() = withCall {
        val session = begin(autoInterrupt = false)
        assertFalse(session.getJSONObject("audio").getJSONObject("input").getJSONObject("turn_detection").getBoolean("interrupt_response"))
        acknowledge(session)
        call.mute(true)
        response()
        output()
        event("playing")
        val track = sink()
        assertTrue(track.muted)
        call.mute(false)
        server("input_audio_buffer.speech_started")
        event("speaking")
        assertFalse(track.closed)
        assertFalse(track.muted)
        call.interrupt()
        assertEquals("reply", request("response.cancel").getString("response_id"))
        assertEquals(0, request("conversation.item.truncate").getInt("audio_end_ms"))
        assertTrue(track.closed)
        hangUp()
    }

    @Test fun incompatibleSessionsNeverSubscribeAndNeitherProviderErrorsNorLateEventsExposeSecrets() {
        withCall {
            server("session.updated", JSONObject().put("session", begin().put("instructions", "另一角色")))
            assertEquals("PHONE_DUPLEX_PROTOCOL", event("error").getString("code"))
            assertReleased()
        }
        withCall {
            acknowledge(begin())
            server("error", JSONObject().put("error", JSONObject().put("code", "invalid_api_key").put("message", secret)))
            assertEquals("PHONE_DUPLEX_DENIED", event("error").getString("code"))
            server("input_audio_buffer.speech_started")
            assertReleased()
        }
    }

    @Test fun staleIdentityOfflineAndMissingAudioAllReleaseTheBorrowedMicWithoutRestart() {
        withCall {
            acknowledge(begin())
            current = false
            observer!!(ByteArray(320))
            assertEquals("PHONE_DUPLEX_CHANGED", event("error").getString("code"))
            assertReleased()
        }
        withCall {
            acknowledge(begin())
            server.failed("DISCONNECTED")
            assertEquals("PHONE_DUPLEX_DISCONNECTED", event("error").getString("code"))
            assertReleased()
        }
        withCall {
            acknowledge(begin())
            time += 6_000L
            assertEquals("PHONE_DUPLEX_MICROPHONE", event("error").getString("code"))
            assertReleased()
        }
        withCall {
            begin()
            time += 21_000L
            assertEquals("PHONE_DUPLEX_TIMEOUT", event("error").getString("code"))
            assertReleased()
        }
    }

    @Test fun resamplingKeepsSignedLittleEndianSamplesAndPhaseAcrossIrregularPacketBoundaries() {
        val source = ByteBuffer.allocate(640).order(ByteOrder.LITTLE_ENDIAN)
        repeat(320) { source.putShort((it * 183 - 30_000).toShort()) }
        val whole = PhoneDuplexResampler().convert(source.array())
        assertEquals(960, whole.size)
        val split = PhoneDuplexResampler()
        var stream = ByteArray(0)
        for (part in source.array().asList().chunked(7)) stream += split.convert(part.toByteArray())
        assertArrayEquals(whole, stream)
        val output = ByteBuffer.wrap(whole).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(-30_000, output.short.toInt())
        assertEquals(-30_000, output.short.toInt())
        assertEquals(-29_939, output.short.toInt())
        assertEquals(-29_817, output.short.toInt())
    }
}
