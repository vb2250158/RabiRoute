package com.rabi.link.modules.rokid

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class GlassAppUpdateTest {
    @Test fun expectedVersionMatchesTheBundledGlassesProject() {
        val project = generateSequence(File(checkNotNull(System.getProperty("user.dir")))) { it.parentFile }
            .map { it.resolve("glass-app/build.gradle") }.first { it.isFile }.readText()
        assertTrue(project.contains("versionName \"${GlassAppUpdate.BUNDLED}\""))
        assertTrue(project.contains("versionCode ${GlassAppUpdate.REQUIRED_API}"))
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
        assertFalse(app.ready(19,"0.4.0"))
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
        assertFalse(app.ready(19,"0.3.8"))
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
