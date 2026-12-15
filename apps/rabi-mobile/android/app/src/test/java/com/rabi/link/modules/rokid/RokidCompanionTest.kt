package com.rabi.link.modules.rokid

import org.junit.Assert.*
import org.junit.Test

class RokidCompanionTest {
    private val gate=CompanionWakeGate()

    @Test fun waitsForForegroundAndLaunchesOnce() {
        gate.unavailable()
        assertFalse(gate.take(0,false,true,false))
        assertTrue(gate.take(100,true,true,false))
        gate.unavailable()
        assertFalse(gate.take(90000,true,true,false))
    }

    @Test fun connectionOrDisableCancelsQueuedLaunch() {
        for(disabled in listOf(false,true)) {
            gate.unavailable()
            assertFalse(gate.take(0,true,!disabled,!disabled))
            assertFalse(gate.take(100,true,true,false))
        }
    }

    @Test fun healthyServiceOrBluetoothWaitDoesNotLaunch() {
        assertFalse(gate.take(0,true,true,true))
        assertFalse(gate.take(100,true,true,false))
    }

    @Test fun rapidReconnectCannotLoopBetweenApps() {
        gate.unavailable()
        assertTrue(gate.take(0,true,true,false))
        gate.reset()
        gate.unavailable()
        assertFalse(gate.take(5000,true,true,false))
        assertTrue(gate.take(60000,true,true,false))
    }

    @Test fun targetsMatchSdkSelection() {
        assertEquals("com.rokid.sprite.aiapp",RokidCompanion.packageName(false))
        assertEquals("com.rokid.sprite.global.aiapp",RokidCompanion.packageName(true))
    }
}
