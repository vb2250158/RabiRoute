package com.rabi.link.modules.rokid

import com.rabi.link.protocol.GlassWidgets
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class PetAssetQueueTest {
    @Test fun serializesAFullLayoutAndOnlyRunsTheLatestActionForEachPet() {
        val queue = PetAssetQueue(GlassWidgets.MAX_ITEMS)
        val busy = CountDownLatch(1)
        val release = CountDownLatch(1)
        val done = CountDownLatch(1)
        val calls = mutableListOf<String>()
        assertTrue(queue.submit(Any()) {
            busy.countDown()
            release.await(10, TimeUnit.SECONDS)
        })
        try {
            assertTrue(busy.await(5, TimeUnit.SECONDS))
            val owners = List(GlassWidgets.MAX_ITEMS) { Any() }
            owners.forEachIndexed { id, owner ->
                assertTrue(queue.submit(Any()) { calls.add("idle$id") })
                assertTrue(queue.submit(owner) { calls.add("stale$id") })
            }
            val preview = Any()
            assertTrue(queue.submit(preview) { calls.add("stale preview") })
            assertFalse(queue.submit(Any()) { calls.add("overflow") })
            owners.forEachIndexed { id, owner ->
                assertTrue(queue.submit(owner) { calls.add("active$id") })
            }
            queue.cancel(owners.last())
            assertTrue(queue.submit(preview) { done.countDown() })
            assertTrue(calls.isEmpty())
        } finally {
            release.countDown()
        }
        assertTrue(done.await(5, TimeUnit.SECONDS))
        val expected = (0 until GlassWidgets.MAX_ITEMS).map { "idle$it" } +
            (0 until GlassWidgets.MAX_ITEMS - 1).map { "active$it" }
        assertEquals(expected, calls)
    }
}
