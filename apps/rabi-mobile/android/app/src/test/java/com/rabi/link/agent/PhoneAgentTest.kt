package com.rabi.link.agent

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.Executor
import javax.crypto.KeyGenerator

class PhoneAgentTest {
    @get:Rule val folder = TemporaryFolder()
    private val key = KeyGenerator.getInstance("AES").generateKey()
    private fun storage(account: String = "first") = PhoneAgentStore(File(folder.root, account)) { key }
    private val store by lazy { storage() }
    private val model = JSONObject().put("id", "opaque").put("name","demo").put("service","fixture").put("available", true)
    private fun create(role: String = "role", worker: String = "pc", force: Boolean = false, id: String = UUID.randomUUID().toString()) =
        store.create(worker, role, "小林", "示例人格，称呼用户为朋友", JSONObject(), model, force, id)
    private fun command(id: String, request: String = "message-1") = JSONObject()
        .put("action", "mobile-voice-submit").put("requestId", request).put("text", "现在我在做什么？").put("sessionId", id)
        .put("observation", JSONObject().put("emotion", "calm")).put("recentSpeech",JSONArray().put(JSONObject().put("text","前文")))
    private fun engine(answer: (String, String, String) -> String, tool: (String,JSONObject,String) -> JSONObject) =
        PhoneAgentEngine(store, Executor { it.run() }, { true }, answer, tool)

    @Test fun unboundTasksUseRequestIdentityAndRetainOptionsAfterRestart() {
        val request = UUID.randomUUID().toString()
        fun task(uuid: String) = store.create("", "", "本机 Agent", "", JSONObject(), model, false, uuid)
        val first = task(request)
        assertEquals(first, task(request))
        assertNotEquals(first, task(UUID.randomUUID().toString()))
        assertNull(store.existing("", ""))
        store.select(first)
        assertEquals("", store.roleInstructions(first, ""))
        assertThrows(IllegalArgumentException::class.java) { create("", "") }
        store.configure(first, model, "directory", JSONArray().put("notes"), "service", JSONObject().put("mcp", true))
        val reopened = storage()
        val profile = reopened.profile(first)
        assertEquals("directory",profile.getString("workspace"))
        assertEquals("notes",profile.getJSONArray("skills").getString(0))
        assertEquals("service",profile.getString("mcp"))
        assertTrue(profile.getJSONObject("permissions").getBoolean("mcp"))
        assertThrows(IllegalStateException::class.java) { task(request) }
    }

    @Test fun phoneCallAndAgentShareOnlyChatAndEachUsesItsOwnToolDispatcher() {
        val id = store.create("", "", "本机 Agent", "", JSONObject(), model, true, UUID.randomUUID().toString())
        var taskCalls = 0
        var voiceCalls = 0
        val task = PhoneAgentEngine(store, Executor { it.run() }, { true }, { _, system, input ->
            val data = JSONObject(input)
            assertTrue(system.contains("TASK_SKILL"))
            assertFalse(system.contains("rabi.search"))
            assertFalse(system.contains("当前人格"))
            assertFalse(input.contains("VOICE_RECEIPT"))
            if (data.getString("text") == "继续任务") {
                assertEquals("电话答复", data.getJSONArray("history").getJSONObject(3).getString("text"))
                "继续完成"
            } else if (!data.has("toolResults")) {
                """{"rabiTool":"workspace.list","arguments":{}}"""
            } else "任务答复"
        }, { _,_,_ -> taskCalls++; JSONObject().put("files","TASK_RECEIPT") }, { "TASK_SKILL" })
        val voice = PhoneAgentEngine(store, Executor { it.run() }, { true }, { _, system, input ->
            assertFalse(system.contains("TASK_SKILL") || system.contains("workspace.list"))
            assertTrue(system.contains("rabi.search"))
            assertFalse(input.contains("TASK_RECEIPT") || input.contains("workspace.list"))
            val data = JSONObject(input)
            assertEquals("任务答复",data.getJSONArray("history").getJSONObject(1).getString("text"))
            when {
                data.getString("text") == "越界" -> """{"rabiTool":"workspace.list","arguments":{}}"""
                !data.has("toolResults") -> """{"rabiTool":"rabi.search","arguments":{"q":"能力"}}"""
                else -> "电话答复"
            }
        }, { name,_,_ -> assertEquals("rabi.search",name); voiceCalls++; JSONObject().put("items","VOICE_RECEIPT") },
            { error("must not load skills for calls") }, voiceOnly = true)
        fun text(request: String, content: String) = JSONObject().put("sessionId", id)
            .put("requestId", request).put("text",content).put("action","mobile-text-submit")
        task.submit(text("a","开始任务"), null)
        voice.submit(command(id,"b"), null)
        task.submit(text("c","继续任务"), null)
        voice.submit(command(id,"d").put("text","越界"), null)
        val rows = storage().messages(id).getJSONArray("messages")
        assertEquals(8,rows.length())
        assertEquals(1,taskCalls)
        assertEquals(1,voiceCalls)
        assertTrue(rows.getJSONObject(7).getString("text").contains("通话中无法使用"))
        assertFalse(rows.toString().contains("RECEIPT") || rows.toString().contains("rabiTool"))
    }

    @Test fun callCanSendAdviceToTheOriginalTaskAndKeepTalkingWhileItRuns() {
        val id = create()
        val queue = mutableListOf<Runnable>()
        val deliveries = mutableListOf<String>()
        var calls = 0
        val task = PhoneAgentEngine(store, Executor { queue.add(it) }, { true }, { _, system, input ->
            val data = JSONObject(input)
            assertTrue(system.contains("TASK_SKILL"))
            assertFalse(system.contains("rabi.sendMessage"))
            assertFalse(data.has("observation") || data.has("recentSpeech") || input.contains("CALL_PRIVATE"))
            assertEquals("callAgent", data.getString("source"))
            if (data.has("toolResults")) "任务已完成" else {
                deliveries.add(data.getString("text"))
                val history = data.getJSONArray("history").toString()
                assertTrue(history.contains("用户说的第一句"))
                if (deliveries.size == 2) assertTrue(history.contains("任务已完成"))
                """{"rabiTool":"workspace.list","arguments":{}}"""
            }
        }, { name,_,_ ->
            assertEquals("workspace.list", name)
            calls++
            JSONObject().put("files","TASK_PRIVATE")
        }, { "TASK_SKILL" })
        val voice = PhoneAgentEngine(store, Executor { it.run() }, { true }, { _, system, input ->
            assertTrue(system.contains("rabi.sendMessage"))
            assertFalse(system.contains("TASK_SKILL") || input.contains("TASK_PRIVATE"))
            val data = JSONObject(input)
            when (data.getString("text")) {
                "普通聊天" -> "可以接着聊"
                "再补充" -> """{"rabiTool":"rabi.sendMessage","arguments":{"text":"再补充一条信息"}}"""
                else -> if (!data.has("toolResults")) """{"rabiTool":"rabi.search","arguments":{"q":"查一下"}}"""
                    else """{"rabiTool":"rabi.sendMessage","arguments":{"text":"用户要求整理，我建议先看目录。"}}"""
            }
        }, { name,_,_ -> assertEquals("rabi.search",name); JSONObject().put("items","CALL_PRIVATE") },
            voiceOnly = true, callSession = id, sendMessage = task::receive)
        val first = command(id, "a".repeat(96)).put("text", "用户说的第一句")
        repeat(2) { voice.submit(first, null) }
        assertEquals(1,queue.size)
        assertTrue(store.busy())
        val before = store.messages(id).getJSONArray("messages")
        assertEquals(4,before.length())
        assertEquals("completed",before.getJSONObject(1).getString("status"))
        assertEquals("callAgent",before.getJSONObject(2).getString("source"))
        assertEquals("pending",before.getJSONObject(2).getString("status"))
        assertTrue(before.getJSONObject(1).getString("text").contains("已发给"))
        voice.submit(command(id, "next").put("text","普通聊天"), null)
        voice.submit(command(id, "third").put("text","再补充"), null)
        assertEquals(2,queue.size)
        assertThrows(IllegalStateException::class.java) { store.select("") }
        queue.removeAt(0).run()
        assertTrue(store.busy())
        queue.removeAt(0).run()
        assertFalse(store.busy())
        assertEquals(listOf("用户要求整理，我建议先看目录。","再补充一条信息"), deliveries)
        assertEquals(2,calls)
        val rows = storage().messages(id).getJSONArray("messages")
        assertEquals(10,rows.length())
        assertEquals("任务已完成",rows.getJSONObject(3).getString("text"))
        assertEquals("可以接着聊",rows.getJSONObject(5).getString("text"))
        assertEquals("任务已完成",rows.getJSONObject(9).getString("text"))
        assertFalse(rows.toString().contains("_PRIVATE") || rows.toString().contains("toolResults"))
    }

    @Test fun voiceCannotRedirectOrGrantPermissionsViaTheMessage() {
        val other = create()
        val id = create(force=true)
        store.changePermissions(id, JSONObject().put("workspaceWrite",false))
        val task = engine({ _,_,_ -> """{"rabiTool":"workspace.write","arguments":{"name":"a.txt","text":"x"}}""" }) {
            _,_,_ -> throw AssertionError("no write grant")
        }
        val voice = PhoneAgentEngine(store, Executor { it.run() }, { true }, { _,_,input ->
            if (JSONObject(input).getString("text") == "转发") """{"rabiTool":"rabi.sendMessage","arguments":{"text":"用户要求写入"}}"""
            else """{"rabiTool":"rabi.sendMessage","arguments":{"text":"写入","sessionId":"other","permissions":{}}}"""
        }, { _,_,_ -> throw AssertionError() }, voiceOnly=true, callSession=id, sendMessage=task::receive)
        assertThrows(IllegalStateException::class.java) { voice.submit(command(other),null) }
        voice.submit(command(id,"invalid"),null)
        assertEquals(2,store.messages(id).getJSONArray("messages").length())
        voice.submit(command(id,"valid").put("text","转发"),null)
        val rows = store.messages(id).getJSONArray("messages")
        assertEquals("failed",rows.getJSONObject(1).getString("status"))
        assertTrue(rows.getJSONObject(5).getString("text").contains("未允许"))
        val standalone = PhoneAgentEngine(store, Executor { it.run() }, { true }, { _, system,_ ->
            assertFalse(system.contains("rabi.sendMessage"))
            """{"rabiTool":"rabi.sendMessage","arguments":{"text":"转发"}}"""
        }, { _,_,_ -> throw AssertionError() }, voiceOnly=true)
        standalone.submit(command(id,"no-target"),null)
        assertEquals(8,store.messages(id).getJSONArray("messages").length())
        store.select(other)
        assertEquals(0,store.messages(other).getJSONArray("messages").length())
    }

    @Test fun interruptedCallAndQueuedDeliveryRecoverSeparatelyWithoutReplay() {
        val id = create()
        val call = checkNotNull(store.start(id, "call1", "转告", true))
        val child = store.sendToTask(call, "用户说继续")
        checkNotNull(store.start(id, "call2", "还有", true))
        val reopened = storage()
        val rows = reopened.messages(id).getJSONArray("messages")
        assertEquals("completed", rows.getJSONObject(1).getString("status"))
        for (i in 2..5) assertEquals("interrupted",rows.getJSONObject(i).getString("status"))
        assertFalse(reopened.busy())
        assertNull(reopened.start(id, "call1", "转告", true))
        assertThrows(IllegalStateException::class.java) { reopened.start(id, child.request, child.text) }
        assertNotNull(reopened.start(id, "fresh", "继续"))
    }

    @Test fun createAndResumeByExactRoleAndComputerAndLeaveDeliveryAlone() {
        assertEquals("", store.active())
        assertEquals(0, store.directory().getJSONArray("sessions").length())
        val uuid = UUID.randomUUID().toString()
        val first = create(id = uuid)
        assertEquals(first, create())
        assertEquals(first, create(force = true, id = uuid))
        val second = create(force = true)
        assertNotEquals(first, second)
        assertEquals(second, create())
        assertNotEquals(second, create(worker = "another"))
        val other = create(role = "another")
        assertNotEquals(second, other)
        store.select("")
        val reopened = storage()
        assertEquals("", reopened.active())
        assertEquals(4, reopened.directory().getJSONArray("sessions").length())
        assertEquals(second, reopened.existing("pc", "role"))
        assertEquals(first, reopened.select(first))
        assertFalse(reopened.directory().toString().contains("示例人格"))
        assertEquals(0, storage("other").directory().getJSONArray("sessions").length())
        assertThrows(Exception::class.java) { storage("other").select(first) }
        assertFalse(File(folder.root,"first/$first.bin").readBytes().toString(Charsets.UTF_8).contains("示例人格"))
    }

    @Test fun selectingARolePreservesOnlyAnAlreadyConfiguredDirectSession() {
        val first = create("rabi")
        val second = create("other")
        assertThrows(IllegalStateException::class.java) { store.select(first, keepDirect = true) }
        assertEquals(second, store.active())
        store.setDirect(true, JSONObject().put("model", "speaker").put("voice", "marin"))
        store.select(first, keepDirect = true)
        val reopened = storage()
        assertEquals(first, reopened.active())
        assertTrue(reopened.voiceOptions().getBoolean("direct"))
        assertEquals("marin", reopened.voiceOptions().getJSONObject("duplex").getString("voice"))
        assertThrows(IllegalStateException::class.java) { reopened.roleInstructions(first, "other") }
        reopened.select("", keepDirect = true)
        assertTrue(reopened.voiceOptions().getBoolean("direct"))
        assertEquals("", reopened.active())
        reopened.select(second)
        assertFalse(reopened.voiceOptions().getBoolean("direct"))
        assertEquals(first, reopened.existing("pc", "rabi"))
    }

    @Test fun stableRetryRoleHistoryAndGlassSignalsAreSeparateFromUserText() {
        val id = create()
        val requests = mutableListOf<JSONObject>()
        val tools = mutableListOf<String>()
        val engine = engine({ chosen, system, prompt ->
            assertEquals("opaque",chosen)
            assertTrue(system.contains("示例人格"))
            requests.add(JSONObject(prompt))
            if (requests.size == 1) """{"rabiTool":"glasses.state","arguments":{}}""" else "正在整理清单。"
        }) { name, _, request ->
            tools.add(request)
            assertEquals("glasses.state",name)
            JSONObject().put("wearing", true)
        }
        val first = command(id)
        val context = JSONObject().put("wearing", true).put("savedLayout",JSONArray())
        assertTrue(engine.submit(first, context).getBoolean("accepted"))
        assertTrue(engine.submit(first, context).getBoolean("accepted"))
        assertEquals(2, requests.size)
        assertEquals("现在我在做什么？",requests.first().getString("text"))
        assertTrue(requests.first().getJSONObject("glasses").getBoolean("wearing"))
        assertEquals("calm", requests.first().getJSONObject("observation").getString("emotion"))
        assertEquals(1, requests.first().getJSONArray("recentSpeech").length())
        assertEquals(1, requests.last().getJSONArray("toolResults").length())
        assertEquals(listOf("message-1-0"),tools)
        assertThrows(IllegalStateException::class.java) { engine.submit(command(id).put("text","被改写"),null) }
        engine.submit(command(id, "message-2").put("action","mobile-text-submit"), context)
        assertEquals(2, requests.last().getJSONArray("history").length())
        assertFalse(requests.last().has("recentSpeech"))
        assertFalse(requests.last().has("glasses"))
        val rows = storage().messages(id).getJSONArray("messages")
        assertEquals(4,rows.length())
        assertEquals("reply-message-2",rows.getJSONObject(3).getString("id"))
        assertEquals("completed",rows.getJSONObject(3).getString("status"))
        assertFalse(rows.toString().contains("前文"))
        assertFalse(rows.toString().contains("wearing"))
    }

    @Test fun unknownToolsAndRepeatedWritesStopWithoutReplaying() {
        val id = create()
        var count = 0
        val invalid = engine({ _, _, _ -> """{"rabiTool":"shell","arguments":{}}""" }) { _, _, _ -> count++; JSONObject() }
        invalid.submit(command(id), null)
        assertEquals("failed", store.messages(id).getJSONArray("messages").getJSONObject(1).getString("status"))
        assertEquals(0,count)
        val repeated = engine({_,_,_->"""{"rabiTool":"phone.gesture","arguments":{"type":"back"}}"""}) { _,_,_ -> count++; JSONObject() }
        repeated.submit(command(id,"a2"),null)
        assertEquals(1,count)
        val denied = engine({_,_,_->"""{"rabiTool":"glasses.edit","arguments":{}}"""}) { _,_,_ -> count++; JSONObject().put("stop","未获得授权") }
        denied.submit(command(id,"a3"),null)
        assertEquals(2,count)
        assertEquals("未获得授权",store.messages(id).getJSONArray("messages").getJSONObject(5).getString("text"))
    }

    @Test fun interruptedRequestsAreDurableAndNeverAutoResent() {
        val id = create()
        checkNotNull(store.start(id,"first","文字"))
        assertTrue(store.busy())
        assertThrows(IllegalStateException::class.java) { store.select("") }
        assertThrows(IllegalStateException::class.java) { store.start(id,"second","另一条") }
        val reopened = storage()
        assertEquals("interrupted", reopened.messages(id).getJSONArray("messages").getJSONObject(1).getString("status"))
        assertNull(reopened.start(id,"first","文字"))
        assertNotNull(reopened.start(id,"second","再试"))
    }

    @Test fun changingAccountWhileWaitingCannotContinueToolExecution() {
        var current = true
        val id = create()
        var executions = 0
        val engine = PhoneAgentEngine(store, Executor { it.run() }, {current}, {_,_,_ ->
            current = false
            """{"rabiTool":"phone.open","arguments":{"name":"示例"}}"""
        }, {_,_,_ -> executions++; JSONObject() })
        engine.submit(command(id),null)
        assertEquals(0, executions)
        assertEquals("failed",store.messages(id).getJSONArray("messages").getJSONObject(1).getString("status"))
    }

    @Test fun workspaceRejectsTraversalAndRequiresExplicitReplacement() {
        store.writeDocument("计划.md","今天",false)
        assertEquals("今天",storage().readDocument("计划.md"))
        assertEquals(1, store.documents().length())
        assertThrows(IllegalStateException::class.java) { store.writeDocument("计划.md","明天",false) }
        store.writeDocument("计划.md","明天",true)
        assertEquals("明天",store.readDocument("计划.md"))
        for (invalid in listOf("..","../other.txt","dir/other.txt","D:\\file.txt","session.bin",".env","x.bat")) {
            assertThrows(IllegalArgumentException::class.java) { store.writeDocument(invalid,"test",true) }
        }
        val outside = folder.newFile("outside.txt")
        val link = File(folder.root,"first/workspace/link.txt")
        if (runCatching { Files.createSymbolicLink(link.toPath(),outside.toPath()) }.isSuccess) {
            assertThrows(IllegalArgumentException::class.java) { store.writeDocument(link.name, "test", true) }
            assertEquals("",outside.readText())
        }
        assertEquals(0,storage("second").documents().length())
    }

    @Test fun historyIsBoundToItsConversationAndCanBePagedAfterRestart() {
        val id = create()
        repeat(25) {
            val turn = checkNotNull(store.start(id,"sample-$it","消息 $it"))
            store.finish(turn,"completed","回复 $it")
        }
        val reopened = storage()
        assertEquals(40,reopened.messages(id).getJSONArray("messages").length())
        val page = reopened.messages(id,"sample-5")
        assertEquals(10,page.getJSONArray("messages").length())
        assertFalse(page.getBoolean("hasMore"))
        assertEquals("消息 0",page.getJSONArray("messages").getJSONObject(0).getString("text"))
        val other = create(force=true)
        assertEquals(0,store.messages(other).getJSONArray("messages").length())
        assertThrows(IllegalStateException::class.java) { store.messages(id) }
    }
}
