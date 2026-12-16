package com.rabi.link.recording;

import java.util.UUID;

/** The local capture id and the ASR history tag are independent of the current conversation. */
public final class AssistantSpeech {
    private AssistantSpeech() {}
    private static final String PREFIX = "assistant_";
    public static final String HISTORY_SESSION = "mobile-assistant-background";

    public interface Listener {
        void result(String model, long start, long end, org.json.JSONObject result);
    }
    private static volatile Listener listener;
    public static synchronized void observe(Listener value) { listener = value; }
    public static synchronized void release(Listener value) { if (listener == value) listener = null; }
    public static void publish(String model, long start, long end, org.json.JSONObject result) {
        Listener target = listener;
        if (target != null) target.result(model, start, end, result);
    }

    public static String newCaptureId() { return PREFIX + UUID.randomUUID(); }
    public static boolean isCapture(String id) { return id != null && id.startsWith(PREFIX); }

    static boolean matchesAccount(String active, String receipt) {
        return active != null && !active.isEmpty() && active.equals(receipt);
    }

    static boolean eligible(String id, long endedAt, long windowStartedAt, long before) {
        return isCapture(id) && endedAt > 0 && endedAt >= windowStartedAt &&
                endedAt <= before && before - endedAt <= 90_000L;
    }
}
