package com.rabi.link

import com.rabi.link.modules.rokid.GlassCardInstaller.MAX_BYTES
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AgentGlassCardPreviewTest {
    @Test fun acceptsOnlyComputerSessionRoutes() {
        assertTrue(AgentGlassCardPreview.isSession("/roles/agent-sessions?source=&thread=abc"))
        assertTrue(AgentGlassCardPreview.isSession("/roles/demo/agent-sessions"))
        for (fragment in listOf(null, "/roles/demo/config?tab=agent-sessions", "/roles/agent-sessions/other",
            "/roles/demo/chat", "/roles/a/b/agent-sessions")) assertFalse(AgentGlassCardPreview.isSession(fragment))
    }

    @Test fun decodesTheSelectedBlockOnceAndLimitsUtf8Bytes() {
        val prefix = "{\n\"title\":\"你好 \\\" \\n "
        val suffix = "\"}"
        val atLimit = prefix + "a".repeat(MAX_BYTES - (prefix + suffix).toByteArray().size) + suffix
        assertEquals(atLimit, AgentGlassCardPreview.decode(JSONObject.quote(atLimit)))
        assertNull(AgentGlassCardPreview.decode(JSONObject.quote(atLimit + "a")))
        for (invalid in listOf(null, "null", "{}", "[]", "true", "\"\"", "\"unterminated"))
            assertNull(AgentGlassCardPreview.decode(invalid))
    }
}
