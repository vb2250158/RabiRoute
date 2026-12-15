package com.rabi.link.modules.rokid

import org.json.JSONObject

/** Same (sourceId, thread id) identity and running state as the desktop overlay.
 * Keep the display order stable even when the directory re-sorts by updatedAt. */
internal class RunningAgentDirectory {
    data class Key(val source: String, val thread: String)
    data class Row(val title: String, val source: String, val seen: Long)
    data class Snapshot(val rows: Map<Key, Row>, val complete: Set<String>, val ready: Boolean)

    private val rows = linkedMapOf<Key, Row>()
    private var selected: Key? = null
    private var confirmed = false
    val size get() = rows.size

    fun apply(snapshot: Snapshot) {
        val hadRows = rows.isNotEmpty()
        rows.keys.removeAll { it.source in snapshot.complete && it !in snapshot.rows }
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

    fun packet(advance: Boolean = false): JSONObject {
        val i = if (advance && rows.isNotEmpty()) (rows.keys.indexOf(selected) + 1) % size
                else rows.keys.indexOf(selected)
        if (advance && i >= 0) selected = rows.keys.elementAt(i)
        val row = rows[selected]
        return JSONObject().put("running", true).put("count", size).put("index", i + 1)
            .put("status", if (row != null) "working" else if (confirmed) "idle" else "unknown")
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
