package com.rabi.link.modules.rokid

import org.json.JSONArray
import org.json.JSONObject

/** Same (sourceId, thread id) identity and running state as the desktop overlay.
 * Keep the display order stable even when the directory re-sorts by updatedAt. */
internal class RunningAgentDirectory {
    data class Key(val source: String, val thread: String)
    data class Row(val title: String, val source: String, val seen: Long)
    data class Snapshot(val rows: Map<Key, Row>, val complete: Set<String>, val ready: Boolean)

    private val rows = linkedMapOf<Key, Row>()
    private var selected: Key? = null
    private var pageSize = 1
    private var confirmed = false
    // Paging, lease renewals and expiry of an unreachable computer are not activity.
    var changes = 0L
        private set
    val size get() = rows.size

    fun apply(snapshot: Snapshot) {
        val hadRows = rows.isNotEmpty()
        val removed = rows.keys.removeAll { it.source in snapshot.complete && it !in snapshot.rows }
        if (removed || snapshot.rows.any { (k, row) -> rows[k]?.title != row.title }) changes++
        rows.putAll(snapshot.rows)
        if (selected !in rows) selected = rows.keys.firstOrNull()
        confirmed = rows.isNotEmpty() || (snapshot.ready && (!hadRows || snapshot.complete.isNotEmpty()))
    }

    fun expire(now: Long): Boolean {
        val changed = rows.entries.removeAll { now - it.value.seen >= LEASE }
        if (selected !in rows) selected = rows.keys.firstOrNull()
        if (changed && rows.isEmpty()) confirmed = false
        return changed
    }

    fun packet(advance: Boolean = false, limit: Int = 1, rotate: Boolean = true): JSONObject {
        val count = limit.coerceIn(0, 5)
        // Re-align the current page after removals. A short last page never wraps in place.
        var start = 0
        if (rotate && count > 0 && size > count) {
            if (count == pageSize) start = rows.keys.indexOf(selected).coerceAtLeast(0) / count * count
            if (advance) start = if (start + count < size) start + count else 0
        }
        pageSize = count
        val page = rows.entries.asSequence().drop(start).take(count).toList()
        selected = page.firstOrNull()?.key
        val row = page.firstOrNull()?.value
        val titles = JSONArray()
        for (entry in page) {
            val title = entry.value.title
            titles.put(if (count == 1) title else title.display(32))
        }
        return JSONObject().put("running", true).put("count", size).put("index", if (row == null) 0 else start + 1)
            .put("status", if (size > 0) "working" else if (confirmed) "idle" else "unknown")
            .put("titles", titles)
            .put("text", row?.title.orEmpty()).put("source", row?.source.orEmpty())
    }

    companion object {
        const val LEASE = 45_000L
        private fun String.display(limit: Int): String {
            val line = trim().lineSequence().first().trim()
            return line.take(limit).dropLastWhile { it.isHighSurrogate() }
        }

        // Only publish after all pages arrive. A broken continuation is not an empty result.
        fun load(now: Long, worker: String = "", computerName: String = "", read: (Int) -> JSONObject): Snapshot {
            val rows = linkedMapOf<Key, Row>()
            val complete = mutableSetOf<String>()
            val labels = mutableMapOf<String, String>()
            // Different local directories can use the same source and thread IDs.
            fun scoped(id: String) = if (worker.isEmpty()) id else "$worker\u0000$id"
            var ready = true
            var offset = 0
            do {
                val response = read(offset)
                check(response.optInt("code") == 0 && response.optBoolean("ok", true))
                val page = response.optJSONObject("data") ?: response
                ready = ready && page.optBoolean("ready") && page.optBoolean("peerReady")
                val sources = page.getJSONArray("sources")
                for (i in 0 until sources.length()) {
                    val source = sources.optJSONObject(i) ?: continue
                    val id = source.optString("sourceId")
                    if (id.isBlank() || source.optString("state") != "ready") continue
                    labels[id] = source.optString("label")
                    if (source.optBoolean("activityComplete")) complete.add(scoped(id))
                }
                val threads = page.getJSONArray("threads")
                for (i in 0 until threads.length()) {
                    val item = threads.optJSONObject(i) ?: continue
                    val id = item.optString("sourceId")
                    val thread = item.optString("id")
                    if (id !in labels || thread.isBlank() || item.optString("state") != "running"
                        || item.optString("sourceState", "ready") != "ready") continue
                    val provider = labels.getValue(id).ifBlank { item.optString("provider") }.ifBlank { "Agent" }
                    val computer = item.optString("computer").ifBlank { computerName }.display(18)
                    val source = listOf(computer, provider.display(18)).filter { it.isNotBlank() }.joinToString(" · ")
                    rows[Key(scoped(id), thread)] = Row(item.optString("title").ifBlank { provider }.display(56), source, now)
                }
                if (page.isNull("nextOffset")) break
                val next = page.getInt("nextOffset")
                check(next > offset && threads.length() > 0 && next < page.getInt("total"))
                offset = next
            } while (true)
            return Snapshot(rows, complete, ready)
        }
    }
}
