package com.rabi.link

import android.content.Context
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

    fun voice(relay: RabiLinkRelayConfig): JSONObject {
        val settings = AllDayRecordingSettings.load(context)
        val enabled = settings.isAssistantAudioTranscription && (settings.running || settings.autoResume)
        val label = when {
            !enabled -> "语音助手已关闭"
            runtime.getBoolean("callActive", false) -> "通话中 · 转写暂停"
            System.currentTimeMillis() - runtime.getLong("captureLastReceivedAt", 0) !in 0..3500L -> "等待收音"
            else -> when (RabiEventAsrUploader.status(relay)) {
                "active", "processing" -> "常驻转写中"
                "ready" -> "常驻转写已就绪"
                "starting" -> "正在连接转写服务"
                "offline" -> "转写电脑离线"
                "network", "reconnecting" -> "转写等待重连"
                "unconfigured" -> "请选择转写电脑"
                else -> "检查转写设置"
            }
        }
        return JSONObject().put("enabled", enabled).put("label", label)
    }

    fun populate(snapshot: JSONObject, page: String, relay: RabiLinkRelayConfig, workers: Map<String, RabiLinkPc>?, loading: Boolean) {
        val scope = RabiComputerDirectoryCache.scope(context, relay)
        val options = preferences.getString("home.$scope", null)
        snapshot.put("page", page).put("voice", voice(relay)).put("launchActions", JSONArray(actions))
            .put("recentId", preferences.getString("recent.$scope", ""))
            .put("homeOptions", options?.let { runCatching { JSONObject(it) }.getOrNull() })
        if (page != "devices") return
        val directory = if (workers != null) RabiComputerDirectoryCache.display(workers.values.toList())
            else RabiComputerDirectoryCache.preview(context, relay)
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
    }
}
