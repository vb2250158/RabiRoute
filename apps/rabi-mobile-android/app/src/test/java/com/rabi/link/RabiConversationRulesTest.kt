package com.rabi.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RabiConversationRulesTest {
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

    @Test fun adapterSummaryKeepsIndependentEntryStateVisible() {
        val states = listOf(
            RabiAdapterPresentation("napcat", "QQ", "connected", "已连接"),
            RabiAdapterPresentation("weixin", "个人微信", "login_required", "未登录"),
            RabiAdapterPresentation("rabilink", "手机消息", "ready", "已就绪"),
        )
        assertEquals("QQ 已连接 · 个人微信 未登录 · 手机消息 已就绪", RabiConversationRules.adapterStatusSummary(states))
        assertEquals("QQ 已连接 · 个人微信 未登录 · 手机消息 已就绪", RabiConversationRules.routeStatus(true, true, states))
        assertTrue(RabiConversationRules.adapterStatusNeedsAttention(states))
    }

    @Test fun missingChatConfigurationIsNotPresentedAsASystemFailure() {
        assertEquals("聊天入口尚未配置", RabiConversationRules.routeStatus(false, false, emptyList()))
        assertEquals(
            "手机聊天已配置 · 等待 Rabi PC 启动",
            RabiConversationRules.routeStatus(true, false, listOf(
                RabiAdapterPresentation("rabilink", "手机消息", "stopped", "等待 Rabi PC 启动"),
            )),
        )
    }
}
