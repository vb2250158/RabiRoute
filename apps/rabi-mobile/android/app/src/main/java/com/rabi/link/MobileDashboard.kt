package com.rabi.link

import android.content.Context
import com.rabi.link.assistant.MobileVoiceSettings
import com.rabi.link.assistant.ResidentAssistant
import com.rabi.link.modules.rokid.RabiEventAsrUploader
import com.rabi.link.recording.AllDayRecordingSettings
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONArray
import org.json.JSONObject

/** Android owns navigation and preferences. The document receives display data only. */
internal class MobileDashboard(private val context: Context) {
    private val preferences = context.getSharedPreferences("rabi_mobile_dashboard", Context.MODE_PRIVATE)
    private val runtime = context.getSharedPreferences("rabi_conversation_runtime", Context.MODE_PRIVATE)
    private val actions = listOf("voiceTask", "roles", "records", "messages", "agent-services", "devices",
        "history", "voiceSettings", "models", "appearance", "location", "widgets", "settings")

    fun remember(id: String) {
        val scope = RabiComputerDirectoryCache.scope(context, RabiLinkRelaySettings.load(context))
        preferences.edit().putString("recent.$scope", id).apply()
    }

    fun save(value: JSONObject) {
        val scope = RabiComputerDirectoryCache.scope(context, RabiLinkRelaySettings.load(context))
        val shortcuts = value.optJSONArray("shortcuts") ?: return
        val choices = (0 until shortcuts.length()).map { shortcuts.optString(it) }.distinct().filter { it in actions }.take(3)
        val options = JSONObject().put("shortcuts", JSONArray(choices))
            .put("cover", value.optInt("cover", 0).coerceIn(0, 5))
            .put("hero", value.optString("hero"))
            .put("hidePending", value.optBoolean("hidePending"))
            .put("hideRecent", value.optBoolean("hideRecent"))
        preferences.edit().putString("home.$scope", options.toString()).apply()
    }

    fun voice(relay: RabiLinkRelayConfig): HomeVoiceStatus {
        val settings = AllDayRecordingSettings.load(context)
        val shared = MobileVoiceSettings.snapshot(context)
        return HomeVoiceStatus.from(
            globalEnabled = if (shared.optBoolean("shared")) shared.optBoolean("global") else null,
            localEnabled = settings.isAssistantAudioTranscription && (settings.running || settings.autoResume),
            running = settings.running && RabiConversationService.recordingOwnerAvailable(),
            callActive = runtime.getBoolean("callActive", false),
            recovering = RabiConversationService.recoveringRecording(),
            captureStatus = runtime.getString("allDayStatus", "").orEmpty(),
            windowStartedAt = settings.windowStartedAt,
            lastReceivedAt = runtime.getLong("captureLastReceivedAt", 0L),
            now = System.currentTimeMillis(),
        ) { RabiEventAsrUploader.status(context, relay) }
    }

    fun populate(snapshot: JSONObject, page: String, relay: RabiLinkRelayConfig, workers: Map<String, RabiLinkPc>?, loading: Boolean): HomeVoiceStatus {
        val scope = RabiComputerDirectoryCache.scope(context, relay)
        val options = preferences.getString("home.$scope", null)
        val voice = voice(relay)
        snapshot.put("page", page).put("voice", voice.json()).put("launchActions", JSONArray(actions))
            .put("recentId", preferences.getString("recent.$scope", ""))
            .put("homeOptions", options?.let { runCatching { JSONObject(it) }.getOrNull() })
        if (page != "devices") return voice
        val directory = when {
            workers != null -> RabiComputerDirectoryCache.display(workers.values.toList())
            snapshot.optString("directoryNotice").isNotBlank() -> RabiComputerDirectoryCache.read(context, relay).orEmpty()
            else -> RabiComputerDirectoryCache.preview(context, relay)
        }
        val selected = ResidentAssistant.selectedComputer(context)
        val computers = JSONArray()
        directory.sortedByDescending { it.online == true }.forEach { item ->
            computers.put(JSONObject().put("id", item.id).put("guid", workers?.get(item.id)?.guid)
                .put("label", item.name).put("active", selected == item.id)
                .put("statusKnown", item.online != null).put("online", item.online == true)
                .put("asr", item.asr == true))
        }
        snapshot.put("agentComputers", computers).put("directoryPending", loading)
            .put("phone", android.os.Build.MODEL.ifBlank { "我的手机" })
            .put("healthAt", runtime.getLong("healthLastReceivedAt", 0L))
            .put("phoneRecording", AllDayRecordingSettings.load(context).running &&
                runtime.getString("actualAudioSource", "") == "mobile" &&
                System.currentTimeMillis() - runtime.getLong("captureLastReceivedAt", 0L) in 0..3500L)
        return voice
    }
}

// A new frame only changes the expiry timer. The UI needs updates for visible changes only.
internal fun HomeVoiceStatus.json(): JSONObject = JSONObject()
    .put("enabled", enabled).put("label", label).put("tone", tone)
