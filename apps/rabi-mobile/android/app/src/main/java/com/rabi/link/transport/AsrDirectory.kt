package com.rabi.link.transport

import com.rabi.link.RabiLinkRelayConfig
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiLinkAsrSettings
import com.rabiroute.sdk.RabiRouteSdk

/** Directory refresh is independent of audio transport. A rendezvous outage retains known peers. */
object AsrDirectory {
    @JvmStatic fun accountIdentity(baseUrl: String, token: String): String = "asr:" +
        java.security.MessageDigest.getInstance("SHA-256").digest((baseUrl.trimEnd('/') + "\n" + token).toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 255) }
    private val cache = Cache()
    @Synchronized fun load(context: android.content.Context, relay: RabiLinkRelayConfig): RabiLinkAsrSettings =
        cache.load(relay.baseUrl + "\n" + relay.token) {
            RabiManagerHttpTransport(context).use { transport ->
                RabiRouteSdk(managerTransport = transport).mobileAsrSettings(relay.baseUrl, relay.token)
            }
        }

    @Synchronized fun update(relay: RabiLinkRelayConfig, value: RabiLinkAsrSettings) {
        cache.update(relay.baseUrl + "\n" + relay.token, value)
    }

    internal class Cache(private val now: () -> Long = System::nanoTime) {
        private var scope = ""
        private var checkedAt = 0L
        private var snapshot: RabiLinkAsrSettings? = null
        private var refreshFailed = false

        fun load(current: String, read: () -> RabiLinkAsrSettings): RabiLinkAsrSettings {
            if (scope != current) { scope = current; snapshot = null }
            val previous = snapshot
            val time = now()
            if (previous != null && time - checkedAt < 30_000_000_000L) {
                check(!refreshFailed) { "MOBILE_ASR_DIRECTORY_UNAVAILABLE" }
                return previous
            }
            checkedAt = time
            return try {
                read().also { snapshot = it; refreshFailed = false }
            } catch (error: Exception) {
                if (error is RabiHttpException && error.statusCode in listOf(401, 403)) {
                    snapshot = null
                    throw error
                }
                // Reuse known peers, but never report a failed refresh as a fresh empty/offline list.
                // Retain the cached read window so queued events cannot amplify directory requests.
                if (previous == null || previous.workers.none { it.online }) {
                    refreshFailed = true
                    throw error
                }
                previous
            }
        }

        fun update(current: String, value: RabiLinkAsrSettings) {
            scope = current
            snapshot = value
            refreshFailed = false
            checkedAt = now()
        }
    }
}
