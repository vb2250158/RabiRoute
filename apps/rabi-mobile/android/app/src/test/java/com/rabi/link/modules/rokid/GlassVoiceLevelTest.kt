package com.rabi.link.modules.rokid

import org.junit.Assert.*
import org.junit.Test

class GlassVoiceLevelTest {
    private val levels = GlassVoiceLevel()
    private val sent = mutableListOf<Int>()
    private fun push(level: Int, time: Long, renew: Boolean = false, accepted: Boolean = true) =
        levels.forward(level, time, renew) { sent += it; accepted }

    @Test fun quietAudioRenewsButStoppedAudioDoesNotWakeTheDisplay() {
        push(-1, 0, renew = true)
        push(0, 10)
        push(0, 10, renew = true) // First heartbeat immediately follows the ready callback.
        push(0, 500)
        push(0, 15010, renew = true)
        push(-1, 15011)
        push(-1, 30011, renew = true)
        assertEquals(listOf(0, 0, -1), sent)
    }

    @Test fun newConnectionOrNewlyVisibleVoiceWidgetResendsUnchangedLevel() {
        push(4, 0)
        push(4, 5000)
        levels.reset()
        push(4, 5001)
        assertEquals(listOf(4, 4), sent)
    }

    @Test fun appliesAtMostFourSamplesPerSecondAndStopCancelsThePendingPeak() {
        assertEquals(0L, push(1, 0))
        assertEquals(170L, push(5, 80))
        assertEquals(10L, push(6, 240))
        assertEquals(0L, push(8, 250))
        assertEquals(250L, push(10, 250))
        assertEquals(0L, push(-1, 251))
        assertEquals(0L, push(-1, 500))
        assertEquals(listOf(1, 8, -1), sent)
    }

    @Test fun retriesAnUnacceptedHeartbeatWithoutReplayingAnOlderLevel() {
        push(7, 0)
        assertEquals(250L, push(7, 15000, renew = true, accepted = false))
        assertEquals(0L, push(3, 15250))
        assertEquals(250L, push(-1, 15251, accepted = false))
        assertEquals(250L, push(-1, 15501, accepted = false))
        assertEquals(0L, push(-1, 15751, accepted = false))
        push(11, 16001)
        assertEquals(listOf(7, 7, 3, -1, -1, -1), sent)
    }
}
