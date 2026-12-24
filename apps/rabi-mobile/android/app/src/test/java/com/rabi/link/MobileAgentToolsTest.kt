package com.rabi.link

import com.rabi.link.MobileAgentToolsDirectory as Directory
import com.rabi.link.MobileAgentToolsUsage as Usage
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.StringWriter
import java.time.LocalDate
import java.time.ZoneId

class MobileAgentToolsTest {
    private val end = LocalDate.of(2026, 12, 24)
    private val range = Usage.Range(end.minusDays(6), end, ZoneId.of("Asia/Shanghai"))

    @Test fun directoryUsesOnlyTheManagersPublishedSetupProjection() {
        assertEquals("/api/agent-adapters/setup?cached=1", Directory.CACHED)
        val report = JSONObject("""{"data":{"presenceVersion":1,"agents":{
            "codex":{"installed":true,"hooks":{"state":"failed","reason":"script_mismatch"},"mcp":{"state":"missing","canInstall":true}},
            "another":{"installed":false},"old":{"installed":"true"},"../invalid":{"installed":true},
            "deviceAgent":{"installed":true},"new-agent":{"installed":true,"quota":{"state":"unchecked"}}
        }}}""")
        val rows = Directory.installed(report).sortedBy { it.type }
        assertEquals(listOf("codex", "new-agent"), rows.map { it.type })
        assertEquals("Codex", rows.first().name)
        assertEquals("未探测", rows.last().quota.label("已接入", "未接入"))
        assertTrue(rows.first().canUpdateHook)
        assertFalse(rows.last().canUpdateHook)
        assertEquals("/api/agent-adapters/scan/codex?codexLimit=1", rows.first().scanPath)
        assertEquals("/api/agent-adapters/scan/new-agent", rows.last().scanPath)
        report.getJSONObject("data").remove("presenceVersion")
        assertThrows(UnsupportedOperationException::class.java) { Directory.installed(report) }
    }

    @Test fun scanAndSkillInspectionCannotInventAnAuthorizationOrWriteTarget() {
        val reply = JSONObject("""{"agents":{"dsh":{"type":"dsh","installed":true,"hostReady":true,"auth":{"required":true}}}}""")
        assertEquals("宿主已就绪 · 登录状态待确认", Directory.inspect("dsh", reply))
        reply.getJSONObject("agents").getJSONObject("dsh").put("type", "other")
        assertThrows(IllegalArgumentException::class.java) { Directory.inspect("dsh", reply) }
        val skills = JSONObject("""{"ok":true,"present":["A"],"missing":[],"stale":["B"]}""")
        assertEquals(Directory.Skills.STALE, Directory.skills(skills))
        skills.remove("missing")
        assertFalse(Directory.skills(skills).canUpdate)
    }

    @Test fun theExistingDirectoryOnlyHintsAtHostNamesForThisDevice() {
        val host = MobileAgentDirectory.Endpoint("pc", "source", "codex", "Codex", "host", "local:codex",
            host = true, live = true, rows = emptyList())
        val offered = Directory.fromSessions("pc", listOf(host, host, host.copy(device = "other", provider = "remote"),
            host.copy(host = false, provider = "bound"), host.copy(provider = "../other")))
        assertEquals("Codex", offered.single().name)
        assertFalse(offered.single().canUpdateHook)
        assertEquals("待确认", offered.single().mcp.label("配置完成", "未配置"))
    }

    @Test fun rangesAreCalendarDaysAndRequireOneToNinetyDays() {
        assertEquals("/api/agent-usage/snapshot?from=2026-12-18&to=2026-12-24&timeZone=Asia%2FShanghai", range.path)
        assertEquals(90L, Usage.Range(end.minusDays(89), end, range.zone).days)
        assertThrows(IllegalArgumentException::class.java) { Usage.Range(end.plusDays(1), end, range.zone) }
        assertThrows(IllegalArgumentException::class.java) { Usage.Range(end.minusDays(90), end, range.zone) }
    }

    @Test fun summaryTransfersOnlyOnceForTheSameAccountMachineTimeZoneAndDay() {
        val raw = JSONObject("""{"state":"ready","rows":[],"sources":[]}""")
        fun remember(days: Int = 7) = Usage.remember("account", "pc", "guid", days, end, range.zone, raw)
        fun take() = Usage.take("account", "pc", "guid", range.zone, end)
        remember(1)
        val today = requireNotNull(take())
        assertEquals(1L, today.range.days)
        assertSame(raw, today.raw)
        assertNull(take())
        remember()
        assertEquals(range, take()?.range)
        remember()
        assertNull(Usage.take("other", "pc", "guid", range.zone, end))
        remember()
        assertNull(Usage.take("account", "different", "guid", range.zone, end))
        remember()
        assertNull(Usage.take("account", "pc", "replacement", range.zone, end))
        remember()
        assertNull(Usage.take("account", "pc", "guid", ZoneId.of("UTC"), end))
        remember()
        assertNull(Usage.take("account", "pc", "guid", range.zone, end.plusDays(1)))
        remember()
        assertNull(Usage.take("account", "pc", "guid", range.zone, end, System.currentTimeMillis() + 20_000))
        remember()
        Usage.forget("account")
        assertNull(take())
        raw.put("refreshing", true)
        remember()
        assertNull(take())
        raw.put("refreshing", false)
        for (status in listOf("collecting", "unavailable", "unknown")) {
            raw.put("state", status)
            remember()
            assertNull(take())
        }
    }

    @Test fun aUsableSnapshotDoesNotTriggerRepeatedReportDownloadsWhileThePcIndexes() {
        val raw = JSONObject("""{"state":"collecting","refreshing":true,"indexedAt":"2026-12-24T10:00:00Z",
            "sources":[],"rows":[]}""")
        Usage.remember("account", "pc", "guid", 7, end, range.zone, raw)
        assertSame(raw, Usage.take("account", "pc", "guid", range.zone, end)?.raw)
        val data = Usage.snapshot(range, JSONObject().put("data", raw))
        assertFalse(Usage.shouldPoll(data.collecting, data.hasData, 0))
        assertFalse(Usage.shouldPoll(false, false, 0))
        assertTrue(Usage.shouldPoll(true, false, 0))
        assertTrue(Usage.shouldPoll(true, false, 1))
        assertFalse(Usage.shouldPoll(true, false, 2))
    }

    @Test fun indexedDataRemainsReadableWhileCollectingAndOneBadRowCannotBreakOtherModels() {
        val body = JSONObject("""{"data":{"state":"collecting","refreshing":true,"indexedAt":"2026-12-24T10:00:00Z",
            "sources":[{"agent":"Codex","state":"partial","failed":1,"invalid":2}],
            "rows":[{"agent":"Codex","model":"one","day":"2026-12-23","input":100,"cached":80,"output":20,"requests":3},
                    {"agent":"Codex","model":"one","day":"2026-12-24","input":21,"cached":7,"output":13},
                    {"agent":"Codex","model":"two","day":"2026-12-24","input":31,"output":2},
                    {"agent":"Other","day":"2026-12-24","input":6,"output":0},
                    {"agent":"Bad","day":"2026-12-24","input":1,"cached":2,"output":0},
                    {"agent":"Wrong day","day":"2026-12-17","input":9999,"output":0},
                    null,{"day":"invalid"}]}}""")
        val snapshot = Usage.snapshot(range, body)
        assertTrue(snapshot.hasData && snapshot.collecting)
        assertEquals(4, snapshot.skipped)
        assertEquals(3, snapshot.coverage.single().failures)
        val all = Usage.report(range, snapshot.rows, null, null, null)
        assertEquals(193L, all.totals.total)
        assertEquals(37L, all.totals.unknown)
        assertEquals(7, all.trend.size)
        assertEquals(154L, all.details.first().value.total)
        val selected = Usage.report(range, snapshot.rows, "Codex", "one", end)
        assertEquals(34L, selected.totals.total)
        assertEquals(14L, selected.totals.uncached)
        assertEquals(120L, selected.trend[5].second.total)
        assertEquals(1, selected.rows.size)
        body.getJSONObject("data").apply { remove("indexedAt"); put("rows", JSONArray()) }
        assertFalse(Usage.snapshot(range, body).hasData)
    }

    @Test fun modelPagesUseOriginalCursorAndDeduplicateCountsAcrossTimeZoneBoundaries() {
        val calls = Usage.Calls(range)
        assertEquals("/api/model-services/api-management/calls?limit=100", calls.path)
        calls.append(JSONObject("""{"items":[
            {"id":"a","startedAt":"2026-12-23T16:00:00Z","status":"succeeded","model":"A","usage":{"cachedTokens":13,"inputTokens":10,"outputTokens":1}},
            {"id":"b","startedAt":"2026-12-23T16:00:00Z","status":"succeeded","model":"A","usage":{"inputTokens":12}},
            {"id":"c","startedAt":"2026-12-23T16:00:00Z","kind":"llm","status":"succeeded"},
            {"id":"d","startedAt":"2026-12-23T16:00:00Z","kind":"llm","status":"running","usage":{"inputTokens":9}}],"nextCursor":"a+b="}"""))
        assertTrue(calls.path!!.endsWith("&cursor=a%2Bb%3D"))
        calls.append(JSONObject("""{"items":[
            {"id":"b","startedAt":"2026-12-23T16:00:00Z","status":"succeeded","model":"A","usage":{"inputTokens":12}},
            {"id":"past","startedAt":"2026-12-17T15:59:59Z","status":"succeeded","usage":{"inputTokens":9}}],"nextCursor":"other"}"""))
        assertNull(calls.path)
        val row = calls.rows.single()
        assertEquals(end, row.day)
        assertEquals(26L, row.counts.total)
        assertEquals(12L, row.counts.unknown)
        assertEquals(0L, row.counts.uncached)
        assertEquals(2L, row.counts.requests)
        assertEquals(1, calls.unreported)
    }

    @Test fun aRepeatedModelCursorStopsAndExportUsesOnlySelectedRows() {
        val calls = Usage.Calls(range)
        val page = JSONObject("""{"items":[],"nextCursor":"repeat"}""")
        calls.append(page)
        assertThrows(IllegalStateException::class.java) { calls.append(page) }
        assertNull(calls.path)
        val writer = StringWriter()
        Usage.writeCsv(writer, " +host", listOf(Usage.Row(end, Usage.Source("=formula", "m,\"v\""), Usage.Counts(30, 20, 3, 1))))
        val csv = writer.toString()
        assertTrue(csv.startsWith("\uFEFFdate,computer"))
        assertTrue(csv.contains("\"' +host\",\"'=formula\",\"m,\"\"v\"\"\",33,30,20,10,0,3,0,1"))
    }
}
