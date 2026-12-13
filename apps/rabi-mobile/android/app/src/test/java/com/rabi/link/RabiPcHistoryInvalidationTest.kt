package com.rabi.link

import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RabiPcHistoryInvalidationTest {
    @Test fun historyEventRefreshesOnlyVisibleMatchingDeviceAndAccount() {
        val account = "fixture-account"
        val computer = RabiLinkPc("computer", "guid", "Test PC", "", "", true, "", JSONObject())
        val event = RabiPcHistory.CatalogInvalidation(account, computer.id, computer.guid)
        assertTrue(event.matches(true, account, computer))
        assertFalse(event.matches(false, account, computer))
        assertFalse(event.matches(true, "other-account", computer))
        assertFalse(event.matches(true, account, null))
        assertFalse(event.copy(workerId = "wrong-worker").matches(true, account, computer))
        assertFalse(event.copy(workerGuid = "old-guid").matches(true, account, computer))
        assertFalse(event.copy(workerGuid = "").matches(true, account, computer.copy(guid = "")))
        assertFalse(event.copy(accountScope = "").matches(true, "", computer))
        assertFalse(event.copy(workerId = "legacy-alias").matches(true, account, computer))
    }
}
