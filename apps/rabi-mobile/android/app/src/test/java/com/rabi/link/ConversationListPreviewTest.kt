package com.rabi.link

import org.junit.Assert.assertEquals
import org.junit.Test

class ConversationListPreviewTest {
    @Test fun shortMessagesKeepTheirFullTextOnOneLine() {
        assertEquals("一 二 三", conversationListPreview("一\n二\r三"))
        assertEquals("a".repeat(160), conversationListPreview("a".repeat(160)))
    }

    @Test fun largeMessagesKeepASurrogatePairAtTheCut() {
        val prefix = "a".repeat(159) + "🎤"
        assertEquals(prefix, conversationListPreview(prefix))
        assertEquals(prefix + "…", conversationListPreview(prefix + "b".repeat(1_000_000)))
    }
}
