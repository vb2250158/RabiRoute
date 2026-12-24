package com.rabi.link

import org.json.JSONObject
import java.io.Writer
import java.net.URLEncoder
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/** One selected PC. All dates, including the model call ledger, use the same local calendar. */
internal object MobileAgentToolsUsage {
    data class Range(val start: LocalDate, val end: LocalDate, val zone: ZoneId) {
        val days = ChronoUnit.DAYS.between(start, end) + 1
        init { require(days in 1L..90L) }
        val path = "/api/agent-usage/snapshot?from=" + start + "&to=" + end + "&timeZone=" +
            URLEncoder.encode(zone.id, "UTF-8")

        companion object {
            fun recent(days: Int, zone: ZoneId = ZoneId.systemDefault()): Range {
                val today = LocalDate.now(zone)
                return Range(today.minusDays(days.toLong() - 1), today, zone)
            }
        }
    }

    /** One transfer from the visible summary to its drill-down. Never persist the source response. */
    data class Preview(val range: Range, val raw: JSONObject)
    private data class Saved(val scope: String, val id: String, val guid: String, val readAt: Long, val preview: Preview)
    private var saved: Saved? = null

    @Synchronized fun remember(scope: String, id: String, guid: String, days: Int, end: LocalDate, zone: ZoneId,
                               raw: JSONObject) {
        saved = null
        val state = raw.optString("state")
        val rows = raw.optJSONArray("rows") ?: return
        if (scope.isBlank() || id.isBlank() || guid.isBlank() || days !in setOf(1, 7) ||
            state !in setOf("ready", "collecting") || raw.optJSONArray("sources") == null) return
        if ((state == "collecting" || raw.optBoolean("refreshing")) && rows.length() == 0 &&
            (raw.opt("indexedAt") as? String).isNullOrBlank()) return
        val range = Range(end.minusDays(days.toLong() - 1), end, zone)
        // Period.project only reads this object. Parsing the detailed rows belongs on the next page's IO job.
        saved = Saved(scope, id, guid, System.currentTimeMillis(), Preview(range, raw))
    }

    @Synchronized fun forget(scope: String) {
        if (saved?.scope == scope) saved = null
    }

    @Synchronized fun take(scope: String, id: String, guid: String, zone: ZoneId, today: LocalDate,
                           now: Long = System.currentTimeMillis()): Preview? {
        val last = saved ?: return null
        saved = null
        return last.preview.takeIf {
            last.scope == scope && last.id == id && last.guid == guid && now - last.readAt in 0L..15_000L &&
                it.range.zone == zone && it.range.end == today
        }
    }

    data class Counts(
        val input: Long = 0, val cached: Long = 0, val output: Long = 0,
        val requests: Long = 0, val cacheWrite: Long = 0, val unknown: Long = 0
    ) {
        val total get() = input + output
        val uncached get() = input - cached - unknown
        operator fun plus(other: Counts) = Counts(input + other.input, cached + other.cached, output + other.output,
            requests + other.requests, cacheWrite + other.cacheWrite, unknown + other.unknown)
    }

    data class Source(val agent: String, val model: String)
    data class Row(val day: LocalDate, val source: Source, val counts: Counts)
    data class Coverage(val agent: String, val state: String, val failures: Int)
    data class Snapshot(
        val rows: List<Row>, val coverage: List<Coverage>, val skipped: Int, val collecting: Boolean,
        val unavailable: Boolean, val indexedAt: String?
    ) {
        val hasData get() = !unavailable && (!collecting || indexedAt != null || rows.isNotEmpty())
    }

    // The PC can keep indexing for minutes. Its next GET returns the entire report again.
    fun shouldPoll(collecting: Boolean, hasData: Boolean, attempt: Int) = collecting && !hasData && attempt < 2

    // Missing counts stay distinct from measured zero, especially for cache coverage.
    private fun JSONObject.count(key: String): Long? {
        val value = opt(key) as? Number ?: return null
        val amount = value.toLong()
        return amount.takeIf { it in 0..9_007_199_254_740_991L && value.toDouble() == it.toDouble() }
    }

    fun snapshot(range: Range, result: JSONObject): Snapshot {
        val data = result.getJSONObject("data")
        val state = data.getString("state")
        val loading = data.optBoolean("refreshing") || state == "collecting"
        val indexed = (data.opt("indexedAt") as? String)?.takeIf { it.isNotBlank() }
        val sources = data.getJSONArray("sources")
        val coverage = (0 until sources.length()).mapNotNull { i ->
            val item = sources.optJSONObject(i) ?: return@mapNotNull null
            val agent = item.opt("agent") as? String ?: return@mapNotNull null
            Coverage(agent, item.optString("state"), item.optInt("failed") + item.optInt("invalid"))
        }
        val sourceRows = data.getJSONArray("rows")
        val rows = ArrayList<Row>(sourceRows.length())
        for (i in 0 until sourceRows.length()) {
            val item = sourceRows.optJSONObject(i) ?: continue
            val day = runCatching { LocalDate.parse(item.getString("day")) }.getOrNull() ?: continue
            if (day !in range.start..range.end) continue
            val agent = (item.opt("agent") as? String)?.takeIf { it.isNotBlank() } ?: continue
            val input = item.count("input") ?: continue
            val output = item.count("output") ?: continue
            val cached = item.count("cached")
            val unknown = item.count("unknownCacheInput") ?: if (cached == null) input else 0L
            if ((cached ?: 0) + unknown > input) continue
            rows += Row(day, Source(agent, item.opt("model") as? String ?: ""),
                Counts(input, cached ?: 0, output, item.count("requests") ?: 0, item.count("cacheWrite") ?: 0, unknown))
        }
        return Snapshot(rows, coverage, sourceRows.length() - rows.size, loading, state == "unavailable", indexed)
    }

    data class Report(
        val rows: List<Row>, val totals: Counts, val trend: List<Pair<LocalDate, Counts>>,
        val details: List<Map.Entry<Source, Counts>>
    )

    fun report(range: Range, rows: List<Row>, agent: String?, model: String?, day: LocalDate?): Report {
        val selected = ArrayList<Row>()
        val daily = mutableMapOf<LocalDate, Counts>()
        val details = mutableMapOf<Source, Counts>()
        var totals = Counts()
        for (row in rows) {
            if (agent != null && row.source.agent != agent || model != null && row.source.model != model) continue
            daily[row.day] = (daily[row.day] ?: Counts()) + row.counts
            if (day != null && row.day != day) continue
            selected += row
            totals += row.counts
            details[row.source] = (details[row.source] ?: Counts()) + row.counts
        }
        val trend = List(range.days.toInt()) { index ->
            val date = range.start.plusDays(index.toLong())
            date to (daily[date] ?: Counts())
        }
        return Report(selected, totals, trend, details.entries.sortedByDescending { it.value.total })
    }

    /** Each explicit read consumes only one cursor. Never fetch call bodies, media or generated files. */
    class Calls(private val range: Range) {
        private val ids = hashSetOf<String>()
        private val cursors = hashSetOf<String>()
        private val totals = linkedMapOf<Pair<LocalDate, Source>, Counts>()
        private var next: String? = ""
        var unreported = 0
            private set
        val path get() = next?.let { cursor ->
            "/api/model-services/api-management/calls?limit=100" +
                if (cursor.isEmpty()) "" else "&cursor=" + URLEncoder.encode(cursor, "UTF-8")
        }
        val rows get() = totals.map { (key, value) -> Row(key.first, key.second, value) }

        fun append(page: JSONObject) {
            check(next != null)
            val entries = page.getJSONArray("items")
            val cursor = (page.opt("nextCursor") as? String)?.takeIf { it.isNotEmpty() }
            var beforeRange = false
            for (i in 0 until entries.length()) {
                val item = entries.optJSONObject(i) ?: continue
                val id = (item.opt("id") as? String)?.takeIf { it.isNotBlank() } ?: continue
                val date = runCatching { Instant.parse(item.getString("startedAt")).atZone(range.zone).toLocalDate() }
                    .getOrNull() ?: continue
                // The ledger is in descending (startedAt, id) order.
                if (date < range.start) { beforeRange = true; break }
                if (date > range.end || !ids.add(id)) continue
                val status = item.optString("status")
                if (status == "running" || status == "queued") continue
                val usage = item.optJSONObject("usage")
                val input = usage?.count("inputTokens")
                val output = usage?.count("outputTokens")
                val cached = usage?.count("cachedTokens")
                val totalInput = maxOf(input ?: 0, cached ?: 0)
                if (totalInput == 0L && (output ?: 0) == 0L) {
                    val kind = item.optString("kind")
                    if (status == "succeeded" && input == null && output == null &&
                        (kind == "llm" || kind == "search" && item.optString("provider") == "codex-subscription")) unreported++
                    continue
                }
                val key = date to Source("Rabi 模型服务", (item.opt("model") as? String)?.trim().orEmpty())
                totals[key] = (totals[key] ?: Counts()) + Counts(totalInput, cached ?: 0, output ?: 0,
                    requests = 1, unknown = if (cached == null) totalInput else 0)
            }
            next = if (beforeRange) null else cursor
            if (next != null && !cursors.add(requireNotNull(next))) {
                next = null
                throw IllegalStateException("Repeated model call cursor")
            }
        }
    }

    fun writeCsv(writer: Writer, computer: String, rows: List<Row>) {
        fun quoted(value: String): String {
            val escaped = value.replace("\"", "\"\"")
            val guard = if (value.trimStart().firstOrNull() in listOf('=', '+', '-', '@')) "'" else ""
            return "\"" + guard + escaped + "\""
        }
        writer.write("\uFEFFdate,computer,agent_or_service,model,total_tokens,input_tokens,cached_input_tokens," +
            "known_uncached_input_tokens,input_tokens_with_unknown_cache,output_tokens,cache_write_tokens,requests\r\n")
        for ((day, source, n) in rows) {
            writer.write(listOf(day, quoted(computer), quoted(source.agent), quoted(source.model), n.total, n.input,
                n.cached, n.uncached, n.unknown, n.output, n.cacheWrite, n.requests).joinToString(",") + "\r\n")
        }
    }
}
