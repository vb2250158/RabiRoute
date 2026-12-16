package com.rabi.link.modules.rokid

import com.rabi.link.modules.rokid.RunningAgentDirectory.Key
import com.rabi.link.modules.rokid.RunningAgentDirectory.Row
import java.net.URLEncoder
import org.json.JSONArray
import org.json.JSONObject

/** One watch list per computer. Absence from the running filter is only a reason to check.
 * Like the desktop overlay, require a previously observed turn and an explicit idle row. */
internal class GlassCompletions {
    class Watch(val key: Key, val row: Row, val provider: String, var observedAt: Long, var seen: Long) {
        var checking = false
        fun path(): String {
            fun encode(value: String) = URLEncoder.encode(value, "UTF-8")
            val filter = if (provider.isEmpty()) "" else "&provider=" + encode(provider)
            return "/api/agent/thread-directory?scope=local&q=" + encode(key.thread) + filter
        }
    }

    private val watched = linkedMapOf<Key, Watch>()
    fun current(watch: Watch) = watched[watch.key] === watch

    fun observe(snapshot: RunningAgentDirectory.Snapshot, now: Long): List<Watch> {
        watched.values.removeAll { now - it.seen >= RunningAgentDirectory.LEASE || it.key.source !in snapshot.observed }
        for ((key, row) in snapshot.rows) {
            val source = snapshot.observed[key.source] ?: continue
            watched[key] = Watch(key, row, source.provider, source.at, now)
        }
        val checks = mutableListOf<Watch>()
        for ((key, watch) in watched) {
            if (watch.checking || key in snapshot.rows) continue
            val source = snapshot.observed.getValue(key.source)
            if (source.at > 0 && source.at <= watch.observedAt) continue
            watch.checking = true
            checks += watch
        }
        return checks
    }

    fun confirm(watch: Watch, response: JSONObject?, now: Long): Row? {
        if (!current(watch) || !watch.checking) return null
        watch.checking = false
        if (response == null || now - watch.seen >= RunningAgentDirectory.LEASE ||
            response.optInt("code") != 0 || !response.optBoolean("ok", true)) return null
        val page = response.optJSONObject("data") ?: response
        if (!page.optBoolean("ready") || !page.optBoolean("peerReady")) return null
        val sourceId = watch.key.source.substringAfter('\u0000')
        val sources = page.optJSONArray("sources") ?: return null
        val source = (0 until sources.length()).asSequence().mapNotNull { sources.optJSONObject(it) }
            .firstOrNull { it.optString("sourceId") == sourceId } ?: return null
        val at = source.optLong("observedAt")
        if (source.optString("state") != "ready" || at < watch.observedAt ||
            watch.provider.isNotBlank() && source.optString("provider") != watch.provider) return null
        val threads = page.optJSONArray("threads") ?: return null
        val row = (0 until threads.length()).asSequence().mapNotNull { threads.optJSONObject(it) }
            .firstOrNull { it.optString("sourceId") == sourceId && it.optString("id") == watch.key.thread }
        if (row == null) {
            if (page.isNull("nextOffset") && source.optBoolean("activityComplete")) watched.remove(watch.key)
            return null
        }
        if (row.optString("sourceState") != "ready") return null
        when (row.optString("state")) {
            "idle" -> return watched.remove(watch.key)?.row
            "waiting", "running" -> {
                watch.seen = now
                watch.observedAt = at
            }
        }
        return null
    }

    companion object {
        fun packet(row: Row, seq: Long, brief: Boolean = false): JSONObject {
            val frame = JSONObject().put("seq", seq).put("status", "done")
            if (brief) return frame
            val source = row.source
            val metadata = JSONArray().put(source.computer).put(source.label).put(source.icon)
            return frame.put("text", row.title).put("srcs", JSONArray().put(metadata)).put("refs", JSONArray().put(0))
        }
    }
}
