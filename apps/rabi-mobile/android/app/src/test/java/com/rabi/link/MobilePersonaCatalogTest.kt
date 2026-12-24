package com.rabi.link

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MobilePersonaCatalogTest {
    private fun result(data: Any) = JSONObject().put("code", 0).put("data", data)

    @Test fun onlyOpeningASkillReadsItsBodyAndMismatchedContentIsRefused() {
        val reads = mutableListOf<String>()
        val client = MobilePersonaCatalog("角色") { path, method, body, id ->
            assertEquals("GET", method)
            assertNull(body)
            assertNull(id)
            reads.add(path)
            if (path.endsWith("/skills")) result(JSONArray("""[{"id":"a /b","title":"明天","summary":"清单",
                "keywords":["出行"]},null,{"id":"a /b"},{"title":"invalid"},{"id":"test"}]"""))
            else result(JSONObject().put("id", "a /b").put("content", "技能正文"))
        }
        val catalog = client.skills()
        assertEquals(3, catalog.skipped)
        val match = catalog.items.filter { it.matches(listOf("明天", "出行")) }.single()
        assertEquals(1, reads.size)
        assertEquals("/api/roles/%E8%A7%92%E8%89%B2/skills", reads.single())
        assertEquals("技能正文", client.document(match.id))
        assertEquals(reads.first() + "/a%20%2Fb", reads.last())
        assertThrows(MobilePageFailure::class.java) { client.document("test") }
        assertThrows(IllegalArgumentException::class.java) { client.document("..") }
        assertEquals(3, reads.size)
    }

    @Test fun shortcutCatalogAndHistoryAreSeparateAndScoped() {
        val paths = mutableListOf<String>()
        val client = MobilePersonaCatalog("demo") { path, method, _, _ ->
            paths.add(path)
            assertEquals("GET", method)
            if (path.endsWith("/runs")) result(JSONObject("""{"items":[
                {"executionId":"a","shortcutId":"go","roleId":"other","state":"failed"},
                {"executionId":"b","shortcutId":"other","roleId":"demo","state":"failed"},
                {"executionId":"c","shortcutId":"go","roleId":"demo","state":"running","steps":[
                    {"action":"capture","state":"succeeded"},null]}]}"""))
            else result(JSONObject("""{"warnings":[{}],"items":[{"id":"go","title":"出门",
                "folder":["Home"],"devices":["watch"],"successCondition":"just a sample"}]}"""))
        }
        val list = client.shortcuts()
        assertEquals(1, list.skipped)
        assertTrue(list.items.single().matches(listOf("home", "watch")))
        assertEquals(listOf("/api/roles/demo/shortcuts"), paths)
        val run = client.history("go").single()
        assertEquals("/api/roles/demo/shortcuts/go/runs", paths.last())
        assertEquals("c", run.id)
        assertEquals(listOf("capture · 成功"), run.steps)
    }

    @Test fun partialRuleUpdatesCarryTheObservedRevisionAndRereadOnlyThatCollection() {
        var changed = false
        val methods = mutableListOf<String>()
        val client = MobilePersonaCatalog("demo") { path, method, body, operation ->
            methods.add(method)
            if (method == "PATCH") {
                assertEquals("/api/roles/demo/automation-rules/a%2Fb", path)
                assertEquals("v1", body!!.getString("expectedRevision"))
                assertEquals("""{"enabled":false}""", body.getJSONObject("patch").toString())
                assertFalse(operation.isNullOrBlank())
                changed = true
                result(JSONObject("""{"roleId":"demo","rule":{"id":"a/b","enabled":false}}"""))
                    .put("operationId", operation).put("state", "committed")
            } else {
                assertEquals("/api/roles/demo/automation-rules", path)
                result(JSONObject("""{"roleId":"demo","revision":"${if (changed) "v2" else "v1"}","rules":[
                    {"id":"a/b","name":"备忘","enabled":${!changed},"trigger":{"type":"message"},"action":{"type":"record_history"}},
                    {"id":"malformed"}]}"""))
            }
        }
        val previous = client.automations()
        assertEquals(1, previous.skipped)
        assertEquals("已启用", previous.items.single().tags)
        val saved = client.toggleRule(previous.items.single(), previous.revision)
        assertEquals("已停用", saved.items.single().tags)
        assertEquals("v2", saved.revision)
        assertEquals(listOf("GET", "PATCH", "GET"), methods)
    }

    @Test fun wrongRuleReceiptCannotClaimSuccessOrRetryTheWrite() {
        var writes = 0
        val client = MobilePersonaCatalog("demo") { _, method, _, _ ->
            if (method == "GET") result(JSONObject("""{"roleId":"demo","revision":"r1",
                "rules":[{"id":"a","trigger":{"type":"message"},"action":{"type":"record_history"}}]}"""))
            else {
                writes++
                result(JSONObject("""{"roleId":"demo","rule":{"id":"a","enabled":false}}"""))
                    .put("operationId", "foreign").put("state", "committed")
            }
        }
        val list = client.automations()
        val failure = assertThrows(MobilePageFailure::class.java) {
            client.toggleRule(list.items.single(), list.revision)
        }
        assertTrue(failure.uncertain)
        assertEquals(1, writes)
    }

    @Test fun petUsesOnlyChangedFieldAndDoesNotFetchTheAnimationLibraryBeforeOpeningIt() {
        val calls = mutableListOf<String>()
        var visible = false
        val client = MobilePersonaCatalog("demo") { path, method, body, operation ->
            calls.add("$method $path")
            if (method == "PATCH") {
                assertEquals(setOf("personaId", "enabled"), body!!.keySet())
                assertEquals("demo", body.getString("personaId"))
                assertFalse(operation.isNullOrBlank())
                visible = body.getBoolean("enabled")
            }
            if (path.endsWith("/library")) result(JSONObject("""{"personaId":"demo","exists":true,
                "states":{"wave":{"name":"招手"}}}"""))
            else result(JSONObject("""{"personaId":"demo","binding":{"enabled":$visible,"unrelated":true}}"""))
        }
        val first = client.pet()
        assertFalse(first.options.single().enabled)
        assertTrue(client.togglePet(first.options.single()).options.single().enabled)
        assertEquals(listOf("GET", "PATCH", "GET"), calls.map { it.substringBefore(' ') })
        assertTrue(calls.none { it.contains("library") })
        assertEquals(listOf("招手"), client.animations())
        assertEquals("GET /api/desktop-pet/roles/demo/library", calls.last())
    }

    @Test fun foreignRoleCannotSupplyControls() {
        val client = MobilePersonaCatalog("demo") { _, _, _, _ ->
            result(JSONObject("""{"roleId":"other","personaId":"other","binding":{},"revision":"v1","rules":[]}"""))
        }
        assertThrows(MobilePageFailure::class.java) { client.automations() }
        assertThrows(MobilePageFailure::class.java) { client.pet() }
    }
}
