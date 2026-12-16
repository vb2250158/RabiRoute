package com.rabi.link.transport

import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiLinkAsrSettings
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AsrDirectoryTest {
    private var now = 0L
    private val ttl = 30_000_000_000L
    private val cache = AsrDirectory.Cache { now }
    private val empty = RabiLinkAsrSettings(emptyList(), "")
    private fun directory(online: Boolean) = RabiLinkAsrSettings(
        listOf(RabiLinkPc("test", "guid", "test", "", "", online, "", JSONObject().put("online", online))), "")

    @Test fun failedRefreshOfAnUnusableDirectoryStaysAFailureWithoutExtraRequests() {
        for (old in listOf(empty, directory(false))) {
            var reads = 0
            cache.update("one", old)
            now += ttl - 1
            assertSame(old, cache.load("one") { error("too early") })
            now++
            repeat(3) {
                assertThrows(IllegalStateException::class.java) {
                    cache.load("one") { reads++; error("directory unavailable") }
                }
            }
            assertEquals(1, reads)
            now += ttl
            val restored = directory(true)
            assertSame(restored, cache.load("one") { restored })
        }
    }

    @Test fun explicitSaveClearsTheFailedReadAndASecondAccountNeverInheritsTheCache() {
        cache.update("one", empty)
        now += ttl
        assertThrows(IllegalStateException::class.java) { cache.load("one") { error("offline") } }
        val saved = directory(true)
        cache.update("one", saved)
        assertSame(saved, cache.load("one") { error("duplicate read") })
        assertThrows(IllegalStateException::class.java) { cache.load("two") { error("unavailable") } }
        assertSame(empty, cache.load("two") { empty })
    }

    @Test fun transientFailurePreservesKnownOnlineOrderButRevocationClearsIt() {
        val known = directory(true)
        cache.update("one", known)
        now += ttl
        assertSame(known, cache.load("one") { error("temporary") })
        for (status in listOf(401, 403)) {
            now += ttl
            assertThrows(RabiHttpException::class.java) {
                cache.load("one") { throw RabiHttpException(status, "denied") }
            }
            assertThrows(IllegalStateException::class.java) { cache.load("one") { error("offline") } }
            cache.update("one", known)
        }
    }
}
