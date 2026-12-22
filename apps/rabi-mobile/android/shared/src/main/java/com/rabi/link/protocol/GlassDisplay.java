package com.rabi.link.protocol;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/** All event timers run on the receiver's elapsedRealtime clock, including deep sleep. */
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

    // Absent mode preserves the original global-trigger policy and its saved JSON contract.
    private String mode;
    private boolean onlyOff;
    private Map<String,Integer> rules = new LinkedHashMap<>();
    private final Map<String,Long> active = new HashMap<>();
    private Set<String> installed;
    private static final int PIN = 32, HOUR = 64, SECONDS = 31;
    private static final Pattern PET_ID = Pattern.compile("pet-[0-9]{1,9}");

    private static String modeOf(JSONObject raw) {
        if (raw == null) return null;
        String value = raw.optString("mode");
        return "always".equals(value) || "event".equals(value) || "off".equals(value) ? value : null;
    }

    private static final int DEFAULT_RULE = PIN | 5;

    private static int readRule(Object raw) {
        if (raw instanceof Number) {
            int packed = ((Number) raw).intValue();
            if (packed == ((Number) raw).doubleValue() && packed >= 0 && packed < 128 &&
                    (packed & SECONDS) >= 1 && (packed & SECONDS) <= 30) return packed;
        }
        if (!(raw instanceof JSONObject)) return DEFAULT_RULE;
        JSONObject row = (JSONObject) raw;
        Object seconds = row.opt("seconds");
        double n = seconds instanceof Number ? ((Number) seconds).doubleValue() : 5;
        int rule = n >= 1 && n <= 30 && n == Math.rint(n) ? (int) n : 5;
        if (!"event".equals(row.opt("mode"))) rule |= PIN;
        if ("hour".equals(row.opt("period"))) rule |= HOUR;
        return rule;
    }

    private static Map<String,Integer> parseRules(JSONObject raw) {
        Map<String,Integer> values = new LinkedHashMap<>();
        JSONObject rows = raw.optJSONObject("rules");
        if (rows == null) return values;
        Iterator<String> keys = rows.keys();
        while (keys.hasNext() && values.size() < GlassWidgets.MAX_ITEMS) {
            String id = keys.next();
            if (Arrays.asList(GlassWidgets.KEYS).contains(id) || PET_ID.matcher(id).matches() || GlassCard.isId(id))
                values.put(id, readRule(rows.opt(id)));
        }
        return values;
    }

    private static JSONObject encode(JSONObject raw, boolean compact) {
        Map<String,Object> result = new LinkedHashMap<>();
        result.put("mode", modeOf(raw));
        result.put("onlyOff", Boolean.TRUE.equals(raw.opt("onlyOff")));
        result.put("follow", Boolean.TRUE.equals(raw.opt("follow")));
        result.put("brightness", brightness(raw.opt("brightness")));
        result.put("fps", frameRate(raw.opt("fps")));
        Map<String,Object> rows = new LinkedHashMap<>();
        for (Map.Entry<String,Integer> entry : parseRules(raw).entrySet()) {
            int code = entry.getValue();
            if (compact) {
                rows.put(entry.getKey(), code);
            } else {
                Map<String,Object> row = new LinkedHashMap<>();
                row.put("mode", (code & PIN) != 0 ? "pin" : "event");
                row.put("period", (code & HOUR) != 0 ? "hour" : "minute");
                row.put("seconds", code & SECONDS);
                rows.put(entry.getKey(), new JSONObject(row));
            }
        }
        result.put("rules", new JSONObject(rows));
        return new JSONObject(result);
    }

    /** Keep the 16-slot heartbeat below CXR's 1 KiB payload. Persist only normalize() output. */
    public static JSONObject wire(JSONObject raw) {
        return modeOf(raw) == null ? normalize(raw) : encode(raw, true);
    }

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

    /** Keep existing global policies intact until the user explicitly edits the component rules. */
    public static JSONObject normalize(JSONObject raw) {
        if (modeOf(raw) != null) return encode(raw, false);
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
        String nextMode = modeOf(display);
        if (nextMode != null) {
            Map<String,Integer> next = parseRules(display);
            boolean gateOff = "event".equals(nextMode) && Boolean.TRUE.equals(display.opt("onlyOff"));
            if (!nextMode.equals(mode) || gateOff != onlyOff) active.clear();
            // A rule edit retires just that slot, not another pet or a currently visible reply.
            active.keySet().removeIf(id -> rule(id) != next.getOrDefault(id, defaultRule(id)));
            rules = next;
            mode = nextMode;
            onlyOff = gateOff;
            this.phoneOff = phoneOff;
            if (!allowed()) active.clear();
            lastEvent = -1;
            return;
        }
        mode = null;
        active.clear();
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
        if (trigger == null || now < 0 || (installed != null && !installed.contains(trigger))) return;
        if (mode != null) {
            if (!allowed() || pinned(trigger)) return;
            long until = now + (rule(trigger) & SECONDS) * 1000L;
            active.merge(trigger, until, Math::max);
            return;
        }
        if ("question".equals(trigger) || "reply".equals(trigger)) trigger = "message";
        else if ("completed".equals(trigger)) trigger = "agent";
        else if ("phoneBattery".equals(trigger)) trigger = "battery";
        else if ("clock".equals(trigger)) trigger = "minute";
        else if (trigger.startsWith("pet-")) trigger = "pet";
        if (acceptsEvents() && (triggers & bit(trigger)) != 0)
            lastEvent = Math.max(lastEvent, now);
    }

    // The writing glyph runs until the reply or timeout. The result gets its full reading window.
    public void voiceStarted(long now,boolean writing) {
        trigger("voice",now);
        if(writing && mode!=null && active.containsKey("voice"))active.put("voice",now+GlassVoice.TIMEOUT);
    }

    private boolean allowed() {
        return phoneOff || !("off".equals(mode) || onlyOff);
    }

    private static int defaultRule(String id) {
        return "completed".equals(id) || "voice".equals(id) || "question".equals(id) ? 5 : DEFAULT_RULE;
    }
    private int rule(String id) { return rules.getOrDefault(id,defaultRule(id)); }
    private boolean pinned(String id) { return (rule(id) & PIN) != 0; }

    public void setVisibleItems(Set<String> ids) {
        installed = ids;
        active.keySet().retainAll(ids);
    }

    public void forget(String id) { active.remove(id); }

    /** Ongoing capture is visible under a continuous global gate. Event mode still has a deadline. */
    public boolean showsCapture() {
        return mode==null ? continuous() : allowed() && !"event".equals(mode);
    }

    public boolean showsItem(String id, long now) {
        // Called only after the global gate has allowed this frame.
        return mode == null || pinned(id) || active.getOrDefault(id, 0L) > now;
    }

    public int contentSeconds(String id, int fallback) {
        return mode == null || pinned(id) ? fallback : rule(id) & SECONDS;
    }

    public boolean clockTriggers() {
        if (installed != null && !installed.contains("clock")) return false;
        return mode == null ? acceptsEvents() && (triggers & bit("minute")) != 0 : allowed() && !pinned("clock");
    }

    public boolean hourly() { return mode != null && (rule("clock") & HOUR) != 0; }

    /** Use the actual boundary, not the first frame after resume. A missed minute must not wake a stale timer. */
    public void clockBoundary(long now, long millisIntoMinute, boolean wholeHour) {
        if (clockTriggers() && (!hourly() || wholeHour) && millisIntoMinute >= 0 && millisIntoMinute < 60000)
            trigger("clock", now - millisIntoMinute);
    }

    public boolean visible(long now) {
        return remaining(now) > 0;
    }

    public long remaining(long now) {
        if (mode != null) {
            if (!allowed()) return 0;
            long wait = Long.MAX_VALUE;
            for (Iterator<Long> it = active.values().iterator(); it.hasNext();) {
                long left = it.next() - now;
                if (left <= 0) it.remove();
                else wait = Math.min(wait, left);
            }
            if (wait != Long.MAX_VALUE) return wait;
            if ("event".equals(mode)) return 0;
            if (installed != null) {
                for (String id : installed) if (pinned(id)) return Long.MAX_VALUE;
                return 0;
            }
            return Long.MAX_VALUE;
        }
        if (continuous()) return Long.MAX_VALUE;
        if (lastEvent < 0 || now < lastEvent) return 0;
        return Math.max(0, seconds * 1000L - (now - lastEvent));
    }
}
