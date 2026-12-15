package com.rabi.link.models

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class PhoneModelSourceTest {
    private fun catalog(vararg rows: Any) = JSONObject().put("code", 0)
        .put("data", JSONObject().put("services", JSONArray(rows.toList())))
        .toString().toByteArray()

    private fun item() = JSONObject().put("id", "row").put("name", "Example")
        .put("provider", "compatible").put("model", "test")

    @Test fun readOnlyFallbackIsBoundToTheSelectedComputerAndGeneration() {
        val settings = JSONObject(String(catalog(item().put("kind","llm").put("endpoint","https://example.invalid/v1/messages"))))
        val meta = JSONObject().put("rabiGuid", "pc").put("managerInstanceId", "manager")
            .put("applicationGenerationId", "before")
            .put("health", JSONObject().put("live", true).put("state", "degraded"))
        fun load(guid: String, change: Boolean = false) = readPhoneSettings(guid) { path ->
            when (path) {
                "/meta" -> meta
                "/api/model-services/api-models?view=configured" -> {
                    if (change) meta.put("applicationGenerationId", "after")
                    settings
                }
                else -> error("Unexpected read")
            }
        }
        assertFalse(load("pc").single().getBoolean("encrypted"))
        assertThrows(IllegalStateException::class.java) { load("wrong") }
        assertThrows(IllegalStateException::class.java) { load("pc", true) }
    }

    @Test fun encryptedDirectoryIsOnlyAPreview() {
        val entry = item().put("apiKey", "never-forward").put("other", "hidden")
        val row = phoneCatalog(catalog(entry), true).single()
        assertEquals(setOf("encrypted","id","name","model","provider"), row.keySet())
        assertTrue(row.getBoolean("encrypted"))
    }

    @Test fun olderManagerOnlySuppliesSafeTextSettings() {
        val address = "https://example.invalid/v1/chat/completions"
        val valid = item().put("kind", "llm").put("endpoint", address).put("secret", "hidden")
        val data = catalog(
            JSONObject.NULL, "bad", JSONObject(), item().put("kind","tts").put("endpoint",address),
            item().put("kind","llm").put("endpoint","http://127.0.0.1:1200/model"),
            item().put("kind","llm").put("endpoint","https://user@example.invalid/path"),
            item().put("kind","llm").put("endpoint","https://example.invalid/path?key=hidden"),
            valid
        )
        val row = phoneCatalog(data, false).single()
        assertEquals(address, row.getString("endpoint"))
        assertFalse(row.getBoolean("encrypted"))
        assertFalse(row.has("secret"))
    }
}
