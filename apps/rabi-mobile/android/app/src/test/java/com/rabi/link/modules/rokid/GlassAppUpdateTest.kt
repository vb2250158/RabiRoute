package com.rabi.link.modules.rokid

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class GlassAppUpdateTest {
    @Test fun displayCapabilitiesAreIndependentOfTheLatestBundledVersion() {
        val app = GlassAppUpdate()
        val settings = JSONObject().put("mode","always").put("follow",true).put("fps",60)
            .put("rules",JSONObject().put("agent",JSONObject().put("mode","pin")))
        for (api in listOf(18,19)) {
            app.ready(api,"")
            val pinned = app.compatibleDisplay(settings)
            assertTrue(pinned.getBoolean("always"))
            assertTrue(pinned.getBoolean("follow"))
            assertEquals(60,pinned.getInt("fps"))
            val off = app.compatibleDisplay(JSONObject(settings.toString()).put("mode","off"))
            assertTrue(off.getBoolean("screenOff"))
            assertFalse(off.getBoolean("always"))
            assertEquals(0,off.getJSONArray("triggers").length())
            assertFalse(app.compatibleDisplay(JSONObject(settings.toString()).put("mode","event")).getBoolean("always"))
            assertTrue(app.compatibleDisplay(JSONObject().put("always",true)).getBoolean("always"))
        }
        settings.getJSONObject("rules").getJSONObject("agent").put("mode","event")
        val restricted = app.compatibleDisplay(settings)
        assertFalse(restricted.getBoolean("always"))
        assertFalse(restricted.getBoolean("screenOff"))
        assertEquals(0,restricted.getJSONArray("triggers").length())
        for (api in listOf(20,21,22,23)) {
            app.ready(api,"")
            val modern = app.compatibleDisplay(settings)
            assertEquals("always",modern.getString("mode"))
            assertEquals(5,modern.getJSONObject("rules").getInt("agent"))
        }
        app.queried(false)
        assertFalse(app.compatibleDisplay(settings).getBoolean("always"))
    }

    @Test fun expectedVersionMatchesTheBundledGlassesProject() {
        val project = generateSequence(File(checkNotNull(System.getProperty("user.dir")))) { it.parentFile }
            .map { it.resolve("glass-app/build.gradle") }.first { it.isFile }.readText()
        assertTrue(project.contains("versionName \"${GlassAppUpdate.BUNDLED}\""))
        assertTrue(project.contains("versionCode ${GlassAppUpdate.REQUIRED_API}"))
    }

    @Test fun completionWaitsForCapableGlassesWithoutLosingOtherWidgets() {
        val app = GlassAppUpdate()
        val items = JSONArray("[{k:completed},{k:agent},{k:pet,id:'pet-2'}]")
        val preview = JSONArray("[[completed,0,0,24,false],[agent,0,0,24,false]]")
        assertEquals(1,app.compatibleLayout(items).length())
        app.ready(21,"0.3.10")
        assertEquals(2,app.compatibleLayout(items).length())
        assertEquals("agent",app.previewRows(preview)!!.getJSONArray(0).getString(0))
        app.ready(22,"0.3.11")
        assertEquals(3,app.compatibleLayout(items).length())
        assertEquals(2,app.previewRows(preview)!!.length())
        app.queried(false)
        assertEquals(1,app.compatibleLayout(items).length())
        assertEquals(3,items.length())
    }

    @Test fun distinguishesInstalledFromConfirmedAndAvoidsDowngrades() {
        val app = GlassAppUpdate()
        assertEquals("install", app.mode("install",true))
        app.queried(true)
        assertEquals("", app.version)
        assertEquals("update", app.mode("install",true))
        assertTrue(app.ready(16,""))
        assertEquals("0.3.5", app.version)
        assertTrue(app.ready(17,""))
        assertEquals("0.3.6", app.version)
        assertEquals("update", app.mode("ready",true))
        assertTrue(app.ready(19,"0.3.8"))
        assertTrue(app.ready(20,"0.3.9"))
        assertTrue(app.ready(22,"0.3.11"))
        assertFalse(app.ready(GlassAppUpdate.REQUIRED_API + 1,"0.4.0"))
        assertEquals("0.4.0", app.version)
        assertEquals("current", app.mode("ready",false))
        app.queried(false)
        assertFalse(app.supportsScale)
        assertEquals("", app.version)
    }

    @Test fun checksOnceAfterFailureOnlyForAPreviouslyRunningApp() {
        val app = GlassAppUpdate()
        app.queried(true)
        app.beginUpload()
        assertFalse(app.recheckAfterFailure())
        assertEquals("failed", app.mode("install",true))
        app.ready(17,"")
        app.beginUpload()
        assertTrue(app.recheckAfterFailure())
        assertFalse(app.recheckAfterFailure())
        assertEquals("busy", app.mode("verify",false))
        app.queried(true)
        assertTrue(app.ready(17,""))
        assertEquals("failed", app.mode("ready",true))
        app.beginUpload()
        assertTrue(app.recheckAfterFailure())
        app.queried(true)
        assertTrue(app.ready(18,"0.3.7"))
        assertTrue(app.supportsScale)
        assertEquals("failed",app.mode("ready",true))
        app.beginUpload()
        assertTrue(app.recheckAfterFailure())
        app.queried(true)
        assertTrue(app.ready(21,"0.3.10"))
        assertTrue(app.ready(23,"0.3.12"))
        assertTrue(app.ready(24,"0.3.13"))
        assertTrue(app.supportsCards)
        assertFalse(app.ready(GlassAppUpdate.REQUIRED_API, GlassAppUpdate.BUNDLED))
        assertEquals("current", app.mode("ready",false))
    }

    @Test fun liveDraftNeverClaimsLegacyGlassesCanRenderNewFeatures() {
        val app = GlassAppUpdate()
        app.ready(17,"")
        fun draft(scale: Int = 100, rows: Int = 0, id: String = "pet") =
            JSONArray().put(JSONArray().put("pet").put(12).put(10).put(24).put(false).put(scale).put(rows).put(id))
        val standard = draft()
        assertEquals(5, app.previewRows(standard)!!.getJSONArray(0).length())
        assertEquals(8, standard.getJSONArray(0).length())
        assertNull(app.previewRows(draft(scale = 90)))
        assertNull(app.previewRows(draft(rows = 3)))
        assertNull(app.previewRows(draft(id = "pet-2")))
        assertTrue(app.ready(18,"0.3.7"))
        assertEquals("update",app.mode("ready",true))
        val full = draft(130,5,"pet-2")
        assertSame(full, app.previewRows(full))
    }

    @Test fun negotiatesBeforeSendingExtraPetsWithoutChangingSavedLayout() {
        val app = GlassAppUpdate()
        val items = JSONArray().put(JSONObject().put("k","clock"))
            .put(JSONObject().put("k","pet").put("id","pet-2"))
            .put(JSONObject().put("k","pet"))
        assertEquals(2, app.compatibleLayout(items).length())
        app.ready(17,"")
        assertEquals("pet", app.compatibleLayout(items).getJSONObject(1).getString("k"))
        assertFalse(app.compatibleLayout(items).getJSONObject(1).has("id"))
        assertEquals(3, items.length())
        app.ready(18,"0.3.7")
        assertSame(items, app.compatibleLayout(items))
    }
}
