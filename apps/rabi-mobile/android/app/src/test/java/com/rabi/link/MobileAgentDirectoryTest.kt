package com.rabi.link

import com.rabi.link.MobileAgentCreation.Response
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId

class MobileAgentDirectoryTest {
    private val device = MobileAgentDirectory.key("worker","guid")
    private val source = "42".repeat(16)
    private val thread = "task +=&/测试"
    private fun task(id: String = thread) = JSONObject().put("id", id).put("title", "阅读计划")
        .put("state", "waiting").put("updatedAt", "2026-12-15T03:00:00.000Z")
        .put("cwd", "D:\\Work\\Plan").put("rootSession", true)
    private fun owner(provider: String = "codex", vararg rows: JSONObject) = JSONObject()
        .put("host", true).put("provider", provider).put("instanceId", "instance").put("agentId", "local:" + provider)
        .put("sourceId", source).put("state", "ready").put("label", "Agent").put("items", JSONArray(rows.toList()))

    private fun directory(vararg providers: JSONObject, ready: Boolean = true) = JSONObject().put("ready", ready)
        .put("sources", JSONArray(providers.toList()))
    private fun endpoint(provider: String = "codex") =
        MobileAgentDirectory.overview(device, directory(owner(provider, task()))).endpoints.single()

    @Test fun phoneShowsOnlyActualStateAndKeepsSessionsDistinct() {
        val sessions = JSONArray()
        for (state in listOf("idle","generating","completed","failed","interrupted","other")) {
            sessions.put(JSONObject().put("id", state).put("status", state).put("updated", 12345L)
                .put("name","角色").put("preview","摘要").put("title","计划").put("busy", state == "other"))
        }
        sessions.put(JSONObject().put("title","缺少身份"))
        val phone = MobileAgentDirectory.phone(JSONObject().put("sessions", sessions))
        assertEquals(listOf("idle","running","completed","failed","interrupted","running"), phone.rows.map { it.state })
        assertEquals(6, phone.rows.map { it.key }.distinct().size)
        assertEquals("角色 · 摘要", phone.rows.first().preview)
        assertTrue(phone.canCreate)
    }

    @Test fun sourceAndDeviceIdentityAreRequiredAndCodexChildrenStayOut() {
        val good = owner("codex", task(), task("child").put("rootSession",false),
            task("archived").put("archived",true), task())
        val snapshot = MobileAgentDirectory.overview(device, directory(good,
            owner("dsh",task()).put("deviceId","other"), owner("unused").put("state","unsupported")))
        val owner = snapshot.endpoints.single()
        val row = owner.rows.single()
        assertEquals("waiting", row.state)
        assertEquals(1797303600000L, row.updated)
        assertEquals(thread, row.id)
        val view = MobileAgentDirectory.viewRows(listOf(owner), true, setOf(row.key)).getJSONObject(0)
        assertTrue(view.getBoolean("live"))
        assertTrue(view.getBoolean("pinned"))
        assertFalse(view.has("id"))
        assertFalse(view.has("cwd"))
        assertEquals("Plan", view.getString("project"))
        val other = MobileAgentDirectory.overview("other", directory(good)).endpoints.single()
        assertNotEquals(other.rows.first().key, row.key)
        assertTrue(MobileAgentDirectory.overview(device, directory(good,good)).endpoints.isEmpty())
        assertTrue(MobileAgentDirectory.overview(device, directory(good.put("sourceId","bad"))).endpoints.isEmpty())
    }

    @Test fun emptyInactiveAdaptersNeverBlockAUsableDirectoryAndStillReportTheirOwnState() {
        val live = owner("codex", task()).put("observedAt",1000L)
        val inactive = owner("amp").put("sourceId","ab".repeat(16)).put("state","unavailable")
            .put("items",JSONObject.NULL)
        val offline = owner("dsh").put("sourceId","ac".repeat(16)).put("state","offline")
            .put("items",JSONObject.NULL)
        val mixed = MobileAgentDirectory.overview(device,directory(live,inactive,offline))
        assertEquals("ready",mixed.syncStatus())
        assertEquals(listOf("ready","unavailable","offline"),mixed.endpoints.map { it.sourceState })
        val oldEmpty = inactive.put("items",JSONArray()).put("observedAt",500L)
        assertEquals("ready",MobileAgentDirectory.overview(device,directory(live,oldEmpty)).syncStatus())
        assertFalse(mixed.endpoints.last().live)
        assertEquals("unavailable",MobileAgentDirectory.overview(device,directory(inactive)).syncStatus())
        assertEquals("stale",MobileAgentDirectory.overview(device,directory(offline)).syncStatus())
        assertEquals("syncing",MobileAgentDirectory.overview(device,directory(ready=false)).syncStatus())
        assertEquals("ready",MobileAgentDirectory.overview(device,directory()).syncStatus())
        assertEquals("unavailable",MobileAgentDirectory.overview(device,
            directory(owner().put("items",JSONObject.NULL))).syncStatus())
    }

    @Test fun missingPreviouslyObservedSessionsRemainPartialIncludingColdStartPreviews() {
        val live = owner("codex",task()).put("observedAt",1000L)
        val second = owner("dsh",task("other")).put("sourceId","ab".repeat(16)).put("observedAt",1000L)
        val first = MobileAgentDirectory.overview(device,directory(live,second))
        val saved = MobileAgentPreview.capture(device,"电脑",first,1000L)
        val lost = directory(live,second.put("state","unavailable").put("items",JSONObject.NULL).put("observedAt",JSONObject.NULL))
        val retained = MobileAgentDirectory.overview(device,lost,first)
        assertEquals("partial",retained.syncStatus())
        assertEquals("other",retained.endpoints.last().rows.single().id)
        assertFalse(retained.endpoints.last().live)
        val cold = MobileAgentDirectory.overview(device,lost)
        assertEquals("partial",cold.syncStatus(MobileAgentPreview.capture(device,"电脑",cold,1050L,saved)))
        val healthy = MobileAgentDirectory.overview(device,directory(live,
            second.put("state","ready").put("items",JSONArray()).put("observedAt",1100L)),retained)
        assertTrue(healthy.endpoints.last().rows.isEmpty())
        assertEquals("ready",healthy.syncStatus(saved))
    }

    @Test fun pagingUsesRankedOffsetRetainsLoadedRowsAndChecksOwner() {
        val root = owner("codex",task()).put("hasMore", true)
        val first = MobileAgentDirectory.overview(device, directory(root))
        assertEquals(0, first.next)
        fun ranked(id: String) = task(id).put("instanceId","instance").put("provider","codex").put("sourceId", source)
        val results = directory(root).put("threads", JSONArray().put(ranked(thread)).put(ranked("older"))
            .put(ranked("wrong").put("instanceId","other")).put(ranked("peer").put("deviceId","other")))
            .put("nextOffset", 200)
        val next = MobileAgentDirectory.append(first, results, 0)
        assertEquals(listOf(thread, "older"), next.endpoints.single().rows.map { it.id })
        val refreshed = MobileAgentDirectory.overview(device, directory(root), next)
        assertEquals(200, refreshed.next)
        assertEquals(2, refreshed.endpoints.single().rows.size)
        assertThrows(IllegalArgumentException::class.java) { MobileAgentDirectory.append(next, results, 0) }
        val warming = MobileAgentDirectory.overview(device, directory(ready = false), refreshed)
        assertFalse(warming.endpoints.single().live)
        assertEquals(2, warming.endpoints.single().rows.size)
        assertTrue(MobileAgentDirectory.overview(device, directory(), refreshed).endpoints.isEmpty())
    }

    private fun ranked(at: Long, vararg rows: JSONObject): JSONObject {
        val meta = owner("codex").put("observedAt",at)
        return directory(meta).put("threads",JSONArray(rows.map { it.put("instanceId","instance")
            .put("provider","codex").put("sourceId",source) }))
    }

    @Test fun newRankedStateReplacesOlderRowsAndOlderResponsesDoNotResurrectActivity() {
        val old = owner("codex",task().put("state","running")).put("hasMore",true).put("observedAt",1000L)
        val start = MobileAgentDirectory.overview(device,directory(old))
        val page = ranked(1200L,task().put("title",thread).put("state","idle"), task("another"))
        val newer = MobileAgentDirectory.append(start,page,0)
        val row = newer.endpoints.single().rows.first { it.id == thread }
        assertEquals("idle",row.state)
        assertEquals("阅读计划",row.title)
        assertEquals(1200L,row.observedAt)
        val older = MobileAgentDirectory.overview(device,directory(old),newer)
        assertEquals("idle",older.endpoints.single().rows.first { it.id == thread }.state)
        assertEquals(newer.endpoints,MobileAgentDirectory.running(newer,ranked(1100L,task().put("state","running"))).endpoints)
    }

    @Test fun staleRankedPageDoesNotConsumeItsCursorOrDiscardOtherSources() {
        val root = owner("codex",task()).put("hasMore",true).put("observedAt",1000L)
        val second = owner("dsh",task("top")).put("hasMore",true).put("sourceId","aa".repeat(16))
            .put("observedAt",1000L)
        val first = MobileAgentDirectory.overview(device,directory(root,second))
        val stale = ranked(900L,task("missing")).put("nextOffset",200)
        stale.getJSONArray("sources").put(second)
        stale.getJSONArray("threads").put(task("accepted").put("instanceId","instance")
            .put("provider","dsh").put("sourceId",second.getString("sourceId")))
        val partial = MobileAgentDirectory.append(first,stale,0)
        assertEquals(0,partial.next)
        assertEquals(listOf(thread),partial.endpoints.first().rows.map { it.id })
        assertTrue(partial.endpoints.last().rows.any { it.id == "accepted" })
        stale.getJSONArray("sources").getJSONObject(0).put("observedAt",1100L)
        val retried = MobileAgentDirectory.append(partial,stale,0)
        assertEquals(200,retried.next)
        assertTrue(retried.endpoints.first().rows.any { it.id == "missing" })
        assertEquals(1,retried.endpoints.last().rows.count { it.id == "accepted" })
    }

    @Test fun invalidationRechecksHiddenRowsEvenWhenTheManagerKeepsItsObservationClock() {
        val root = owner("codex",task("top").put("state","idle")).put("hasMore",true).put("observedAt",1000L)
        val first = MobileAgentDirectory.overview(device,directory(root))
        val page = ranked(1000L,task("hidden").put("state","running")).put("nextOffset",200)
        val loaded = MobileAgentDirectory.append(first,page,0)
        val checked = MobileAgentDirectory.running(loaded,ranked(1000L,task("hidden").put("state","running")))
        assertFalse(checked.needsRunning)
        assertEquals(200,MobileAgentDirectory.overview(device,directory(root),checked).next)
        val changed = MobileAgentDirectory.overview(device,directory(root),checked,invalidate=true)
        assertTrue(changed.needsRunning)
        assertEquals(0,changed.next)
        assertTrue(changed.endpoints.single().rows.first().confirmed)
        val pending = changed.pendingRunning(checked,1010L)
        assertEquals("running",pending.endpoints.single().rows.last().state)
        val confirmed = MobileAgentDirectory.running(changed,ranked(1000L,task("new").put("state","running")))
        val rows = confirmed.endpoints.single().rows.associateBy { it.id }
        assertTrue(rows.getValue("new").current(1050L))
        assertFalse(rows.getValue("hidden").confirmed)
        assertEquals("ready",rows.getValue("hidden").state)
        assertEquals(0,MobileAgentDirectory.overview(device,directory(root.put("observedAt",1100L)),checked).next)
    }

    @Test fun reconnectCannotPromoteHiddenRowsFromBeforeTheInterruption() {
        val root = owner("codex",task("top")).put("observedAt",1000L).put("hasMore",true)
        val first = MobileAgentDirectory.overview(device,directory(root))
        val checked = MobileAgentDirectory.running(first,ranked(1000L,task("hidden").put("state","running")))
        val missing = MobileAgentDirectory.overview(device,directory(owner().put("state","unavailable")),checked)
        assertEquals(2,missing.endpoints.single().rows.size)
        assertFalse(missing.endpoints.single().live)
        val recovered = MobileAgentDirectory.overview(device,directory(root),missing)
        assertTrue(recovered.needsRunning)
        assertFalse(recovered.endpoints.single().rows.last().confirmed)
        assertEquals(0,MobileAgentDirectory.append(recovered,ranked(900L),0).next)
        assertEquals(0,MobileAgentDirectory.append(recovered,ranked(1100L).put("nextOffset","bad"),0).next)
        assertNull(MobileAgentDirectory.append(recovered,ranked(1200L),0).next)
    }

    @Test fun summaryNeverRenewsAnOmittedActivityOrMarksItCompleted() {
        val source = owner("codex",task("top").put("state","idle")).put("observedAt",1000L).put("hasMore",true)
        val first = MobileAgentDirectory.overview(device,directory(source))
        val appended = MobileAgentDirectory.append(first,ranked(1000L,task("hidden").put("state","running")),0)
        val unchanged = MobileAgentDirectory.overview(device,directory(source),appended)
        assertTrue(unchanged.endpoints.single().rows.last().confirmed)
        val refreshed = MobileAgentDirectory.overview(device,directory(source.put("observedAt",1500L)),unchanged)
        val pending = refreshed.pendingRunning(unchanged,1500L)
        assertEquals("running",pending.endpoints.single().rows.last().state)
        assertEquals(1000L,pending.endpoints.single().rows.last().observedAt)
        assertEquals("ready",refreshed.pendingRunning(unchanged,61_000L).endpoints.single().rows.last().state)
        val row = MobileAgentDirectory.viewRows(refreshed.endpoints,true,emptySet(),1500L).getJSONObject(1)
        assertFalse(row.getBoolean("live"))
        assertEquals("ready",row.getString("state"))
        assertEquals(1000L,row.getLong("observedAt"))
        val history = MobileAgentPreview.capture(device,"电脑",refreshed,1500L)
        assertEquals(0,MobileAgentPreview.home(listOf(history),null).length())
        val confirmed = MobileAgentDirectory.running(refreshed,ranked(1500L,task("hidden").put("state","running")))
        assertTrue(confirmed.endpoints.single().rows.single { it.id == "hidden" }.confirmed)
        assertEquals(1,MobileAgentPreview.home(listOf(MobileAgentPreview.capture(device,"电脑",confirmed,1500L)),null).length())
    }

    @Test fun exhaustedPagesCanReconfirmWaitingTaskOutsideNewOverview() {
        val top = List(30) { task("top$it").put("state","idle") }
        val source = owner("codex",*top.toTypedArray()).put("observedAt",1000L).put("hasMore",true)
        val first = MobileAgentDirectory.overview(device,directory(source))
        fun page(at: Long) = ranked(at,*(top + task("waiting31")).toTypedArray())
        val end = MobileAgentDirectory.append(first,page(1000L),0)
        assertNull(end.next)
        assertNull(MobileAgentDirectory.overview(device,directory(source),end).next)
        val refreshed = MobileAgentDirectory.overview(device,directory(source.put("observedAt",1500L)),end)
        val checked = MobileAgentDirectory.running(refreshed,ranked(1500L))
        assertFalse(checked.endpoints.single().rows.last().current(1500L))
        assertEquals(0,checked.next)
        val restored = MobileAgentDirectory.append(checked,page(1600L),requireNotNull(checked.next))
        assertNull(restored.next)
        val owner = restored.endpoints.single()
        val row = owner.rows.single { it.id == "waiting31" }
        assertTrue(owner.live && row.current(1600L))
        assertEquals("waiting",row.state)
        assertEquals(1600L,row.observedAt)
    }

    @Test fun boundedRunningLookupRespectsExplicitStatesIdentityAndPagination() {
        val source = owner("codex",task("wait"),task("idle").put("state","idle")).put("observedAt",1000L)
        assertFalse(MobileAgentDirectory.overview(device,directory(source)).needsRunning)
        val first = MobileAgentDirectory.overview(device,directory(source.put("hasMore",true)))
        assertTrue(first.needsRunning)
        fun active(id: String) = task(id).put("state","running")
        val data = ranked(1000L,active("child").put("rootSession",false),active("wait"),active("idle"),
            active("outside"),active("archived").put("archived",true),active("remote").put("deviceId","peer"))
        val enriched = MobileAgentDirectory.running(first,data)
        assertEquals(first.next,enriched.next)
        assertFalse(enriched.needsRunning)
        assertFalse(MobileAgentDirectory.overview(device,directory(source),enriched).needsRunning)
        assertTrue(MobileAgentDirectory.overview(device,directory(source.put("observedAt",1200L)),enriched).needsRunning)
        val states = enriched.endpoints.single().rows.associate { it.id to it.state }
        assertEquals(mapOf("idle" to "idle","wait" to "waiting","outside" to "running"),states)
        val rows = MobileAgentDirectory.viewRows(enriched.endpoints,true,emptySet(),61_000L)
        for (i in 0 until rows.length()) assertFalse(rows.getJSONObject(i).getBoolean("live"))
        assertEquals(0,MobileAgentPreview.home(listOf(MobileAgentPreview.capture(device,"电脑",enriched,61_000L)),null).length())
    }

    @Test fun projectionCanNeverOpenCachedRowsOrCarryPhoneContent() {
        val directory = MobileAgentDirectory.overview(device, directory(owner("codex",task())))
        val saved = MobileAgentPreview.capture(device,"电脑", directory, 10)
        val document = MobileAgentPreview.encode("scope", listOf(saved))
        for (field in listOf("preview","cwd","Work",thread,"sourceId","instanceId")) assertFalse(document.contains(field))
        assertTrue(MobileAgentPreview.decode(document,"other",11).isEmpty())
        assertTrue(MobileAgentPreview.decode(document,"scope",86_400_011).isEmpty())
        val encoded = document.replace("\"live\":false","\"live\":true")
        val row = MobileAgentPreview.decode(encoded,"scope",11).single().rows.getJSONObject(0)
        assertFalse(row.getBoolean("live"))
        assertEquals("阅读计划", row.getString("title"))
    }

    @Test fun homeKeepsRunningSessionsWhenThePendingSectionIsFull() {
        val source = owner("codex",task("older"),task("running").put("state","running"),task("more"),task("last"))
        val pc = MobileAgentPreview.capture(device, "工作电脑", MobileAgentDirectory.overview(device, directory(source)), 1L)
        val phone = MobileAgentDirectory.phone(JSONObject().put("sessions", JSONArray()
            .put(JSONObject().put("id","done").put("status","completed"))
            .put(JSONObject().put("id","phone").put("status","waiting").put("preview","未公开的消息").put("updated",1897303600000L))))
        val rows = MobileAgentPreview.home(listOf(pc), phone)
        assertEquals(5, rows.length())
        assertEquals("running", rows.getJSONObject(0).getString("state"))
        assertFalse(rows.getJSONObject(0).getBoolean("live"))
        assertEquals("工作电脑", rows.getJSONObject(0).getString("device"))
        assertTrue(rows.getJSONObject(1).getBoolean("live"))
        for (index in 1 until rows.length()) assertEquals("waiting", rows.getJSONObject(index).getString("state"))
        assertFalse(rows.toString().contains("未公开的消息"))
    }

    @Test fun identifiersAreNeverTitlesAndARealRenameKeepsTheOriginalDestination() {
        val uuid = "00000000-0000-4000-8000-000000000001"
        fun snapshot(title: String, previous: MobileAgentDirectory.Snapshot? = null, saved: Map<String,String> = emptyMap()) =
            MobileAgentDirectory.overview(device, directory(owner("codex",task(uuid).put("title",title))), previous, saved)
        val first = snapshot(uuid)
        val original = first.endpoints.single().rows.single()
        assertEquals(uuid, original.id)
        assertEquals("未命名会话",original.title)
        assertNull(MobileAgentDirectory.readableTitle("  $thread ",thread))
        assertNull(MobileAgentDirectory.readableTitle(uuid.uppercase()))
        assertNull(MobileAgentDirectory.readableTitle("fa".repeat(16)))
        val titled = snapshot("核对会话 $uuid",first)
        val latest = snapshot("  $uuid  ",titled).endpoints.single().rows.single()
        assertEquals(original.key,latest.key)
        assertEquals("核对会话 $uuid",latest.title)
        val cache = MobileAgentPreview.capture(device,"电脑",titled,1000L)
        val restored = snapshot(uuid,saved=cache.titles()).endpoints.single().rows.single()
        assertEquals(latest.title,restored.title)
        val local = MobileAgentDirectory.phone(JSONObject().put("sessions",JSONArray()
            .put(JSONObject().put("id",uuid).put("title",uuid).put("name","小满"))))
        assertEquals("小满",local.rows.single().title)
        assertEquals(uuid,local.rows.single().id)
    }

    @Test fun staleObservationsKeepTheirOriginalClockAndNeverExtendOnSuccessfulReads() {
        val start = 1_000_000L
        fun document(state: String) = directory(owner("codex",task()).put("state",state).put("observedAt",start))
        val live = MobileAgentDirectory.overview(device,document("ready"))
        val fresh = MobileAgentPreview.capture(device,"电脑",live,start)
        val old = MobileAgentDirectory.overview(device,document("stale"),live)
        assertTrue(old.ready)
        assertFalse(old.endpoints.single().live)
        assertEquals("stale",old.endpoints.single().sourceState)
        val stale = MobileAgentPreview.capture(device,"电脑",old,start + 7_200_000L,fresh)
        assertEquals(start,stale.at)
        val delayed = MobileAgentPreview.encode("scope",listOf(stale))
        assertTrue(MobileAgentPreview.decode(delayed,"scope",start + 7_199_999L).isEmpty())
        assertEquals(1,stale.rows.length())
        assertEquals(0,MobileAgentPreview.home(listOf(stale),null).length())
        assertEquals(0,MobileAgentPreview.capture(device,"电脑",old,start + 86_400_000L,stale).rows.length())
        val stored = MobileAgentPreview.encode("scope",listOf(fresh))
        fun count(age: Long) = MobileAgentPreview.home(MobileAgentPreview.decode(stored,"scope",start+age),null).length()
        assertEquals(1,count(59_999L))
        assertEquals(0,count(60_000L))
        assertTrue(fresh.markHistorical())
        assertFalse(fresh.markHistorical())
        assertEquals(0,MobileAgentPreview.home(listOf(fresh),null).length())
    }

    @Test fun sourcesExpireIndependentlyAndEmptyAcknowledgementsClearOnlyTheirOwnHistory() {
        val start = 10_000L
        val now = start + 86_399_990L
        val old = owner("codex",task("old")).put("observedAt",start).put("state","unavailable")
        val fresh = owner("dsh",task("new").put("title","今天")).put("observedAt",now)
            .put("sourceId","ef".repeat(16))
        val mixed = MobileAgentDirectory.overview(device,directory(old,fresh))
        val saved = MobileAgentPreview.capture(device,"电脑",mixed,now)
        assertEquals(2,saved.rows.length())
        assertEquals(1,MobileAgentPreview.home(listOf(saved),null).length())
        val stored = MobileAgentPreview.encode("scope",listOf(saved))
        val next = MobileAgentPreview.decode(stored,"scope",now + 10L).single()
        assertEquals(1,next.rows.length())
        assertEquals("今天",next.rows.getJSONObject(0).getString("title"))
        val warming = directory(fresh.put("items",JSONObject.NULL),ready=false)
        val pending = MobileAgentPreview.capture(device,"电脑",MobileAgentDirectory.overview(device,warming),now+11L,next)
        assertEquals(1,pending.rows.length())
        assertEquals(now,pending.at)
        assertEquals(0,MobileAgentPreview.home(listOf(pending),null).length())
        val empty = directory(fresh.put("items",JSONArray()))
        val cleared = MobileAgentPreview.capture(device,"电脑",MobileAgentDirectory.overview(device,empty),now+12L,pending)
        assertEquals(0,cleared.rows.length())
    }

    @Test fun preUpgradeIdentifiersAreCleanedAndLegacyPendingStateIsNotAssumedCurrent() {
        val uuid = "550e8400-e29b-41d4-a716-446655440000"
        val old = MobileAgentPreview(device,"电脑",100L,JSONArray().put(JSONObject().put("key","prior")
            .put("state","running").put("title",uuid).put("live",true)))
        val loaded = MobileAgentPreview.decode(MobileAgentPreview.encode("scope",listOf(old)),"scope",200L)
        val row = loaded.single().rows.getJSONObject(0)
        assertEquals("未命名会话",row.getString("title"))
        assertFalse(row.getBoolean("live"))
        assertFalse(loaded.single().encode().toString().contains(uuid))
        assertEquals(0,MobileAgentPreview.home(loaded,null).length())
    }

    @Test fun aDamagedComputerOrRowDoesNotHideIndependentHistoryOrCreateLiveTargets() {
        val snapshot = MobileAgentDirectory.overview(device,directory(owner("codex",task(),task("other"))))
        val saved = MobileAgentPreview.capture(device,"一",snapshot,1000L)
        val second = MobileAgentPreview.capture("aa".repeat(16),"二",snapshot,1000L)
        val rows = saved.rows
        val first = rows.getJSONObject(0).put("live",true).put("threadId","private-id").put("cwd","private-folder")
        val damaged = JSONArray().put(first).put("bad").put(JSONObject()).put(JSONObject().put("key",""))
            .put(JSONObject().put("key","bad-clock").put("observedAt",JSONObject.NULL))
            .put(rows.getJSONObject(1)).put(first)
        val entries = JSONArray().put(saved.encode().put("rows",damaged)).put("bad").put(JSONObject())
            .put(second.encode().put("rows",JSONObject.NULL)).put(second.encode())
        val document = JSONObject().put("scope","account").put("computers",entries).toString()
        val loaded = MobileAgentPreview.decode(document,"account",1100L)
        assertEquals(listOf("一","二"),loaded.map { it.name })
        assertEquals(2,loaded.first().rows.length())
        assertEquals(saved.titles(),loaded.first().titles())
        assertFalse(loaded.first().rows.getJSONObject(0).getBoolean("live"))
        assertFalse(loaded.first().encode().toString().contains("private-"))
        assertTrue(MobileAgentPreview.decode(document,"other",1100L).isEmpty())
        assertTrue(MobileAgentPreview.decode("{","account",1100L).isEmpty())
    }

    @Test fun deepLinkEscapesReservedCharactersAndRejectsExtraSelectors() {
        val path = MobileAgentDestination(source = source, thread = thread).fragment
        assertEquals("/roles/agent-sessions?source=&sessionSource=" + source + "&thread=task%20%2B%3D%26%2F%E6%B5%8B%E8%AF%95", path)
        assertEquals("/roles/agent-sessions?source=&tab=usage", MobileAgentDestination("usage").fragment)
        assertThrows(IllegalArgumentException::class.java) { MobileAgentDestination("agents", source, thread) }
        assertThrows(IllegalArgumentException::class.java) { MobileAgentDestination(source = "a&tab=usage", thread = thread) }
        assertThrows(IllegalArgumentException::class.java) { MobileAgentDestination("arbitrary") }
    }

    @Test fun usageRespectsCalendarPeriodAndDoesNotAddTheCacheTwice() {
        val period = MobileAgentDirectory.Period(7, LocalDate.parse("2026-12-15"), ZoneId.of("Asia/Hong_Kong"))
        assertTrue(period.path.endsWith("from=2026-12-09&to=2026-12-15&timeZone=Asia%2FHong_Kong"))
        val data = JSONObject().put("sources",JSONArray().put(JSONObject().put("state","partial")))
            .put("rows", JSONArray().also { rows ->
                for (date in listOf("2026-12-08","2026-12-09","2026-12-15","2026-12-16")) {
                    rows.put(JSONObject().put("agent","codex").put("day",date)
                        .put("input", 12).put("output",7).put("cached",4))
                }
            })
        val usage = period.project(device, data)
        assertEquals(24, usage.getJSONObject("totals").getInt("input"))
        assertEquals(14, usage.getJSONObject("totals").getInt("output"))
        assertEquals(38, usage.getJSONArray("items").getJSONObject(0).getInt("tokens"))
        assertEquals(7, usage.getJSONArray("trend").length())
        assertTrue(usage.getString("notice").isNotEmpty())
    }

    private fun created() = Response(201, JSONObject().put("code",0).put("action","create")
        .put("resolution","created").put("thread",JSONObject().put("id","new")))
    private fun accepted() = Response(200, JSONObject().put("code",0).put("status","delivered")
        .put("delivery",JSONObject().put("targetThreadId","new")))

    @Test fun createsWithOpaqueWorkspaceThenSendsToCreatedThreadOnce() {
        val owner = endpoint()
        val action = MobileAgentCreation(owner,owner.workspaces.keys.single(),"新任务")
        val calls = mutableListOf<Pair<String,JSONObject>>()
        val result = action.submit { path, body ->
            calls.add(path to body!!)
            if (calls.size == 1) created() else accepted()
        }
        assertTrue(result.sent)
        assertEquals(listOf("/api/agent/threads","/api/agent/webchat"), calls.map { it.first })
        assertEquals("D:\\Work\\Plan", calls.first().second.getString("cwd"))
        assertFalse(calls.first().second.has("prompt"))
        assertEquals("new", calls.last().second.getString("threadId"))
        assertEquals("新任务", calls.last().second.getString("prompt"))
        assertNotEquals(calls.first().second.getString("deliveryId"), calls.last().second.getString("deliveryId"))
        assertThrows(IllegalArgumentException::class.java) { MobileAgentCreation(owner,"D:\\Other","测试") }
    }

    @Test fun combinedCreateNeverSendsAgainAndUnsupportedSourcesAreReadOnly() {
        val owner = endpoint("workbuddy")
        val calls = mutableListOf<JSONObject>()
        val result = MobileAgentCreation(owner,"","新任务").submit { _, body -> calls.add(body!!); created() }
        assertTrue(result.sent)
        assertEquals("新任务", calls.single().getString("prompt"))
        for (node in listOf(owner.copy(live = false),owner.copy(host = false),owner.copy(agent = "other"),endpoint("unknown"))) {
            assertFalse(node.canCreate)
            assertThrows(IllegalArgumentException::class.java) { MobileAgentCreation(node,"","测试") }
        }
    }

    @Test fun existingOrUncertainCreationDoesNotSend() {
        for (result in listOf("existing","failed","unknown")) {
            var writes = 0
            val answer = MobileAgentCreation(endpoint(),"","测试").submit { _, _ ->
                writes++
                if (result == "unknown") throw IllegalStateException()
                created().apply { body.put("resolution", result) }
            }
            assertFalse(answer.sent)
            assertEquals(1,writes)
            if (result == "unknown") assertTrue(answer.checkFirst)
        }
    }

    @Test fun lostSendUsesOriginalReadOnlyReceiptAndChecksExactSession() {
        for (session in listOf("new","wrong")) {
            var id = ""
            val requests = mutableListOf<String>()
            val answer = MobileAgentCreation(endpoint("dsh"),"","测试").submit { path, body ->
                requests.add(path)
                when (requests.size) {
                    1 -> created()
                    2 -> {
                        id = body!!.getString("deliveryId")
                        throw IllegalStateException("disconnected")
                    }
                    else -> Response(200, JSONObject().put("code",0).put("data", JSONObject().put("state","committed")
                        .put("receipt", JSONObject().put("endpoint",JSONObject().put("sessionId",session)))))
                }
            }
            assertEquals(listOf("/api/agent/threads","/api/agent/webchat","/api/agent/deliveries/caller/" + id), requests)
            assertEquals(session == "new", answer.sent)
            assertEquals(session == "wrong", answer.checkFirst)
        }
    }
}
