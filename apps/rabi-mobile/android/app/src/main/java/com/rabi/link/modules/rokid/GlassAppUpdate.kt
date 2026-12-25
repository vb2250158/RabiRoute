package com.rabi.link.modules.rokid

import org.json.JSONArray
import org.json.JSONObject
import com.rabi.link.protocol.GlassDisplay
import com.rabi.link.protocol.GlassWidgets

/** Facts learned from this glasses connection only. CXR-L's package query has no version. */
internal class GlassAppUpdate {
    companion object {
        const val BUNDLED = "0.3.14"
        const val REQUIRED_API = 25
    }

    var version = ""
        private set
    var supportsScale = false
        private set
    private var supportsCompletion = false
    var supportsCards = false
        private set
    private var supportsDisplayRules = false
    private var present = false
    private var acknowledged = false
    private var verifying = false
    private var failed = false

    fun queried(installed: Boolean) {
        present = installed
        if (!installed) {
            version = ""
            supportsScale = false
            supportsCompletion = false
            supportsCards = false
            supportsDisplayRules = false
            acknowledged = false
        }
    }

    fun ready(api: Int, reported: String): Boolean {
        present = true
        acknowledged = true
        // Releases 16 and 17 reported only widgetApi. Never guess the version of other builds.
        version = reported.ifBlank { when (api) {
            16 -> "0.3.5"
            17 -> "0.3.6"
            else -> ""
        } }
        val outdated = api < REQUIRED_API
        supportsScale = api >= 18
        supportsCompletion = api >= 22
        supportsCards = api >= 24
        supportsDisplayRules = api >= 20
        failed = verifying && outdated
        verifying = false
        return outdated
    }

    /** Input is the normalized phone preference. A pending APK update is not a capability check. */
    fun compatibleDisplay(settings: JSONObject): JSONObject {
        if (supportsDisplayRules || !settings.has("mode")) {
            val result = GlassDisplay.wire(settings)
            if (!supportsCards) result.optJSONObject("rules")?.let { rules ->
                rules.keys().asSequence().filter { it.startsWith("card-") }.toList().forEach { rules.remove(it) }
            }
            return result
        }
        // API 18–19 can gate the entire layout, but cannot hide individual timed items.
        // Never turn a restricted layout into an unrestricted one on older firmware.
        val rules = settings.optJSONObject("rules")
        val allPinned = rules == null || rules.keys().asSequence().none {
            rules.optJSONObject(it)?.optString("mode") == "event"
        }
        val mode = settings.optString("mode")
        return JSONObject().put("always", allPinned && mode == "always")
            .put("screenOff", allPinned && mode == "off").put("triggers", JSONArray())
            .put("follow", settings.optBoolean("follow")).put("brightness", settings.optInt("brightness", -1))
            .put("fps", settings.optInt("fps", 30))
    }

    /** A legacy renderer rejects extra fields. Don't pretend an unsupported size is live. */
    fun previewRows(rows: JSONArray): JSONArray? {
        if (supportsCards) return rows
        val legacy = JSONArray()
        for (i in 0 until rows.length()) {
            val row = rows.optJSONArray(i) ?: return null
            if (row.optString(0)=="card" || (!supportsCompletion && row.optString(0)=="completed")) continue
            if (supportsScale) { legacy.put(row); continue }
            if (row.length() !in 5..8 || row.optInt(5,100) != 100 || row.optInt(6,0) > 1 ||
                row.optString(7,row.optString(0)) != row.optString(0)) return null
            legacy.put(JSONArray().apply { for (j in 0..4) put(row.get(j)) })
        }
        return if (supportsScale && legacy.length()==rows.length()) rows else legacy
    }

    /** A duplicate key would prevent the first ready reply on old glasses. Once negotiated,
     * the normal layout delta adds every remaining pet without restarting the first one. */
    fun compatibleLayout(items: JSONArray): JSONArray {
        if (supportsCards) return items
        val legacy = JSONArray()
        for (i in 0 until items.length()) {
            val item = items.getJSONObject(i)
            if (item.optString("k")=="card" || (!supportsCompletion && item.optString("k")=="completed")) continue
            if (supportsScale || GlassWidgets.id(item)==item.getString("k")) legacy.put(item)
        }
        return if (legacy.length()==items.length()) items else legacy
    }

    fun beginUpload() {
        failed = false
        verifying = true
    }

    /** Vendor failure can precede successful installation. Probe once, never repeat the upload. */
    fun recheckAfterFailure(): Boolean {
        if (failed) return false
        failed = true
        return verifying && acknowledged
    }

    fun mode(stage: String, needsInstall: Boolean): String = when {
        stage == "ready" && !needsInstall -> "current"
        stage == "ready" || stage == "install" -> when {
            failed -> "failed"
            present -> "update"
            else -> "install"
        }
        stage == "bluetooth" || stage == "connect" -> "connect"
        else -> "busy"
    }
}
