package com.rabi.link

import java.net.URLEncoder

/** Only these two selectors are consumed by RoleAgentSessionsPage and PersonaAgentSessions. */
internal data class MobileAgentDestination(val tab: String = "", val source: String = "", val thread: String = "") {
    init {
        require(tab in setOf("", "usage", "agents"))
        require(
            (source.isEmpty() && thread.isEmpty()) ||
            (tab.isEmpty() && MobileAgentDirectory.SOURCE_ID.matches(source) && thread.isNotBlank() && thread.length <= 4096)
        )
    }
    val fragment: String get() = "/roles/agent-sessions?source=" + when {
        tab.isNotEmpty() -> "&tab=$tab"
        source.isNotEmpty() -> "&sessionSource=$source&thread=" + URLEncoder.encode(thread,"UTF-8").replace("+","%20")
        else -> ""
    }
}
