package com.rabi.link

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.CancellationException

/** Bind the read and its revision to the same role. Never send a whole configuration back. */
internal class MobilePersonaEditorData(
    private val roleId: String,
    private val rolePath: String,
    private val request: (String, String, JSONObject?, String?) -> JSONObject,
) {
    data class Snapshot<T>(val revision: String, val value: T, val archived: Boolean = false)
    data class Edit<T>(val base: Snapshot<T>, val value: T, val operationId: String = UUID.randomUUID().toString())

    /** Keep one frozen request until its receipt or an explicit comparison with the computer. */
    class Session<T>(initial: Snapshot<T>) {
        var base = initial
            private set
        private var last: Edit<T>? = null
        var needsCheck = false
            private set

        fun begin(value: T): Edit<T> {
            check(!needsCheck && !base.archived && value != base.value)
            needsCheck = true
            return last?.takeIf { it.base == base && it.value == value }
                ?: Edit(base, value).also { last = it }
        }

        fun accept(current: Snapshot<T>) {
            if (base != current) last = null
            base = current
            needsCheck = false
        }
    }

    data class Expression(val words: List<String>, val styleUrl: String) {
        val validStyle get() = styleUrl.length <= 4096 && styleUrl.none { it < ' ' || it == '\u007f' }

        /** Preserve PC changes to fields the user did not edit on this phone. */
        fun rebase(before: Expression, latest: Expression) = Expression(
            if (words == before.words) latest.words else words,
            if (styleUrl == before.styleUrl) latest.styleUrl else styleUrl
        )

        companion object {
            fun fromInput(words: String, styleUrl: String) = Expression(
                words.lineSequence().map(String::trim).filter(String::isNotEmpty)
                    .distinctBy { it.lowercase() }.toList(), styleUrl.trim()
            )
        }
    }
    data class Agent(val route: String, val label: String, val provider: String, val session: String, val bound: Boolean)
    data class Connector(val name: String, val summary: String)
    data class Route(val name: String, val connectors: List<Connector>)
    data class Voice(val ready: Boolean, val model: String, val language: String, val speed: Double?, val instructions: String)
    data class Style(val language: String, val checks: List<String>)

    private fun get(path: String) = request(path, "GET", null, null).getJSONObject("data")

    private fun role(data: JSONObject): JSONObject {
        if (data.opt("roleId") != roleId) throw MobilePageFailure("角色已变化，请返回后重新打开。")
        return data
    }

    fun document(): Snapshot<String> {
        val data = role(get("$rolePath/document"))
        val text = data.opt("document") as? String ?: throw MobilePageFailure("暂时无法读取人格正文。")
        return Snapshot(data.getString("revision"), text)
    }

    fun expression(): Snapshot<Expression> {
        val data = role(get("$rolePath/configuration"))
        val config = data.getJSONObject("config")
        val keywords = if (config.isNull("speechTriggerKeywords")) emptyList() else {
            val words = config.getJSONArray("speechTriggerKeywords")
            List(words.length()) { words.getString(it) }
        }
        val style = if (config.isNull("languageStyle")) ""
            else config.getJSONObject("languageStyle").getString("styleSkillUrl")
        return Snapshot(data.getString("revision"), Expression(keywords, style), !data.isNull("archivedAt"))
    }

    fun saveDocument(edit: Edit<String>): Snapshot<String> =
        save(edit, "document", "PUT", JSONObject().put("document", edit.value), ::document)

    fun saveExpression(edit: Edit<Expression>): Snapshot<Expression> {
        val before = edit.base.value
        val after = edit.value
        val patch = JSONObject()
        if (after.words != before.words) patch.put("speechTriggerKeywords", JSONArray(after.words))
        if (after.styleUrl != before.styleUrl) {
            if (!after.validStyle) throw MobilePageFailure("请填写有效的语言风格地址。")
            patch.put("languageStyle", if (after.styleUrl.isEmpty()) JSONObject.NULL
                else JSONObject().put("styleSkillUrl", after.styleUrl))
        }
        return save(edit, "configuration", "PATCH", JSONObject().put("config", patch), ::expression)
    }

    private fun <T> save(edit: Edit<T>, resource: String, method: String, payload: JSONObject,
                         readBack: () -> Snapshot<T>): Snapshot<T> {
        if (edit.base.archived) throw MobilePageFailure("角色已归档，无法保存。")
        if (edit.value == edit.base.value) return edit.base
        val response = request("$rolePath/$resource", method,
            payload.put("expectedRevision", edit.base.revision), edit.operationId)
        if (response.opt("operationId") != edit.operationId || response.opt("state") != "committed" ||
            response.optJSONObject("data")?.opt("roleId") != roleId)
            throw MobilePageFailure("没有收到本次保存的确认，请核对电脑内容。", uncertain = true)
        val latest = try {
            readBack()
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            if (error is MobilePageFailure && error.status in listOf(401, 403)) throw error
            throw MobilePageFailure("电脑已确认保存，暂时无法复查。请稍后核对电脑内容。", uncertain = true)
        }
        if (latest.value != edit.value)
            throw MobilePageFailure("电脑上的内容与本次保存不同，请核对后再编辑。", 412)
        return latest
    }

    fun agents(): List<Agent> {
        val routes = role(get("$rolePath/configuration")).getJSONArray("routes")
        return routes.objects().mapNotNull { row ->
            val id = row.text("id").ifBlank { return@mapNotNull null }
            val primary = row.optJSONObject("primaryAgent")
            Agent(row.text("name").ifBlank { id }, primary?.text("label").orEmpty(),
                primary?.text("type").orEmpty(), primary?.text("sessionName").orEmpty(),
                primary?.optBoolean("hasSessionId") == true)
        }
    }

    /** Only the mobile projection redacts gateway configuration and provides adapter summaries. */
    fun routes(workerId: String, guid: String): List<Route> {
        val instance = MobilePersonaCatalog.segment(guid)
        val routes = get("/api/rabi/instances/$instance/routes?presentation=mobile").getJSONArray("routes")
        return routes.objects().filter { row ->
            row.opt("agentRoleId") == roleId && row.text("personaSourceWorkerId").isBlank() &&
                row.text("agentRoleDeviceId").isBlank() &&
                row.text("ownerWorkerId").let { it.isBlank() || it == workerId } && !row.optBoolean("isPersonaOnly")
        }.map { row ->
            val connectors = row.optJSONArray("adapterStates").objects().mapNotNull { adapter ->
                val name = adapter.text("label").ifBlank { adapter.text("type") }
                name.takeIf(String::isNotBlank)?.let { Connector(it, adapter.text("summary")) }
            }
            Route(row.text("routeName").ifBlank { row.text("name") }.ifBlank { row.text("id") }, connectors)
        }
    }

    /** Fetch this optional voice summary only when opened, keeping no other persona's data. */
    fun voice(): Voice? {
        val item = get("/api/speech/personas").getJSONArray("personas").objects()
            .singleOrNull { it.opt("id") == roleId } ?: return null
        return Voice(item.optBoolean("voiceReady"), item.text("defaultModel"), item.text("language"),
            (item.opt("speed") as? Number)?.toDouble(),
            item.text("instructions").ifBlank { item.text("voiceStyleSummary") })
    }

    fun style(savedUrl: String): Style {
        val result = request("$rolePath/language-style", "GET", null, null).optJSONObject("data")
        if (result == null || result.opt("styleSkillUrl") != savedUrl)
            throw MobilePageFailure("语言风格已变化，请先核对电脑内容。", 412)
        if (result.opt("status") != "ready") throw MobilePageFailure("暂时无法读取语言风格，请检查电脑上的技能地址。")
        return Style(result.text("targetLanguage"),
            result.optJSONArray("checks").objects().mapNotNull { it.text("message").takeIf(String::isNotBlank) })
    }

    private fun JSONObject.text(name: String) = (opt(name) as? String).orEmpty().trim()
    private fun JSONArray?.objects() = if (this == null) emptyList() else (0 until length()).mapNotNull(::optJSONObject)
}
