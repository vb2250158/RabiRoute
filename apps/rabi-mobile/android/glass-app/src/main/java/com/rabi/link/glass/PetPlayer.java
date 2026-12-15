package com.rabi.link.glass;

import android.graphics.*;
import android.os.*;
import android.text.*;
import com.rabi.link.protocol.GlassPet;
import com.rabi.link.protocol.GlassWidgets;
import com.rabi.link.protocol.GlassTicker;
import java.io.File;
import java.util.concurrent.*;
import org.json.JSONObject;

/** Decode only after integrity and bounds checks. Retain the idle strip and one reaction. */
final class PetPlayer {
    interface Reply { void send(String state, JSONObject fields); }
    private final Handler main = new Handler(Looper.getMainLooper());
    // One serial worker bounds decoding and serializes access to the shared file cache.
    private static final ThreadPoolExecutor io = new ThreadPoolExecutor(1,1,15,TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(GlassWidgets.MAX_ITEMS*4),new ThreadPoolExecutor.DiscardPolicy());
    private final GlassPet.Cache cache;
    private final Reply reply;
    private final Runnable redraw, reaction;
    private final Rect source=new Rect(),dest=new Rect();
    private final Paint sprite=new Paint(Paint.FILTER_BITMAP_FLAG);
    private final TextPaint label=new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private Bitmap idle,action;
    // IO thread only. Repeated events reuse decoded bitmaps and never read disk on draw.
    private final android.util.LruCache<String,Bitmap> decoded=new android.util.LruCache<>(2);
    private String line="";
    private float overflow;
    private final Paint border=new Paint(Paint.ANTI_ALIAS_FLAG);
    private final TextPaint body=new TextPaint(Paint.ANTI_ALIAS_FLAG|Paint.SUBPIXEL_TEXT_FLAG);
    private StaticLayout paragraph;
    private boolean paw;
    private int ink,outline;
    private static int tint(String raw){
        if(!raw.matches("#[0-9a-fA-F]{6}"))return Color.WHITE;
        int c=Color.parseColor(raw);
        // Dark desktop ink would disappear on an additive display.
        return Color.luminance(c)<.25f?Color.WHITE:c;
    }
    private void prepareBubble(JSONObject msg){
        paw="cat-paw".equals(msg.optString("skin","cat-paw"));
        ink=tint(msg.optString("ink"));outline=tint(msg.optString("outline"));
        body.setTextSize(18);
        paragraph=line.isEmpty()?null:StaticLayout.Builder.obtain(line,0,line.length(),body,182)
                .setIncludePad(false).setAlignment(Layout.Alignment.ALIGN_CENTER).build();
    }
    private long until,start;
    private volatile int epoch;
    private GlassPet.Inbox inbox;
    private String complete="";
    private volatile boolean enabled;
    private int frameMs=500, idleMs=500;

    PetPlayer(File dir,Reply reply,Runnable redraw,Runnable reaction) {
        cache=new GlassPet.Cache(new File(dir,"pet-v1"),24);
        this.reply=reply;this.redraw=redraw;this.reaction=reaction;
        label.setTextSize(20);label.setColor(Color.WHITE);
        io.allowCoreThreadTimeOut(true);
    }
    void reset(boolean on) {
        enabled=on; epoch++;idle=action=null;line="";until=0;
        main.removeCallbacksAndMessages(null);
        io.execute(()->{inbox=null;complete="";decoded.evictAll();});
    }
    private int playGeneration;
    void cancel() { playGeneration++;until=0;line="";action=null; }
    void close() { reset(false); }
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
                            prepareBubble(msg);
                            reaction.run();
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
    long draw(Canvas canvas,JSONObject item,int frameDelay,boolean color) {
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
        boolean brief=GlassWidgets.isBrief(item);
        int ax=GlassWidgets.anchor(left,GlassWidgets.width(item),480);
        int size=item.optInt("petSize",48);
        boolean desktop=!brief && "desktop".equals(item.optString("bubble"));
        boolean below=desktop && GlassWidgets.anchor(y,GlassWidgets.height(item),640)<0;
        int x=left+(brief?4:desktop?ax>0?204-size:ax<0?4:(208-size)/2:ax>0?204:4);
        int top=y+(desktop && !below?72:0);
        dest.set(x,top,x+size,top+size);source.set(48*frame,0,48*frame+48,48);
        canvas.drawBitmap(strip,source,dest,sprite);
        long next=Math.min(playing?until-now:Long.MAX_VALUE,motion?delay-age%delay:Long.MAX_VALUE);
        if (playing && !brief && !line.isEmpty()) {
            boolean animate=android.animation.ValueAnimator.areAnimatorsEnabled();
            long duration=until-start;
            float transition=animate?Math.min(WidgetView.ease(age,180),WidgetView.ease(until-now,140)):1;
            float extra=desktop?paragraph.getHeight()-46:overflow;
            float shift=GlassTicker.dialogueOffset(extra,age,duration,animate,desktop?46:186);
            canvas.save();
            if(desktop){
                float tail=x+size/2f-left;
                canvas.translate(left,y+(below?size+16:0)+(below?-6:6)*(1-transition));
                border.setStyle(Paint.Style.STROKE);border.setStrokeWidth(1.6f);
                border.setColor(color?outline:Color.WHITE);border.setAlpha(Math.round(255*transition));
                canvas.drawRoundRect(2,1,206,55,13,13,border);
                float base=below?1:55,tip=below?-7:63;
                canvas.drawLine(tail-7,base,tail,tip,border);
                canvas.drawLine(tail,tip,tail+7,base,border);
                if(paw){
                    border.setStyle(Paint.Style.FILL);
                    canvas.drawCircle(192,5,3,border);
                    for(int i=-1;i<=1;i++)canvas.drawCircle(192+4*i,i==0?-1:1,1.5f,border);
                }
                body.setColor(color?ink:Color.WHITE);
                body.setAlpha(Math.round(255*transition));
                canvas.clipRect(11,5,193,51);
                canvas.translate(13,Math.max(5,(56-paragraph.getHeight())/2f)-shift);
                paragraph.draw(canvas);
            }else{
                int edge=left+(ax>0?10:size+12);
                canvas.clipRect(edge,y,edge+186,y+size);
                label.setAlpha(Math.round(255*transition));
                float drift=(1-transition)*(ax>0?6:-6);
                canvas.drawText(line,edge-shift+drift,y+size/2f+7,label);
            }
            canvas.restore();
            if(transition<1)next=Math.min(next,frameDelay);
            else if(animate)next=Math.min(next,Math.max(1,until-now-139));
            if(shift<extra){
                long hold=GlassTicker.dialogueHold(duration)-age;
                next=Math.min(next,hold>0?hold:animate?frameDelay:150);
            }
        }
        return next;
    }
}
