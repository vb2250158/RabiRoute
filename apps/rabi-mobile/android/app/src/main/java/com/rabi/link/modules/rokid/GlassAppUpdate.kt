package com.rabi.link.modules.rokid

import org.json.JSONArray
import com.rabi.link.protocol.GlassWidgets

/** Facts learned from this glasses connection only. CXR-L's package query has no version. */
internal class GlassAppUpdate {
    companion object {
        const val BUNDLED = "0.3.7"
        const val REQUIRED_API = 18
    }

    var version = ""
        private set
    var supportsScale = false
        private set
    private var present = false
    private var acknowledged = false
    private var verifying = false
    private var failed = false

    fun queried(installed: Boolean) {
        present = installed
        if (!installed) {
            version = ""
            supportsScale = false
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
        supportsScale = !outdated
        failed = verifying && outdated
        verifying = false
        return outdated
    }

    /** A legacy renderer rejects extra fields. Don't pretend an unsupported size is live. */
    fun previewRows(rows: JSONArray): JSONArray? {
        if (supportsScale) return rows
        val legacy = JSONArray()
        for (i in 0 until rows.length()) {
            val row = rows.optJSONArray(i) ?: return null
            if (row.length() !in 5..8 || row.optInt(5,100) != 100 || row.optInt(6,0) > 1 ||
                row.optString(7,row.optString(0)) != row.optString(0)) return null
            legacy.put(JSONArray().apply { for (j in 0..4) put(row.get(j)) })
        }
        return legacy
    }

    /** A duplicate key would prevent the first ready reply on old glasses. Once negotiated,
     * the normal layout delta adds every remaining pet without restarting the first one. */
    fun compatibleLayout(items: JSONArray): JSONArray {
        if (supportsScale) return items
        val legacy = JSONArray()
        for (i in 0 until items.length()) {
            val item = items.getJSONObject(i)
            if (GlassWidgets.id(item) == item.getString("k")) legacy.put(item)
        }
        return legacy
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
