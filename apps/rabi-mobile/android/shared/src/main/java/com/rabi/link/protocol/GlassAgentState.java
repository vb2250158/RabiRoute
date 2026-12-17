package com.rabi.link.protocol;

import org.json.JSONObject;

/** A directory page is authoritative over transient route activity. All times are elapsedRealtime. */
public final class GlassAgentState {
    public static final long LEASE_MS = 45_000L;
    private static final GlassAgentState UNKNOWN = new GlassAgentState("unknown", -1, 0, "", 0, false, false);
    public final String status, total, title;
    public final int count, index;
    public final long expires;
    public final boolean directory, partial;

    private GlassAgentState(String status, int count, int index, String title, long expires, boolean directory, boolean partial) {
        this.status=status;
        this.count=count;
        this.index=index;
        this.title=title;
        this.expires=expires;
        this.directory=directory;
        this.partial=partial && count>0;
        total=count<0?"–":String.valueOf(count) + (this.partial ? "+" : "");
    }

    public static GlassAgentState waiting() { return UNKNOWN; }
    public GlassAgentState at(long now) { return now>=expires ? UNKNOWN : this; }

    public GlassAgentState receive(JSONObject message, long now, long transientMs) {
        boolean snapshot=message.optBoolean("running");
        if (!snapshot && directory && now<expires) return this;
        String state=message.optString("status");
        int value=message.optInt("count",snapshot?-1:0);
        if ("working".equals(state) && (value>0 || !snapshot)) {
            int count=Math.max(1,value);
            int index=message.optInt("index",1);
            return new GlassAgentState(state,count,index>=1 && index<=count?index:0,
                    message.optString("text"),now+(snapshot?LEASE_MS:transientMs),snapshot,snapshot && message.optBoolean("partial"));
        }
        // An idle directory need not repeat an identical empty page. A transport failure
        // sends unknown, and replacing the layout/session resets this state.
        if ("idle".equals(state) && value==0)
            return new GlassAgentState(state,0,0,"",snapshot?Long.MAX_VALUE:now+transientMs,snapshot,false);
        return UNKNOWN;
    }

    public boolean triggersAfter(GlassAgentState previous, JSONObject message) {
        return this!=previous && count>=0 && message.optBoolean("changed", !directory);
    }
}
