package com.rabi.link.protocol;

import org.json.JSONObject;

/** A single transient notification. The phone serializes simultaneous completions. */
public final class GlassCompletion {
    public static final GlassCompletion EMPTY=new GlassCompletion(0,0,0,null);
    public final long sequence,start,end;
    public final GlassSessionRows row;

    private GlassCompletion(long sequence,long start,long end,GlassSessionRows row) {
        this.sequence=sequence;
        this.start=start;
        this.end=end;
        this.row=row;
    }

    public GlassCompletion receive(JSONObject event,long now,long duration,boolean brief) {
        long seq=event.optLong("seq",0);
        if(seq<=sequence || !"done".equals(event.optString("status")) || duration<=0)return this;
        return new GlassCompletion(seq,now,now+duration,brief?null:GlassSessionRows.read(event)[0]);
    }

    public GlassCompletion expired(long now) {
        return end>0 && now>=end?new GlassCompletion(sequence,0,0,null):this;
    }
}
