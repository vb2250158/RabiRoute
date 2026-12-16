package com.rabi.link.protocol;

import org.json.JSONArray;
import org.json.JSONObject;

/** A projection of the visible prompt. Selection and delivery stay on the phone. */
public final class GlassQuestion {
    public static final GlassQuestion EMPTY=new GlassQuestion(0,0,"","","",0);
    public final long sequence,end;
    public final String title,first,second;
    public final int extra;

    private GlassQuestion(long sequence,long end,String title,String first,String second,int extra) {
        this.extra=extra;
        this.sequence=sequence;
        this.end=end;
        this.title=title;
        this.first=first;
        this.second=second;
    }
    public GlassQuestion receive(JSONObject event,long now,long duration,boolean brief) {
        long seq=event.optLong("seq",0);
        if(seq<sequence || (seq>0 && seq==sequence))return this;
        String state=event.optString("status");
        if("clear".equals(state))return new GlassQuestion(seq,0,"","","",0);
        if(seq>0 && !"question".equals(state))return this;
        JSONArray options=brief?null:event.optJSONArray("options");
        return new GlassQuestion(seq,now+duration,brief?"":event.optString("text").trim(),
                options==null?"":options.optString(0).trim(),options==null?"":options.optString(1).trim(),
                options==null?0:Math.max(0,options.length()-2));
    }
    public GlassQuestion expired(long now) {
        return end>0 && now>=end?new GlassQuestion(sequence,0,"","","",0):this;
    }
}
