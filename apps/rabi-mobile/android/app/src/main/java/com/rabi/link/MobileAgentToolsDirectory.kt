package com.rabi.link

import org.json.JSONObject
import java.net.URLEncoder

/** The directory reports installed clients. Session history and role bindings are not installation evidence. */
internal object MobileAgentToolsDirectory {
    const val SETUP = "/api/agent-adapters/setup"
    const val CACHED = "$SETUP?cached=1"
    private val typeName = Regex("[a-zA-Z0-9][a-zA-Z0-9._-]*")

    data class Check(val state: String, val reason: String) {
        fun label(ready: String, missing: String) = when (state) {
            "ready" -> ready
            "missing" -> missing
            "failed" -> when (reason) {
                "script_mismatch" -> "待更新"
                "authorization_required" -> "需重新授权"
                "access_denied" -> "无权检查"
                "timeout" -> "检查超时"
                "owner_unavailable" -> "服务未运行"
                "disabled" -> "插件已停用"
                "not_loaded" -> "插件未加载"
                "load_failed" -> "插件加载失败"
                else -> "检查失败"
            }
            "approval_required" -> "待批准"
            "restart_required" -> "待重启"
            "unchecked" -> "未探测"
            "unsupported" -> "未提供检查"
            else -> "待确认"
        }
    }

    data class Agent(val type: String, val name: String, val hook: Check, val mcp: Check, val quota: Check) {
        val canUpdateHook get() = hook.state == "missing" || hook.state == "failed" && hook.reason == "script_mismatch"
        val scanPath get() = "/api/agent-adapters/scan/" + URLEncoder.encode(type, "UTF-8") + when (type) {
            "codex", "dsh", "grokBot", "workbuddy" -> "?" + type + "Limit=1"
            else -> ""
        }
        val skillsPath get() = "/api/agent-adapters/skills?adapter=" + URLEncoder.encode(type, "UTF-8")
        fun installPath(skill: Boolean) = "/api/agent-adapters/" + (if (skill) "skills/sync" else "hooks/update") +
            "?adapter=" + URLEncoder.encode(type, "UTF-8")
    }

    enum class Skills(val label: String) {
        READY("已安装"), MISSING("未安装"), STALE("待更新"), UNSUPPORTED("未提供检查"), FAILED("检查失败");
        val canUpdate get() = this == MISSING || this == STALE
    }

    /** Host entries can label the list while offline. They never confer installation authority. */
    fun fromSessions(device: String, sources: List<MobileAgentDirectory.Endpoint>): List<Agent> {
        val pending = Check("", "")
        return sources.asSequence().filter { it.device == device && it.host && it.provider != "deviceAgent" &&
            typeName.matches(it.provider) }.distinctBy { it.provider }.map {
            Agent(it.provider, it.name.ifBlank { MobileAgentDirectory.displayName(it.provider) }, pending, pending, pending)
        }.toList()
    }

    fun installed(setup: JSONObject): List<Agent> {
        val report = setup.getJSONObject("data")
        if (report.optInt("presenceVersion") != 1) throw UnsupportedOperationException()
        val statuses = report.getJSONObject("agents")
        val result = mutableListOf<Agent>()
        for (type in statuses.keys()) {
            if (type == "deviceAgent" || !typeName.matches(type)) continue
            val status = statuses.optJSONObject(type) ?: continue
            if (status.opt("installed") != true) continue
            val label = MobileAgentDirectory.displayName(type)
            fun check(key: String): Check {
                val value = status.optJSONObject(key)
                return Check(value?.optString("state").orEmpty(), value?.optString("reason").orEmpty())
            }
            result += Agent(type, label, check("hooks"), check("mcp"), check("quota"))
        }
        return result
    }

    fun inspect(type: String, result: JSONObject): String {
        val observed = result.getJSONObject("agents").getJSONObject(type)
        require(observed.optString("type") == type)
        val auth = observed.optJSONObject("auth")
        val host = when {
            observed.opt("installed") == false -> "未发现安装或服务"
            observed.opt("hostReady") == false -> "宿主尚未就绪"
            observed.opt("hostReady") == true -> "宿主已就绪"
            observed.opt("installed") == true -> "已发现安装或服务"
            else -> "连接待确认"
        }
        if (auth?.opt("required") != true) return host
        return host + " · " + when (auth.opt("loggedIn")) {
            true -> "已登录"
            false -> "未登录"
            else -> "登录状态待确认"
        }
    }

    fun skills(result: JSONObject): Skills {
        if (result.opt("ok") != true) return Skills.FAILED
        val present = result.optJSONArray("present") ?: return Skills.FAILED
        val missing = result.optJSONArray("missing") ?: return Skills.FAILED
        val stale = result.optJSONArray("stale") ?: return Skills.FAILED
        return when {
            missing.length() > 0 -> Skills.MISSING
            stale.length() > 0 -> Skills.STALE
            present.length() > 0 -> Skills.READY
            else -> Skills.UNSUPPORTED
        }
    }
}
