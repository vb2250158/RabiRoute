package com.rabi.link

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HomeVoiceStatusTest {
    private fun read(
        phase: String = "active", global: Boolean? = null, local: Boolean = true, running: Boolean = true,
        call: Boolean = false, recovering: Boolean = false, status: String = "",
        start: Long = 1_000L, frame: Long = 2_000L, now: Long = 3_000L,
    ) = HomeVoiceStatus.from(global, local, running, call, recovering, status, start, frame, now) {
        check(phase.isNotEmpty()) { "A disabled or stale capture must not consult ASR" }
        phase
    }

    @Test fun theGlobalSwitchDoesNotStartLocalCaptureOrOverrideAnExplicitOff() {
        val localOnly = read("", local = false)
        assertFalse(localOnly.enabled)
        assertEquals("off", localOnly.tone)
        assertFalse(read("", global = false).enabled)
        val notJoined = read("", global = true, local = false)
        assertTrue(notJoined.enabled)
        assertEquals("已开启，本机未收音", notJoined.label)
        assertEquals(0L, notJoined.frameExpiresAt)
        assertEquals("通话中 · 转写暂停", read("", call = true).label)
    }

    @Test fun staleWindowsAndRecoveryIgnoreEvenTheMostRecentServiceSuccess() {
        for (frame in listOf(0L, 999L, 3_001L)) {
            val idle = read("", frame = frame)
            assertEquals("等待收音", idle.label)
            assertEquals("waiting", idle.tone)
            assertEquals(0L, idle.frameExpiresAt)
        }
        assertEquals("等待恢复采集", read("", running = false).label)
        assertEquals("正在恢复记录", read("", recovering = true, running = false).label)
        assertEquals("等待权限", read("", status = "缺少录音权限", frame = 0).label)
        assertEquals("attention", read("", status = "采集失败", frame = 0).tone)
    }

    @Test fun availabilityAndProcessingAreDistinctFromASavedTranscript() {
        assertEquals("转写已就绪", read("ready").label)
        assertEquals("等待转写结果", read("processing").label)
        for (phase in listOf("ready", "starting", "processing")) assertEquals("waiting", read(phase).tone)
        val transcribing = read("active")
        assertEquals("live", transcribing.tone)
        assertEquals("常驻转写中", transcribing.label)
    }

    @Test fun captureContinuesDuringTimeoutAndFailuresNeverTurnGreen() {
        val timeout = read("timeout")
        assertEquals("正在收音 · 识别超时", timeout.label)
        assertTrue(timeout.enabled)
        assertEquals("正在收音 · 超时重试", read("retryTimeout").label)
        assertEquals("等待收音", read("retryTimeout", now = 5_501L).label)
        assertEquals("通话中 · 转写暂停", read("retryTimeout", call = true).label)
        for (phase in listOf("timeout", "retryTimeout", "offline", "network", "noOnline", "service", "reconnecting",
            "unconfigured", "missing", "phoneMissing", "phoneDenied", "phoneQuota", "phoneError", "unknown")) {
            assertEquals(phase, "attention", read(phase).tone)
        }
    }

    @Test fun expiryIsMeasuredFromTheLastFrameAndCannotBeExtendedByAnAsrRefresh() {
        assertEquals(5_501L, read("active").frameExpiresAt)
        assertEquals(5_501L, read("ready", now = 5_500L).frameExpiresAt)
        assertEquals("等待收音", read("", now = 5_501L).label)
        val timedOut = read("timeout", frame = 5_000L, now = 5_501L)
        assertEquals("attention", timedOut.tone)
        assertEquals(8_501L, timedOut.frameExpiresAt)
        assertEquals("正在收音 · 识别超时", timedOut.label)
    }
}
