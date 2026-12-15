package com.rabi.link.glass;

import android.graphics.*;
import android.os.*;
import android.text.*;
import com.rabi.link.protocol.GlassPet;
import com.rabi.link.protocol.GlassTicker;
import java.io.File;
import java.util.concurrent.*;
import org.json.JSONObject;

/** Decode only after integrity and bounds checks. Retain the idle strip and one reaction. */
final class PetPlayer {
    interface Reply { void send(String state, JSONObject fields); }
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ThreadPoolExecutor io = new ThreadPoolExecutor(1,1,15,TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(3),new ThreadPoolExecutor.DiscardPolicy());
    private final GlassPet.Cache cache;
    private final Reply reply;
    private final Runnable redraw;
    private final Rect source=new Rect(),dest=new Rect();
    private final Paint sprite=new Paint(Paint.FILTER_BITMAP_FLAG);
    private final TextPaint label=new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private Bitmap idle,action;
    // IO thread only. Repeated events reuse decoded bitmaps and never read disk on draw.
    private final android.util.LruCache<String,Bitmap> decoded=new android.util.LruCache<>(2);
    private String line="";
    private float overflow;
    private long until,start;
    private volatile int epoch;
    private GlassPet.Inbox inbox;
    private String complete="";
    private volatile boolean enabled;
    private int frameMs=500, idleMs=500;

    PetPlayer(File dir,Reply reply,Runnable redraw) {
        cache=new GlassPet.Cache(new File(dir,"pet-v1"),24);
        this.reply=reply;this.redraw=redraw;
        label.setTextSize(20);label.setColor(Color.WHITE);
        io.allowCoreThreadTimeOut(true);
    }
    void reset(boolean on) {
        enabled=on; epoch++;io.getQueue().clear();idle=action=null;line="";until=0;
        main.removeCallbacksAndMessages(null);
        io.execute(()->{inbox=null;complete="";decoded.evictAll();});
    }
    private int playGeneration;
    void cancel() { playGeneration++;until=0;line="";action=null; }
    void close() { reset(false);io.shutdownNow(); }
    void receive(JSONObject msg) {
        if (!enabled) return;
        int gen=epoch,play=playGeneration;
        io.execute(()->{
            if (gen!=epoch) return;
            try {
                String kind=msg.getString("event"), key=msg.getString("hash");
                if ("petOffer".equals(kind)) {
                    inbox=new GlassPet.Inbox(key,msg.getInt("bytes"));
                    complete="";
                    byte[] hit=cache.get(key);
                    if (hit!=null && hit.length==msg.getInt("bytes") && GlassPet.hash(hit).equals(key)) {
                        inbox=null;complete=key;
                    }
                } else if ("petChunk".equals(kind)) {
                    if (inbox!=null && inbox.key.equals(key)) {
                        if (inbox.offset()==msg.getInt("offset")) {
                            byte[] data=inbox.append(inbox.offset(),msg.getString("data"));
                            if (data!=null) { cache.put(key,data);inbox=null;complete=key; }
                        }
                    } else if (!key.equals(complete)) return;
                } else if ("petPlay".equals(kind)) {
                    boolean base=msg.optBoolean("base");
                    long remaining=GlassPet.remaining(msg.optLong("expires"),System.currentTimeMillis(),msg.optLong("ttl"));
                    if (!base && remaining==0) return;
                    long deadline=SystemClock.elapsedRealtime()+remaining;
                    Bitmap image=decoded.get(key);
                    if (image==null) {
                        byte[] raw=cache.get(key);
                        if (raw==null || !GlassPet.hash(raw).equals(key)) {
                            respond(gen,"petMiss",key,0); return;
                        }
                        BitmapFactory.Options size=new BitmapFactory.Options();
                        size.inJustDecodeBounds=true;
                        BitmapFactory.decodeByteArray(raw,0,raw.length,size);
                        if (!GlassPet.validSize(size.outWidth,size.outHeight)) return;
                        image=BitmapFactory.decodeByteArray(raw,0,raw.length);
                        if (image==null) return;
                        decoded.put(key,image);
                    }
                    final Bitmap strip=image;
                    main.post(()->{
                        if (epoch!=gen || !enabled) return;
                        int ms=Math.max(250,Math.min(2000,msg.optInt("ms",500)));
                        if (base) { idle=strip;idleMs=Math.max(500,ms); }
                        else {
                            if (play!=playGeneration || SystemClock.elapsedRealtime()>=deadline) return;
                            action=strip;until=deadline;start=SystemClock.elapsedRealtime();frameMs=ms;
                            line=GlassTicker.dialogue(msg.optString("text"));
                            overflow=label.measureText(line)-186;
                        }
                        redraw.run();
                    });
                    return;
                } else return;
                respond(gen,"petAck",key,inbox==null?-1:inbox.offset());
            } catch (Exception invalid) { inbox=null; }
        });
    }
    private void respond(int gen,String state,String key,int offset) throws Exception {
        JSONObject data=new JSONObject().put("hash",key).put("offset",offset);
        main.post(()->{if (gen==epoch && enabled) reply.send(state,data);});
    }
    boolean hasFrame() { return idle!=null || action!=null; }
    long draw(Canvas canvas,JSONObject item) {
        long now=SystemClock.elapsedRealtime();
        boolean playing=now<until;
        if (!playing) { action=null; line=""; }
        Bitmap strip=playing?action:idle;
        if (strip==null) return Long.MAX_VALUE;
        int delay=playing?frameMs:idleMs;
        int count=strip.getWidth()/48;
        long age=playing?now-start:now;
        boolean motion=count>1 && android.animation.ValueAnimator.areAnimatorsEnabled();
        int frame=motion?(int)((age/delay)%count):0;
        int left=item.optInt("x"),y=item.optInt("y");
        boolean brief=item.optBoolean("brief");
        int x=left+(left<240 || brief?4:204);
        dest.set(x,y,x+48,y+48);source.set(48*frame,0,48*frame+48,48);
        canvas.drawBitmap(strip,source,dest,sprite);
        long next=Math.min(playing?until-now:Long.MAX_VALUE,motion?delay-age%delay:Long.MAX_VALUE);
        if (playing && !brief && !line.isEmpty()) {
            int edge=left+(left<240?60:10);
            boolean animate=android.animation.ValueAnimator.areAnimatorsEnabled();
            float shift=GlassTicker.offset(overflow,age,until-start,animate,186);
            canvas.save();
            if(canvas.clipRect(edge,y,edge+186,y+48)) {
                canvas.drawText(line,edge-shift,y+31,label);
                if (shift<overflow) next=Math.min(next,animate?66:150);
            }
            canvas.restore();
        }
        return next;
    }
}
