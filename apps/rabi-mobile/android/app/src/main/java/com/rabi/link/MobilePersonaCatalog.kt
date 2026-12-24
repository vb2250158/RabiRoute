package com.rabi.link

import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.CancellationException

/** Read each collection independently. Skill documents and execution receipts are opened on demand. */
internal class MobilePersonaCatalog(
    private val role: String,
    private val request: (String, String, JSONObject?, String?) -> JSONObject
) {
    private val rolePath = "/api/roles/" + segment(role)
    private val petPath = "/api/desktop-pet/roles/" + segment(role)
    private fun get(path: String) = request(path, "GET", null, null)

    data class Entry(val id: String, val title: String, val summary: String, val tags: String,
                     val raw: JSONObject) {
        private val index = listOf(id, title, summary, tags).joinToString(" ").lowercase()
        fun matches(words: List<String>) = words.all { it in index }
    }
    data class Catalog(val items: List<Entry>, val skipped: Int, val revision: String = "")
    data class Option(val key: String, val label: String, val enabled: Boolean)
    data class Pet(val pack: String, val options: List<Option>)
    data class Execution(val id: String, val state: String, val started: Long, val steps: List<String>)

    private fun JSONObject.forRole(field: String = "roleId"): JSONObject {
        if (opt(field) != role) throw MobilePageFailure("角色已变化，请返回后重新打开。")
        return this
    }

    private fun catalog(array: JSONArray, skipped: Int = 0, revision: String = "",
                        map: (String, JSONObject) -> Entry?): Catalog {
        val ids = hashSetOf<String>()
        val rows = (0 until array.length()).mapNotNull { i ->
            val item = array.optJSONObject(i) ?: return@mapNotNull null
            val id = item.text("id").takeIf { it.isNotBlank() && it !in setOf(".", "..") } ?: return@mapNotNull null
            val entry = map(id, item) ?: return@mapNotNull null
            entry.takeIf { ids.add(id) }
        }
        return Catalog(rows, skipped + array.length() - rows.size, revision)
    }

    fun skills(): Catalog = catalog(get("$rolePath/skills").getJSONArray("data")) { id, item ->
        Entry(id, item.text("title").ifBlank { id }, item.text("summary"), item.labels("keywords"), item)
    }

    fun document(id: String): String {
        val data = get("$rolePath/skills/" + segment(id)).getJSONObject("data")
        if (data.opt("id") != id || data.opt("content") !is String) throw MobilePageFailure("技能已变化，请刷新目录。")
        return data.getString("content")
    }

    fun shortcuts(): Catalog {
        val data = get("$rolePath/shortcuts").getJSONObject("data")
        return catalog(data.getJSONArray("items"), data.optJSONArray("warnings")?.length() ?: 0) { id, item ->
            val labels = listOf(item.labels("folder"), item.text("app"), item.text("game"),
                item.labels("devices"), item.labels("tags")).filter(String::isNotBlank)
            Entry(id, item.text("title").ifBlank { id }, item.text("description").ifBlank { item.text("successCondition") },
                labels.joinToString(" · "), item)
        }
    }

    private fun executions(id: String) = "$rolePath/shortcuts/" + segment(id) + "/runs"

    fun history(id: String): List<Execution> {
        val runs = get(executions(id)).getJSONObject("data").getJSONArray("items")
        return (0 until runs.length()).mapNotNull { index ->
            val item = runs.optJSONObject(index) ?: return@mapNotNull null
            if (item.opt("roleId") != role || item.opt("shortcutId") != id || item.text("executionId").isBlank())
                return@mapNotNull null
            val steps = item.optJSONArray("steps")
            Execution(item.text("executionId"), item.text("state"), item.optLong("startedAt"),
                (0 until (steps?.length() ?: 0)).mapNotNull step@{ i ->
                    val step = steps?.optJSONObject(i) ?: return@step null
                    step.text("label").ifBlank { step.text("action") }.ifBlank { step.text("id") } +
                        " · " + runState(step.text("state"))
                })
        }
    }

    fun automations(): Catalog {
        val data = get("$rolePath/automation-rules").getJSONObject("data").forRole()
        return catalog(data.getJSONArray("rules"), data.optJSONArray("warnings")?.length() ?: 0,
            data.getString("revision")) { id, item ->
            val trigger = item.optJSONObject("trigger") ?: return@catalog null
            val action = item.optJSONObject("action") ?: return@catalog null
            val whenText = when (trigger.text("type")) {
                "message" -> "收到消息"
                "schedule" -> {
                    val schedule = trigger.optJSONObject("schedule")
                    when (schedule?.text("type")) {
                        "daily_time" -> "每天 " + schedule.labels("timeOfDays").ifBlank { schedule.text("timeOfDay") }
                        "interval" -> "每 ${schedule.optLong("intervalSeconds")} 秒"
                        "once_at" -> schedule.text("onceAt")
                        else -> "定时"
                    }
                }
                else -> trigger.text("type")
            }
            val actionText = when (action.text("type")) {
                "deliver_agent" -> "交给 Agent"
                "record_history" -> "记录消息"
                "run_script" -> "运行脚本"
                "run_workflow" -> "运行工作流"
                else -> action.text("type")
            }
            Entry(id, item.text("name").ifBlank { id }, "$whenText · $actionText",
                if (item.optBoolean("enabled", true)) "已启用" else "已停用", item)
        }
    }

    fun toggleRule(entry: Entry, revision: String): Catalog {
        val enabled = !entry.raw.optBoolean("enabled", true)
        val operation = UUID.randomUUID().toString()
        val change = JSONObject().put("expectedRevision", revision).put("patch", JSONObject().put("enabled", enabled))
        val envelope = request("$rolePath/automation-rules/" + segment(entry.id),
            "PATCH", change, operation)
        val data = envelope.optJSONObject("data")
        val rule = data?.optJSONObject("rule")
        if (envelope.opt("operationId") != operation || envelope.opt("state") != "committed" ||
            data?.opt("roleId") != role || rule?.opt("id") != entry.id || rule.optBoolean("enabled", true) != enabled)
            throw unconfirmed()
        return verify {
            automations().also { latest ->
                val effective = latest.items.singleOrNull { it.id == entry.id } ?: throw unconfirmed()
                if (effective.raw.optBoolean("enabled", true) != enabled) throw unconfirmed()
            }
        }
    }

    fun pet(): Pet {
        val binding = get(petPath).getJSONObject("data").forRole("personaId").getJSONObject("binding")
        val options = petOptions.mapNotNull { (key, label) ->
            (binding.opt(key) as? Boolean)?.let { Option(key, label, it) }
        }
        return Pet(binding.text("packId"), options)
    }

    fun togglePet(option: Option): Pet {
        require(petOptions[option.key] == option.label)
        val change = JSONObject().put("personaId", role).put(option.key, !option.enabled)
        val reply = request(petPath, "PATCH", change, UUID.randomUUID().toString()).optJSONObject("data")
        if (reply?.opt("personaId") != role || reply.optJSONObject("binding")?.opt(option.key) != !option.enabled)
            throw unconfirmed()
        return verify { pet().also { latest ->
            if (latest.options.singleOrNull { it.key == option.key }?.enabled != !option.enabled) throw unconfirmed()
        } }
    }

    fun animations(): List<String> {
        val data = get("$petPath/library").getJSONObject("data").forRole("personaId")
        val states = data.getJSONObject("states")
        if (data.optBoolean("exists")) return states.keys().asSequence().mapNotNull { key ->
            val state = states.optJSONObject(key) ?: return@mapNotNull null
            state.text("name").ifBlank { key }
        }.toList()
        val packs = data.getJSONArray("packs")
        return (0 until packs.length()).mapNotNull { i ->
            val pack = packs.optJSONObject(i) ?: return@mapNotNull null
            pack.text("name").ifBlank { pack.text("id") } + " · ${pack.optInt("states")} 个动作"
        }
    }

    private fun <T> verify(read: () -> T): T = try {
        read()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        throw unconfirmed()
    }

    private fun unconfirmed() = MobilePageFailure("暂时无法确认修改结果，请刷新核对。", uncertain = true)

    companion object {
        fun segment(id: String): String {
            require(id.isNotBlank() && id != "." && id != "..")
            return URLEncoder.encode(id, "UTF-8").replace("+", "%20")
        }

        private val petOptions = linkedMapOf("enabled" to "显示桌宠", "alwaysOnTop" to "窗口置顶",
            "clickThrough" to "鼠标穿透", "locked" to "锁定位置", "hideOnFullscreen" to "全屏时隐藏",
            "bubbleEnabled" to "显示气泡", "conversationBubblesEnabled" to "对话气泡",
            "workAnimationsEnabled" to "工作动效", "randomIdleEnabled" to "空闲动作")

        fun runState(state: String) = when (state) {
            "running" -> "执行中"
            "succeeded" -> "成功"
            "failed" -> "失败"
            "cancelled" -> "已取消"
            "skipped" -> "已跳过"
            "uncertain", "" -> "待确认"
            else -> state
        }
        fun JSONObject.text(key: String) = (opt(key) as? String).orEmpty()
        fun JSONObject.labels(key: String): String {
            val array = optJSONArray(key) ?: return ""
            return (0 until array.length()).mapNotNull { array.opt(it) as? String }.joinToString(" · ")
        }
    }
}
