package com.rabi.link.modules.rokid

import org.json.JSONArray
import org.json.JSONObject

/** Same (sourceId, thread id) identity and running state as the desktop overlay.
 * Keep the display order stable even when the directory re-sorts by updatedAt. */
internal class RunningAgentDirectory {
    data class Key(val source: String, val thread: String) {
        val worker get() = source.substringBefore('\u0000', "")
    }
    data class Source(val computer: String, val label: String, val icon: String) {
        fun description() = listOf(computer, label).filter { it.isNotBlank() }.joinToString(" · ")
    }
    data class Row(val title: String, val source: Source, val seen: Long, val live: Boolean = true,
                   val observedAt: Long = 0L)
    data class Observation(val provider: String, val at: Long)
    data class Snapshot(val rows: Map<Key, Row>, val complete: Set<String>, val ready: Boolean,
                        val observed: Map<String, Observation> = emptyMap(),
                        val receivedAt: Long? = rows.values.firstOrNull()?.seen)

    private var rows = linkedMapOf<Key, Row>()
    // Keep just the failed keys and their source observations across local lease expiry.
    private val failedSamples = mutableMapOf<Key, Long>()
    private var selected: Key? = null
    private var pageSize = 1
    private var confirmed = false
    // Paging, lease renewals and expiry of an unreachable computer are not activity.
    var changes = 0L
        private set
    val size get() = rows.size
    val nextExpiry get() = rows.values.minOfOrNull { it.seen + LEASE }

    fun clear() {
        rows.clear()
        failedSamples.clear()
        selected = null
        confirmed = false
    }

    // Reconnecting to a computer does not confirm every row cached before its failure.
    fun unavailable(worker: String) {
        rows.replaceAll { key, row ->
            if (!row.live || key.worker != worker) return@replaceAll row
            if (row.observedAt > 0) failedSamples[key] = row.observedAt
            row.copy(live = false)
        }
    }

    fun running(key: Key, original: Row, now: Long, observedAt: Long) {
        val current = rows[key]
        val row = (current ?: original).copy(seen = now, live = true, observedAt = observedAt)
        if (current != null) rows[key] = row
        else {
            // An exact check can resume a waiting turn absent from the incomplete list.
            apply(Snapshot(mapOf(key to row), emptySet(), true))
        }
    }

    fun forgetWorker(worker: String, remainingIdle: Boolean = false) {
        failedSamples.keys.removeAll { it.worker == worker }
        if (rows.keys.removeAll { it.worker == worker } && rows.isEmpty()) confirmed = remainingIdle
        if (selected !in rows) selected = rows.keys.firstOrNull()
    }

    fun retire(key: Key) {
        failedSamples.remove(key)
        if (rows.remove(key) == null) return
        if (selected == key) selected = rows.keys.firstOrNull()
        changes++
    }

    // Return true only for new arrivals so the first page gets a full reading interval.
    fun apply(snapshot: Snapshot, receivedAt: Long? = null): Boolean {
        val hadRows = rows.isNotEmpty()
        var changed = rows.keys.removeAll { it.source in snapshot.complete && it !in snapshot.rows }
        if (snapshot.ready && failedSamples.isNotEmpty()) {
            failedSamples.keys.removeAll { it.source in snapshot.observed }
        }
        // Keep the order of the incoming batch, without re-sorting existing sessions.
        val arrivals = linkedMapOf<Key, Row>()
        for ((key, row) in snapshot.rows) {
            // While warming up, compare observations only within this computer/source/turn.
            // New tasks may appear via IPC without changing the source timestamp.
            val failedAt = failedSamples[key]
            if (failedAt != null && !snapshot.ready && row.observedAt <= failedAt) continue
            if (failedAt != null) failedSamples.remove(key)
            if (rows[key]?.title != row.title) changed = true
            val target = if (key in rows) rows else arrivals
            target[key] = if (receivedAt == null) row else row.copy(seen = receivedAt)
        }
        if (changed) changes++
        if (arrivals.isNotEmpty()) {
            arrivals.putAll(rows)
            rows = arrivals
        }
        if (arrivals.isNotEmpty() || selected !in rows) selected = rows.keys.firstOrNull()
        confirmed = rows.isNotEmpty() || (snapshot.ready && (!hadRows || snapshot.complete.isNotEmpty()))
        return arrivals.isNotEmpty()
    }

    fun expire(now: Long): Boolean {
        val changed = rows.entries.removeAll { now - it.value.seen >= LEASE }
        if (selected !in rows) selected = rows.keys.firstOrNull()
        if (changed && rows.isEmpty()) confirmed = false
        return changed
    }

    fun packet(advance: Boolean = false, limit: Int = 1, rotate: Boolean = true,
               partial: Boolean = false): JSONObject {
        // A temporarily unreachable computer keeps its lease and position, but not a live count.
        val visible = if (rows.values.all { it.live }) rows else rows.filterValues { it.live }
        val total = visible.size
        val syncing = partial || total < size
        val count = limit.coerceIn(0, 5)
        // Re-align the current page after removals. A short last page never wraps in place.
        var start = 0
        if (rotate && count > 0 && total > count) {
            if (count == pageSize) start = visible.keys.indexOf(selected).coerceAtLeast(0) / count * count
            if (advance) start = if (start + count < total) start + count else 0
        }
        pageSize = count
        val page = visible.entries.asSequence().drop(start).take(count).toList()
        selected = page.firstOrNull()?.key
        val row = page.firstOrNull()?.value
        val titles = JSONArray()
        for (entry in page) {
            val title = entry.value.title
            titles.put(if (count == 1) title else title.display(32))
        }
        val packet = JSONObject().put("running", true).put("count", total).put("index", if (row == null) 0 else start + 1)
            .put("status", if (total > 0) "working" else if (confirmed && !syncing) "idle" else "unknown")
            .put("titles", titles)
            .put("text", row?.title.orEmpty()).put("source", row?.source?.description().orEmpty())
        if (syncing && total > 0) packet.put("partial", true)
        val sources = page.map { it.value.source }
        val unique = sources.distinct()
        val refs = JSONArray()
        for (source in sources) refs.put(unique.indexOf(source))
        packet.put("refs", refs)
        // Prefer the original labels, then abbreviate them uniformly on dense pages.
        // Never map rows by abbreviated display names: two computers can share a prefix.
        for (labelLimit in intArrayOf(18, 10, 5)) {
            val table = JSONArray()
            for (source in unique) table.put(JSONArray().put(source.computer.shortComputer(labelLimit))
                .put(source.label.abbreviate(labelLimit)).put(source.icon))
            packet.put("srcs", table)
            if (packet.fitsFrame()) return packet
        }
        // Keep the first title and source for older glasses. A shorter list caption
        // is preferable to losing all computer names on a five-computer page.
        for (i in page.indices) titles.put(i, page[i].value.title.abbreviate(18))
        if (packet.fitsFrame()) return packet
        packet.put("srcs", JSONArray())
        for (i in sources.indices) refs.put(i, -1)
        if (!packet.fitsFrame()) {
            // JSON escaping (e.g. embedded control characters) can exceed the old byte
            // budget even without metadata. Bound only this unusually expensive page.
            packet.put("text", row?.title.orEmpty().abbreviate(20))
                .put("source", row?.source?.description().orEmpty().abbreviate(18))
            for (i in page.indices) titles.put(i, page[i].value.title.abbreviate(12))
        }
        return packet
    }

    companion object {
        const val LEASE = 45_000L
        // GlassAgentSession adds "changed", GlassWidgetLink adds "session" and "event".
        private val envelopeBytes = JSONObject().put("changed", false).put("session", "0".repeat(36))
            .put("event", "agent").toString().length - 1 // replace the two braces with a comma
        private fun JSONObject.fitsFrame() = toString().toByteArray().size + envelopeBytes <= 1024
        private fun String.abbreviate(limit: Int) = if (length <= limit) this
            else take(limit - 1).dropLastWhile { it.isHighSurrogate() } + "…"
        // Device numbers are often suffixes. Keep them visible when shortening.
        private fun String.shortComputer(limit: Int) = if (length <= limit) this
            else abbreviate(limit - 2) + takeLast(2).dropWhile { it.isLowSurrogate() }
        private fun iconKey(provider: String): String = when (provider.trim().lowercase()) {
            "codex", "openai-codex" -> "codex"
            "dsh", "deepseek-harness", "deepseek harness" -> "dsh"
            else -> ""
        }
        private fun String.display(limit: Int): String {
            val line = trim().lineSequence().first().trim()
            return line.take(limit).dropLastWhile { it.isHighSurrogate() }
        }

        // Only publish after all pages arrive. A broken continuation is not an empty result.
        fun load(now: Long, worker: String = "", computerName: String = "", read: (Int) -> JSONObject): Snapshot {
            val rows = linkedMapOf<Key, Row>()
            val complete = mutableSetOf<String>()
            val labels = mutableMapOf<String, String>()
            val observed = mutableMapOf<String, Observation>()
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
                    observed[scoped(id)] = Observation(source.optString("provider"), source.optLong("observedAt"))
                    if (source.optBoolean("activityComplete")) complete.add(scoped(id))
                }
                val threads = page.getJSONArray("threads")
                for (i in 0 until threads.length()) {
                    val item = threads.optJSONObject(i) ?: continue
                    val id = item.optString("sourceId")
                    val thread = item.optString("id")
                    if (id !in labels || thread.isBlank() || item.optString("state") != "running"
                        || item.optString("sourceState", "ready") != "ready") continue
                    val providerId = item.optString("provider")
                    val provider = labels.getValue(id).ifBlank { providerId }.ifBlank { "Agent" }
                    val computer = item.optString("computer").ifBlank { computerName }.display(18)
                    val source = Source(computer, provider.display(18), iconKey(providerId.ifBlank { provider }))
                    val key = Key(scoped(id), thread)
                    rows[key] = Row(item.optString("title").ifBlank { provider }.display(56), source, now,
                        observedAt = observed.getValue(key.source).at)
                }
                if (page.isNull("nextOffset")) break
                val next = page.getInt("nextOffset")
                check(next > offset && threads.length() > 0 && next < page.getInt("total"))
                offset = next
            } while (true)
            // A warming directory can include an old "complete" flag. The desktop only
            // retires missing rows when the owning directory is actually ready.
            return Snapshot(rows, if (ready) complete else emptySet(), ready && (rows.isNotEmpty() || complete.isNotEmpty()),
                if (ready) observed else emptyMap(), now)
        }
    }
}
