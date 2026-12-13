package com.rabi.link

import android.content.Context
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONArray
import org.json.JSONObject

/** The first Agent delivery page can display these labels before its PC authorizes a fresh read. */
internal class RabiPcHistoryPreview(context: Context, private val connection: RabiLinkRelayConfig) {
    data class Row(val title: String, val time: Long)

    data class Snapshot(
        val computerId: String,
        val computerGuid: String,
        val computerName: String,
        val roleId: String,
        val roleName: String,
        val rows: List<Row>,
    ) {
        fun matches(computer: RabiLinkPc) = computer.id == computerId && computer.guid == computerGuid
    }

    private val app = context.applicationContext
    private val prefs by lazy { app.getSharedPreferences("rabi_pc_history_preview", Context.MODE_PRIVATE) }
    private val scope by lazy { RabiComputerDirectoryCache.scope(app, connection) }

    fun read(): Snapshot? = runCatching {
        decode(prefs.getString(KEY, null).orEmpty(), scope, System.currentTimeMillis())
    }.getOrNull()

    fun save(computer: RabiLinkPc, role: RabiPcHistory.Persona, conversations: List<RabiPcHistory.Conversation>) {
        if (computer.id.isBlank() || computer.guid.isBlank()) return
        runCatching {
            if (RabiLinkRelaySettings.load(app) != connection || scope != RabiComputerDirectoryCache.scope(app, connection)) return
            val snapshot = Snapshot(computer.id, computer.guid, computer.name, role.id, role.name, labels(conversations))
            prefs.edit().putString(KEY, encode(snapshot, scope, System.currentTimeMillis())).apply()
        }
    }

    fun clear(computer: RabiLinkPc? = null, roleId: String? = null) {
        runCatching {
            val snapshot = JSONObject(prefs.getString(KEY, null).orEmpty())
            if (snapshot.optString("scope") == scope &&
                (computer == null || (snapshot.optString("computerId") == computer.id && snapshot.optString("computerGuid") == computer.guid)) &&
                (roleId == null || snapshot.optString("roleId") == roleId)) {
                prefs.edit().remove(KEY).apply()
            }
        }
    }

    companion object {
        private const val KEY = "agent-delivery-first-page"
        private const val MAX_ROWS = 30
        private const val MAX_LABEL = 160
        private const val MAX_AGE_MS = 86_400_000L
        private const val MAX_JSON_LENGTH = 65_536

        fun labels(rows: List<RabiPcHistory.Conversation>) = rows.take(MAX_ROWS).map { Row(it.title.take(MAX_LABEL), it.time) }

        fun encode(snapshot: Snapshot, scope: String, now: Long): String {
            val rows = JSONArray()
            snapshot.rows.take(MAX_ROWS).forEach {
                rows.put(JSONObject().put("title", it.title.take(MAX_LABEL)).put("time", it.time))
            }
            return JSONObject().put("scope", scope).put("storedAt", now)
                .put("computerId", snapshot.computerId).put("computerGuid", snapshot.computerGuid)
                .put("computerName", snapshot.computerName.take(MAX_LABEL)).put("roleId", snapshot.roleId)
                .put("roleName", snapshot.roleName.take(MAX_LABEL)).put("rows", rows).toString()
        }

        fun decode(raw: String, scope: String, now: Long): Snapshot? = runCatching {
            if (raw.isEmpty() || raw.length > MAX_JSON_LENGTH) return null
            val snapshot = JSONObject(raw)
            if (snapshot.getString("scope") != scope || now - snapshot.getLong("storedAt") !in 0L until MAX_AGE_MS) return null
            val rows = snapshot.getJSONArray("rows")
            val computer = snapshot.getString("computerId").takeIf(String::isNotBlank) ?: return null
            val guid = snapshot.getString("computerGuid").takeIf(String::isNotBlank) ?: return null
            val role = snapshot.getString("roleId").takeIf(String::isNotBlank) ?: return null
            Snapshot(computer, guid, snapshot.optString("computerName").take(MAX_LABEL),
                role, snapshot.optString("roleName").take(MAX_LABEL),
                (0 until minOf(rows.length(), MAX_ROWS)).map {
                    val row = rows.getJSONObject(it)
                    Row(row.getString("title").take(MAX_LABEL), row.getLong("time"))
                })
        }.getOrNull()
    }
}
