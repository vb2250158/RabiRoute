package com.rabi.link.protocol;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.BatteryManager;

/** A snapshot of the device running this widget, sampled outside the draw loop. */
public final class WidgetBattery {
    public final int level; // Percent, or -1 when unavailable.
    public final boolean charging; // Includes full batteries still on external power.
    public final boolean full;

    private static final WidgetBattery UNKNOWN = new WidgetBattery(-1, false, false);

    private WidgetBattery(int level, boolean charging, boolean full) {
        this.level = level;
        this.charging = charging;
        this.full = full;
    }

    /** Reads the sticky system broadcast without retaining a receiver or context. */
    public static WidgetBattery read(Context context) {
        try {
            Intent intent = context.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (intent != null) {
                if (!intent.getBooleanExtra(BatteryManager.EXTRA_PRESENT, true)) return UNKNOWN;
                return snapshot(intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1),
                        intent.getIntExtra(BatteryManager.EXTRA_SCALE, -1),
                        intent.getIntExtra(BatteryManager.EXTRA_STATUS, BatteryManager.BATTERY_STATUS_UNKNOWN),
                        intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, -1));
            }
        } catch (RuntimeException unavailable) {
            // Some device builds restrict the sticky broadcast. Try capacity alone.
        }
        try {
            BatteryManager manager = (BatteryManager) context.getSystemService(Context.BATTERY_SERVICE);
            if (manager != null) {
                return snapshot(manager.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY),
                        100, BatteryManager.BATTERY_STATUS_UNKNOWN, -1);
            }
        } catch (RuntimeException unavailable) {
            // A missing battery service must not interrupt the widget connection.
        }
        return UNKNOWN;
    }

    static WidgetBattery snapshot(int value, int scale, int status, int plugged) {
        int level = value >= 0 && scale > 0 && value <= scale
                ? (int) Math.round(value * 100.0 / scale) : -1;
        boolean full = status == BatteryManager.BATTERY_STATUS_FULL && plugged > 0;
        boolean charging = status == BatteryManager.BATTERY_STATUS_CHARGING && plugged != 0;
        return new WidgetBattery(level, charging || full, full);
    }
}
