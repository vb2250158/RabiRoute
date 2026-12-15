package com.rabi.link.assistant

import android.content.Context
import android.os.SystemClock
import com.rabi.link.RabiLinkRelayConfig
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.transport.AsrDirectory
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabiroute.sdk.RabiLinkPc
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiRouteSdk
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Owned by the recording service. Only an authenticated read is repeated on reconnect. */
class ResidentAssistant(context: Context) : AutoCloseable {
    private val app = context.applicationContext
    private val scheduler = Executors.newSingleThreadScheduledExecutor()
    @Volatile private var session: Session? = null
    @Volatile private var closed = false
    private var failures = 0

    class Session(val account: RabiLinkRelayConfig, val computer: String, context: Context) {
        val transport = RabiManagerHttpTransport(context)
        @Volatile var state: String? = null
        @Volatile var worker: RabiLinkPc? = null
        @Volatile var error: String? = null
        @Volatile var checkedAt = 0L
        @Volatile private var completedReads = 0L

        fun refresh(force: Boolean): String = refreshAfter(completedReads, force)

        // If the resident service already fetched while the screen was waiting, both
        // callers consume that outcome. Even a failed read must not start a second timeout.
        @Synchronized private fun refreshAfter(previous: Long, force: Boolean): String {
            if (completedReads != previous) {
                error?.let { error(it) }
                state?.let { return it }
            }
            if (!force && error == null && SystemClock.elapsedRealtime() - checkedAt < 15_000) state?.let { return it }
            try {
                val target = RabiRouteSdk().getMobileState(account.baseUrl, account.token).workers
                    .singleOrNull { it.id == computer && it.online } ?: error("MOBILE_COMPUTER_UNAVAILABLE")
                val response = transport.request(account.baseUrl, account.token, target, "GET",
                    "/api/voice-assistant/state?view=mobile", emptyMap(), ByteArray(0))
                check(response.statusCode in 200..299) { "MOBILE_ASSISTANT_HTTP_" + response.statusCode }
                val document = JSONObject(String(response.body, Charsets.UTF_8))
                check(document.optInt("code", -1) == 0)
                val value = document.getJSONObject("data").toString()
                worker = target
                state = value
                checkedAt = SystemClock.elapsedRealtime()
                error = null
                return value
            } catch (failure: Exception) {
                worker = null
                val code = connectionFailure(failure)
                if (code == "MOBILE_COMPUTER_AUTHORIZATION_CHANGED") state = null
                error = code
                throw IllegalStateException(code, failure)
            } finally {
                completedReads++
            }
        }
    }

    fun start() {
        active = this
        scheduler.execute(::tick)
    }

    private fun tick() {
        if (closed) return
        try {
            val relay = RabiLinkRelaySettings.load(app)
            val computer = selectedComputer(app)
            val old = session
            if (old?.account != relay || old.computer != computer) {
                old?.transport?.close()
                session = if (!relay.configured || computer.isNullOrBlank()) null else Session(relay, computer, app)
            }
            if (closed) { session?.transport?.close(); return }
            session?.refresh(false)
            failures = 0
        } catch (_: Exception) {
            failures = (failures + 1).coerceAtMost(5)
        }
        val delay = if (failures == 0) 25L else 1L shl failures
        if (!closed) runCatching { scheduler.schedule(::tick, delay, TimeUnit.SECONDS) }
    }

    override fun close() {
        closed = true
        if (active === this) active = null
        scheduler.shutdownNow()
        session?.transport?.close()
    }

    companion object {
        internal fun connectionFailure(failure: Exception): String {
            val status = (failure as? RabiHttpException)?.statusCode
                ?: failure.message?.removePrefix("MOBILE_ASSISTANT_HTTP_")?.toIntOrNull()
            return when {
                failure.message == "MOBILE_COMPUTER_UNAVAILABLE" -> "MOBILE_COMPUTER_UNAVAILABLE"
                status == 401 || status == 403 -> "MOBILE_COMPUTER_AUTHORIZATION_CHANGED"
                failure is java.net.SocketTimeoutException || status == 408 || status == 504 -> "MOBILE_ASSISTANT_TIMEOUT"
                else -> "MOBILE_COMPUTER_REQUEST_FAILED"
            }
        }
        @Volatile private var active: ResidentAssistant? = null
        fun current(account: RabiLinkRelayConfig, computer: String?): Session? =
            active?.session?.takeIf { it.account == account && it.computer == computer }
        fun selectedComputer(context: Context) = RabiLinkRelaySettings.computers(context)
            .singleOrNull { RabiLinkRelaySettings.isActive(context, it) }?.workerId
        fun modelKey(account: RabiLinkRelayConfig, computer: String?, kind: String) =
            "model:" + AsrDirectory.accountIdentity(account.baseUrl, account.token) + ":" + computer + ":" + kind
        @JvmStatic fun asrChoice(context: Context, account: RabiLinkRelayConfig): JSONObject? {
            val computer = selectedComputer(context) ?: return null
            val key = modelKey(account, computer, "asr")
            val raw = context.getSharedPreferences("mobile_assistant", Context.MODE_PRIVATE).getString(key, null) ?: return null
            return runCatching { JSONObject(raw) }.getOrNull()
        }
    }
}
