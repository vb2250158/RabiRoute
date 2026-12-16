package com.rabi.link.protocol;

import java.text.BreakIterator;
import java.util.Arrays;
import java.util.Locale;
import org.json.JSONObject;

/** The phone owns recognition. Only event boundaries travel over CXR.
 * A sequence number identifies each transition within one layout session. */
public final class GlassVoice {
    public static final String PAGE="M4 5h9a2 2 0 0 1 2 2v13H6a2 2 0 0 1-2-2zm3 1v13m2-9h3m-3 4h3";
    public static final String PEN="m16 13 4-5 2 2-4 5-3 1z";
    public static final long TIMEOUT=15000L;
    public static final long CYCLE=1500L;
    public static final GlassVoice EMPTY=new GlassVoice(0,0,0,"",false);

    public final long seq, start, end;
    public final String text;
    public final boolean writing;
    private final int[] ends;

    private GlassVoice(long seq,long start,long end,String text,boolean writing) {
        this.seq=seq;
        this.start=start;
        this.end=end;
        this.text=text;
        this.writing=writing;
        ends=boundaries(text);
    }

    public GlassVoice receive(JSONObject event, long now, long displayMs, boolean iconOnly) {
        long next=event.optLong("seq",0);
        String status=event.optString("status");
        // Older senders can deliver a final without a sequence. Ignore their listening state.
        if(next==0 && seq==0 && "final".equals(status)) {
            if(!text.isEmpty() && text.equals(event.optString("text")) && now<end)return this;
        } else if(next<=seq)return this;
        switch(status) {
            case "transcribing":
                return new GlassVoice(next,now,now+TIMEOUT,"",true);
            case "final":
                String raw=event.optString("text","").trim();
                if(!iconOnly && !raw.isEmpty() && displayMs>0)
                    return new GlassVoice(next,now,now+displayMs,raw,false);
                return new GlassVoice(next,now,now,"",false);
            case "clear":
                return new GlassVoice(next,now,now,"",false);
            default:
                return this;
        }
    }

    public GlassVoice expired(long now) {
        return now>=end && (writing || !text.isEmpty()) ? new GlassVoice(seq,now,now,"",false) : this;
    }

    // Fixed strokes, just the nib moves. Same key poses as the desktop writing pen.
    public static float penShift(long ms) {
        long phase=Math.max(ms,0)%CYCLE;
        float t=phase<675 ? phase/675f : phase<1050 ? (phase-675)/375f : (phase-1050)/450f;
        return t*t*(3-2*t);
    }
    public static float penX(long ms) {
        float q=penShift(ms);
        return ms%CYCLE<675?q:ms%CYCLE<1050?1-2*q:q-1;
    }
    public static float penY(long ms) {
        float q=penShift(ms);
        return ms%CYCLE<675?-2*q:ms%CYCLE<1050?3*q-2:1-q;
    }

    // Keep a surrogate pair, combining marks, emoji modifiers and joined emoji together.
    private static int[] boundaries(String text) {
        if(text.isEmpty())return new int[]{0};
        BreakIterator it=BreakIterator.getCharacterInstance(Locale.ROOT);
        it.setText(text);
        int[] result=new int[text.length()+1];
        int n=1;
        for(int i=it.next();i!=BreakIterator.DONE;i=it.next()){
            if(i<text.length()){
                int after=text.codePointAt(i);
                if(after==0x200d || text.codePointBefore(i)==0x200d ||
                        after==0xfe0f || (after>=0x1f3fb && after<=0x1f3ff))continue;
            }
            result[n++]=i;
        }
        return Arrays.copyOf(result,n);
    }

    public int length(){return ends.length-1;}
    public int offset(int n){return ends[n];}

    public int fit(int first,int utf16Units){
        int cut=Arrays.binarySearch(ends,ends[first]+utf16Units);
        return Math.min(length(),Math.max(first+1,cut<0?-cut-2:cut));
    }

    public static long typeMs(int count,long pageMs) {
        return Math.min(pageMs/3,Math.min(480,Math.max(0,count-1)*32L));
    }

    public static int shown(int count,long age,long pageMs,boolean motion){
        long time=typeMs(count,pageMs);
        if(!motion || time==0 || age>=time)return count;
        return 1+(int)((count-1)*Math.max(0L,age)/time);
    }
}
