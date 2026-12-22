package com.rabi.link

import android.os.SystemClock
import com.rabiroute.sdk.RabiLinkMobileState
import com.rabiroute.sdk.RabiRouteSdk
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask

/** Coalesce concurrent authenticated roster reads across chat, history, avatars and Agent activity. */
internal class WorkerDirectory<T>(private val now: () -> Long, private val load: (RabiLinkRelayConfig) -> T) {
    private class Flight<T>(val connection: RabiLinkRelayConfig, val request: FutureTask<T>) {
        var received: Long? = null
    }

    private var current: Flight<T>? = null

    @Synchronized fun invalidate() {
        current = null
    }

    /** Called on IO threads. A new connection never waits for an older account. */
    fun read(connection: RabiLinkRelayConfig, force: Boolean = false): T {
        val flight = synchronized(this) {
            current?.takeIf { it.connection == connection &&
                (it.received == null || !force && now() - requireNotNull(it.received) in 0L until 15_000L) }
                ?: Flight(connection, FutureTask { load(connection) }).also { current = it }
        }
        flight.request.run()
        return try {
            val value = flight.request.get()
            synchronized(this) {
                if (flight.received == null) flight.received = now()
            }
            value
        } catch (failure: ExecutionException) {
            synchronized(this) { if (current === flight) current = null }
            throw failure.cause ?: failure
        }
    }
}

internal val mobileWorkers = WorkerDirectory<RabiLinkMobileState>(SystemClock::elapsedRealtime) { connection ->
    val state = RabiRouteSdk().getMobileState(connection.baseUrl, connection.token)
    check(state.rawJson.optJSONArray("workers") != null) { "Missing computer directory" }
    state
}
