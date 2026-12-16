package com.rabi.link.modules.rokid;

final class RokidCxrLinkState {
    private boolean cxrConnected;
    private boolean glassBtConnected;
    private boolean customViewOpened;
    private Boolean wearing;
    private Boolean screenOn;
    private long infoAt;
    private static volatile RokidCxrLinkState owner;

    void observe() { owner = this; }

    synchronized void deviceInfo(String value, boolean screen, long now) {
        if (!isLinkReady()) return;
        if ("true".equalsIgnoreCase(value) || "wearing".equalsIgnoreCase(value) || "worn".equalsIgnoreCase(value)) wearing = true;
        else if ("false".equalsIgnoreCase(value) || "not wearing".equalsIgnoreCase(value) || "unworn".equalsIgnoreCase(value)) wearing = false;
        screenOn = screen;
        infoAt = now;
    }

    synchronized void wearingChanged(boolean value) {
        if (isLinkReady()) wearing = value;
    }

    static org.json.JSONObject current(long now) throws org.json.JSONException {
        RokidCxrLinkState link = owner;
        return link == null ? new org.json.JSONObject().put("connected", false) : link.deviceState(now);
    }

    private synchronized org.json.JSONObject deviceState(long now) throws org.json.JSONException {
        org.json.JSONObject result = new org.json.JSONObject().put("connected", isLinkReady());
        if (isLinkReady()) {
            if (wearing != null) result.put("wearing", wearing);
            if (screenOn != null && now >= infoAt && now - infoAt < 30000L) result.put("screenOn", screenOn);
        }
        return result;
    }

    private void clearDevice() {
        wearing = null;
        screenOn = null;
        infoAt = 0;
    }

    synchronized void setCxrConnected(boolean connected) {
        cxrConnected = connected;
        if (!connected) {
            clearDevice();
            customViewOpened = false;
        }
    }

    synchronized void setGlassBtConnected(boolean connected) {
        glassBtConnected = connected;
        if (!connected) {
            clearDevice();
            customViewOpened = false;
        }
    }

    synchronized void setCustomViewOpened(boolean opened) {
        customViewOpened = opened;
    }

    synchronized boolean isCxrConnected() {
        return cxrConnected;
    }

    synchronized boolean isGlassBtConnected() {
        return glassBtConnected;
    }

    synchronized boolean isLinkReady() {
        return cxrConnected && glassBtConnected;
    }

    synchronized boolean isCustomViewOpened() {
        return customViewOpened;
    }

    synchronized void reset() {
        clearDevice();
        cxrConnected = false;
        glassBtConnected = false;
        customViewOpened = false;
    }

    synchronized String summary() {
        return "cxr=" + cxrConnected + " bt=" + glassBtConnected + " customView=" + customViewOpened;
    }
}
