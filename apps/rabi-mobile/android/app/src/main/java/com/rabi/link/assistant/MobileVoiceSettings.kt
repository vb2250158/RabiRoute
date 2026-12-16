package com.rabi.link.assistant

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.rabi.link.RabiConversationService
import com.rabi.link.RabiLinkRelayConfig
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.recording.AllDayRecordingSettings
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabiroute.sdk.RabiRouteSdk
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/** One preference per authenticated assistant computer. No role, session or transcript is stored here. */
internal object MobileVoiceSettings {
    const val FILE = "rabi_mobile_voice_settings"
    private val writes = Executors.newSingleThreadScheduledExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val generation = AtomicLong()
    val revision: Long get() = generation.get()
    private fun prefs(context: Context) = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)
    private fun key(account: RabiLinkRelayConfig, computer: String?) =
        ResidentAssistant.modelKey(account, computer, "voice")
    private fun activeKey(context: Context) =
        key(RabiLinkRelaySettings.load(context), ResidentAssistant.selectedComputer(context))

    private fun local(context: Context): Boolean {
        val audio = AllDayRecordingSettings.load(context)
        return audio.isAssistantAudioTranscription && (audio.running || audio.autoResume)
    }

    fun snapshot(context: Context): JSONObject {
        val id = activeKey(context)
        val saved = prefs(context)
        return JSONObject().put("limit", saved.getInt("$id.limit", 6))
            .put("shared", saved.getBoolean("$id.shared", false))
            .put("notice", saved.getString("$id.notice", ""))
            .put("global", if (saved.contains("$id.enabled")) saved.getBoolean("$id.enabled", false) else local(context))
    }

    /** The foreground user has already granted/declined the microphone at this point. */
    @JvmStatic fun change(context: Context, enabled: Boolean? = null, limit: Int? = null) {
        require(limit == null || limit in 0..32)
        val app = context.applicationContext
        val id = activeKey(app)
        val editor = prefs(app).edit()
        if (enabled != null) {
            editor.putBoolean("$id.pending", enabled).putBoolean("$id.enabled", enabled)
            editor.putBoolean("$id.joined", enabled)
        }
        if (limit != null) editor.putInt("$id.limit", limit).putBoolean("$id.pendingLimit", true)
        generation.incrementAndGet()
        editor.putString("$id.notice", "正在同步到助手电脑").apply()
        writes.execute { flush(app, id, 0) }
    }

    @JvmStatic fun retry(context: Context) {
        val app = context.applicationContext
        val id = activeKey(app)
        if (prefs(app).contains("$id.pending") || prefs(app).getBoolean("$id.pendingLimit", false))
            writes.execute { flush(app, id, 0) }
    }

    private fun flush(app: Context, id: String, attempt: Int) {
        if (id != activeKey(app)) return
        val saved = prefs(app)
        val revision = revision
        val patch = JSONObject()
        if (saved.contains("$id.pending")) patch.put("voiceEnabled", saved.getBoolean("$id.pending", false))
        if (saved.getBoolean("$id.pendingLimit", false)) patch.put("wakeContextLimit", saved.getInt("$id.limit", 6))
        if (patch.length() == 0) return
        val account = RabiLinkRelaySettings.load(app)
        val computer = ResidentAssistant.selectedComputer(app)
        try {
            check(account.configured && !computer.isNullOrBlank() && key(account, computer) == id)
            val target = RabiRouteSdk().getMobileState(account.baseUrl, account.token).workers
                .singleOrNull { it.id == computer && it.online } ?: error("MOBILE_COMPUTER_UNAVAILABLE")
            if (revision != this.revision || id != activeKey(app)) return
            val body = JSONObject().put("action", "mobile-voice-settings").put("patch", patch)
            val result = RabiManagerHttpTransport(app).use {
                it.request(account.baseUrl, account.token, target, "POST", "/api/voice-assistant/command",
                    mapOf("content-type" to "application/json"), body.toString().toByteArray(Charsets.UTF_8))
            }
            val response = JSONObject(String(result.body, Charsets.UTF_8))
            check(result.statusCode in 200..299 && response.optInt("code", -1) == 0)
            val confirmed = response.getJSONObject("data")
            check(!patch.has("voiceEnabled") || patch.getBoolean("voiceEnabled") == confirmed.getBoolean("voiceEnabled"))
            check(!patch.has("wakeContextLimit") || patch.getInt("wakeContextLimit") == confirmed.getInt("wakeContextLimit"))
            main.post {
                if (revision != this.revision || id != activeKey(app)) return@post
                generation.incrementAndGet()
                saved.edit().remove("$id.pending").remove("$id.pendingLimit").remove("$id.notice")
                    .putBoolean("$id.shared", true).putBoolean("$id.enabled", confirmed.getBoolean("voiceEnabled"))
                    .putInt("$id.limit", confirmed.getInt("wakeContextLimit")).apply()
                ResidentAssistant.current(account, computer)?.invalidate()
            }
        } catch (_: Exception) {
            main.post {
                if (revision != this.revision || id != activeKey(app)) return@post
                // An unacknowledged enable must never start a microphone on a later reconnect.
                val enable = patch.optBoolean("voiceEnabled")
                val editor = saved.edit()
                if (enable) editor.remove("$id.pending")
                val retry = !enable || patch.has("wakeContextLimit")
                editor.putString("$id.notice", when {
                    enable -> "手机已开启。全局开关未确认，请检查助手电脑。"
                    patch.has("voiceEnabled") -> "手机已关闭。其他设备待同步。"
                    else -> "已在手机保存，等待电脑同步。"
                }).apply()
                if (retry) writes.schedule({ flush(app, id, attempt + 1) },
                    (5L shl attempt.coerceAtMost(4)), TimeUnit.SECONDS)
            }
        }
    }

    /** A delayed GET for a previous account or an in-flight local change cannot override a newer switch. */
    fun received(context: Context, account: RabiLinkRelayConfig, computer: String?, version: Long,
                 state: JSONObject, foreground: (() -> Boolean)? = null) {
        val app = context.applicationContext
        val id = key(account, computer)
        val shared = state.optJSONObject("capabilities")?.optBoolean("sharedVoiceSettings") == true
        val settings = state.optJSONObject("settings") ?: return
        if (!settings.has("voiceEnabled")) return
        main.post {
            val saved = prefs(app)
            if (version != revision || id != activeKey(app) || saved.contains("$id.pending")) return@post
            if (!shared) {
                saved.edit().putBoolean("$id.shared", false).putString("$id.notice", "请更新助手电脑以同步全局开关").apply()
                return@post
            }
            val enabled = settings.getBoolean("voiceEnabled")
            val editor = saved.edit().putBoolean("$id.shared", true).putBoolean("$id.enabled", enabled)
            if (!saved.getBoolean("$id.pendingLimit", false))
                editor.putInt("$id.limit", settings.optInt("wakeContextLimit", 6).coerceIn(0, 32)).remove("$id.notice")
            val running = local(app)
            if (running) editor.putBoolean("$id.joined", true)
            editor.apply()
            if (running == enabled) return@post
            val runtime = app.getSharedPreferences("rabi_conversation_runtime", Context.MODE_PRIVATE)
            // Never end an independent call or escalate an Android permission in response to a read.
            if (runtime.getBoolean("callActive", false)) return@post
            if (enabled && (foreground?.invoke() != true || !saved.getBoolean("$id.joined", false) ||
                    app.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED)) return@post
            runCatching { RabiConversationService.setAssistantTranscription(app, enabled) }.onFailure {
                saved.edit().putString("$id.notice", "手机未能同步收音，请检查录音状态").apply()
            }
        }
    }
}
