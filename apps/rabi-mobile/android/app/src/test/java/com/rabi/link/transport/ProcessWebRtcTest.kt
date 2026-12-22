package com.rabi.link.transport

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class ProcessWebRtcTest {
    @Test fun simultaneousConnectionsWaitForASingleNativeInitialization() {
        val connections = 12
        val started = CountDownLatch(connections)
        val calls = AtomicInteger()
        val initialized = AtomicInteger()
        val runtime = WebRtcInitializer<Unit> {
            calls.incrementAndGet()
            check(started.await(10, TimeUnit.SECONDS))
            initialized.incrementAndGet()
        }
        val pool = Executors.newFixedThreadPool(connections)
        try {
            val results = List(connections) {
                pool.submit<Int> {
                    started.countDown()
                    runtime.ensureInitialized(Unit)
                    initialized.get()
                }
            }
            results.forEach { assertEquals(1, it.get(15, TimeUnit.SECONDS)) }
            assertEquals(1, calls.get())
        } finally {
            pool.shutdownNow()
        }
    }

    @Test fun failedInitializationCanBeRetried() {
        val calls = mutableListOf<String>()
        val runtime = WebRtcInitializer<String> {
            calls.add(it)
            check(it != "failed")
        }
        assertThrows(IllegalStateException::class.java) { runtime.ensureInitialized("failed") }
        runtime.ensureInitialized("retry")
        runtime.ensureInitialized("already ready")
        assertEquals(listOf("failed", "retry"), calls)
    }
}
