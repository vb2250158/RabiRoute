package com.rabi.link.assistant

import com.rabi.link.RabiComputerDirectoryCache
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class VoiceComputerDirectoryTest {
    private fun pc(id: String, online: Boolean, meta: String) =
        RabiLinkPc(id, "", "", "", "", online, "", JSONObject(meta))

    @Test fun directoryIncludesOfflineAndNonProvidersAndIsolatesBadRows() {
        val rows = RabiComputerDirectoryCache.display(listOf(
            pc("one", true, """{"capabilities":["speech"]}"""),
            pc("", false, "{}"), pc("two", false, """{"capabilities":["asr"]}"""),
            pc("two", true, "{}"), pc("old", true, "{}"),
            pc("three", true, """{"capabilities":["speech","asr"]}""")
        ))
        assertEquals(listOf("one", "two", "old", "three"), rows.map { it.name })
        assertEquals(listOf(false, true, null, true), rows.map { it.asr })
        assertEquals(listOf(true, false, true, true), rows.map { it.online })
        assertEquals(listOf("three", "old", "two"), VoiceComputerDirectory.priority(
            rows, listOf("three", "old", "one", "gone", "two", "two")))
        assertTrue(VoiceComputerDirectory.priority(rows, emptyList()).isEmpty())
    }
}
