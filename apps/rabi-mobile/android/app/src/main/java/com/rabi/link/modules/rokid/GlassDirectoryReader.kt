package com.rabi.link.modules.rokid

import android.content.Context
import com.rabi.link.RabiLinkRelayConfig
import com.rabi.link.transport.RabiBufferedManagerTransport
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabi.link.transport.PeerLanSignal
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiLinkManagerHttpResponse
import com.rabiroute.sdk.RabiLinkPc
import com.rabiroute.sdk.RabiRouteSdk
import java.net.SocketTimeoutException
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/** Small, authenticated directory GETs only. No mutations, history or asset streaming. */
internal class GlassDirectoryReader(context: Context, private val config: RabiLinkRelayConfig) : AutoCloseable {
    private val buffered = RabiBufferedManagerTransport(RabiRouteSdk(timeoutMs = 5_000))
    private val manager = RabiManagerHttpTransport(context)
    private val routes = GlassDirectoryRoutes()
    @Volatile private var closed = false

    fun get(worker: RabiLinkPc, path: String): RabiLinkManagerHttpResponse {
        val key = worker.id to worker.guid
        val local = PeerLanSignal.candidates(worker.rawJson.optJSONArray("peerUrls")).any { it.local }
        return routes.read(key, local) { native ->
            check(!closed)
            if (native) manager.request(config.baseUrl, config.token, worker, "GET", path, headers, empty)
            else buffered.request(config.baseUrl, config.token, worker, "GET", path, headers, empty, null, 8_000)
        }
    }

    override fun close() {
        closed = true
        manager.close()
    }

    private companion object {
        val headers = mapOf("accept" to "application/json")
        val empty = ByteArray(0)
    }
}

/** Keep a working route per computer. The native tunnel may have a longer timeout
 * for large transfers, so bound the entire directory read, including negotiation. */
internal class GlassDirectoryRoutes(private val budgetMs: Long = 24_000) {
    private val workingRoute = ConcurrentHashMap<Pair<String, String>, Boolean>()

    fun read(key: Pair<String, String>, preferNative: Boolean = false,
             fetch: (Boolean) -> RabiLinkManagerHttpResponse): RabiLinkManagerHttpResponse {
        val first = workingRoute[key] ?: preferNative
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(budgetMs)
        fun attempt(native: Boolean, firstAttempt: Boolean): RabiLinkManagerHttpResponse {
            val remaining = deadline - System.nanoTime()
            if (remaining <= 0) throw SocketTimeoutException("Directory deadline")
            val task = FutureTask { fetch(native) }
            pool.execute(task)
            try {
                val budget = if (firstAttempt) minOf(remaining, TimeUnit.SECONDS.toNanos(13)) else remaining
                return task.get(budget, TimeUnit.NANOSECONDS)
            } catch (_: TimeoutException) {
                throw SocketTimeoutException("Directory deadline")
            } catch (error: ExecutionException) {
                throw error.cause ?: error
            } finally {
                if (task.cancel(true)) pool.remove(task)
            }
        }
        val initial = try {
            attempt(first, true)
        } catch (_: SocketTimeoutException) {
            null
        } catch (error: RabiHttpException) {
            if (error.statusCode !in retryable) throw error
            null
        }
        if (initial != null && initial.statusCode !in retryable) return initial
        // Only retry a read after a timeout or gateway failure. Never retry a denial.
        val next = attempt(!first, false)
        if (next.statusCode == 200) workingRoute[key] = !first
        return next
    }

    private companion object {
        val retryable = setOf(408, 502, 503, 504)
        // Two Agent reads, two pet browsers and a background pet refresh. Bound
        // transient overlap when a timed-out socket is still unwinding.
        val pool = ThreadPoolExecutor(5, 5, 20L, TimeUnit.SECONDS, ArrayBlockingQueue(5),
            ThreadFactory { run -> Thread(run, "glass-directory").apply { isDaemon = true } })
            .apply { allowCoreThreadTimeOut(true) }
    }
}
