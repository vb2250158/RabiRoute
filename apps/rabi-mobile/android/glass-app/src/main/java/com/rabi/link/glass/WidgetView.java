package com.rabi.link.glass;

import android.app.Activity;
import android.graphics.*;
import android.os.*;
import android.view.*;
import android.text.*;
import com.rokid.cxr.CXRServiceBridge;
import com.rokid.cxr.Caps;
import com.rabi.link.protocol.GlassWidgets;
import com.rabi.link.protocol.GlassDisplay;
import com.rabi.link.protocol.GlassTicker;
import com.rabi.link.protocol.WidgetDelta;
import com.rabi.link.protocol.WidgetBattery;
import org.json.*;
import java.util.*;

/** Display-only companion. No independent microphone, task selection or stored conversations. */
final class WidgetView extends View {
    private final CXRServiceBridge bridge;
    private GlassDisplay policy=new GlassDisplay();
    private long minute=-1;
    private boolean drawn;
    private int fps=30,frameDelay=33,brightness=-1;
    private void configureDisplay(JSONObject command,JSONObject settings) {
        policy.configure(settings,command.optBoolean("locked"),command.optBoolean("off"));
        int requested=settings.optInt("fps",30);
        fps=requested==60 || requested==15?requested:30;
        frameDelay=1000/fps;
        int level=command.optInt("brightness",-1);
        if(level<0 || level>100)level=-1;
        if(brightness==level)return;
        brightness=level;
        Window window=((Activity)getContext()).getWindow();
        WindowManager.LayoutParams params=window.getAttributes();
        params.screenBrightness=level<0?WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE:level/100f;
        window.setAttributes(params);
    }
    private boolean showing(String key) {
        for(int n=0;n<items.length();n++){
            JSONObject slot=items.optJSONObject(n);
            if(key.equals(slot.optString("k")) && GlassWidgets.visible(slot))return true;
        }
        return false;
    }
    private final Map<String,PetPlayer> pets=new HashMap<>();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final TextPaint paint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private final Map<String,String> lines = new HashMap<>();
    private final Map<String,String> status = new HashMap<>();
    private final Map<String,Long> started = new HashMap<>();
    private final Map<String,Path> symbols = new HashMap<>();
    private String profile = "";
    private final Map<String,Long> expiry = new HashMap<>();
    private JSONArray items = new JSONArray(), draft;
    private long previewSeq, revision;
    private final Runnable restore = () -> { draft=null; invalidate(); };
    private String session = "";
    private boolean closed;
    private long lastTap,clockDue;
    private boolean phoneCharging,glassCharging,hasRunning;
    private int renderedCount, renderedIndex;
    private int glassLevel=-1,agentCount,agentIndex;
    private String agentTitle="",agentSource="";
    private JSONArray agentTitles=new JSONArray();
    private long agentWindow;
    private final Path bolt=androidx.core.graphics.PathParser.createPathFromPathData("M10 0L1 13H7L5 22L16 8H9Z");
    private int phoneLevel=-1;
    private String clockText="", dateText="";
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
    void dispose() { closed = true; clearPets(); handler.removeCallbacksAndMessages(null); }
    private void clearPets() {
        for (PetPlayer player:pets.values()) player.close();
        pets.clear();
    }
    private void reconcilePets(JSONArray next) {
        Iterator<Map.Entry<String,PetPlayer>> it=pets.entrySet().iterator();
        while(it.hasNext()) {
            Map.Entry<String,PetPlayer> slot=it.next();
            if(WidgetDelta.samePet(items,next,slot.getKey())) continue;
            slot.getValue().close();
            it.remove();
        }
        for(int i=0;i<next.length();i++) {
            JSONObject item=next.optJSONObject(i);
            if(!"pet".equals(item.optString("k")) || !GlassWidgets.visible(item)) continue;
            String key=GlassWidgets.id(item);
            if(pets.containsKey(key)) continue;
            PetPlayer player=new PetPlayer(getContext().getCacheDir(),(state,fields)->{
                try { send(state,fields.put("petId",key)); } catch(JSONException ignored) {}
            },this::invalidate,()->policy.trigger("pet",SystemClock.uptimeMillis()));
            pets.put(key,player);
            player.reset(true);
        }
    }
    private void receive(JSONObject command) {
        if (closed) return;
        String id = command.optString("session"), kind = command.optString("event");
        if (id.isEmpty()) return;
        if ("layout".equals(kind)) {
            // The phone retries the exact same initial image until ready.
            if (session.equals(id)) { send("ready"); return; }
            revision=0;
            try { items = GlassWidgets.layout(command.getJSONArray("items").toString()); }
            catch (JSONException invalid) { return; }
            phoneLevel=-1;phoneCharging=false;hasRunning=false;readBattery();lines.clear(); expiry.clear(); status.clear(); started.clear(); session = id;
            profile = GlassWidgets.profile(Build.MODEL);
            if (profile.isEmpty()) profile = GlassWidgets.profile(Build.PRODUCT);
            if (profile.isEmpty() && "color".equals(command.optString("profile"))) profile = "color";
            if (profile.isEmpty() && "mono".equals(command.optString("profile"))) profile = "mono";
            policy=new GlassDisplay();minute=-1;
            clearPets();reconcilePets(items);
            draft=null;previewSeq=0;handler.removeCallbacks(restore);
            send("ready");
        } else if (!session.equals(id)) return;
        else if ("delta".equals(kind)) {
            long target=command.optLong("revision",-1);
            try {
                if(target==revision+1) {
                    JSONArray next=WidgetDelta.apply(items,command.getJSONObject("changes"));
                    Set<String> retain=new HashSet<>();
                    for(int i=0;i<next.length();i++){
                        JSONObject slot=next.getJSONObject(i);
                        if(!GlassWidgets.visible(slot))continue;
                        String key=slot.getString("k");
                        retain.add(key);
                    }
                    reconcilePets(next);
                    if(!retain.contains("agent"))hasRunning=false;
                    if(!retain.contains("phoneBattery")){phoneLevel=-1;phoneCharging=false;}
                    lines.keySet().retainAll(retain);status.keySet().retainAll(retain);
                    expiry.keySet().retainAll(retain);started.keySet().retainAll(retain);
                    items=next;revision=target;
                    if(command.optLong("previewSeq",0)>=previewSeq){
                        draft=null;handler.removeCallbacks(restore);
                    }
                }
                // A lost reply can cause a duplicate. Confirm without applying twice.
                send("applied",new JSONObject().put("revision",revision));
            } catch (JSONException malformed) { return; }
        }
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
        else if ("display".equals(kind) || "ping".equals(kind)) {
            JSONObject settings=command.optJSONObject("display");
            if(settings!=null)configureDisplay(command,settings);
            if("display".equals(kind)){invalidate();return;}
            boolean oldPhone=phoneCharging,oldGlass=glassCharging;
            boolean hadPhone=phoneLevel>=0,hadGlass=glassLevel>=0;
            int level=command.optInt("level",-1);
            if(level>=0 && level<=100)phoneLevel=level;
            phoneCharging=command.optBoolean("phoneCharging",phoneCharging);
            readBattery();
            if((hadPhone && oldPhone!=phoneCharging && showing("phoneBattery")) ||
                    (hadGlass && oldGlass!=glassCharging && showing("battery")))
                policy.trigger("battery",SystemClock.uptimeMillis());
            JSONObject result=new JSONObject();
            try {
                result.put("level",phoneLevel).put("phoneCharging",phoneCharging)
                        .put("glassLevel",glassLevel).put("glassCharging",glassCharging)
                        .put("fps",fps).put("brightness",brightness).put("lit",drawn).put("pets",pets.size()).put("drawCount",renderedCount).put("drawIndex",renderedIndex);
            } catch (JSONException ignored) {}
            send("alive",result);
        }
        else if (kind.startsWith("pet")) {
            PetPlayer player=pets.get(command.optString("petId","pet"));
            if(player==null)return;
            if("petCancel".equals(kind))player.cancel();
            else if("petClear".equals(kind))player.reset(true);
            else { player.receive(command); return; }
        }
        else {
            for (int i=0; i<items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (!kind.equals(item.optString("k")) || !GlassWidgets.visible(item)) continue;
                long eventAt=SystemClock.uptimeMillis();
                if("agent".equals(kind)){
                    if(command.optBoolean("changed",!command.optBoolean("running")))policy.trigger("agent",eventAt);
                }else if("question".equals(kind)||"reply".equals(kind))policy.trigger("message",eventAt);
                else policy.trigger(kind,eventAt);
                String value = GlassWidgets.isBrief(item) ? "" : command.optString("text");
                String state = command.optString("status");
                if ("agent".equals(kind)) {
                    long now=SystemClock.uptimeMillis();
                    if(command.optBoolean("running")){
                        agentCount=command.optInt("count",0);
                        hasRunning=agentCount>0 && "working".equals(state);
                        if(!hasRunning){
                            if("idle".equals(state) && command.optBoolean("changed")){
                                lines.put(kind,"0");status.put(kind,state);started.put(kind,now);
                                expiry.put(kind,now+item.optInt("seconds",5)*1000L);
                            }else{
                                lines.remove(kind);expiry.remove(kind);status.remove(kind);started.remove(kind);
                            }
                            break;
                        }
                        int index=command.optInt("index",1);
                        String title=command.optString("text");
                        if(!expiry.containsKey(kind) || expiry.get(kind)<=now ||
                                agentIndex!=index || !agentTitle.equals(title))
                            started.put(kind,now);
                        agentWindow=1000L*item.optInt("seconds",5);
                        agentTitles=command.optJSONArray("titles");
                        if(agentTitles==null) agentTitles=new JSONArray().put(title);
                        agentTitle=title;agentSource=command.optString("source");agentIndex=index;
                        lines.put(kind,String.valueOf(agentCount));status.put(kind,state);
                        expiry.put(kind,now+45000L);
                        break;
                    }
                    if(hasRunning && expiry.getOrDefault(kind,0L)>now)break;
                    hasRunning=false;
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
    private void readBattery(){
        WidgetBattery snapshot=WidgetBattery.read(getContext());
        glassLevel=snapshot.level;glassCharging=snapshot.charging;
    }
    private void send(String state) { send(state,new JSONObject()); }
    private void send(String state,JSONObject fields) {
        try {
            if("ready".equals(state))fields.put("preview",true).put("widgetApi",18).put("versionName",BuildConfig.VERSION_NAME);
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
    static float ease(long elapsed,int duration) {
        float t=1-Math.min(1f,Math.max(0f,elapsed/(float)duration));
        return 1-t*t*t;
    }
    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        long now=SystemClock.uptimeMillis(),wallNow=System.currentTimeMillis();
        long wait=Long.MAX_VALUE;
        if(showing("clock")){
            long current=wallNow/60000;
            if(minute>=0 && minute!=current)policy.trigger("minute",now);
            minute=current;
            wait=60000-wallNow%60000;
        }else minute=-1;
        handler.removeCallbacks(tick);
        renderedCount=renderedIndex=0;
        drawn=draft!=null || policy.visible(now);
        // Black is transparent on the optical display. Stay subscribed, with no animation loop.
        if(!drawn){
            if(wait<Long.MAX_VALUE)handler.postDelayed(tick,wait);
            return;
        }
        if(draft==null)wait=Math.min(wait,policy.remaining(now));
        float scale=Math.min(getWidth()/480f,getHeight()/640f);
        canvas.save();
        canvas.translate((getWidth()-480*scale)/2,(getHeight()-640*scale)/2);
        canvas.scale(scale,scale);
        canvas.clipRect(0,0,480,640);
        JSONArray display=draft==null?items:draft;
        for (int i=0;i<display.length();i++) {
            JSONObject item=display.optJSONObject(i);
            if (!GlassWidgets.visible(item)) continue;
            canvas.save();
            try {
                float factor=GlassWidgets.scaleFactor(item);
                canvas.scale(factor,factor,item.optInt("x"),item.optInt("y"));
                String key=item.optString("k"), text;
                if ("pet".equals(key)) {
                    PetPlayer pet=pets.get(GlassWidgets.id(item));
                    if(pet!=null && (draft==null || pet.hasFrame())){
                        wait=Math.min(wait,pet.draw(canvas,item,frameDelay,"color".equals(profile)));
                        continue;
                    }
                    text=GlassWidgets.isBrief(item)?"":"桌宠";
                } else if ("clock".equals(key)) {
                    if(now>=clockDue){
                        long wall=System.currentTimeMillis();
                        clockText=android.text.format.DateFormat.format("HH:mm",wall).toString();
                        dateText=android.text.format.DateFormat.format("MM/dd E",wall).toString();
                        clockDue=now+60000-wall%60000;
                    }
                    text=clockText;wait=Math.min(wait,clockDue-now);
                } else if ("phoneBattery".equals(key) || "battery".equals(key)) {
                    int level="battery".equals(key)?glassLevel:phoneLevel;
                    if(level<0 && draft==null)continue;
                    drawBattery(canvas,item,key,level,"battery".equals(key)?glassCharging:phoneCharging);
                    continue;
                } else {
                    long left=expiry.getOrDefault(key,0L)-now;
                    if(draft!=null && !("agent".equals(key) && hasRunning && left>0)){
                        text=GlassWidgets.isBrief(item)?("agent".equals(key)?"2":""):
                            GlassWidgets.NAMES[Arrays.asList(GlassWidgets.KEYS).indexOf(key)];
                    }else{
                        if (left<=0) continue;
                        wait=Math.min(wait,left); text=lines.get(key);
                    }
                }
                int size=item.optInt("size",24);
                paint.setTextSize(size);
                int width=GlassWidgets.baseWidth(item);
                int rows=GlassWidgets.agentRows(item);
                boolean detail="agent".equals(key) && hasRunning && expiry.getOrDefault(key,0L)>now
                        && rows>0 && !agentTitle.isEmpty();
                boolean stacked=detail && rows>1;
                boolean expanded=!"agent".equals(key) && GlassWidgets.baseHeight(item)>48;
                int space=width-size-24;
                if(stacked)paint.setTextSize(19);
                String second="";
                if(expanded) {
                    if("clock".equals(key))second=dateText;
                    else {
                        int n=paint.breakText(text,true,space,null);
                        if(n>0 && Character.isHighSurrogate(text.charAt(n-1)))n--;
                        second=TextUtils.ellipsize(text.substring(n),paint,space,TextUtils.TruncateAt.END).toString();
                        text=text.substring(0,n);
                    }
                }
                String label=TextUtils.ellipsize(text,paint,space,TextUtils.TruncateAt.END).toString();
                int ax=GlassWidgets.anchor(item.optInt("x"),GlassWidgets.width(item),480);
                int ay=GlassWidgets.anchor(item.optInt("y"),GlassWidgets.height(item),640);
                boolean bottom=stacked && ay>0;
                if(stacked)size=19;
                float x=item.optInt("x")+(label.isEmpty()?(width-size)/2f:9);
                String state=draft==null?status.getOrDefault(key,""):"";
                String glyph=symbols.containsKey(state) ? state : key;
                long age=now-started.getOrDefault(key,now-1600);
                boolean animate=draft==null && android.animation.ValueAnimator.areAnimatorsEnabled();
                boolean moving=age<1350 && animate;
                float opacity=1;
                if(animate && started.containsKey(key)){
                    long remaining=expiry.getOrDefault(key,now)-now;
                    if(age<220 || remaining<140){
                        boolean exit=remaining<140;
                        opacity=exit?Math.max(0,remaining/140f):ease(age,220);
                        float drift=(1-opacity)*(exit?18:6);
                        canvas.translate(ax*drift,ay*drift);
                        if(ax==0 && ay==0)canvas.scale(1-.05f*(1-opacity),1-.05f*(1-opacity),
                                item.optInt("x")+width/2f,item.optInt("y")+GlassWidgets.baseHeight(item)/2f);
                        wait=Math.min(wait,frameDelay);
                    }else wait=Math.min(wait,remaining-139);
                }
                if (moving) wait=Math.min(wait,frameDelay);
                boolean color="color".equals(profile);
                int tint="failed".equals(state) ? 0xffff978f : TINTS[Arrays.asList(GlassWidgets.KEYS).indexOf(key)];
                paint.setColor(color ? tint : Color.WHITE);
                paint.setAlpha(Math.round(255*opacity));
                float y=item.optInt("y")+(bottom?GlassWidgets.baseHeight(item)-12:stacked?12:24);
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
                paint.setAlpha(Math.round(255*opacity));
                paint.setStyle(Paint.Style.FILL);
                float tx=x+size+9;
                canvas.drawText(label,tx,y-(paint.ascent()+paint.descent())/2,paint);
                if(!second.isEmpty()){
                    if("clock".equals(key))paint.setTextSize(16);
                    canvas.drawText(second,tx,y+29-(paint.ascent()+paint.descent())/2,paint);
                }
                if("agent".equals(key) && hasRunning && expiry.getOrDefault(key,0L)>now){
                    renderedCount=agentCount;
                    if(detail)renderedIndex=agentIndex;
                }
                if(detail){
                    float left=tx+paint.measureText(label)+12;
                    float right=item.optInt("x")+width-6;
                    paint.setTextSize(16);
                    String source=stacked?agentIndex+"–"+Math.min(agentCount,agentIndex+agentTitles.length()-1)+"/"+agentCount:
                            agentIndex+"/"+agentCount+"  "+agentSource;
                    canvas.drawText(TextUtils.ellipsize(source,paint,right-left,TextUtils.TruncateAt.END).toString(),
                            left,y+(stacked?6:18),paint);
                    int visibleRows=Math.min(rows,agentTitles.length());
                    for(int row=0;row<visibleRows;row++){
                        float offset=(bottom?-24:24)*(row+1);
                        canvas.save();
                        if(stacked && animate && age<380){
                            float order=ay==0?Math.abs(row-(visibleRows-1)*.5f):row;
                            float amount=ease(age-Math.round(order*22),250);
                            paint.setAlpha(Math.round(255*opacity*amount));
                            canvas.translate(ax*6*(1-amount),ay*6*(1-amount));
                        }
                        if(stacked){
                            left=item.optInt("x")+9;
                            paint.setTextSize(15);
                            canvas.drawText(String.valueOf(agentIndex+row),left,y+offset+6,paint);
                            left+=36;
                        }
                        String title=agentTitles.optString(row);
                        paint.setTextSize(stacked?Math.min(item.optInt("size",24),20):Math.min(size,23));
                        float overflow=paint.measureText(title)-(right-left);
                        float shift=GlassTicker.offset(overflow,age,agentWindow,animate,right-left);
                        float baseline=y+(stacked?offset+7:-3);
                        if(canvas.clipRect(left,baseline-21,right,baseline+5)){
                            canvas.drawText(title,left-shift,baseline,paint);
                            if(shift<overflow)wait=Math.min(wait,animate?frameDelay:150);
                        }
                        canvas.restore();
                    }
                }
            } finally {canvas.restore();}
        }
        canvas.restore();
        // Invalidate on vsync. Do not keep a frame callback running during idle or reading holds.
        if(wait==frameDelay && fps==60)postInvalidateOnAnimation();
        else if(wait<Long.MAX_VALUE)handler.postDelayed(tick,wait==frameDelay?wait-5:wait);
    }
    private void drawBattery(Canvas canvas,JSONObject item,String key,int level,boolean charging) {
        float f=item.optInt("size",24)/24f;
        canvas.translate(item.optInt("x")+GlassWidgets.baseWidth(item)/2f-42*f,item.optInt("y")+24-12*f);
        canvas.scale(f,f);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeCap(Paint.Cap.ROUND);
        paint.setStrokeWidth(2);
        paint.setColor("color".equals(profile)?TINTS[Arrays.asList(GlassWidgets.KEYS).indexOf(key)]:Color.WHITE);
        canvas.save();canvas.translate(0,2);canvas.scale(.83f,.83f);
        canvas.drawPath(symbols.get(key),paint);canvas.restore();
        paint.setColor(Color.WHITE);paint.setStrokeWidth(1.5f);
        canvas.drawRoundRect(24,1,80,23,5,5,paint);
        paint.setStyle(Paint.Style.FILL);
        canvas.drawRoundRect(82,8,84,16,1,1,paint);
        String value=level<0?"–":String.valueOf(level);
        paint.setTextSize(15);
        float digits=paint.measureText(value);
        paint.setTextSize(11);
        float x=52-(digits+paint.measureText("%")+(charging?11:0))/2;
        if(charging){
            canvas.save();canvas.translate(x,5);canvas.scale(.57f,.63f);
            canvas.drawPath(bolt,paint);canvas.restore();
            x+=11;
        }
        paint.setTextSize(15);canvas.drawText(value,x,17,paint);
        paint.setTextSize(11);canvas.drawText("%",x+digits,17,paint);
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
