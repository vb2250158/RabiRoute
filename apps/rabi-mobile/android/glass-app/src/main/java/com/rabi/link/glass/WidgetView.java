package com.rabi.link.glass;

import android.app.Activity;
import android.graphics.*;
import android.os.*;
import android.view.*;
import android.text.*;
import com.rokid.cxr.CXRServiceBridge;
import com.rokid.cxr.Caps;
import com.rabi.link.protocol.GlassWidgets;
import org.json.*;
import java.util.*;

/** Display-only companion. No independent microphone, task selection or stored conversations. */
final class WidgetView extends View {
    private final CXRServiceBridge bridge;
    private final PetPlayer pet;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final TextPaint paint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private final Map<String,String> lines = new HashMap<>();
    private final Map<String,String> status = new HashMap<>();
    private final Map<String,Long> started = new HashMap<>();
    private final Map<String,Path> symbols = new HashMap<>();
    private String profile = "";
    private final Map<String,Long> expiry = new HashMap<>();
    private JSONArray items = new JSONArray(), draft;
    private long previewSeq;
    private final Runnable restore = () -> { draft=null; invalidate(); };
    private String session = "";
    private boolean closed;
    private long lastTap,batteryDue,clockDue;
    private int phoneLevel=-1;
    private String batteryText="",clockText="";
    private final Runnable end = () -> ((Activity)getContext()).finish();
    private final Runnable tick = this::invalidate;

    WidgetView(Activity activity) {
        super(activity);
        setBackgroundColor(Color.BLACK);
        for (int i=0;i<ICONS.length;i++) symbol(GlassWidgets.KEYS[i],ICONS[i]);
        symbol("pet","M5 10L3 3L10 6H14L21 3L19 10Q24 21 12 21Q0 21 5 10ZM9 12v1m6-1v1");
        symbol("phoneBattery","M7 2H17Q19 2 19 4V20Q19 22 17 22H7Q5 22 5 20V4Q5 2 7 2ZM10 18H14");
        symbol("failed","M12 2L1 21h22ZM12 9v5m0 3v.1");
        symbol("waiting_connection","M4 12a8 8 0 1 1 8 8M4 7v5h5");
        symbol("unconfirmed","M12 3a9 9 0 1 1-.01 0M12 7v5l4 2");
        symbol("paused","M8 5v14M16 5v14");
        symbol("idle","M3 12l6 6L21 6");
        symbol("unknown","M3 12h4m3 0h4m3 0h4");
        paint.setTypeface(Typeface.create("sans-serif-medium",Typeface.NORMAL));
        pet = new PetPlayer(activity.getCacheDir(),this::send,this::invalidate);
        bridge = new CXRServiceBridge(activity.getApplicationContext());
        bridge.subscribe(GlassWidgets.CHANNEL, new CXRServiceBridge.MsgCallback() {
            @Override public void onReceive(String channel, Caps caps, byte[] data) {
                if (caps == null || !GlassWidgets.CHANNEL.equals(channel)) return;
                try {
                    String text = caps.at(caps.size()>1 ? 1 : 0).getString();
                    if (text != null && text.startsWith(GlassWidgets.PREFIX)) {
                        JSONObject value = new JSONObject(text.substring(GlassWidgets.PREFIX.length()));
                        handler.post(() -> receive(value));
                    }
                } catch (Exception invalid) { android.util.Log.w("RabiWidgets","Invalid widget command"); }
            }
        });
        handler.postDelayed(end,45000);
    }
    private void symbol(String key,String path) {
        symbols.put(key,androidx.core.graphics.PathParser.createPathFromPathData(path));
    }
    void dispose() { closed = true; pet.close(); handler.removeCallbacksAndMessages(null); }
    private void receive(JSONObject command) {
        if (closed) return;
        String id = command.optString("session"), kind = command.optString("event");
        if (id.isEmpty()) return;
        if ("layout".equals(kind)) {
            try { items = GlassWidgets.layout(command.getJSONArray("items").toString()); }
            catch (JSONException invalid) { return; }
            phoneLevel=-1;lines.clear(); expiry.clear(); status.clear(); started.clear(); session = id;
            profile = GlassWidgets.profile(Build.MODEL);
            if (profile.isEmpty()) profile = GlassWidgets.profile(Build.PRODUCT);
            if (profile.isEmpty() && "color".equals(command.optString("profile"))) profile = "color";
            if (profile.isEmpty() && "mono".equals(command.optString("profile"))) profile = "mono";
            boolean hasPet=false;
            for(int i=0;i<items.length();i++) if("pet".equals(items.optJSONObject(i).optString("k"))) hasPet=true;
            pet.reset(hasPet);
            draft=null;previewSeq=0;handler.removeCallbacks(restore);
            send("ready");
        } else if (!session.equals(id)) return;
        else if ("stop".equals(kind)) { end.run(); return; }
        else if ("preview".equals(kind)) {
            long seq=command.optLong("seq",0);
            if(seq<=previewSeq)return;
            boolean first=draft==null;
            try { draft=command.has("rows")?GlassWidgets.preview(command.getJSONArray("rows")):null; }
            catch(JSONException invalid){return;}
            previewSeq=seq;
            handler.removeCallbacks(restore);
            if(draft!=null){
                handler.postDelayed(restore,5000);
                if(first)send("previewing");
            }else if(!first)send("restored");
        }
        else if ("ping".equals(kind)) {
            int level=command.optInt("level",-1);
            if(level>=0 && level<=100)phoneLevel=level;
            if(phoneLevel<0)send("alive");
            else {
                JSONObject result=new JSONObject();
                try { result.put("level",phoneLevel); } catch (JSONException ignored) {}
                send("alive",result);
            }
        }
        else if ("petCancel".equals(kind)) {pet.cancel();invalidate();return;}
        else if ("petClear".equals(kind)) {pet.reset(true);invalidate();return;}
        else if (kind.startsWith("pet")) { pet.receive(command); return; }
        else {
            for (int i=0; i<items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (!kind.equals(item.optString("k"))) continue;
                String value = item.optBoolean("brief") ? "" : command.optString("text");
                String state = command.optString("status");
                if ("agent".equals(kind)) {
                    if ("working".equals(state)) {
                        value = String.valueOf(Math.max(1,command.optInt("count"))) + (value.isEmpty()?"":"  "+value);
                    } else if (!"idle".equals(state)) state="unknown";
                }
                status.put(kind,state);
                lines.put(kind,value);
                long now = SystemClock.uptimeMillis();
                started.put(kind,now);
                expiry.put(kind,now+1000L*item.optInt("seconds",5));
            }
        }
        handler.removeCallbacks(end);
        handler.postDelayed(end,45000);
        invalidate();
    }
    private void send(String state) { send(state,new JSONObject()); }
    private void send(String state,JSONObject fields) {
        try {
            if("ready".equals(state))fields.put("preview",true);
            Caps args = new Caps(); args.write("protocol");
            args.write(GlassWidgets.PREFIX+fields.put("session",session).put("state",state).put("profile",profile));
            bridge.sendMessage(GlassWidgets.REPLY,args);
        } catch (Exception unavailable) { android.util.Log.w("RabiWidgets","No phone receipt"); }
    }
    void tap() {
        long now = SystemClock.elapsedRealtime();
        if (now-lastTap < 350 || session.isEmpty()) return;
        lastTap=now;
        send("interrupt");
        ((GlassAudioClientActivity)getContext()).interruptPlayback();
    }
    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float scale=Math.min(getWidth()/480f,getHeight()/640f);
        canvas.save();
        canvas.translate((getWidth()-480*scale)/2,(getHeight()-640*scale)/2);
        canvas.scale(scale,scale);
        canvas.clipRect(0,0,480,640);
        long now=SystemClock.uptimeMillis(), wait=Long.MAX_VALUE;
        JSONArray display=draft==null?items:draft;
        for (int i=0;i<display.length();i++) {
            JSONObject item=display.optJSONObject(i);
            if (!GlassWidgets.visible(item)) continue;
            String key=item.optString("k"), text;
            if ("pet".equals(key)) {
                if(draft==null || pet.hasFrame()){
                    wait=Math.min(wait,pet.draw(canvas,item));
                    continue;
                }
                text=item.optBoolean("brief")?"":"桌宠";
            } else if ("clock".equals(key)) {
                if(now>=clockDue){
                    long wall=System.currentTimeMillis();
                    clockText=android.text.format.DateFormat.format("HH:mm",wall).toString();
                    clockDue=now+60000-wall%60000;
                }
                text=clockText;wait=Math.min(wait,clockDue-now);
            } else if ("phoneBattery".equals(key)) {
                if(phoneLevel<0 && draft==null)continue;
                text=phoneLevel<0?"–%":phoneLevel+"%";
            } else if ("battery".equals(key)) {
                if(now>=batteryDue){
                    int level=getContext().getSystemService(BatteryManager.class).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
                    batteryText=(level<0 || level>100)?"":level+"%";
                    batteryDue=now+30000;
                }
                wait=Math.min(wait,batteryDue-now);
                if(batteryText.isEmpty()) continue;
                text=batteryText;
            } else {
                long left=expiry.getOrDefault(key,0L)-now;
                if(draft!=null){
                    text=item.optBoolean("brief")?("agent".equals(key)?"2":""):
                        GlassWidgets.NAMES[Arrays.asList(GlassWidgets.KEYS).indexOf(key)];
                }else{
                    if (left<=0) continue;
                    wait=Math.min(wait,left); text=lines.get(key);
                }
            }
            int size=item.optInt("size",24);
            paint.setTextSize(size);
            int width=GlassWidgets.width(item);
            String label=TextUtils.ellipsize(text,paint,width-size-25,TextUtils.TruncateAt.END).toString();
            float x=item.optInt("x")+(label.isEmpty()?(width-size)/2f:9);
            String state=draft==null?status.getOrDefault(key,""):"";
            String glyph=symbols.containsKey(state) ? state : key;
            long age=now-started.getOrDefault(key,now-1600);
            boolean moving=age<1350 && android.animation.ValueAnimator.areAnimatorsEnabled();
            if (moving) wait=Math.min(wait,50);
            boolean color="color".equals(profile);
            int tint="failed".equals(state) ? 0xffff978f : TINTS[Arrays.asList(GlassWidgets.KEYS).indexOf(key)];
            paint.setColor(color ? tint : Color.WHITE);
            float y=item.optInt("y")+24;
            canvas.save();
            canvas.translate(x,y-size/2f);
            canvas.scale(size/24f,size/24f);
            paint.setStyle(Paint.Style.STROKE);paint.setStrokeWidth(2);paint.setStrokeCap(Paint.Cap.ROUND);
            if (moving && "agent".equals(glyph)) {
                for (int n=0;n<5;n++) {
                    float h=3+6*(float)Math.abs(Math.sin(age*.006+n*.85));
                    canvas.drawLine(3+n*4.5f,12-h,3+n*4.5f,12+h,paint);
                }
            } else {
                if (moving && "waiting_connection".equals(state)) canvas.rotate(age*.4f,12,12);
                else if (moving) {
                    float pulse=1f+.12f*(float)Math.sin(Math.PI*age/675);
                    canvas.scale(pulse,pulse,12,12);
                }
                canvas.drawPath(symbols.get(glyph),paint);
            }
            canvas.restore();
            paint.setColor(Color.WHITE);
            paint.setStyle(Paint.Style.FILL);
            canvas.drawText(label,x+size+9,y-(paint.ascent()+paint.descent())/2,paint);
        }
        canvas.restore();
        handler.removeCallbacks(tick);
        if (wait<Long.MAX_VALUE) handler.postDelayed(tick,wait);
    }
    private static final int[] TINTS={0xff59e1ec,0xffffcc74,0xff99aaff,0xff64e6ac,0xffc7a2ff,0xffff938d,0xff85c6ff,0xffc0e786,0xffffb2d5,0xff67ddc7};
    private static final String[] ICONS={"M3 9v6m4-10v14m5-16v18m5-15v12m4-9v6",
        "M3 4h18v13H10l-5 4v-4H3zM10 9a2 2 0 1 1 3 2l-1 1m0 2h.01",
        "M21 6H9V2L2 9l7 7v-4c6 0 9 3 12 9z",
        "M3 12l6 6L21 6m-7 12 7-7",
        "M9 6a3 3 0 0 1 6 0v6a3 3 0 1 1-6 0zM5 11v1a7 7 0 0 0 14 0v-1m-7 8v3",
        "M12 3a9 9 0 1 1-.01 0M12 9a3 3 0 1 1-.01 0",
        "M12 3a9 9 0 1 1-.01 0M12 7v5l4 2",
        "M2 13l2-8h3m15 8-2-8h-3M2 13h7v4a3 3 0 0 1-7 0zM15 13h7v4a3 3 0 0 1-7 0zM9 14q3-3 6 0"};
}
