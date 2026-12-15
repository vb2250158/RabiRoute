package com.rabi.link.protocol;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.LinkedHashMap;
import java.util.Map;

/** Shared phone/glasses display policy. All event times use the receiver's uptimeMillis. */
public final class GlassDisplay {
    private static final String[] TRIGGERS = {
            "agent", "message", "minute", "pet", "voice", "record", "delivery", "battery"
    };
    private static final int ALL = (1 << TRIGGERS.length) - 1;

    private boolean always = true;
    private boolean locked;
    private boolean screenOff;
    private String gate = "any";
    private boolean phoneLocked;
    private boolean phoneOff;
    private int seconds = 5;
    private int triggers = ALL;
    private long lastEvent = -1;

    private static int bit(Object trigger) {
        for (int i = 0; i < TRIGGERS.length; i++)
            if (TRIGGERS[i].equals(trigger)) return 1 << i;
        return 0;
    }

    private static int mask(JSONArray selected) {
        if (selected == null) return ALL;
        int result = 0;
        for (int i = 0; i < selected.length() && result != ALL; i++)
            result |= bit(selected.opt(i));
        return result;
    }

    private static int frameRate(Object raw) {
        if (raw instanceof Number) {
            double n = ((Number) raw).doubleValue();
            if (n == 15 || n == 60) return (int) n;
        }
        return 30;
    }

    private static int duration(Object raw) {
        if (raw instanceof Number) {
            double n = ((Number) raw).doubleValue();
            if (n == 3 || n == 5 || n == 10 || n == 30) return (int) n;
        }
        return 5;
    }

    private static int brightness(Object raw) {
        if (raw instanceof Number) {
            double n = ((Number) raw).doubleValue();
            if (n >= 0 && n <= 100 && n == Math.rint(n)) return (int) n;
        }
        return -1; // Use system brightness.
    }

    /** Return a new JSON object, in canonical trigger order, with no unrecognized fields. */
    public static JSONObject normalize(JSONObject raw) {
        GlassDisplay display = new GlassDisplay();
        display.configure(raw, false);
        JSONArray selected = new JSONArray();
        for (int i = 0; i < TRIGGERS.length; i++)
            if ((display.triggers & (1 << i)) != 0) selected.put(TRIGGERS[i]);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("always", display.always);
        result.put("seconds", display.seconds);
        result.put("locked", display.locked);
        result.put("screenOff", display.screenOff);
        result.put("gate", display.gate);
        result.put("triggers", selected);
        // Rendering preferences travel with the policy but do not change event timing.
        result.put("follow", raw != null && Boolean.TRUE.equals(raw.opt("follow")));
        result.put("brightness", brightness(raw == null ? null : raw.opt("brightness")));
        result.put("fps", frameRate(raw == null ? null : raw.opt("fps")));
        return new JSONObject(result);
    }

    public void configure(JSONObject display, boolean phoneLocked) {
        configure(display, phoneLocked, false);
    }

    public void configure(JSONObject display, boolean phoneLocked, boolean phoneOff) {
        boolean nextAlways = display == null || !Boolean.FALSE.equals(display.opt("always"));
        boolean nextLocked = display != null && Boolean.TRUE.equals(display.opt("locked"));
        boolean nextOff = !nextLocked && display != null && Boolean.TRUE.equals(display.opt("screenOff"));
        String nextGate = "any";
        if (!nextAlways && !nextLocked && !nextOff) {
            Object value = display.opt("gate");
            if ("locked".equals(value) || "off".equals(value)) nextGate = (String) value;
        }
        int nextSeconds = duration(display == null ? null : display.opt("seconds"));
        int nextTriggers = mask(display == null ? null : display.optJSONArray("triggers"));
        // Retire pending events on policy changes, but not on repeated state heartbeats.
        if (always != nextAlways || locked != nextLocked || screenOff != nextOff || !gate.equals(nextGate)
                || seconds != nextSeconds || triggers != nextTriggers)
            lastEvent = -1;
        always = nextAlways;
        locked = nextLocked;
        screenOff = nextOff;
        gate = nextGate;
        seconds = nextSeconds;
        triggers = nextTriggers;
        this.phoneLocked = phoneLocked;
        this.phoneOff = phoneOff;
        if (!acceptsEvents()) lastEvent = -1;
    }

    private boolean continuous() {
        return always || (locked && phoneLocked) || (screenOff && phoneOff);
    }

    private boolean acceptsEvents() {
        return !continuous() && (!"locked".equals(gate) || phoneLocked) && (!"off".equals(gate) || phoneOff);
    }

    public void trigger(String trigger, long now) {
        if (acceptsEvents() && (triggers & bit(trigger)) != 0 && now >= 0)
            lastEvent = Math.max(lastEvent, now);
    }

    public boolean visible(long now) {
        return remaining(now) > 0;
    }

    public long remaining(long now) {
        if (continuous()) return Long.MAX_VALUE;
        if (lastEvent < 0 || now < lastEvent) return 0;
        return Math.max(0, seconds * 1000L - (now - lastEvent));
    }
}
