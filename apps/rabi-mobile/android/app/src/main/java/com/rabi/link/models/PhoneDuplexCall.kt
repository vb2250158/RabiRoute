package com.rabi.link.models

import org.json.JSONObject
import java.util.Base64
import java.util.UUID
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger


/** A single native voice call. One serial worker owns protocol state, capture and non-blocking output. */
internal class PhoneDuplexCall(
    private val resolve: (String) -> PhoneDuplex.Endpoint?,
    private val current: () -> Boolean,
    private val emit: (JSONObject) -> Unit,
    private val dial: (PhoneDuplex.Endpoint, PhoneDuplexSocket.Listener) -> PhoneDuplexSocket = ::PhoneDuplexWebSocket,
    private val subscribe: ((ByteArray) -> Unit) -> AutoCloseable = ::subscribeDuplexPcm,
    createSink: () -> PhoneDuplexSink = ::PhoneDuplexTrack,
    private val now: () -> Long = { System.nanoTime() / 1_000_000 }
) : AutoCloseable {
    private val worker = ScheduledThreadPoolExecutor(1) { task -> Thread(task, "RabiLink-Duplex") }
    private val started = AtomicBoolean()
    private val ended = AtomicBoolean()
    private val textPending = AtomicBoolean()
    private var observer: AutoCloseable? = null
    private val pendingAudio = AtomicInteger()
    private val pendingEvents = AtomicInteger()
    private val audio = PhoneDuplexPlayback(createSink)
    private val resampler = PhoneDuplexResampler()
    private val retired = linkedSetOf<String>()
    private val replies = mutableMapOf<String, String>()
    private var socket: PhoneDuplexSocket? = null
    private lateinit var messages: PhoneDuplexMessages
    private var configuration: JSONObject? = null
    private var interruptOnVoice = true
    private var captions = true
    private var expectingReply = false
    private var cancelNext = false
    private var response: String? = null
    private var lastInput = 0L
    private var speaking = false
    private var pumping = false
    private var playing = false
    @Volatile private var ready = false

    /** No audio is acquired until the provider acknowledges this call's role and audio configuration. */
    fun start(model: String, voice: String, instructions: String, silenceMs: Int = 600,
              interrupt: Boolean = true, transcriptionModel: String = "gpt-4o-mini-transcribe") {
        if (!started.compareAndSet(false, true)) return
        post {
            notify("connecting")
            val endpoint = try { resolve(model) } catch (_: Exception) { return@post finish("STORE") }
                ?: return@post finish("MODEL")
            interruptOnVoice = interrupt
            captions = transcriptionModel.isNotBlank()
            configuration = try {
                PhoneDuplexProtocol.configure(voice, instructions, silenceMs, interrupt, transcriptionModel)
            } catch (_: Exception) { return@post finish("SETTINGS") }
            messages = PhoneDuplexMessages(endpoint.secret, ::publish)
            if (!valid()) return@post
            lastInput = now()
            socket = dial(endpoint, listener)
            socket?.connect()
            worker.scheduleWithFixedDelay({
                guarded {
                    val elapsed = now() - lastInput
                    if (!ready && elapsed > 20_000) finish("TIMEOUT")
                    else if (ready && elapsed > 5_000) finish("MICROPHONE")
                }
            }, 250, 250, TimeUnit.MILLISECONDS)
        }
    }

    fun sendText(text: String): Boolean {
        if (!ready || ended.get() || text.isBlank() || text.length > 16_000 ||
            !textPending.compareAndSet(false, true)) return false
        post {
            cancelReply(manual = true)
            val item = "item_" + UUID.randomUUID().toString().replace("-", "").take(24)
            send(PhoneDuplexProtocol.text(item, text))
            expectingReply = true
            send(PhoneDuplexProtocol.event("response.create"))
            messages.message(item, "user", text, true)
        }
        return true
    }

    fun interrupt() = post {
        if (ready) {
            if (expectingReply && response == null) cancelNext = true
            cancelReply(manual = true)
        }
    }
    fun mute(muted: Boolean) = post { audio.mute(muted) }
    override fun close() = finish(null)

    private fun valid(): Boolean {
        if (ended.get()) return false
        if (runCatching(current).getOrDefault(false)) return !ended.get()
        finish("CHANGED")
        return false
    }

    private fun guarded(action: () -> Unit) {
        if (!valid()) return
        try { action() } catch (_: Exception) { finish("PROTOCOL") }
    }

    private fun post(action: () -> Unit) {
        if (ended.get()) return
        try { worker.execute { guarded(action) } }
        catch (_: RejectedExecutionException) { /* close won the race */ }
    }

    private fun publish(event: JSONObject) {
        if (!ended.get()) emit(event)
    }

    private fun notify(type: String) = publish(PhoneDuplexProtocol.event(type))

    private fun send(event: JSONObject) {
        if (!valid()) return
        try { checkNotNull(socket).send(event.toString()) }
        catch (_: Exception) { finish("NETWORK") }
    }

    private val listener = object : PhoneDuplexSocket.Listener {
        override fun opened() = post { send(checkNotNull(configuration)) }
        override fun received(json: String) {
            if (ended.get()) return
            if (pendingEvents.addAndGet(json.length) > 8 * 1024 * 1024) return finish("SLOW")
            post {
                pendingEvents.addAndGet(-json.length)
                receive(JSONObject(json))
            }
        }
        override fun failed(code: String) = finish(code)
    }

    /** The recorder must not wait for JSON, credential access, resampling or socket I/O. */
    private fun capture(bytes: ByteArray) {
        if (ended.get() || bytes.isEmpty()) return
        if (pendingAudio.addAndGet(bytes.size) > 64_000) return finish("SLOW")
        val input = bytes.copyOf()
        post {
            pendingAudio.addAndGet(-input.size)
            lastInput = now()
            val pcm = resampler.convert(input)
            if (pcm.isNotEmpty()) send(PhoneDuplexProtocol.append(pcm))
        }
    }

    private fun acknowledge(event: JSONObject) {
        val expected = configuration ?: return
        if (!PhoneDuplexProtocol.accepts(event.getJSONObject("session"), expected.getJSONObject("session")))
            return finish("PROTOCOL")
        configuration = null
        if (!valid()) return
        synchronized(this) {
            if (ended.get()) return
            observer = subscribe(::capture)
        }
        lastInput = now()
        ready = true
        notify("ready")
    }

    private fun receive(event: JSONObject) {
        val type = event.getString("type")
        if (type == "error") {
            val error = event.optJSONObject("error")
            // A response may complete just before the server receives its cancellation.
            if (error?.optString("code") != "response_cancel_not_active") finish(PhoneDuplexProtocol.error(error))
            return
        }
        if (type == "session.updated") return acknowledge(event)
        if (!ready) return
        val responseId = event.optString("response_id")
        if (responseId in retired || !captions && type.startsWith("conversation.item.input_audio_transcription.")) return
        when (type) {
            "input_audio_buffer.committed" -> expectingReply = true
            "input_audio_buffer.speech_started" -> {
                speaking = true
                if (interruptOnVoice) cancelReply(manual = false)
                notify("speaking")
            }
            "input_audio_buffer.speech_stopped" -> {
                speaking = false
                notify(if (playing) "playing" else "listening")
            }
            "conversation.item.input_audio_transcription.delta" -> messages.transcript(event, "user", false)
            "conversation.item.input_audio_transcription.completed" -> messages.transcript(event, "user", true)
            "conversation.item.input_audio_transcription.failed" -> notify("caption-unavailable")
            "response.created" -> {
                val id = event.getJSONObject("response").getString("id")
                if (id in retired) return
                response = id
                expectingReply = false
                textPending.set(false)
                if (cancelNext) {
                    cancelNext = false
                    cancelReply(manual = true)
                }
            }
            "response.output_audio.delta" -> {
                val part = PhoneDuplexPlayback.Part(event.getString("item_id"), event.getInt("content_index"), responseId)
                replies[responseId] = part.itemId
                val bytes = Base64.getDecoder().decode(event.getString("delta"))
                try {
                    audio.offer(part, bytes)
                    if (!pumping) pump()
                } catch (_: Exception) { finish("PLAYBACK") }
            }
            "response.output_audio_transcript.delta", "response.output_text.delta",
            "response.output_audio_transcript.done", "response.output_text.done" -> {
                replies[responseId] = event.getString("item_id")
                messages.transcript(event, "assistant", type.endsWith(".done"))
            }
            "response.done" -> {
                val result = event.getJSONObject("response")
                val id = result.getString("id")
                if (id in retired) return
                if (result.optString("status") == "failed")
                    return finish(PhoneDuplexProtocol.error(result.optJSONObject("status_details")?.optJSONObject("error")))
                if (result.optString("status") == "cancelled" && response == id) cancelReply(manual = false)
                else {
                    audio.end(id)
                    retire(id)
                    if (!pumping) pump()
                }
            }
        }
    }

    private fun retire(id: String) {
        if (response == id) response = null
        replies.remove(id)?.let { messages.finishInterrupted(it) }
        retired.add(id)
        if (retired.size > 128) retired.remove(retired.first())
    }

    private fun cancelReply(manual: Boolean) {
        val id = response
        val cuts = audio.interrupt()
        if (manual && id != null) send(PhoneDuplexProtocol.event("response.cancel").put("response_id", id))
        if (id != null) retire(id)
        for (cut in cuts) send(PhoneDuplexProtocol.truncate(cut))
        if (playing && !speaking) notify("listening")
        playing = false
    }

    private fun pump() {
        if (ended.get()) return
        pumping = try { audio.pump() } catch (_: Exception) { return finish("PLAYBACK") }
        if (audio.active != playing) {
            playing = audio.active
            if (!speaking) notify(if (playing) "playing" else "listening")
        }
        if (pumping) worker.schedule({ pump() }, 10, TimeUnit.MILLISECONDS)
    }

    @Synchronized private fun releaseInput() {
        val input = observer ?: return
        observer = null
        runCatching { input.close() }
    }

    private fun finish(code: String?) {
        if (!ended.compareAndSet(false, true)) return
        ready = false
        releaseInput()
        worker.execute {
            try {
                runCatching { audio.close() }
                runCatching { socket?.close() }
                socket = null
                configuration = null
                if (code == null) emit(PhoneDuplexProtocol.event("closed"))
                else emit(PhoneDuplexProtocol.event("error").put("code", "PHONE_DUPLEX_" + code)
                    .put("message", when (code) {
                        "MODEL" -> "双工模型不可用，请在双工设置里重新选择。"
                        "STORE" -> "暂时无法读取模型，请解锁手机后检查模型服务。"
                        "SETTINGS" -> "请检查对话角色、音色和断句设置。"
                        "DENIED" -> "服务未授权，请检查双工模型的 API Key 和使用权限。"
                        "QUOTA" -> "双工服务额度不足或请求过多，请检查用量。"
                        "TLS" -> "无法验证模型服务证书，请检查接口地址和手机时间。"
                        "CHANGED" -> "语音状态或账号已变化，已结束双工对话。"
                        "TIMEOUT" -> "等待双工服务响应超时，请检查网络和模型。"
                        "MICROPHONE" -> "未收到麦克风声音，请检查常驻转写是否在收音。"
                        "PLAYBACK" -> "手机无法播放实时语音，请检查音频输出。"
                        "SLOW" -> "实时声音积压，已结束对话。请检查网络后重新开始。"
                        "PROTOCOL" -> "请检查模型、音色和实时字幕设置是否支持 Realtime 协议。"
                        else -> "双工连接已断开，请检查网络后重新开始。"
                    }))
            } finally { worker.shutdownNow() }
        }
    }
}
