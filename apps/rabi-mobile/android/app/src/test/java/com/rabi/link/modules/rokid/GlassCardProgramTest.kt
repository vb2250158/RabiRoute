package com.rabi.link.modules.rokid

import com.rabi.link.protocol.GlassCard
import com.rabi.link.protocol.GlassWidgets
import com.rabi.link.protocol.WidgetDelta
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.LocalDateTime

class GlassCardProgramTest {
    private val day = """{"format":"rabi-glass-v1","id":"day","name":"今日进度","version":1,"title":"{time} · {weekday}","text":"今天已过 {dayPercent}%","progress":"dayPercent","rules":[{"when":"hour >= 20","text":"晚上好"}]}"""
    private val power = """{"format":"rabi-glass-v1","id":"power","name":"双端电量","version":1,"title":"手机 {phoneBattery}%","text":"眼镜 {glassBattery}%","progress":"glassBattery","rules":[{"when":"glassBattery < 20","title":"眼镜电量低"}]}"""
    private val noon = GlassCardProgram.Inputs(LocalDateTime.of(2026,12,22,12,0),67,35,false)
    private val first = GlassCardProgram.parse(day)
    private val second = GlassCardProgram.parse(power)
    private val empty = GlassCardLibrary.decode(null)
    private val installed = empty.install(first,null).install(second,null)
    private val items = GlassWidgets.layout("""[{"k":"clock","x":4,"y":10},{"k":"card","id":"card-1","x":10,"y":100},{"k":"card","id":"card-2","x":20,"y":220}]""")

    @Test fun parsesAssistantReplyAndEvaluatesLocalRules() {
        val fence = "\u0060".repeat(3)
        val program = GlassCardProgram.parse("请预览\r\n" + fence + "rabi-glass\r\n" + day + "\r\n" + fence + "\r\n结束")
        val frame = program.frame("card-1",noon)
        assertEquals("12:00 · 周二",frame.getString("title"))
        assertEquals(50,frame.getInt("progress"))
        assertEquals("晚上好",program.frame("card-1",noon.copy(now=noon.now.plusHours(8))).getString("text"))
        val low = second.frame("card-2", noon.copy(glassBattery=8))
        assertEquals("眼镜电量低",low.getString("title"))
        val unknown = second.frame("card-2",noon.copy(glassBattery=-1))
        assertEquals("手机 67%",unknown.getString("title"))
        assertEquals(-1,unknown.getInt("progress"))
        val timer = GlassCardProgram.parse(JSONObject(day).put("until","12:08").put("text","{minutesLeft} 分钟").toString())
        assertEquals("8 分钟",timer.frame("card-1",noon).getString("text"))
        assertEquals("0 分钟",timer.frame("card-1",noon.copy(now=noon.now.plusMinutes(20))).getString("text"))
    }

    @Test fun rejectsUnboundedAndUnknownInstructions() {
        for (bad in listOf("[".repeat(8100),day+day,day.replace("dayPercent","unknown"),
            day.replace("hour >= 20","phoneBattery + 1"),day.replace("hour >= 20","minutesLeft < 8"),
            JSONObject(day).put("rules",JSONArray(List(13){JSONObject()})).toString(),
            JSONObject(day).put("script","run()").toString(), JSONObject(day).put("version",0).toString(),
            JSONObject(day).put("name","a".repeat(8192)).toString())) {
            assertTrue(runCatching { GlassCardProgram.parse(bad) }.isFailure)
        }
    }

    @Test fun upgradePreservesSlotAndRejectsStaleOrConflictingWrites() {
        val restored = GlassCardLibrary.decode(installed.encode())
        val newer = GlassCardProgram.parse(JSONObject(day).put("version",2).put("title","第 2 版").toString())
        val changed = restored.install(newer,first.json)
        assertEquals("card-1",changed.slot(newer))
        assertEquals("第 2 版",changed.cards.getValue("card-1").frame("card-1",noon).getString("title"))
        assertTrue(runCatching { changed.install(first,newer.json) }.isFailure)
        assertTrue(runCatching { changed.install(newer,first.json) }.isFailure)
        assertTrue(runCatching { changed.remove("card-1",newer.json,items) }.isFailure)
        val removed = changed.remove("card-1",newer.json,JSONArray())
        assertTrue(runCatching { removed.requireInstalled(items) }.isFailure)
        val again = removed.install(first,null)
        assertEquals("card-3",again.slot(first))
        assertEquals("card-2",again.slot(second))
    }

    @Test fun mixedLayoutGatesPreviewDisplayAndDeltaBySession() {
        val app = GlassAppUpdate()
        val preview = JSONArray("""[["clock",4,10,24,false],["card",10,100,24,false,100,0,"card-1"]]""")
        val settings = JSONObject("""{"mode":"always","rules":{"card-1":{"mode":"pin"},"clock":{"mode":"pin"}}}""")
        for (api in listOf(17,21,22,23)) {
            assertTrue(app.ready(api,""))
            assertEquals(1,app.compatibleLayout(items).length())
            assertEquals(1,app.previewRows(preview)!!.length())
            assertFalse(app.compatibleDisplay(settings).optJSONObject("rules")?.has("card-1") == true)
        }
        val before = app.compatibleLayout(items)
        assertFalse(app.ready(GlassAppUpdate.REQUIRED_API,GlassAppUpdate.BUNDLED))
        assertTrue(app.compatibleDisplay(settings).getJSONObject("rules").has("card-1"))
        assertEquals(2,app.previewRows(preview)!!.length())
        val updated = WidgetDelta.apply(before,WidgetDelta.diff(before,app.compatibleLayout(items)))
        assertEquals(3,updated.length())
        app.queried(false)
        assertEquals(1,app.compatibleLayout(items).length())
    }

    @Test fun sendsTwoPackagesRetriesOnlyMissingAndUpdatesWithoutLayoutChange() {
        val feed = GlassCardFeed()
        val lens = GlassCard.Session()
        val sent = mutableListOf<String>()
        fun publish(lib: GlassCardLibrary, drop: String = "") {
            sent.clear()
            feed.publish(lib,noon) {
                val id = it.getString("id")
                sent.add(id)
                if (id != drop) lens.receive(id,it)
                true
            }
            feed.acknowledge(lens.acknowledgements())
        }
        feed.bind(items)
        publish(installed,"card-1")
        assertEquals(1,lens.count())
        publish(installed)
        assertEquals(listOf("card-1"),sent)
        assertEquals(2,lens.count())
        publish(installed)
        assertTrue(sent.isEmpty())
        val v2 = GlassCardProgram.parse(JSONObject(power).put("version",2).put("title","新版").toString())
        publish(installed.install(v2,power))
        assertEquals(listOf("card-2"),sent)
        assertEquals("新版",lens.get("card-2").title)
        feed.clear()
        lens.clear()
        feed.bind(items)
        publish(installed)
        assertEquals(2,lens.count())
    }
}
