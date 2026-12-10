package com.rabi.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RabiConversationRulesTest {
    @Test fun questionAnswersOfferRetryOnlyForTheExistingFailedSubmission() {
        assertEquals("answer", RabiConversationRules.questionAnswerMode(false, null, false))
        assertEquals("status", RabiConversationRules.questionAnswerMode(false, null, true))
        assertEquals("retry", RabiConversationRules.questionAnswerMode(false, "failed", false))
        assertEquals("status", RabiConversationRules.questionAnswerMode(true, "failed", false))
        for (state in listOf("", "queued", "host_received", "confirming_delivery", "unconfirmed", "submitted", "delivered")) {
            assertEquals(state, "status", RabiConversationRules.questionAnswerMode(false, state, false))
        }
    }

    @Test fun deliveryLabelsFollowConfirmedStagesAndNeverRegress() {
        assertEquals("发送中", RabiConversationRules.deliveryStateLabel("queued"))
        assertEquals("发送中", RabiConversationRules.deliveryStateLabel("sending"))
        assertEquals("主机已接收", RabiConversationRules.deliveryStateLabel("host_received"))
        assertEquals("已送达", RabiConversationRules.deliveryStateLabel("delivered"))
        assertEquals("送达待确认", RabiConversationRules.deliveryStateLabel("sent"))
        assertTrue(RabiConversationRules.canUpdateDeliveryState("host_received", "delivered"))
        assertTrue(RabiConversationRules.canUpdateDeliveryState("host_received", "unconfirmed"))
        assertFalse(RabiConversationRules.canUpdateDeliveryState("unconfirmed", "host_received"))
        assertTrue(RabiConversationRules.canUpdateDeliveryState("unconfirmed", "delivered"))
        assertFalse(RabiConversationRules.canUpdateDeliveryState("delivered", "host_received"))
    }

    @Test fun terminalRelayReceiptRequiresConfirmationFromTheAgent() {
        assertEquals("", RabiConversationRules.chatDeliveryState("leased", ""))
        assertEquals("host_received", RabiConversationRules.chatDeliveryState("leased", "host_received"))
        assertEquals("unconfirmed", RabiConversationRules.chatDeliveryState("done", "host_received"))
        assertEquals("unconfirmed", RabiConversationRules.chatDeliveryState("failed", "host_received"))
        assertEquals("unconfirmed", RabiConversationRules.chatDeliveryState("done", ""))
        assertEquals("unconfirmed", RabiConversationRules.chatDeliveryState("expired", "host_received"))
        assertEquals("unconfirmed", RabiConversationRules.chatDeliveryState("expired", ""))
        assertEquals("failed", RabiConversationRules.chatDeliveryState("failed", ""))
        assertEquals("delivered", RabiConversationRules.chatDeliveryState("done", "delivered"))
    }

    @Test fun actionableFailureCanBeReplacedByLateAcceptance() {
        val state = RabiConversationRules.chatDeliveryState("pending", "desktop_unavailable")
        assertEquals("desktop_unavailable", state)
        assertTrue(RabiConversationRules.needsDeliveryAttention(state))
        assertTrue(RabiConversationRules.deliveryHelp(state, "").contains("修复 Codex Desktop 直连"))
        assertTrue(RabiConversationRules.canUpdateDeliveryState("host_received", state))
        assertTrue(RabiConversationRules.canUpdateDeliveryState(state, "delivered"))
        assertFalse(RabiConversationRules.canUpdateDeliveryState("delivered", state))
        assertFalse(RabiConversationRules.needsDeliveryAttention("unconfirmed"))
        assertEquals("confirming_delivery", RabiConversationRules.chatDeliveryState("pending", "delivery_unconfirmed"))
        assertEquals("unconfirmed", RabiConversationRules.chatDeliveryState("done", "delivery_unconfirmed"))
        assertFalse(RabiConversationRules.needsDeliveryAttention("confirming_delivery"))
        assertFalse(RabiConversationRules.needsDeliveryAttention("waiting_connection"))
        assertFalse(RabiConversationRules.needsDeliveryAttention("host_received"))
    }

    @Test fun lastActivityUsesSavedAndLocalMessagesForTheSameRoleOnTheSamePc() {
        fun route(id: String, owner: String, source: String = "", saved: Long = 0L) = com.rabiroute.sdk.RabiRouteInfo(
            id = id, name = id, configName = "", routeName = id, enabled = true, running = true,
            agentRoleId = "shared-name", personaDisplayName = "Persona", messageAdapters = emptyList(),
            agentAdapters = emptyList(), codexCwd = "", codexThreadName = "", avatarConfigured = false, avatarVersion = "",
            rawJson = org.json.JSONObject().put("ownerWorkerId", owner).put("personaSourceWorkerId", source).put("lastActiveAt", saved),
        )
        val routes = listOf(route("home-role", "home", saved = 300L), route("linked-route", "office", "home"),
            route("office-role", "office", saved = 100L), route("idle-role", "idle"))
        assertEquals(mapOf("home-role" to 400L, "linked-route" to 400L, "office-role" to 100L, "idle-role" to 0L),
            RabiConversationRules.lastActivityByConversation(routes, mapOf("linked-route" to 400L, "office-role" to 50L)))
        val restored = RabiRouteMetadataCache.decode(RabiRouteMetadataCache.encode(routes))
        assertEquals(300L, RabiConversationRules.lastActivityByConversation(restored, emptyMap())["linked-route"])
    }

    @Test fun duplicateRoutesFromTwoComputersKeepTheirOwnersAndExistingIds() {
        fun pc(id: String, online: Boolean = true) = com.rabiroute.sdk.RabiLinkPc(id, "guid-$id", id, "app", "", online, "", org.json.JSONObject())
        fun route(owner: String) = com.rabiroute.sdk.RabiRouteInfo(
            id = "shared", name = owner, configName = "", routeName = "shared", enabled = true, running = true,
            agentRoleId = "persona", personaDisplayName = "Persona", messageAdapters = listOf("rabilink"),
            agentAdapters = emptyList(), codexCwd = "", codexThreadName = "", avatarConfigured = false, avatarVersion = "",
            rawJson = org.json.JSONObject().put("ownerWorkerId", owner),
        )
        val workers = listOf(pc("pc-other"), pc("pc-original"))
        val original = route("pc-original")
        val fresh = mapOf("pc-original" to listOf(original), "pc-other" to listOf(route("pc-other")))
        val merged = RabiConversationRules.mergeComputerCatalogs(listOf(original), workers, fresh)
        assertEquals(listOf("pc-other", "pc-original"), merged.map { it.rawJson.getString("ownerWorkerId") })
        assertEquals(listOf(RabiConversationRules.scopedRouteId("pc-other", "shared"), "shared"), merged.map { it.id })
        assertEquals(listOf("shared", "shared"), merged.map(RabiConversationRules::wireRouteId))
        val refreshed = RabiConversationRules.mergeComputerCatalogs(
            merged, listOf(pc("pc-original", online = false), pc("pc-other")), mapOf("pc-other" to fresh.getValue("pc-other")),
        )
        assertEquals(merged.map { it.id }.reversed(), refreshed.map { it.id })
        assertFalse(refreshed.first().running)
    }

    @Test fun pcCatalogIncludesUnconfiguredAndDisabledPersonasWithoutDuplicatePlaceholders() {
        fun route(id: String, role: String, owner: String = "pc-a", profile: Boolean = false, enabled: Boolean = false) = com.rabiroute.sdk.RabiRouteInfo(
            id=id,name=role,configName="",routeName=id,enabled=enabled,running=false,agentRoleId=role,personaDisplayName=role,
            messageAdapters=emptyList(),agentAdapters=emptyList(),codexCwd="",codexThreadName="",avatarConfigured=false,avatarVersion="",
            rawJson=org.json.JSONObject().put("ownerWorkerId",owner).put("isPersonaOnly",profile).put("chatAvailable",false))
        val catalog = listOf(
            route("route-a","persona-a"),route("route-a-2","persona-a"),
            route("profile-a","persona-a",profile=true),
            route("profile-b","persona-b",profile=true),
            route("profile-peer","persona-a",owner="pc-b",profile=true),
            route("health",""),route("","persona-empty"))
        val visible = RabiConversationRules.personaConversations(catalog + catalog.first())
        assertEquals(listOf("route-a","route-a-2","profile-b","profile-peer"),visible.map { it.id })
        assertTrue(visible.all { !it.rawJson.getBoolean("chatAvailable") })
    }

    @Test fun wearableRouteIsNotAChatContact() {
        assertFalse(RabiConversationRules.isChatCapable(true, listOf("wearable")))
        assertTrue(RabiConversationRules.isChatCapable(true, listOf("rabilink")))
        assertFalse(RabiConversationRules.isChatCapable(false, listOf("rabilink")))
        assertFalse(RabiConversationRules.isChatCapable(true, listOf("rabilink", "napcat"), listOf("rabilink")))
        assertFalse(RabiConversationRules.isChatCapable(true, listOf("rabilink"), advertisedAvailability = false))
    }

    @Test fun blankLegacyMessagesAreNeverShownInEveryConversation() {
        assertEquals("route-yeyu", RabiConversationRules.normalizedConversationId("", "route-yeyu"))
        assertEquals(RabiConversationRules.LEGACY_CONVERSATION_ID,
            RabiConversationRules.normalizedConversationId("", ""))
        assertEquals("route-other", RabiConversationRules.normalizedConversationId("route-other", "route-yeyu"))
    }

    @Test fun readingOneConversationDoesNotClearAnother() {
        assertEquals(1, RabiConversationRules.unreadCount(listOf(100L, 300L), 200L))
        assertEquals(2, RabiConversationRules.unreadCount(listOf(250L, 400L), 200L))
    }

    @Test fun personaTitleWinsOverLegacyGatewayName() {
        assertEquals("夜雨", RabiConversationRules.personaDisplayName("夜雨", "YeYu", "默认 QQ 网关", "", "夜雨"))
    }

    @Test fun routeNameRemainsTheFallbackWithoutAPersonaBinding() {
        assertEquals("独立会话", RabiConversationRules.personaDisplayName("", "", "独立会话", "配置名", "route-1"))
    }

    @Test fun managerPersonaNameWinsOverOpaqueRoleId() {
        assertEquals("伊莉娅", RabiConversationRules.personaDisplayName("伊莉娅", "Ilias", "Ilias", "", "role:Ilias"))
    }

    @Test fun readableRouteNameBeatsAnOpaqueRoleIdForOlderManagers() {
        assertEquals("伊莉娅", RabiConversationRules.personaDisplayName("", "Ilias", "伊莉娅", "", "role:Ilias"))
    }

    @Test fun avatarEventsOnlyMatchTheirOwnPersona() {
        assertTrue(RabiConversationRules.shouldRefreshAvatar("Ilias", "Ilias"))
        assertFalse(RabiConversationRules.shouldRefreshAvatar("Ilias", "YeYu"))
        assertFalse(RabiConversationRules.shouldRefreshAvatar("", "YeYu"))
    }

    @Test fun chatHeaderUsesComputerPresenceAndBoundAgentActivity() {
        val route = com.rabiroute.sdk.RabiRouteInfo(
            "route-a", "", "", "", false, false, "role-a", "", emptyList(), emptyList(),
            "", "", false, "", org.json.JSONObject()
                .put("ownerWorkerId", "route-pc").put("ownerComputerName", "路由电脑")
        )
        val pc = com.rabiroute.sdk.RabiLinkPc("route-pc", "", "开发电脑", "", "", true, "", org.json.JSONObject())
        val computers = mapOf(pc.id to pc)
        assertEquals("在线 · 开发电脑 · 工作中", RabiConversationRules.personaStatus(route, computers, "working"))
        assertEquals("在线 · 开发电脑 · 空闲", RabiConversationRules.personaStatus(route, computers, "idle"))
        assertEquals("离线 · 开发电脑 · 离线时无法查询",
            RabiConversationRules.personaStatus(route, mapOf(pc.id to pc.copy(online = false)), "working"))
        assertEquals("在线状态未知 · 路由电脑 · 电脑状态暂不可读",
            RabiConversationRules.personaStatus(route, emptyMap(), "working"))
        val failureLabels = mapOf(
            "unconfigured" to "主人格会话未配置",
            "session_missing" to "主人格会话找不到",
            "agent_unreachable" to "Agent 无法连接",
            "timeout" to "查询工作状态超时",
            "manager_upgrade" to "电脑端需更新",
        )
        for ((status, label) in failureLabels) {
            assertEquals("在线 · 开发电脑 · $label", RabiConversationRules.personaStatus(route, computers, status))
        }
        route.rawJson.put("personaSourceWorkerId", "source-pc")
        assertEquals("在线 · 来源电脑 · 工作中", RabiConversationRules.personaStatus(route,
            computers + ("source-pc" to pc.copy(id = "source-pc", name = "来源电脑")), "working"))
    }
}
