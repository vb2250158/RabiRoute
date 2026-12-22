package com.rabi.link

import org.json.JSONArray
import org.json.JSONObject

/**
 * Only an account-scoped, short-lived projection survives a restart. No addressable thread,
 * workspace, phone transcript or prompt goes into this cache. Reconnect before opening a row.
 */
internal data class MobileAgentPreview(
    val key: String, val name: String, val at: Long, val rows: JSONArray,
    private val capturedAt: Long = at
) {
    fun encode() = JSONObject().put("key", key).put("name", name.take(200)).put("at", at)
        .put("capturedAt", capturedAt).put("rows", rows)

    private fun indexedRows() = (0 until rows.length()).associate { index ->
        val row = rows.getJSONObject(index)
        row.getString("key") to row
    }

    fun titles() = indexedRows().mapValues { it.value.getString("title") }

    fun containsOwner(key: String) = (0 until rows.length()).any { rows.optJSONObject(it)?.opt("owner") == key }

    fun hasActivity() = (0 until rows.length()).any { priority(rows.getJSONObject(it).optString("state")) < 2 }

    /** Lose pending/running eligibility immediately, without extending the history lifetime. */
    fun markHistorical(): Boolean {
        var changed = false
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            if (priority(row.optString("state")) < 2) {
                row.put("state", "ready")
                changed = true
            }
        }
        return changed
    }

    companion object {
        private const val HISTORY_MS = 86_400_000L
        private const val MAX_COMPUTERS = 100
        private const val MAX_ROWS = 30
        // Matches the PC owner's maximum age for an activity observation.
        const val ACTIVITY_MS = 60_000L

        @JvmOverloads
        fun capture(key: String, name: String, snapshot: MobileAgentDirectory.Snapshot, now: Long,
                    previous: MobileAgentPreview? = null): MobileAgentPreview {
            val prior = previous?.takeIf { it.key == key }?.indexedRows().orEmpty()
            val sources = snapshot.endpoints.associateBy { it.key }
            val rows = mutableListOf<JSONObject>()
            for (owner in snapshot.endpoints) {
                // observedAt belongs to the source. A successful GET of stale items is not a new observation.
                for (row in owner.rows) {
                    val current = owner.live && row.current(now)
                    val at = row.observedAt.takeIf { it in 1..now } ?: now.takeIf { current }
                        ?: prior[row.key]?.optLong("observedAt") ?: continue
                    if (now - at !in 0L until HISTORY_MS) continue
                    rows.add(JSONObject().put("key", row.key).put("title", row.title.take(160))
                        .put("provider", MobileAgentDirectory.brand(owner.provider)).put("agent", owner.name.take(100))
                        .put("owner", owner.key).put("observedAt", at)
                        .put("state", if (current) row.state else "ready")
                        .put("live", false).put("updated", row.updated))
                }
            }
            // A warming source may not have an items array yet. A confirmed empty source clears its rows.
            for (row in prior.values) {
                val source = sources[row.optString("owner")]
                val missing = if (source == null) !snapshot.ready else !source.live && source.rows.isEmpty()
                if (missing && now - row.optLong("observedAt") in 0L until HISTORY_MS) {
                    rows.add(JSONObject(row.toString()).put("state", "ready"))
                }
            }
            val order = compareBy<JSONObject>({ priority(it.optString("state")) }, { -it.optLong("updated") })
            val saved = rows.distinctBy { it.getString("key") }.sortedWith(order).take(MAX_ROWS)
            val latest = saved.maxOfOrNull { it.getLong("observedAt") } ?: 0L
            return MobileAgentPreview(key, name, latest, JSONArray(saved), now)
        }

        fun decode(document: String?, scope: String, now: Long): List<MobileAgentPreview> {
            if (document == null) return emptyList()
            val root = runCatching { JSONObject(document) }.getOrNull() ?: return emptyList()
            if (root.opt("scope") != scope) return emptyList()
            val entries = root.optJSONArray("computers") ?: return emptyList()
            return (0 until entries.length()).asSequence().mapNotNull { index ->
                val item = entries.optJSONObject(index) ?: return@mapNotNull null
                val at = item.optLong("at", -1L)
                // A future write indicates a clock rollback. Only the observation governs expiry.
                val captured = item.optLong("capturedAt", at)
                if (captured > now || at < 0 || now - at !in 0L until HISTORY_MS) return@mapNotNull null
                val key = item.opt("key") as? String ?: return@mapNotNull null
                if (!MobileAgentDirectory.SOURCE_ID.matches(key)) return@mapNotNull null
                val name = item.opt("name") as? String ?: return@mapNotNull null
                val rows = item.optJSONArray("rows") ?: return@mapNotNull null
                val history = JSONArray()
                val seen = hashSetOf<String>()
                for (i in 0 until rows.length()) {
                    val row = rows.optJSONObject(i) ?: continue
                    val rowKey = row.opt("key") as? String ?: continue
                    if (rowKey.isBlank()) continue
                    val observed = if (row.has("observedAt")) row.optLong("observedAt", -1L) else at
                    if (observed < 0 || now - observed !in 0L until HISTORY_MS || !seen.add(rowKey)) continue
                    // Older versions stored the device write time only. Keep their history, not their pending status.
                    val active = row.has("observedAt") && now - observed < ACTIVITY_MS
                    val state = if (active) row.opt("state") as? String ?: "ready" else "ready"
                    val title = MobileAgentDirectory.readableTitle(row.opt("title") as? String) ?: MobileAgentDirectory.UNTITLED
                    history.put(JSONObject().put("key",rowKey).put("title",title.take(160))
                        .put("owner",row.opt("owner") as? String).put("provider",row.opt("provider") as? String)
                        .put("agent",(row.opt("agent") as? String)?.take(100)).put("updated",row.optLong("updated",0L))
                        .put("state",state).put("observedAt",observed).put("live",false))
                    if (history.length() == MAX_ROWS) break
                }
                if (history.length() == 0) null else MobileAgentPreview(key, name.take(200), at, history, captured)
            }.distinctBy { it.key }.take(MAX_COMPUTERS).toList()
        }

        private fun priority(state: String) = when (state) {
            "running" -> 0
            "waiting" -> 1
            else -> 2
        }

        fun home(entries: List<MobileAgentPreview>, phone: MobileAgentDirectory.Endpoint?,
                 confirmed: Set<String> = emptySet(), now: Long? = null): JSONArray {
            val items = mutableListOf<JSONObject>()
            fun collect(rows: JSONArray, name: String, live: Boolean) {
                for (index in 0 until rows.length()) {
                    val row = rows.getJSONObject(index)
                    if (priority(row.optString("state")) > 1) continue
                    val observed = row.optLong("observedAt")
                    if (observed > 0 && now != null && now - observed !in 0L until ACTIVITY_MS) continue
                    val item = JSONObject().put("device", name).put("live", live)
                    for (field in listOf("key","title","state","agent","provider","updated")) item.put(field,row.opt(field))
                    items.add(item)
                }
            }
            if (phone != null) collect(MobileAgentDirectory.viewRows(listOf(phone), true, emptySet()), "这台手机", true)
            for (entry in entries) collect(entry.rows, entry.name, entry.key in confirmed)
            val order = compareByDescending<JSONObject> { it.optLong("updated") }
            // Recent and pending are separate sections, each with its own preview limit.
            val (running, waiting) = items.partition { it.optString("state") == "running" }
            val recent = running.sortedWith(compareByDescending<JSONObject> { it.optBoolean("live") }.then(order))
            return JSONArray(recent.take(4) + waiting.sortedWith(order).take(4))
        }

        fun encode(scope: String, entries: Collection<MobileAgentPreview>) = JSONObject()
            .put("scope", scope).put("computers", JSONArray().also { array ->
                entries.sortedByDescending { it.at }.take(MAX_COMPUTERS).forEach { array.put(it.encode()) }
            }).toString()
    }
}
