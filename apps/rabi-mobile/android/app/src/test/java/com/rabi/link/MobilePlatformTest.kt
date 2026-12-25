package com.rabi.link

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class MobilePlatformTest {
    private val source = File("../../shared/resources/web/mobile-platform.json").readText()

    @Test fun bundledMenuRoutesEveryAndroidEntry() {
        val menu = MobilePlatform.parse(source)
        val actions = File("src/main/java/com/rabi/link/MainActivity.kt").readText()
        val workspace = actions.substringAfter("private fun navigateWorkspace(").substringBefore("private fun currentWorkers(")
        val children = actions.substringAfter("private val workspaceChildren = ").substringBefore('\n')
        val settings = actions.substringAfter("private fun buildSettingsPage(").substringBefore("override fun onResume(")
        val items = menu.settings.flatMap { it.items }
        assertTrue(items.all { it.label.isNotBlank() })
        assertEquals(items.size, items.distinctBy { it.id }.size)
        assertEquals(menu.quick.size, menu.quick.distinct().size)
        assertEquals(menu.tabs.size, menu.tabs.distinctBy { it.id }.size)
        for (item in items) {
            assertTrue("No Android settings control for ${item.id}", settings.contains("\"${item.id}\" ->"))
        }
        for (id in menu.quick + menu.tabs.map { it.id }) {
            assertTrue("No Android destination for $id", (workspace + children).contains("\"$id\""))
        }
    }

    @Test fun orderLabelsAndPlatformFiltersComeFromTheSharedDocument() {
        val json = JSONObject(source)
        val first = json.getJSONArray("tabs").getJSONObject(0).put("label", "Updated label")
        json.put("tabs", JSONArray().put(json.getJSONArray("tabs").getJSONObject(1)).put(first))
        val item = JSONObject().put("id", "example").put("label", "Hidden").put("platforms", JSONArray().put("ios"))
        json.getJSONArray("settings").put(JSONObject().put("title", "iOS").put("items", JSONArray().put(item)))
        json.put("quick", JSONArray(listOf("messages", "example", "roles")))
        val menu = MobilePlatform.parse(json.toString())
        assertEquals("Updated label", menu.tabs.last().label)
        assertEquals(listOf("messages", "roles"), menu.quick)
        assertFalse(menu.settings.any { it.title == "iOS" })
    }
}
