package com.rabi.link.modules.rokid

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RunningAgentDirectoryTest {
    private fun row(id: String, source: String = "a", state: String = "running") =
        JSONObject().put("sourceId", source).put("state", state).put("id", id)
            .put("title", "Task $id").put("computer", source).put("provider", "Codex")

    private fun page(vararg entries: Any, complete: Boolean = true): JSONObject {
        val sources = JSONArray()
        for (id in listOf("a", "b")) sources.put(JSONObject().put("sourceId", id)
            .put("state", "ready").put("activityComplete", complete))
        return JSONObject().put("ready", true).put("peerReady", true)
            .put("sources", sources).put("threads", JSONArray(entries.toList()))
    }

    @Test fun startsWithExistingThreadsFromEveryPageAndRotatesBySourceId() {
        val directory = RunningAgentDirectory()
        val reads = mutableListOf<Int>()
        directory.apply(RunningAgentDirectory.load(10) { offset ->
            reads.add(offset)
            if (offset == 0) page(row("1"), "bad").put("total", 5).put("nextOffset", 2)
            else page(row("1", "b"), row("1"), row("2", state = "idle"))
        })
        assertEquals(listOf(0, 2), reads)
        assertEquals(2, directory.size)
        assertEquals("a · Codex", directory.packet().getString("source"))
        assertEquals("b · Codex", directory.packet(true).getString("source"))
        directory.apply(RunningAgentDirectory.load(20) { page(row("1", "b"), row("1")) })
        assertEquals("b · Codex", directory.packet().getString("source"))
        assertEquals(1, directory.packet(true).getInt("index"))
    }

    @Test fun partialSourcesAndFailedContinuationsDoNotClearRunningRows() {
        val directory = RunningAgentDirectory()
        directory.apply(RunningAgentDirectory.load(0) { page(row("1"), row("2")) })
        assertTrue(runCatching {
            directory.apply(RunningAgentDirectory.load(100) { offset ->
                if (offset == 0) page(row("1")).put("total", 2).put("nextOffset", 1) else error("offline")
            })
        }.isFailure)
        assertEquals(2, directory.size)
        directory.apply(RunningAgentDirectory.load(5000) { page(row("2"), complete = false) })
        assertFalse(directory.expire(44_999))
        assertTrue(directory.expire(45_000))
        assertEquals("Task 2", directory.packet().getString("text"))
        assertTrue(directory.expire(50_000))
        assertEquals("unknown", directory.packet().getString("status"))
    }

    @Test fun onlyConfirmedEmptyClearsImmediatelyAndLongEmojiStayValid() {
        val directory = RunningAgentDirectory()
        val title = "x".repeat(55) + "\uD83D\uDE03"
        directory.apply(RunningAgentDirectory.load(0) { page(row("1").put("title", title)) })
        assertEquals("x".repeat(55), directory.packet().getString("text"))
        directory.apply(RunningAgentDirectory.load(100) { page(row("1", state = "waiting")) })
        assertEquals(0, directory.packet().getInt("count"))
        assertEquals("idle", directory.packet().getString("status"))
    }

    @Test fun localDirectoriesDoNotOverwriteOtherComputersAndAcceptBothEnvelopes() {
        val directory = RunningAgentDirectory()
        val response = page(row("1")).put("total", 1).put("nextOffset", JSONObject.NULL)
        directory.apply(RunningAgentDirectory.load(10, "pc-one") { JSONObject().put("code", 0).put("data", response) })
        directory.apply(RunningAgentDirectory.load(20, "pc-two") { response })
        assertEquals(2, directory.size)
        directory.apply(RunningAgentDirectory.load(30, "pc-one") { page() })
        assertEquals(1, directory.size)
        assertTrue(runCatching {
            RunningAgentDirectory.load(40, "pc-two") { JSONObject().put("code", 403).put("data", page()) }
        }.isFailure)
        assertEquals("working", directory.packet().getString("status"))
    }
}
