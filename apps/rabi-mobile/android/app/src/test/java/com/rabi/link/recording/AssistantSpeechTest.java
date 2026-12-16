package com.rabi.link.recording;

import org.junit.Test;
import static org.junit.Assert.*;

public final class AssistantSpeechTest {
    @Test public void unboundCaptureHasAnIndependentHistoryTag() {
        String id = AssistantSpeech.newCaptureId();
        assertTrue(AssistantSpeech.isCapture(id));
        assertTrue(id.matches("[A-Za-z0-9_-]{1,100}"));
        assertNotEquals(id, AssistantSpeech.newCaptureId());
        assertEquals("mobile-assistant-background", AssistantSpeech.HISTORY_SESSION);
        for (String other : new String[] { "call_01", "local", "video_01", "", null }) {
            assertFalse(AssistantSpeech.isCapture(other));
            assertFalse(AssistantSpeech.eligible(other, 80_000, 1_000, 100_000));
        }
    }

    @Test public void useCaptureEndAtWakeTimeWithinTheCurrentRecordingWindow() {
        String id = AssistantSpeech.newCaptureId();
        assertTrue(AssistantSpeech.eligible(id, 10_000, 5_000, 100_000));
        assertTrue(AssistantSpeech.eligible(id, 100_000, 5_000, 100_000));
        assertFalse(AssistantSpeech.eligible(id, 9_999, 5_000, 100_000));
        assertFalse(AssistantSpeech.eligible(id, 100_001, 5_000, 100_000));
        assertFalse(AssistantSpeech.eligible(id, 20_000, 21_000, 100_000));
        assertFalse(AssistantSpeech.eligible(id, 0, 0, 20_000));
    }

    @Test public void aDifferentAccountOrAnUnattributedReceiptIsExcluded() {
        assertTrue(AssistantSpeech.matchesAccount("current", "current"));
        assertFalse(AssistantSpeech.matchesAccount("current", "old"));
        assertFalse(AssistantSpeech.matchesAccount("current", ""));
        assertFalse(AssistantSpeech.matchesAccount("", ""));
        assertFalse(AssistantSpeech.matchesAccount(null, null));
    }
}
