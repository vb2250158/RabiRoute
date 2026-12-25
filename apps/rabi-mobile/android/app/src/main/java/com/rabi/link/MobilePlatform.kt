package com.rabi.link

import android.content.Context
import org.json.JSONObject

/** One immutable menu, bundled with the shared mobile pages and read once per process. */
internal class MobilePlatform private constructor(source: JSONObject) {
    class Tab(val id: String, val label: String, val icon: Int)
    class Setting(val id: String, val label: String, val detail: String, val keywords: String)
    class Group(val title: String, val items: List<Setting>)

    val tabs: List<Tab>
    val quick: List<String>
    val settings: List<Group>

    init {
        require(source.getInt("version") == 1)
        val excluded = mutableSetOf<String>()
        fun available(item: JSONObject): Boolean {
            val targets = item.optJSONArray("platforms") ?: return true
            if ((0 until targets.length()).any { targets.getString(it) == "android" }) return true
            excluded.add(item.getString("id"))
            return false
        }
        tabs = source.objects("tabs").filter(::available).map {
            Tab(it.getString("id"), it.getString("label"), icon(it.getString("icon")))
        }
        settings = source.objects("settings").mapNotNull { group ->
            val items = group.objects("items").filter(::available).map {
                Setting(it.getString("id"), it.getString("label"), it.getString("detail"), it.getString("keywords"))
            }
            if (items.isEmpty()) null else Group(group.getString("title"), items)
        }
        val choices = source.getJSONArray("quick")
        quick = (0 until choices.length()).map { choices.getString(it) }.filterNot { it in excluded }
    }

    private fun JSONObject.objects(key: String): List<JSONObject> {
        val rows = getJSONArray(key)
        return (0 until rows.length()).map { rows.getJSONObject(it) }
    }

    // Keep resource references visible to Android's resource shrinker.
    private fun icon(name: String): Int = when (name) {
        "ic_ui_home" -> R.drawable.ic_ui_home
        "ic_ui_messages" -> R.drawable.ic_ui_messages
        "ic_ui_voice" -> R.drawable.ic_ui_voice
        "ic_ui_agent" -> R.drawable.ic_ui_agent
        "ic_ui_settings" -> R.drawable.ic_ui_settings
        else -> error("Unknown mobile tab icon: $name")
    }

    companion object {
        private var installed: MobilePlatform? = null

        @Synchronized fun load(context: Context): MobilePlatform = installed ?: context.assets
            .open("web/mobile-platform.json").bufferedReader().use { parse(it.readText()) }
            .also { installed = it }

        fun parse(text: String) = MobilePlatform(JSONObject(text))
    }
}
