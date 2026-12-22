package com.rabi.link.agent

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.UUID
import java.util.concurrent.Executor
import javax.crypto.KeyGenerator

class PhoneAgentPermissionsTest {
    @get:Rule val folder = TemporaryFolder()
    private val key = KeyGenerator.getInstance("AES").generateKey()
    private fun reopen() = PhoneAgentStore(File(folder.root, "account")) { key }
    private val store by lazy { reopen() }
    private val model = JSONObject().put("id", "test").put("service", "fixture").put("name", "sample").put("available", true)
    private fun create(permissions: JSONObject? = null, request: String = UUID.randomUUID().toString()) =
        store.create("", "", "本机 Agent", "", JSONObject(), model, true, request, permissions = permissions)

    @Test fun defaultsForLegacyRecordsAndNewTasksKeepNativeChecksAndMcpOptIn() {
        val legacy = PhoneAgentPermissions.read(JSONObject())
        val id = create()
        val fresh = store.profile(id).getJSONObject("permissions")
        for (field in listOf("workspaceWrite", "phone", "transcripts", "glasses")) {
            assertTrue(legacy.getBoolean(field))
            assertTrue(fresh.getBoolean(field))
        }
        assertFalse(legacy.getBoolean("mcp"))
        assertFalse(fresh.getBoolean("mcp"))
        assertNotNull(store.toolDenial(id, "mcp.call"))
        assertNull(store.toolDenial(id, "phone.open"))
    }

    @Test fun changesAreScopedToTheExecutingTaskAndSurviveRestart() {
        val input = JSONObject().put("phone", false).put("transcripts", false)
        val first = create(input)
        input.put("phone", true)
        store.changePermissions(first, JSONObject().put("mcp", true).put("workspaceWrite", false).put("glasses", false))
        val snapshot = store.profile(first).getJSONObject("permissions")
        snapshot.put("phone", true)
        val second = create()
        val reopened = reopen()
        assertEquals(second, reopened.active())
        for (tool in listOf("phone.open", "phone.status", "phone.gesture", "transcripts.search", "workspace.write", "glasses.edit")) {
            assertNotNull(tool, reopened.toolDenial(first, tool))
            assertNull(tool, reopened.toolDenial(second, tool))
        }
        for (tool in listOf("workspace.list", "workspace.read", "glasses.state", "mcp.call", "mcp.list")) {
            assertNull(tool, reopened.toolDenial(first, tool))
        }
        assertNotNull(reopened.toolDenial(second, "mcp.call"))
        val rows = reopened.directory().getJSONArray("sessions")
        val display = (0 until rows.length()).map(rows::getJSONObject).single { it.getString("id") == first }
        assertFalse(display.getJSONObject("permissions").getBoolean("phone"))
        reopened.select(first)
        assertTrue(reopened.profile(first).getJSONObject("permissions").getBoolean("mcp"))
    }

    @Test fun malformedChangesOrConflictingRetriesCannotEnableTools() {
        val request = UUID.randomUUID().toString()
        val restricted = JSONObject().put("phone", false)
        val id = create(restricted, request)
        assertEquals(id, create(restricted, request))
        assertThrows(IllegalStateException::class.java) { create(JSONObject().put("phone", true), request) }
        for (change in listOf(JSONObject().put("phone", "true"), JSONObject().put("phone", JSONObject.NULL),
            JSONObject().put("phone", true).put("unknown", false))) {
            assertThrows(IllegalArgumentException::class.java) { store.changePermissions(id, change) }
        }
        val turn = checkNotNull(store.start(id, "busy", "等待工具执行"))
        assertThrows(IllegalStateException::class.java) { store.changePermissions(id, JSONObject().put("phone", true)) }
        store.finish(turn, "completed", "结束")
        assertNotNull(store.toolDenial(id, "phone.open"))
    }

    @Test fun disabledToolNeverRunsAndMayBeEnabledForTheNextTurn() {
        val id = create(JSONObject().put("workspaceWrite", false))
        var calls = 0
        val engine = PhoneAgentEngine(store, Executor { it.run() }, { true }, { _, _, _ ->
            """{"rabiTool":"workspace.write","arguments":{"name":"notes.txt","text":"test"}}"""
        }, { _, _, _ ->
            calls++
            JSONObject().put("stop", "已交给工具")
        })
        fun submit(request: String): String {
            engine.submit(JSONObject().put("action", "mobile-text-submit").put("requestId", request)
                .put("sessionId", id).put("text", "记录笔记"), null)
            val messages = store.messages(id).getJSONArray("messages")
            return messages.getJSONObject(messages.length() - 1).getString("text")
        }
        assertTrue(submit("first").contains("写入工作区"))
        assertEquals(0, calls)
        store.changePermissions(id, JSONObject().put("workspaceWrite", true))
        assertEquals("已交给工具", submit("second"))
        assertEquals(1, calls)
    }
}
