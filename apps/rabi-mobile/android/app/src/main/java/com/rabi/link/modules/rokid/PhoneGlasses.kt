package com.rabi.link.modules.rokid

import android.content.Context
import android.os.SystemClock
import com.rabi.link.protocol.GlassWidgets
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/** Project only presentation data. Widget bindings, message snippets and identifiers stay on device. */
internal object PhoneGlasses {
    private val displayFields = listOf("k","id","x","y","scale","size","brief","seconds","rows","rotate","petSize","bubble")
    private val editable = setOf("x","y","scale","brief","rows","rotate","size","seconds")
    private fun revision(layout: String, enabled: Boolean) =
        MessageDigest.getInstance("SHA-256").digest(("$enabled:" + layout).toByteArray())
            .take(10).joinToString("") { (it.toInt() and 255).toString(16).padStart(2, '0') }

    fun state(context: Context): JSONObject {
        val device = RokidCxrLinkState.current(SystemClock.elapsedRealtime())
        val raw = GlassWidgetLink.layout(context)
        val enabled = GlassWidgetLink.enabled(context)
        val widgets = GlassWidgets.layout(raw)
        val layout = JSONArray()
        for (i in 0 until widgets.length()) {
            val item = widgets.getJSONObject(i)
            val visible = JSONObject()
            for (key in displayFields) if (item.has(key)) visible.put(key, item.get(key))
            visible.put("width", GlassWidgets.width(item)).put("height", GlassWidgets.height(item))
            layout.put(visible)
        }
        val result = device.put("widgetsEnabled", enabled).put("link", GlassWidgetLink.status(context))
            .put("profile", GlassWidgetLink.displayProfile()).put("revision", revision(raw, enabled))
            .put("savedLayout", layout).put("width", 480).put("height", 640)
        val status = runCatching { JSONObject(GlassWidgetLink.widgetStatus()) }.getOrNull()
        if (device.optBoolean("connected") && status != null) {
            for (field in listOf("count","index","glassLevel")) if (status.opt(field) is Number) result.put(field, status.getInt(field))
            if (status.optString("status") in setOf("working","idle","waiting")) result.put("agentState", status.getString("status"))
        }
        return result
    }

    fun wornContext(context: Context): JSONObject? = runCatching {
        val device = RokidCxrLinkState.current(SystemClock.elapsedRealtime())
        if (device.optBoolean("wearing")) state(context) else null
    }.getOrNull()

    /** Work on a copy, then use the same validator and live update path as the widget editor. */
    fun changed(raw: String, patches: JSONArray, hidden: JSONObject): String {
        require(patches.length() in 1..GlassWidgets.MAX_ITEMS)
        val rows = GlassWidgets.layout(raw)
        val seen = mutableSetOf<String>()
        for (i in 0 until patches.length()) {
            val patch = patches.getJSONObject(i)
            val id = patch.getString("id")
            require(seen.add(id) && (id in GlassWidgets.KEYS || id.matches(Regex("pet-[0-9]{1,9}"))))
            val index = (0 until rows.length()).firstOrNull { GlassWidgets.id(rows.getJSONObject(it)) == id }
            require(patch.keys().asSequence().all { it in editable || it == "id" || it == "visible" })
            if (patch.has("visible")) require(patch.get("visible") is Boolean)
            if (!patch.optBoolean("visible", true)) {
                if (index != null) {
                    hidden.put(id, rows.getJSONObject(index))
                    rows.remove(index)
                }
                continue
            }
            val item = index?.let(rows::getJSONObject) ?: hidden.optJSONObject(id) ?: run {
                require(!id.startsWith("pet") && patch.has("x") && patch.has("y"))
                JSONObject().put("k", id)
            }
            for (field in editable) if (patch.has(field)) {
                val value = patch.get(field)
                if (field == "brief" || field == "rotate") require(value is Boolean)
                else require(value is Number && value.toDouble() == value.toInt().toDouble())
                if (field == "rotate" || field == "rows") require(id == "agent")
                item.put(field, value)
            }
            hidden.remove(id)
            if (index == null) rows.put(item)
        }
        val checked = GlassWidgets.layout(rows.toString())
        for (i in 0 until checked.length()) {
            val item = checked.getJSONObject(i)
            if (GlassWidgets.id(item) in seen) require(GlassWidgets.visible(item))
        }
        return checked.toString()
    }

    // Called on the UI thread after the user approves the precise action.
    fun apply(context: Context, arguments: JSONObject): JSONObject {
        val raw = GlassWidgetLink.layout(context)
        val enabled = GlassWidgetLink.enabled(context)
        check(revision(raw, enabled) == arguments.getString("revision")) { "GLASS_LAYOUT_CHANGED" }
        val prefs = context.getSharedPreferences("phone_agent_glasses", Context.MODE_PRIVATE)
        val hidden = JSONObject(prefs.getString("hidden", "{}") ?: "{}")
        val patches = arguments.optJSONArray("changes")
        if (patches != null) {
            val next = changed(raw, patches, hidden)
            check(GlassWidgetLink.save(context, next)) { "GLASS_SAVE_FAILED" }
            prefs.edit().putString("hidden", hidden.toString()).apply()
        } else {
            require(arguments.get("enabled") is Boolean)
            val on = arguments.getBoolean("enabled")
            if (on) check(GlassWidgetLink.authorized(context)) { "GLASS_PERMISSION_REQUIRED" }
            if (on != enabled) GlassWidgetLink.enable(context, on)
        }
        return state(context).put("receipt", "已保存到手机，眼镜端同步状态以组件编辑器为准")
    }
}
