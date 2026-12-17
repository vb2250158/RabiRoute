package com.rabi.link;

/** Main-thread projection of requests actually sent during the current live assistant capture. */
final class GlassAssistantFeed {
    /** One instance per microphone lease. Only an open segment, including its trailing pause, is visible. */
    static final class Meter {
        private static final long SAMPLE_MS = 250L, STALE_MS = 1500L;
        private final java.util.function.LongFunction<float[]> snapshot;
        private long lastFrame = -1, nextSample;
        private int level = -1;

        Meter(java.util.function.LongFunction<float[]> snapshot) { this.snapshot = snapshot; }

        /** Called at PCM cadence. Read the existing 100 ms RMS bars at most four times per second. */
        synchronized boolean accept(long elapsed, boolean segmentOpen) {
            if (elapsed < lastFrame) return false;
            lastFrame = elapsed;
            if (!segmentOpen) {
                nextSample = 0;
                boolean changed = level >= 0;
                level = -1;
                return changed;
            }
            if (elapsed < nextSample) return false;
            nextSample = elapsed + SAMPLE_MS;
            float[] bars = snapshot.apply(elapsed);
            float peak = 0f;
            for (int i = Math.max(0, bars.length - 3); i < bars.length; i++) peak = Math.max(peak, bars[i]);
            // Compress speech dynamics while leaving the noise floor still.
            int value = peak < 0.002f ? 0 : (int) Math.round(10 * Math.sqrt(Math.min(1, peak / 0.20)));
            if (level == value) return false;
            level = value;
            return true;
        }

        synchronized int current(long elapsed) {
            if (elapsed - lastFrame >= STALE_MS) level = -1;
            return level;
        }

        synchronized long expiresIn(long elapsed) {
            return Math.max(0L, lastFrame + STALE_MS - elapsed);
        }
    }

    private static final long MAX_DELAY_MS = com.rabi.link.protocol.GlassVoice.TIMEOUT;
    private String capture = "", latestEvent = "", utteranceObserver = "";
    private long visibleSince, latestEnd, backgroundCutoff;
    private boolean pending, completed;

    void begin(String captureId) {
        capture = captureId;
        utteranceObserver = "";
        backgroundCutoff = 0;
        resetFrame();
    }

    private void resetFrame() {
        latestEvent = "";
        visibleSince = latestEnd = 0;
        pending = completed = false;
    }

    boolean active() { return !capture.isEmpty(); }

    /** The recorder keeps saving while the foreground recognizer owns the same microphone audio. */
    boolean selectUtterance(String observer, boolean enabled, long now) {
        if (!active() || observer == null || observer.isEmpty()) return false;
        if (enabled) {
            if (observer.equals(utteranceObserver)) return false;
            utteranceObserver = observer;
        } else {
            if (!observer.equals(utteranceObserver)) return false;
            utteranceObserver = "";
            backgroundCutoff = now;
        }
        resetFrame();
        return true;
    }

    boolean startUtterance(long since, String observer, String eventId, long now) {
        if (utteranceObserver.isEmpty() || !utteranceObserver.equals(observer)) return false;
        return startFrame(since, eventId, now, now);
    }

    String finishUtterance(long since, String observer, String eventId, long now, String text) {
        if (utteranceObserver.isEmpty() || !utteranceObserver.equals(observer)) return null;
        return finishFrame(since, eventId, latestEnd, now, text);
    }

    boolean start(long since, String captureId, String eventId, long endedAt, long now) {
        if (!active() || !capture.equals(captureId) || !utteranceObserver.isEmpty() || endedAt <= backgroundCutoff) return false;
        return startFrame(since, eventId, endedAt, now);
    }

    private boolean startFrame(long since, String eventId, long endedAt, long now) {
        if (since <= 0 || endedAt < since
                || endedAt > now || now - endedAt > MAX_DELAY_MS || eventId == null || eventId.isEmpty()
                || endedAt < latestEnd) return false;
        // A fallback worker for the same request must not restart the glyph. A failed request may retry.
        if (endedAt == latestEnd && (pending || completed || !latestEvent.equals(eventId))) return false;
        visibleSince = since;
        latestEvent = eventId;
        latestEnd = endedAt;
        pending = true;
        completed = false;
        return true;
    }

    /** A cached receipt, another capture, or a late failure cannot replace the current frame. */
    String finish(long since, String captureId, String eventId, long endedAt, long now, String text) {
        if (!capture.equals(captureId) || !utteranceObserver.isEmpty() || endedAt <= backgroundCutoff) return null;
        return finishFrame(since, eventId, endedAt, now, text);
    }

    private String finishFrame(long since, String eventId, long endedAt, long now, String text) {
        if (!pending || since != visibleSince
                || !latestEvent.equals(eventId) || endedAt != latestEnd) return null;
        pending = false;
        completed = text != null;
        return completed && !text.trim().isEmpty() && now >= endedAt && now - endedAt <= MAX_DELAY_MS
                ? "final" : "clear";
    }
}
