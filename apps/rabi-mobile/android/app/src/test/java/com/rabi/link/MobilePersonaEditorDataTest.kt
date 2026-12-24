package com.rabi.link

import com.rabi.link.MobilePersonaEditorData.Edit
import com.rabi.link.MobilePersonaEditorData.Expression
import com.rabi.link.MobilePersonaEditorData.Session
import com.rabi.link.MobilePersonaEditorData.Snapshot
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.UUID

class MobilePersonaEditorDataTest {
    private val id = "测试"
    private val path = "/api/roles/%E6%B5%8B%E8%AF%95"
    private val original = "a".repeat(64)
    private val next = "b".repeat(64)

    private fun envelope(data: JSONObject) = JSONObject().put("code", 0).put("data", data)
    private fun role(revision: String = next) = JSONObject().put("roleId", id).put("revision", revision)
    private fun receipt(operationId: String?, data: JSONObject = role()) =
        envelope(data).put("operationId", operationId).put("state", "committed")

    @Test fun profileUsesTheDocumentRevisionAndReadsTheSameRoleAfterCommit() {
        val methods = mutableListOf<String>()
        val text = "# 新名字\n\n空格  \n"
        val client = MobilePersonaEditorData(id, path) { url, method, body, key ->
            assertEquals("$path/document", url)
            methods += method
            if (method == "PUT") {
                assertEquals(text, body!!.getString("document"))
                assertEquals(original, body.getString("expectedRevision"))
                assertEquals(2, body.length())
                UUID.fromString(key)
                receipt(key)
            } else {
                assertNull(body)
                assertNull(key)
                val first = methods.size == 1
                envelope(role(if (first) original else next).put("document", if (first) "旧名字" else text)
                    .put("configurationRevision", "c".repeat(64)))
            }
        }
        val edit = Edit(client.document(), text)
        assertEquals(Snapshot(next, text), client.saveDocument(edit))
        assertEquals(listOf("GET", "PUT", "GET"), methods)
    }

    @Test fun speechPatchNormalizesKeywordsAndPreservesUnrelatedFields() {
        val methods = mutableListOf<String>()
        val client = MobilePersonaEditorData(id, path) { url, method, body, key ->
            assertEquals("$path/configuration", url)
            methods += method
            if (method == "PATCH") {
                val patch = body!!.getJSONObject("config")
                assertEquals(original, body.getString("expectedRevision"))
                assertEquals(1, patch.length())
                assertEquals("""["Hello","你好"]""", patch.getJSONArray("speechTriggerKeywords").toString())
                receipt(key)
            } else {
                val first = methods.size == 1
                val config = JSONObject().put("languageStyle", JSONObject().put("styleSkillUrl", "file:///example"))
                    .put("automationRules", JSONArray()).put("speechTriggerKeywords",
                        if (first) JSONArray() else JSONArray(listOf("Hello", "你好")))
                envelope(role(if (first) original else next).put("config", config).put("personaConfig", JSONObject()))
            }
        }
        val edit = Edit(client.expression(), Expression.fromInput("  Hello \nHELLO\n\n你好\r\n", " file:///example "))
        assertEquals(edit.value, client.saveExpression(edit).value)
        assertEquals(listOf("GET", "PATCH", "GET"), methods)
    }

    @Test fun clearingTheStyleUsesAnExplicitNullAndNeverErasesWakeWords() {
        val base = Snapshot(original, Expression(listOf("你好"), "file:///example"))
        val client = MobilePersonaEditorData(id, path) { _, method, body, key ->
            if (method == "PATCH") {
                assertEquals("""{"languageStyle":null}""", body!!.getJSONObject("config").toString())
                receipt(key)
            } else envelope(role().put("config", JSONObject().put("speechTriggerKeywords", JSONArray().put("你好"))))
        }
        val edit = Edit(base, base.value.copy(styleUrl = ""))
        assertEquals(edit.value, client.saveExpression(edit).value)
    }

    @Test fun conflictAndUnknownReceiptsNeverReplayTheWriteOrReplaceTheDraft() {
        for (mode in listOf("conflict", "missing", "pending", "other-role", "other-operation", "changed", "lost-read")) {
            var writes = 0
            val client = MobilePersonaEditorData(id, path) { _, method, _, key ->
                if (method == "GET") {
                    if (mode == "lost-read") throw MobilePageFailure("暂时离线")
                    envelope(role().put("document", "另一端修改"))
                } else {
                    writes++
                    when (mode) {
                        "conflict" -> throw MobilePageFailure("版本冲突", 412)
                        "missing" -> envelope(role())
                        "pending" -> receipt(key).put("state", "accepted")
                        "other-role" -> receipt(key, role().put("roleId", "other"))
                        "other-operation" -> receipt("wrong-id")
                        else -> receipt(key)
                    }
                }
            }
            val edit = Edit(Snapshot(original, "原文"), "本机草稿")
            val error = assertThrows(MobilePageFailure::class.java) { client.saveDocument(edit) }
            if (mode == "conflict" || mode == "changed") assertEquals(412, error.status) else assertTrue(error.uncertain)
            assertEquals(1, writes)
            assertEquals("本机草稿", edit.value)
            assertEquals(original, edit.base.revision)
        }
    }

    @Test fun preventArchivedWritesAndMismatchedRoleReads() {
        val client = MobilePersonaEditorData(id, path) { _, method, _, _ ->
            assertEquals("GET", method)
            envelope(role().put("roleId", "other").put("document", "unrelated"))
        }
        assertThrows(MobilePageFailure::class.java) { client.document() }
        val edit = Edit(Snapshot(original, Expression(emptyList(), ""), true), Expression(listOf("新"), ""))
        assertThrows(MobilePageFailure::class.java) { client.saveExpression(edit) }
        val invalid = Edit(edit.base.copy(archived = false), Expression(emptyList(), "file:///one\ntwo"))
        assertThrows(MobilePageFailure::class.java) { client.saveExpression(invalid) }
    }

    @Test fun losingAuthorizationOnReadBackRetainsTheDenialStatus() {
        val client = MobilePersonaEditorData(id, path) { _, method, _, key ->
            if (method == "PUT") receipt(key) else throw MobilePageFailure("请检查授权。", 403)
        }
        val denied = assertThrows(MobilePageFailure::class.java) {
            client.saveDocument(Edit(Snapshot(original, "原始内容"), "本次编辑"))
        }
        assertEquals(403, denied.status)
    }

    @Test fun primaryAgentShowsOnlyTheBoundRoleSummaries() {
        val client = MobilePersonaEditorData(id, path) { url, method, _, _ ->
            assertEquals("GET", method)
            assertEquals("$path/configuration", url)
            val primary = JSONObject().put("label", "Agent").put("type", "codex")
                .put("hasSessionId", true).put("sessionName", "测试任务").put("sessionId", "opaque")
            val routes = JSONArray().put(JSONObject().put("id", "s").put("name", "电脑").put("primaryAgent", primary))
                .put(JSONObject.NULL).put(JSONObject().put("id", "u"))
            envelope(role().put("routes", routes))
        }
        assertEquals(listOf(MobilePersonaEditorData.Agent("电脑", "Agent", "codex", "测试任务", true),
            MobilePersonaEditorData.Agent("u", "", "", "", false)), client.agents())
    }

    @Test fun connectorStatusesBelongToThisWorkerAndRoleAndComeFromTheMobileProjection() {
        val client = MobilePersonaEditorData(id, path) { url, method, _, _ ->
            assertEquals("GET", method)
            assertEquals("/api/rabi/instances/a%3Ab/routes?presentation=mobile", url)
            fun row() = JSONObject().put("name", "本机路线").put("agentRoleId", id).put("ownerWorkerId", "pc")
                .put("adapterStates", JSONArray().put(JSONObject.NULL)
                    .put(JSONObject().put("type", "qq").put("label", "QQ").put("summary", "等待连接")))
            val rows = JSONArray().put(row().put("personaSourceWorkerId", "peer")).put(row().put("agentRoleDeviceId", "peer"))
                .put(row().put("agentRoleId", "other"))
                .put(row().put("ownerWorkerId", "other")).put(row().put("isPersonaOnly", true)).put(row())
            envelope(JSONObject().put("routes", rows))
        }
        assertEquals(listOf(MobilePersonaEditorData.Route("本机路线", listOf(
            MobilePersonaEditorData.Connector("QQ", "等待连接")))), client.routes("pc", "a:b"))
    }

    @Test fun voiceSummarySelectsAnExactRoleAndNeverUsesAnotherVoice() {
        val profiles = JSONArray().put(JSONObject().put("id", "other").put("instructions", "irrelevant"))
        val client = MobilePersonaEditorData(id, path) { url, method, _, _ ->
            assertEquals("GET", method)
            assertEquals("/api/speech/personas", url)
            envelope(JSONObject().put("personas", profiles))
        }
        assertNull(client.voice())
        profiles.put(JSONObject().put("id", id).put("voiceReady", true).put("speed", 0.9)
            .put("voiceStyleSummary", "清晰").put("voiceId", "opaque"))
        assertEquals(MobilePersonaEditorData.Voice(true, "", "", 0.9, "清晰"), client.voice())
    }

    @Test fun unresolvedSaveRequiresComparisonAndReusesTheOriginalKeyOnlyForAnIdenticalEdit() {
        val before = Snapshot(original, "original")
        val session = Session(before)
        val edit = session.begin("first")
        assertTrue(session.needsCheck)
        assertThrows(IllegalStateException::class.java) { session.begin("first") }
        session.accept(before)
        assertEquals(edit.operationId, session.begin("first").operationId)
        session.accept(before)
        assertNotEquals(edit.operationId, session.begin("second").operationId)
        session.accept(Snapshot(next, "second"))
        assertFalse(session.needsCheck)
        val nextEdit = session.begin("first")
        assertEquals(next, nextEdit.base.revision)
        assertNotEquals(edit.operationId, nextEdit.operationId)
    }

    @Test fun keepingALocalDraftAfterComparisonPreservesTheOtherComputersEdits() {
        val before = Expression(listOf("旧"), "file:///before")
        val latest = before.copy(styleUrl = "file:///changed")
        val draft = before.copy(words = listOf("新"))
        assertEquals(Expression(listOf("新"), "file:///changed"), draft.rebase(before, latest))
        assertEquals(Expression(listOf("新"), "file:///changed"), latest.rebase(before, draft))
    }

    @Test fun stylePreviewRejectsSummariesForAnOutdatedSource() {
        val client = MobilePersonaEditorData(id, path) { url, method, _, _ ->
            assertEquals("GET", method)
            assertEquals("$path/language-style", url)
            envelope(JSONObject().put("status", "ready").put("styleSkillUrl", "file:///current")
                .put("targetLanguage", "zh-CN").put("checks", JSONArray().put(JSONObject().put("message", "示例"))))
        }
        assertEquals(listOf("示例"), client.style("file:///current").checks)
        assertEquals(412, assertThrows(MobilePageFailure::class.java) { client.style("file:///old") }.status)
    }
}
