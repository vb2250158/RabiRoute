package com.rabi.link.agent

import org.json.JSONObject

/** A session may narrow native access. Enabling a tool never bypasses its own consent checks. */
internal object PhoneAgentPermissions {
    private val defaults = mapOf(
        "workspaceWrite" to true, "transcripts" to true, "phone" to true,
        "glasses" to true, "mcp" to false
    )

    fun resolve(changes: JSONObject?, previous: JSONObject? = null): JSONObject {
        if (changes != null) require(changes.keys().asSequence().all { it in defaults })
        return JSONObject().apply {
            for ((key, fallback) in defaults) {
                val value = changes?.opt(key) ?: previous?.opt(key) ?: fallback
                require(value is Boolean)
                put(key, value)
            }
        }
    }

    /** Older records predate session settings and only had the four native capabilities. */
    fun read(record: JSONObject): JSONObject =
        resolve(if (record.has("permissions")) record.getJSONObject("permissions") else null)

    fun denial(permissions: JSONObject, tool: String): String? {
        val (key, action) = when {
            tool == "workspace.write" -> "workspaceWrite" to "写入工作区"
            tool == "transcripts.search" -> "transcripts" to "查询常驻转写"
            tool.startsWith("phone.") -> "phone" to "控制手机"
            tool == "glasses.edit" -> "glasses" to "修改眼镜组件"
            tool.startsWith("mcp.") -> "mcp" to "调用 MCP 工具"
            else -> return null
        }
        if (permissions.getBoolean(key)) return null
        return "当前会话未允许$action。可在会话权限中开启后重试。"
    }
}
