package com.rabi.link

import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RabiPcHistoryPreviewTest {
    private val now = 1_750_000_000_000L
    private val scope = "test-scope"
    private val rows = (1..60).map {
        RabiPcHistory.Conversation("private-message-key-$it", "title-$it", "private-subtitle-$it", "private-message-body-$it", now - it)
    }
    private val snapshot = RabiPcHistoryPreview.Snapshot("computer", "guid", "Test PC", "role", "Test role",
        RabiPcHistoryPreview.labels(rows))

    @Test fun storesOnlyBoundedCatalogLabelsAndTimestamps() {
        val encoded = RabiPcHistoryPreview.encode(snapshot, scope, now)
        assertFalse(encoded.contains("private-"))
        val restored = requireNotNull(RabiPcHistoryPreview.decode(encoded, scope, now))
        assertEquals(30, restored.rows.size)
        assertEquals(RabiPcHistoryPreview.Row("title-1", now - 1L), restored.rows.first())
        assertEquals(snapshot, restored)
        val longTitle = rows.first().copy(title = "字".repeat(200))
        assertEquals(160, RabiPcHistoryPreview.labels(listOf(longTitle)).single().title.length)
    }

    @Test fun rejectsExpiredFutureForeignAndCorruptSnapshots() {
        val encoded = RabiPcHistoryPreview.encode(snapshot, scope, now)
        assertNull(RabiPcHistoryPreview.decode(encoded, "other-account", now))
        assertNull(RabiPcHistoryPreview.decode(encoded, scope, now + 86_400_000L))
        assertNull(RabiPcHistoryPreview.decode(encoded, scope, now - 1L))
        assertNull(RabiPcHistoryPreview.decode(encoded.dropLast(1), scope, now))
        assertNull(RabiPcHistoryPreview.decode(" ".repeat(65_537), scope, now))
    }

    @Test fun requiresExactComputerAndPreservesVerifiedEmptyPage() {
        val computer = RabiLinkPc("computer", "guid", "Test PC", "", "", true, "", JSONObject())
        assertTrue(snapshot.matches(computer))
        assertFalse(snapshot.matches(computer.copy(id = "different")))
        assertFalse(snapshot.matches(computer.copy(guid = "replacement")))
        val empty = snapshot.copy(rows = emptyList())
        val encoded = RabiPcHistoryPreview.encode(empty, scope, now)
        assertEquals(empty, RabiPcHistoryPreview.decode(encoded, scope, now))
        val unidentified = RabiPcHistoryPreview.encode(empty.copy(computerGuid = ""), scope, now)
        assertNull(RabiPcHistoryPreview.decode(unidentified, scope, now))
    }

    @Test fun historyEventRefreshesOnlyVisibleMatchingDeviceAndAccount() {
        val computer = RabiLinkPc("computer", "guid", "Test PC", "", "", true, "", JSONObject())
        val event = RabiPcHistory.CatalogInvalidation(scope, computer.id, computer.guid)
        assertTrue(event.matches(true, scope, computer))
        assertFalse(event.matches(false, scope, computer))
        assertFalse(event.matches(true, "other-app", computer))
        assertFalse(event.matches(true, scope, null))
        assertFalse(event.copy(workerId = "wrong-worker").matches(true, scope, computer))
        assertFalse(event.copy(workerGuid = "old-guid").matches(true, scope, computer))
        assertFalse(event.copy(workerGuid = "").matches(true, scope, computer.copy(guid = "")))
    }
}
