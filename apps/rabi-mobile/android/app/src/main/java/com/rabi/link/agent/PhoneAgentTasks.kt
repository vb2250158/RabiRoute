package com.rabi.link.agent

import android.app.Activity
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.RabiPcHistory
import com.rabi.link.models.PhoneModelStore
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONArray
import org.json.JSONObject

/** Private task-page bridge. Computer access is optional and only used for explicit persona imports. */
internal class PhoneAgentTasks(
    activity: Activity,
    private val current: () -> Boolean,
    private val foreground: () -> Boolean
) {
    private val app = activity.applicationContext
    private val relay = RabiLinkRelaySettings.load(app)
    private val sessions = PhoneAgentController.storage(app)
    private val models = PhoneModelStore(app)
    internal val workspace = PhoneAgentWorkspace(app, sessions)
    private val mcp = PhoneAgentMcp { PhoneAgentController.storage(app) }
    internal val tools = PhoneAgentTools(activity, sessions, workspace, mcp, current, foreground)
    private val engine = PhoneAgentEngine(sessions, PhoneAgentController.runner, current, models::runAgent,
        { name, args, id ->
            // After hangup, present any pending approval on the original task page.
            val owner = if (foreground()) tools else PhoneAgentActivity.visibleTools(sessions.active()) ?: tools
            owner.call(name, args, id)
        }, ::instructions)
    private val sources = mutableMapOf<Pair<String,String>, Pair<RabiLinkPc, String>>()

    fun receive(origin: PhoneAgentStore, call: PhoneAgentStore.Turn, text: String) {
        check(sessions === origin && current()) { "PHONE_AGENT_ACCOUNT_CHANGED" }
        engine.receive(call, text)
    }

    private fun instructions(id: String): String {
        val task = sessions.profile(id)
        val skills = task.getJSONArray("skills")
        return buildString {
            if (task.getString("mcp").isNotEmpty() && task.getJSONObject("permissions").getBoolean("mcp")) {
                append("\n用户已选择 MCP 服务。mcp.list 列出工具。mcp.call 传 name 和 arguments 对象，经用户确认后执行。")
            }
            for (i in 0 until skills.length()) {
                val skill = workspace.skill(task.getString("workspace"), skills.getString(i))
                require(length + skill.length <= 128 * 1024) { "所选 Skill 内容过长，请减少数量。" }
                append("\n以下是用户为本任务选择的 Skill，使用时遵守任务权限和用户要求。\n").append(skill)
            }
        }
    }

    private fun roles(): JSONObject {
        val list = JSONArray().put(JSONObject().put("id", "@phone.default").put("label", "手机助手")
            .put("worker", "").put("computer", "本机"))
        sources.clear()
        RabiPcHistory(app, relay).use { history ->
            val directory = runCatching { history.directory() }.getOrNull()
            if (directory != null && (directory.ownerAccountId.isBlank() ||
                    directory.ownerAccountId == RabiLinkRelaySettings.accountId(app))) {
                for (pc in directory.workers.filter { it.online }) {
                    check(current())
                    val available = runCatching { history.personas(pc) }.getOrNull() ?: continue
                    for (role in available) {
                        if (role.id in setOf(".", "..", "@phone.default") || role.id.length > 128) continue
                        sources[pc.id to role.id] = pc to role.name
                        list.put(JSONObject().put("id",role.id).put("label",role.name)
                            .put("worker",pc.id).put("computer",pc.name))
                    }
                }
            }
        }
        return JSONObject().put("roles", list)
    }

    private fun persona(worker: String, role: String): Pair<String,String> {
        if (worker.isEmpty() && role.isEmpty()) return "本机 Agent" to ""
        if (worker.isEmpty() && role == "@phone.default")
            return "手机助手" to "你是用户选择的手机助手，帮助用户整理资料和完成任务。"
        val (pc, name) = sources[worker to role] ?: error("PHONE_AGENT_ROLE_CHANGED")
        val response = RabiManagerHttpTransport(app).use { transport ->
            transport.request(relay.baseUrl, relay.token, pc, "GET",
                RabiPcHistory.rolePath(role,"persona-document?file=persona.md"), emptyMap(), ByteArray(0))
        }
        check(response.statusCode == 200 && response.headers.entries.any {
            it.key.equals("content-type", true) && it.value.startsWith("text/markdown", true)
        }) { "PHONE_AGENT_ROLE_CHANGED" }
        val text = String(response.body, Charsets.UTF_8)
        check(text.isNotBlank() && text.length <= 256 * 1024) { "PHONE_AGENT_ROLE_CHANGED" }
        return name to text
    }

    private fun JSONArray.hasId(id: String) = (0 until length()).any { getJSONObject(it).getString("id") == id }

    private fun options(body: JSONObject, create: Boolean): JSONObject {
        val models = models.agentModels()
        val model = (0 until models.length()).map(models::getJSONObject).singleOrNull {
            it.getString("id") == body.getString("model") && it.getBoolean("available")
        } ?: error("PHONE_AGENT_MODEL_MISSING")
        val directory = body.optString("workspace")
        val skills = body.getJSONArray("skills")
        val service = body.optString("mcp")
        val permissions = body.getJSONObject("permissions")
        if (directory.isNotEmpty()) require(workspace.directories().hasId(directory)) { "请重新选择工作目录。" }
        if (skills.length() > 0) {
            val available = workspace.skills(directory)
            val unique = mutableSetOf<String>()
            for (i in 0 until skills.length()) {
                val key = skills.getString(i)
                require(available.hasId(key) && unique.add(key)) { "请重新选择工作目录里的 Skill。" }
            }
        }
        if (service.isNotEmpty()) require(mcp.services().hasId(service)) { "请重新选择 MCP 服务。" }
        val id = if (create) {
            val role = body.optString("role")
            val worker = body.optString("worker")
            val (name, prompt) = persona(worker, role)
            check(current() && foreground())
            sessions.create(worker, role, name, prompt, JSONObject(), model, true,
                body.getString("requestId"), permissions, directory, skills, service)
        } else {
            check(current() && foreground())
            body.getString("sessionId").also {
                sessions.configure(it, model, directory, skills, service, permissions)
            }
        }
        return sessions.profile(id)
    }

    fun request(action: String, body: JSONObject): JSONObject {
        check(current() && foreground()) { "PHONE_AGENT_NOT_VISIBLE" }
        val session = body.optString("sessionId")
        val directory = body.optString("workspace")
        return when (action) {
            "info" -> sessions.activityDirectory().apply {
                put("models", models.agentModels())
                put("directories", runCatching { workspace.directories() }.getOrElse { JSONArray() })
                put("services", runCatching { mcp.services() }.getOrElse { JSONArray() })
                put("permissions", PhoneAgentPermissions.resolve(null))
            }
            "roles" -> roles()
            "select" -> {
                require(session.isNotBlank())
                if (sessions.active() != session) sessions.select(session)
                sessions.profile(session)
            }
            "create", "configure" -> options(body, action == "create")
            "messages" -> sessions.messages(session, body.optString("before"))
            "submit" -> {
                val text = body.getString("text")
                require(text.length in 1..12_000)
                engine.submit(JSONObject().put("sessionId", session).put("text", text)
                    .put("action", "mobile-text-submit").put("requestId", body.getString("requestId")), null)
            }
            "skills" -> JSONObject().put("skills", workspace.skills(directory))
            "saveSkill" -> workspace.saveSkill(directory,body.getString("name"),body.getString("text"))
            "files" -> JSONObject().put("files", workspace.documents(directory))
            "file" -> JSONObject().put("text", workspace.readDocument(directory,body.getString("name")))
            "saveMcp" -> mcp.save(body.apply { remove("id") })
            "probeMcp" -> JSONObject().put("tools", mcp.probe(body.getString("id")))
            "removeMcp" -> synchronized(sessions) {
                val id = body.getString("id")
                val rows = sessions.directory().getJSONArray("sessions")
                require((0 until rows.length()).none { rows.getJSONObject(it).optString("mcp") == id }) {
                    "仍有任务在使用这个 MCP 服务，请先在会话设置中取消选择。"
                }
                mcp.remove(id)
                JSONObject()
            }
            else -> error("MOBILE_REQUEST_INVALID")
        }
    }
}
