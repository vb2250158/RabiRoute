package com.rabi.link;

/** Main-thread projection of the live assistant. Never reads the recording history. */
final class GlassAssistantFeed {
    private static final long MAX_DELAY_MS = 15_000;
    private String capture = "";
    private long visibleSince, lastEnd;
    private State lastState;

    enum State {
        LISTENING("正在收音", "listen"), STARTING("正在连接", "listen"), RETRYING("正在重连", "listen"),
        SETUP("待配置", "failed"), PC("电脑离线", "failed"), NETWORK("网络已断开", "failed"),
        MODEL("模型不可用", "failed"), ACCESS("授权异常", "failed"), SERVICE("识别服务异常", "failed");
        final String text, status;
        State(String text, String status) { this.text = text; this.status = status; }
    }

    void begin(String captureId) {
        capture = captureId;
        lastEnd = visibleSince = 0;
        lastState = null;
    }

    boolean active() { return !capture.isEmpty(); }

    boolean admit(long since, String captureId, String eventId, long endedAt, long now) {
        if (!active() || !capture.equals(captureId) || since <= 0 || endedAt < since
                || endedAt > now || now - endedAt > MAX_DELAY_MS || eventId == null || eventId.isEmpty()
                || endedAt <= lastEnd) return false;
        // A retried receipt keeps the same end time. Drop it and older out-of-order completions.
        lastEnd = endedAt;
        visibleSince = since;
        lastState = State.LISTENING;
        return true;
    }

    State changedState(long since, String phase) {
        if (!active() || since <= 0) return null;
        State next;
        switch (phase) {
            case "ready": case "active": case "processing": next = State.LISTENING; break;
            case "starting": next = State.STARTING; break;
            case "unconfigured": next = State.SETUP; break;
            case "offline": next = State.PC; break;
            case "network": next = State.NETWORK; break;
            case "missing": case "unavailable": case "modelError": next = State.MODEL; break;
            case "denied": next = State.ACCESS; break;
            case "reconnecting": next = State.RETRYING; break;
            default: next = State.SERVICE;
        }
        if (visibleSince == since && lastState == next) return null;
        visibleSince = since;
        lastState = next;
        return next;
    }
}
