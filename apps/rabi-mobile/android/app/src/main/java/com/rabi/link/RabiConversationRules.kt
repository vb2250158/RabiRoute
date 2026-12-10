package com.rabi.link

import com.rabiroute.sdk.RabiRouteInfo
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONObject

/** Pure conversation rules shared by the UI and local unit tests. */
object RabiConversationRules {
    const val LEGACY_CONVERSATION_ID = "__legacy_rabi__"

    fun deliveryStateLabel(state: String): String = when (state) {
        "queued", "sending" -> "发送中"
        "waiting_connection" -> "等待连接恢复"
        "host_received" -> "主机已接收"
        "confirming_delivery" -> "正在核对送达"
        "delivered" -> "已送达"
        "sent", "unconfirmed" -> "送达待确认"
        "desktop_unavailable", "agent_unavailable", "route_unavailable" -> "需要处理"
        "submitted" -> "回答已提交"
        "failed" -> "发送失败"
        else -> ""
    }

    @JvmStatic
    fun isTerminalChatTask(taskStatus: String): Boolean =
        taskStatus == "done" || taskStatus == "failed" || taskStatus == "expired"

    @JvmStatic
    fun chatDeliveryState(taskStatus: String, receipt: String): String = when {
        receipt == "delivered" -> "delivered"
        receipt in interventionReceipts -> receipt
        receipt == "delivery_unconfirmed" -> if (isTerminalChatTask(taskStatus)) "unconfirmed" else "confirming_delivery"
        taskStatus == "failed" && receipt != "host_received" -> "failed"
        isTerminalChatTask(taskStatus) -> "unconfirmed"
        receipt == "host_received" -> "host_received"
        else -> ""
    }

    private val interventionReceipts = setOf("desktop_unavailable", "agent_unavailable", "route_unavailable")
    fun needsDeliveryAttention(state: String): Boolean =
        state == "failed" || state in interventionReceipts

    fun canRetryDelivery(state: String): Boolean = state == "failed"

    fun questionAnswerMode(answered: Boolean, deliveryState: String?, submitting: Boolean): String = when {
        answered -> "status"
        deliveryState != null && canRetryDelivery(deliveryState) -> "retry"
        deliveryState != null || submitting -> "status"
        else -> "answer"
    }

    fun deliveryHelp(state: String, localFailure: String): String = when (state) {
        "desktop_unavailable" -> "Codex Desktop 暂时无法接收。Rabi 会核对原回执，并在连接恢复后继续投递仍在队列中的消息。如果目标电脑上的 RabiRoute 请求授权重启，请在电脑上确认「修复 Codex Desktop 直连」。"
        "agent_unavailable" -> "Agent 暂时无法接收。Rabi 会在连接恢复后继续处理仍在队列中的原消息。如果 Agent 要求重新登录，请在目标电脑完成登录。"
        "route_unavailable" -> "这条路线没有可用的接收会话。请在 RabiRoute 为当前路线绑定会话。此消息保留在聊天记录中。"
        "unconfirmed" -> "Rabi 未能核实这条消息是否送达。原消息已保留，等待可以核对的接收回执。"
        else -> localFailure.ifBlank { "消息暂时未能提交。Rabi 会在连接恢复后继续处理队列中的原消息。如果登录已失效，请在连接设置重新登录。" }
    }

    @JvmStatic
    fun canUpdateDeliveryState(current: String, next: String): Boolean = when (current) {
        "delivered" -> next == "delivered"
        "host_received", "confirming_delivery" -> next == "host_received" || next == "confirming_delivery" ||
            next == "unconfirmed" || next == "delivered" || next in interventionReceipts
        "unconfirmed" -> next == "unconfirmed" || next == "confirming_delivery" || next == "delivered" || next in interventionReceipts
        in interventionReceipts -> next == current || next == "delivered" || next == "unconfirmed"
        else -> true
    }

    fun wireRouteId(route: RabiRouteInfo): String = route.rawJson.optString("wireRouteId").ifBlank { route.id }
    fun scopedRouteId(workerId: String, wireRouteId: String): String = "pc-route:${workerId.length}:$workerId:$wireRouteId"

    fun mergeComputerCatalogs(
        previous: List<RabiRouteInfo>,
        workers: List<RabiLinkPc>,
        catalogs: Map<String, List<RabiRouteInfo>>,
    ): List<RabiRouteInfo> {
        val previousByOwner = previous.groupBy { it.rawJson.optString("ownerWorkerId") }
        val occupied = previous.associate { it.id to it.rawJson.optString("ownerWorkerId") }.toMutableMap()
        return workers.flatMap { worker ->
            val cached = previousByOwner[worker.id].orEmpty()
            val fresh = catalogs[worker.id] ?: return@flatMap cached.map { it.copy(running = false) }
            val previousIds = cached.associate { wireRouteId(it) to it.id }
            fresh.filter { it.id.isNotBlank() }.distinctBy { it.id }.map { route ->
                val wireId = route.id
                val historicalOwner = occupied[wireId]
                val id = previousIds[wireId] ?: if (historicalOwner.isNullOrBlank() || historicalOwner == worker.id) wireId
                    else scopedRouteId(worker.id, wireId)
                occupied[id] = worker.id
                route.copy(id = id, rawJson = JSONObject(route.rawJson.toString())
                    .put("wireRouteId", wireId)
                    .put("ownerWorkerId", worker.id)
                    .put("ownerComputerName", worker.name.ifBlank { route.rawJson.optString("ownerComputerName") }))
            }
        }
    }

    fun isChatCapable(
        enabled: Boolean,
        messageAdapters: List<String>,
        disabledAdapters: List<String> = emptyList(),
        advertisedAvailability: Boolean? = null,
    ): Boolean {
        if (advertisedAvailability != null) return advertisedAvailability
        return enabled
            && messageAdapters.any { it.equals("rabilink", ignoreCase = true) }
            && disabledAdapters.none { it.equals("rabilink", ignoreCase = true) }
    }

    /** Preserve PC identities and distinct routes; a configured route replaces only its catalog placeholder. */
    fun personaConversations(catalog: List<RabiRouteInfo>): List<RabiRouteInfo> {
        val candidates = catalog.distinctBy { it.id }.filter { route ->
            route.id.isNotBlank() && (route.agentRoleId.isNotBlank() || route.rawJson.optBoolean("isPersonaOnly") ||
                isChatCapable(route.enabled,route.messageAdapters))
        }
        fun personaKey(route: RabiRouteInfo) = route.rawJson.optString("ownerWorkerId") to route.agentRoleId
        val configured = candidates.filter { !it.rawJson.optBoolean("isPersonaOnly") && it.agentRoleId.isNotBlank() }
            .map(::personaKey).toSet()
        return candidates.filterNot { it.rawJson.optBoolean("isPersonaOnly") && it.agentRoleId.isNotBlank() && personaKey(it) in configured }
    }

    fun lastActivityByConversation(routes: List<RabiRouteInfo>, localTimes: Map<String, Long>): Map<String, Long> {
        fun personaKey(route: RabiRouteInfo): Pair<String, String>? {
            val computer = route.rawJson.optString("personaSourceWorkerId").ifBlank { route.rawJson.optString("ownerWorkerId") }
            return if (computer.isNotBlank() && route.agentRoleId.isNotBlank()) computer to route.agentRoleId else null
        }
        val byRoute = routes.associate { route ->
            route.id to maxOf(0L, localTimes[route.id] ?: 0L, route.rawJson.optLong("lastActiveAt"))
        }
        val byPersona = mutableMapOf<Pair<String, String>, Long>()
        for (route in routes) {
            val key = personaKey(route) ?: continue
            byPersona[key] = maxOf(byPersona[key] ?: 0L, byRoute.getValue(route.id))
        }
        return routes.associate { route -> route.id to (byPersona[personaKey(route)] ?: byRoute.getValue(route.id)) }
    }

    fun personaComputerName(route: RabiRouteInfo?): String {
        val raw = route?.rawJson ?: return "来源待确认"
        raw.optString("personaSourceComputerName").trim().takeIf { it.isNotEmpty() }?.let { return it }
        val source = raw.optString("personaSourceWorkerId").trim()
        val owner = raw.optString("ownerWorkerId").trim()
        if(source.isNotEmpty() && source != owner) return "来源待确认"
        return raw.optString("ownerComputerName").trim().ifBlank { "来源待确认" }
    }

    fun normalizedConversationId(routeProfileId: String?, fallbackConversationId: String?): String {
        val route = routeProfileId.orEmpty().trim()
        if (route.isNotBlank()) return route
        return fallbackConversationId.orEmpty().trim().ifBlank { LEGACY_CONVERSATION_ID }
    }

    fun unreadCount(incomingCreatedAt: List<Long>, readAt: Long): Int =
        incomingCreatedAt.count { it > readAt }

    fun shouldRefreshAvatar(changedRoleId: String?, targetRoleId: String?): Boolean {
        val changed = changedRoleId.orEmpty().trim()
        return changed.isNotBlank() && changed == targetRoleId.orEmpty().trim()
    }

    fun personaStatus(
        route: RabiRouteInfo,
        computers: Map<String, RabiLinkPc>,
        agentActivity: String?,
    ): String {
        val ownerId = route.rawJson.optString("ownerWorkerId")
        val sourceId = route.rawJson.optString("personaSourceWorkerId").ifBlank { ownerId }
        val computer = computers[sourceId]
        val presence = when (computer?.online) {
            true -> "在线"
            false -> "离线"
            null -> "在线状态未知"
        }
        val name = computer?.name?.trim().orEmpty().ifBlank { personaComputerName(route) }
        val workStatus = when (computers[ownerId]?.online) {
            false -> "computer_offline"
            null -> "computer_unknown"
            true -> if (route.rawJson.optBoolean("isPersonaOnly")) "unconfigured" else agentActivity
        }
        val work = when (workStatus) {
            "working" -> "工作中"
            "idle" -> "空闲"
            "unconfigured" -> "主人格会话未配置"
            "session_missing" -> "主人格会话找不到"
            "agent_unreachable" -> "Agent 无法连接"
            "timeout" -> "查询工作状态超时"
            "unsupported" -> "Agent 不支持状态查询"
            "manager_upgrade" -> "电脑端需更新"
            "manager_unreachable" -> "电脑端无法连接"
            "manager_unauthorized" -> "电脑端连接验证失败"
            "route_missing" -> "电脑端找不到此角色"
            "computer_offline" -> "离线时无法查询"
            "computer_unknown" -> "电脑状态暂不可读"
            null -> "正在查询工作状态"
            else -> "工作状态读取失败"
        }
        return "$presence · $name · $work"
    }

    /** A chat is addressed to a persona, not to its historical gateway label. */
    fun personaDisplayName(preferredName: String?, agentRoleId: String?, routeName: String?, configName: String?, routeId: String?): String {
        preferredName.orEmpty().trim().takeIf { it.isNotBlank() }?.let { return it }
        val role = agentRoleId.orEmpty().trim()
        if (role.isNotBlank()) return when (role.lowercase()) {
            "yeyu", "night-rain", "night_rain" -> "夜雨"
            else -> routeName.orEmpty().trim()
                .takeIf { it.isNotBlank() && !it.equals(role, ignoreCase = true) }
                ?: configName.orEmpty().trim()
                    .takeIf { it.isNotBlank() && !it.equals(role, ignoreCase = true) }
                ?: role
        }
        return routeName.orEmpty().trim()
            .ifBlank { configName.orEmpty().trim() }
            .ifBlank { routeId.orEmpty().trim() }
            .ifBlank { "Rabi" }
    }
}
