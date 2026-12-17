package com.rabi.link

import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** Only the owner publishes activity. Never infer a running turn from a recent timestamp. */
internal object MobileAgentDirectory {
    const val PHONE = "phone"
    const val OVERVIEW = "/api/agent/thread-directory?scope=local&view=overview&limit=30"
    const val RUNNING = "/api/agent/thread-directory?scope=local&state=running&limit=200&offset=0"
    fun ranked(offset: Int) = "/api/agent/thread-directory?scope=local&limit=200&offset=$offset"

    fun key(vararg parts: String): String {
        val data = parts.joinToString("\u0000").toByteArray()
        return MessageDigest.getInstance("SHA-256").digest(data).take(16)
            .joinToString("") { (it.toInt() and 255).toString(16).padStart(2, '0') }
    }

    // Some directories use the original thread identifier when no title has been assigned.
    // Keep that identifier in the native destination only, including when reading older previews.
    private val bareId = Regex(
        """(?:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|[0-9a-f]{32,64})""", RegexOption.IGNORE_CASE
    )
    const val UNTITLED = "未命名会话"
    fun readableTitle(value: String?, id: String = "") = value?.trim()?.takeIf {
        it.isNotEmpty() && !it.equals(id.trim(), ignoreCase = true) && !bareId.matches(it)
    }

    private fun JSONObject.observedAt(): Long = when (val value = opt("observedAt")) {
        is Number -> value.toLong()
        is String -> value.toLongOrNull() ?: runCatching { Instant.parse(value).toEpochMilli() }.getOrDefault(0L)
        else -> 0L
    }.coerceAtLeast(0L)

    data class Session(
        val key: String, val id: String, val title: String, val state: String, val updated: Long,
        val preview: String = "", val cwd: String = "",
        val observedAt: Long = 0L, val confirmed: Boolean = true
    ) {
        // A later page can have a different observation time from the rest of the source.
        fun current(now: Long) = confirmed && (observedAt == 0L || now - observedAt < MobileAgentPreview.ACTIVITY_MS)
        fun historical() = if (!confirmed) this else copy(state = "ready", confirmed = false)
        fun view(owner: Endpoint, live: Boolean, pinned: Boolean) = JSONObject()
            .put("key", key).put("title", title).put("state", state).put("updated", updated)
            .put("observedAt", observedAt)
            .put("agent", owner.name).put("provider", brand(owner.provider)).put("live", live)
            .put("preview", preview).put("pinned", pinned)
            .put("project", cwd.trimEnd('/', '\\').substringAfterLast('\\').substringAfterLast('/'))
    }

    data class Endpoint(
        val device: String, val source: String, val provider: String, val name: String,
        val instance: String, val agent: String, val host: Boolean, val live: Boolean,
        val rows: List<Session>, val more: Boolean = false,
        val observedAt: Long = 0L, val sourceState: String = "ready",
        val runningChecked: Boolean = false
    ) {
        val key = if (device == PHONE) PHONE else MobileAgentDirectory.key(device, source)
        val workspaces = rows.map { it.cwd }.filter { it.isNotEmpty() }.distinct().associateBy { MobileAgentDirectory.key(key, it) }
        // These adapters own a create contract. Other installed adapters remain available for reading.
        val canCreate get() = live && (device == PHONE || host && agent == "local:$provider" &&
            provider in setOf("codex","dsh","workbuddy"))
        fun option() = JSONObject().put("key",key).put("name",name).put("provider",brand(provider))
            .put("available",canCreate).put("note",when {
                !live -> "未连接"
                !canCreate -> "仅可继续已有会话"
                else -> ""
            }).put("workspaces", JSONArray().also { result ->
                workspaces.forEach { (key,cwd) -> result.put(JSONObject().put("key",key).put("name",cwd)) }
            })
    }

    data class Snapshot(val endpoints: List<Endpoint>, val ready: Boolean, val next: Int? = null) {
        val needsRunning get() = endpoints.any { it.live && it.more && !it.runningChecked }

        // Do not blink a just-confirmed task off and on between the two reads. Only the
        // visible list uses this transient projection; it never refreshes the cached clock.
        fun pendingRunning(previous: Snapshot?, now: Long): Snapshot {
            if (previous == null) return this
            val active = previous.endpoints.filter { it.live }.flatMap { it.rows }
                .filter { it.confirmed && it.state == "running" && it.observedAt > 0 && it.current(now) }
                .associateBy { it.key }
            if (active.isEmpty()) return this
            return copy(endpoints=endpoints.map { source ->
                if (!source.live || !source.more || source.runningChecked) source
                else source.copy(rows=source.rows.map { row -> if (row.confirmed) row else active[row.key] ?: row })
            })
        }
    }

    fun phone(document: JSONObject): Endpoint {
        val rows = document.getJSONArray("sessions").objects().mapNotNull { item ->
            val id = item.field("id") ?: return@mapNotNull null
            val state = if (item.optBoolean("busy")) "running" else when (item.field("status")) {
                "completed", "failed", "interrupted", "waiting" -> item.getString("status")
                "generating" -> "running"
                else -> "idle"
            }
            val title = readableTitle(item.field("title"), id) ?: readableTitle(item.field("name"), id) ?: "新会话"
            Session(key(PHONE,id),id,title,state,
                item.optLong("updated",0),listOfNotNull(item.field("name"),item.field("preview")?.take(160)).joinToString(" · "))
        }
        return Endpoint(PHONE,PHONE,PHONE,"本机 Agent","","",true,true,rows)
    }

    private fun task(owner: Endpoint, row: JSONObject, prior: Map<String,String> = emptyMap()): Session? {
        val id = row.field("id")?.takeIf { it.length <= 4096 } ?: return null
        if (row.optBoolean("archived") || owner.host && owner.provider == "codex" && !row.optBoolean("rootSession")) return null
        val state = when (row.field("state")) {
            "running" -> "running"
            "waiting" -> "waiting"
            "idle" -> "idle"
            "completed", "done" -> "completed"
            else -> "ready"
        }
        val time = row.field("updatedAt")?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: 0L
        val key = key(owner.key,id)
        val title = readableTitle(row.field("title"), id) ?: prior[key] ?: UNTITLED
        return Session(key,id,title.take(512),state,time,
            cwd=row.field("cwd")?.takeIf { it.length <= 4096 }.orEmpty(), observedAt=owner.observedAt)
    }

    /**
     * Mirrors PersonaAgentSessions. Each phone worker is queried with scope=local. A peer row
     * cannot be used as the addressed PC, and two local bindings for a provider are ambiguous.
     */
    @JvmOverloads
    fun overview(device: String, data: JSONObject, previous: Snapshot? = null,
                 savedTitles: Map<String, String> = emptyMap()): Snapshot {
        val sources = data.getJSONArray("sources").objects().filter {
            it.field("deviceId") == null && it.field("provider") != null && it.field("state") != "unsupported"
        }
        val endpoints = mutableListOf<Endpoint>()
        val ready = data.optBoolean("ready")
        val seen = hashSetOf<String>()
        for (s in sources) {
            val source = s.field("sourceId")?.takeIf { SOURCE_ID.matches(it) } ?: continue
            val provider = s.getString("provider")
            val agent = s.field("agentId") ?: continue
            val instance = s.field("instanceId") ?: continue
            val host = s.optBoolean("host")
            if (!seen.add(source)) continue
            if (host && (agent != "local:$provider" && !(provider == "dsh" && agent.startsWith("local:dsh:")) ||
                    sources.count { it.optBoolean("host") && it.field("provider")==provider } != 1)) continue
            val items = s.optJSONArray("items")
            val more = s.optBoolean("hasMore")
            val existing = previous?.endpoints?.find { it.device == device && it.source == source &&
                it.instance == instance && it.agent == agent && it.provider == provider && it.host == host }
            val complete = items != null && (items.length() > 0 || !more)
            val state = s.field("state")?.takeUnless { it == "ready" && !complete } ?: "syncing"
            if (!complete && existing != null) {
                endpoints.add(existing.copy(live=false, sourceState=state))
                continue
            }
            val owner = Endpoint(device,source,provider,s.field("label") ?: displayName(provider),instance,agent,
                host,complete && state == "ready",emptyList(),more,
                s.observedAt().takeIf { it > 0 } ?: (if (state == "ready") 0L else existing?.observedAt ?: 0L),state)
            if (owner.live && existing != null && owner.observedAt in 1L until existing.observedAt) {
                endpoints.add(existing)
                continue
            }
            val known = existing?.rows?.associate { it.key to it.title } ?: savedTitles
            val rows = items?.objects().orEmpty().mapNotNull { task(owner,it,known) }
            // The provider's first 30 rows are not an activity index. Never renew activity
            // outside that page using the timestamp of a different observation.
            val sameObservation = owner.observedAt > 0 && owner.observedAt == existing?.observedAt
            val extra = if (more) existing?.rows.orEmpty().map { row ->
                if (owner.live && row.observedAt > 0 && row.observedAt == owner.observedAt) row
                else row.historical()
            } else emptyList()
            endpoints.add(owner.copy(rows=(rows + extra).distinctBy { it.key },
                runningChecked=sameObservation && existing?.live == true && existing.runningChecked))
        }
        if (!ready) previous?.endpoints?.filter { it.device == device && it.source !in seen }
            ?.forEach { endpoints.add(it.copy(live=false,sourceState="syncing")) }
        val next = when {
            endpoints.none { it.more && it.live } -> null
            // A consumed cursor belongs to the old snapshot. A running-only check cannot
            // revalidate a waiting or idle task that now sits beyond the overview.
            previous?.next == null && endpoints.any { it.more && it.live && it.rows.any { row -> !row.confirmed } } -> 0
            previous != null && previous.endpoints.filter { it.more && it.live }.map { it.key }.toSet() ==
                endpoints.filter { it.more && it.live }.map { it.key }.toSet() -> previous.next
            else -> 0
        }
        return Snapshot(endpoints,ready,next)
    }

    fun append(previous: Snapshot, data: JSONObject, offset: Int): Snapshot {
        require(previous.next == offset)
        val next = data.optInt("nextOffset",-1).takeIf { it>offset }
        return merge(previous, data, runningOnly=false).copy(ready=data.optBoolean("ready"),next=next)
    }

    /** Supplement truncated first pages without consuming the user's pagination cursor. */
    fun running(previous: Snapshot, data: JSONObject): Snapshot = merge(previous, data, runningOnly=true)

    private fun merge(previous: Snapshot, data: JSONObject, runningOnly: Boolean): Snapshot {
        val rows = data.getJSONArray("threads").objects().filter { it.field("deviceId") == null }.groupBy { it.field("sourceId") }
        val present = data.getJSONArray("sources").objects().filter { it.field("deviceId") == null }.associateBy { it.field("sourceId") }
        val sources = previous.endpoints.map { source ->
            if (runningOnly && (!source.live || !source.more)) return@map source
            val owner = present[source.source]
            if (!source.live || owner?.field("state") != "ready" || owner.field("provider") != source.provider ||
                owner.field("instanceId") != source.instance || owner.field("agentId") != source.agent)
                return@map if (runningOnly) source else source.copy(live=false,sourceState="syncing")
            val at = owner.observedAt()
            if (at in 1L until source.observedAt) return@map source
            val latest = source.copy(observedAt=at.takeIf { it > 0 } ?: source.observedAt)
            val known = source.rows.associateBy { it.key }
            val titles = known.mapValues { it.value.title }
            val extra = rows[source.source].orEmpty().filter {
                it.field("provider") == source.provider && it.field("instanceId") == source.instance &&
                    (!runningOnly || it.field("state") == "running")
            }.mapNotNull { task(latest,it,titles) }
                .filter { row ->
                    val old = known[row.key]
                    !runningOnly || old == null || !old.confirmed || old.state == "running" || at > old.observedAt
                }
            latest.copy(rows=(extra+source.rows).distinctBy { it.key },
                runningChecked=runningOnly && at > 0 && data.optInt("nextOffset",-1) < 0)
        }
        return previous.copy(endpoints=sources)
    }

    fun viewRows(endpoints: List<Endpoint>, online: Boolean, pinned: Set<String>, now: Long = System.currentTimeMillis()) = JSONArray().also { out ->
        for (source in endpoints) for (row in source.rows) out.put(row.view(source,online && source.live && row.current(now),row.key in pinned))
    }

    private fun JSONArray.objects() = (0 until length()).mapNotNull { optJSONObject(it) }
    private fun JSONObject.field(name: String) = (opt(name) as? String)?.takeIf { it.isNotBlank() }
    val SOURCE_ID = Regex("[a-f0-9]{32}")
    private fun displayName(id: String) = when (id) {
        "codex" -> "Codex"
        "dsh" -> "DeepSeek Harness"
        "workbuddy" -> "WorkBuddy"
        "grokBot" -> "Grok Bot"
        "claude-code" -> "Claude Code"
        "gemini-cli" -> "Gemini CLI"
        else -> id
    }
    fun brand(id: String) = when (val type = id.lowercase().replace(Regex("[^a-z0-9]"),"")) {
        "claudecode" -> "claude"
        "geminicli" -> "gemini"
        "cursorcli" -> "cursor"
        "grokbot" -> "grokBot"
        "deepseekharness" -> "dsh"
        else -> type
    }

    data class Period(val days: Int, val end: LocalDate, val zone: ZoneId) {
        init { require(days == 1 || days == 7) }
        private val start = end.minusDays(days.toLong()-1)
        val path = "/api/agent-usage/snapshot?from=$start&to=$end&timeZone=" +
            URLEncoder.encode(zone.id, Charsets.UTF_8.name())

        fun project(device: String, data: JSONObject): JSONObject {
            val loading = data.optBoolean("refreshing") || data.optString("state") == "collecting"
            val result = JSONObject().put("device",device).put("days",days).put("loading",loading)
            if (data.field("state") == "unavailable") return result.put("notice","这台电脑暂时无法提供用量统计。")
            val rows = data.getJSONArray("rows")
            if (loading && rows.length() == 0 && data.field("indexedAt") == null) return result
            var input = 0L
            var output = 0L
            val agents = linkedMapOf<String,Long>()
            val daily = mutableMapOf<LocalDate,Long>()
            for (row in rows.objects()) {
                val day = runCatching { LocalDate.parse(row.getString("day")) }.getOrNull() ?: continue
                if (day !in start..end) continue
                val name = row.field("agent") ?: "未命名"
                // Provider input already includes cached tokens. Count them only once, like the PC.
                val i = row.getLong("input").coerceAtLeast(0)
                val o = row.getLong("output").coerceAtLeast(0)
                input += i
                output += o
                agents[name] = (agents[name] ?: 0L) + i + o
                daily[day] = (daily[day] ?: 0L) + i + o
            }
            val partial = data.getJSONArray("sources").objects().any { it.field("state") == "partial" }
            val note = when {
                loading -> "正在更新，先显示最近一次统计。"
                partial -> "部分记录未能读取，汇总只包含已读取的用量。"
                else -> ""
            }
            return result.put("notice",note).put("totals",JSONObject().put("input",input).put("output",output))
                .put("items",JSONArray().also { items -> agents.entries.sortedByDescending { it.value }.forEach { (name,value) ->
                    items.put(JSONObject().put("name",displayName(name)).put("provider",brand(name)).put("tokens",value))
                } })
                .put("trend",JSONArray().also { trend -> repeat(days) { index ->
                    val day = start.plusDays(index.toLong())
                    trend.put(JSONObject().put("day",day.format(DateTimeFormatter.ofPattern("MM/dd"))).put("tokens",daily[day] ?: 0L))
                } })
        }
    }
}
