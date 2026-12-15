package com.rabi.link.protocol;

import android.os.BatteryManager;
import org.junit.Test;

import static org.junit.Assert.*;

public class WidgetBatteryTest {
    @Test public void sameLevelCanSwitchChargingState() {
        WidgetBattery battery = WidgetBattery.snapshot(125, 200, BatteryManager.BATTERY_STATUS_CHARGING,
                BatteryManager.BATTERY_PLUGGED_USB);
        assertEquals(63, battery.level);
        assertTrue(battery.charging);
        assertFalse(battery.full);
        assertFalse(WidgetBattery.snapshot(125, 200, BatteryManager.BATTERY_STATUS_DISCHARGING, 0).charging);
    }

    @Test public void fullRequiresExternalPowerForChargeIndicator() {
        WidgetBattery battery = WidgetBattery.snapshot(100, 100, BatteryManager.BATTERY_STATUS_FULL,
                BatteryManager.BATTERY_PLUGGED_WIRELESS);
        assertTrue(battery.full);
        assertTrue(battery.charging);
        assertFalse(WidgetBattery.snapshot(100, 100, BatteryManager.BATTERY_STATUS_FULL, 0).charging);
        assertFalse(WidgetBattery.snapshot(100, 100, BatteryManager.BATTERY_STATUS_FULL, -1).charging);
    }

    @Test public void pluggedAloneDoesNotImplyCharging() {
        int ac = BatteryManager.BATTERY_PLUGGED_AC;
        assertFalse(WidgetBattery.snapshot(80, 100, BatteryManager.BATTERY_STATUS_NOT_CHARGING, ac).charging);
        assertFalse(WidgetBattery.snapshot(80, 100, BatteryManager.BATTERY_STATUS_UNKNOWN, ac).charging);
        assertFalse(WidgetBattery.snapshot(80, 100, BatteryManager.BATTERY_STATUS_CHARGING, 0).charging);
        assertTrue(WidgetBattery.snapshot(80, 100, BatteryManager.BATTERY_STATUS_CHARGING, -1).charging);
    }

    @Test public void invalidValuesNeverMasqueradeAsEmptyOrFull() {
        int unknown = BatteryManager.BATTERY_STATUS_UNKNOWN;
        assertEquals(-1, WidgetBattery.snapshot(Integer.MIN_VALUE, 100, unknown, -1).level);
        assertEquals(-1, WidgetBattery.snapshot(0, 0, unknown, -1).level);
        assertEquals(-1, WidgetBattery.snapshot(101, 100, unknown, -1).level);
        assertEquals(0, WidgetBattery.snapshot(0, 100, unknown, -1).level);
    }
}
