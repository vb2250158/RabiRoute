package com.rabi.link

import org.json.JSONArray
import org.json.JSONObject

/**
 * Only an account-scoped, short-lived projection survives a restart. No addressable thread,
 * workspace, phone transcript or prompt goes into this cache. Reconnect before opening a row.
 */
internal data class MobileAgentPreview(val key: String, val name: String, val at: Long, val rows: JSONArray) {
    fun encode() = JSONObject().put("key", key).put("name", name.take(200)).put("at", at).put("rows", rows)

    companion object {
        fun capture(key: String, name: String, snapshot: MobileAgentDirectory.Snapshot, now: Long): MobileAgentPreview {
            val rows = JSONArray()
            snapshot.endpoints.flatMap { owner -> owner.rows.map { row -> owner to row } }
                .sortedWith(compareBy({ priority(it.second.state) }, { -it.second.updated })).take(30).forEach { (owner, row) ->
                    rows.put(JSONObject().put("key", row.key).put("title", row.title.take(160))
                        .put("provider", MobileAgentDirectory.brand(owner.provider)).put("agent", owner.name.take(100))
                        .put("state", row.state).put("live", false).put("updated", row.updated))
                }
            return MobileAgentPreview(key, name, now, rows)
        }

        fun decode(document: String?, scope: String, now: Long): List<MobileAgentPreview> = runCatching {
            val root = JSONObject(document ?: return emptyList())
            if (root.getString("scope") != scope) return emptyList()
            val entries = root.getJSONArray("computers")
            (0 until entries.length()).mapNotNull { index ->
                val item = entries.getJSONObject(index)
                val at = item.getLong("at")
                val key = item.getString("key")
                if (now - at !in 0L until 86_400_000L || !MobileAgentDirectory.SOURCE_ID.matches(key)) return@mapNotNull null
                val rows = item.getJSONArray("rows")
                for (i in 0 until rows.length()) rows.getJSONObject(i).put("live", false)
                MobileAgentPreview(key, item.getString("name"), at, rows)
            }
        }.getOrDefault(emptyList())

        private fun priority(state: String) = when (state) {
            "waiting" -> 0
            "running" -> 1
            else -> 2
        }

        fun home(entries: List<MobileAgentPreview>, phone: MobileAgentDirectory.Endpoint?): JSONArray {
            val items = mutableListOf<JSONObject>()
            fun collect(rows: JSONArray, name: String, live: Boolean) {
                for (index in 0 until rows.length()) {
                    val row = rows.getJSONObject(index)
                    if (priority(row.optString("state")) > 1) continue
                    val item = JSONObject().put("device", name).put("live", live)
                    for (field in listOf("key","title","state","agent","provider","updated")) item.put(field,row.opt(field))
                    items.add(item)
                }
            }
            if (phone != null) collect(MobileAgentDirectory.viewRows(listOf(phone), true, emptySet()), "这台手机", true)
            for (entry in entries) collect(entry.rows, entry.name, false)
            val order = compareBy<JSONObject>({ priority(it.optString("state")) }, { -it.optLong("updated") })
            return JSONArray(items.sortedWith(order).take(4))
        }

        fun encode(scope: String, entries: Collection<MobileAgentPreview>) = JSONObject()
            .put("scope", scope).put("computers", JSONArray().also { array ->
                entries.sortedByDescending { it.at }.take(100).forEach { array.put(it.encode()) }
            }).toString()
    }
}
