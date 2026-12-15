package com.rabi.link.assistant

import android.content.Context
import com.rabi.link.RabiComputerDirectoryCache
import com.rabi.link.RabiComputerDirectoryCache.Computer
import com.rabi.link.RabiLinkRelayConfig
import com.rabi.link.RabiLinkRelaySettings
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiLinkMobileState
import com.rabiroute.sdk.RabiRouteSdk

/** The directory belongs to the signed-in application, even before a chat PC is selected. */
internal class VoiceComputerDirectory(private val context: Context, private val relay: RabiLinkRelayConfig) {
    private val accountId = RabiLinkRelaySettings.accountId(context)

    fun current() = accountId.isNotBlank() && accountId == RabiLinkRelaySettings.accountId(context) &&
        relay.configured && RabiLinkRelaySettings.load(context) == relay

    fun preview(): List<Computer> {
        check(current()) { "MOBILE_COMPUTER_CHANGED" }
        return RabiComputerDirectoryCache.preview(context, relay)
    }

    fun refresh(): RabiLinkMobileState {
        check(current()) { "MOBILE_COMPUTER_CHANGED" }
        val state = try {
            RabiRouteSdk().getMobileState(relay.baseUrl, relay.token)
        } catch (error: RabiHttpException) {
            if (error.statusCode !in listOf(401, 403)) throw error
            if (current()) RabiComputerDirectoryCache.clear(context, relay)
            error("MOBILE_COMPUTER_AUTHORIZATION_CHANGED")
        }
        check(current()) { "MOBILE_COMPUTER_CHANGED" }
        check(state.rawJson.optJSONArray("workers") != null) { "MOBILE_DIRECTORY_INVALID" }
        RabiComputerDirectoryCache.save(context, relay, state.workers)
        return state
    }

    companion object {
        /** Only providers from the owner's order can be dragged or sent back to it. */
        fun priority(computers: List<Computer>, providerIds: List<String>): List<String> {
            val byId = computers.associateBy { it.id }
            return providerIds.distinct().filter { id -> byId[id]?.let { it.asr != false } == true }
        }
    }
}
