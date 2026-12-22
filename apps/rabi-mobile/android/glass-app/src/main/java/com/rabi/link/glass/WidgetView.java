package com.rabi.link.glass;

import android.app.Activity;
import android.graphics.*;
import android.os.*;
import android.view.*;
import android.text.*;
import com.rokid.cxr.CXRServiceBridge;
import com.rokid.cxr.Caps;
import com.rabi.link.protocol.GlassWidgets;
import com.rabi.link.protocol.GlassCard;
import com.rabi.link.protocol.GlassDisplay;
import com.rabi.link.protocol.GlassTicker;
import com.rabi.link.protocol.GlassVoice;
import com.rabi.link.protocol.GlassVoiceMeter;
import com.rabi.link.protocol.GlassCompletion;
import com.rabi.link.protocol.GlassQuestion;
import com.rabi.link.protocol.GlassSessionRows;
import com.rabi.link.protocol.GlassAgentState;
import com.rabi.link.protocol.WidgetDelta;
import com.rabi.link.protocol.WidgetBattery;
import org.json.*;
import java.util.*;

/** Display-only companion. No independent microphone, task selection or stored conversations. */
final class WidgetView extends View {
    private final CXRServiceBridge bridge;
    private GlassDisplay policy=new GlassDisplay();
    private long minute=-1,nextClockMinute,frameAt;
    private boolean drawn,awaitDisplay;
    private void bindDisplayItems() {
        Set<String> visible=new HashSet<>();
        for(int i=0;i<items.length();i++){
            JSONObject item=items.optJSONObject(i);
            if(GlassWidgets.visible(item))visible.add(GlassWidgets.id(item));
        }
        policy.setVisibleItems(visible);
        cards.retain(visible);
        if(!visible.contains("clock"))minute=-1;
    }
    private boolean shouldDraw(JSONObject item) {
        return draft!=null || policy.showsItem(GlassWidgets.id(item),frameAt) ||
                ("voice".equals(item.optString("k")) && policy.showsCapture() && meter.active(frameAt));
    }
    private int fps=30,frameDelay=33,brightness=-1;
    private void configureDisplay(JSONObject command,JSONObject settings) {
        boolean clock=policy.clockTriggers(), hourly=policy.hourly();
        policy.configure(settings,command.optBoolean("locked"),command.optBoolean("off"));
        if(awaitDisplay || clock!=policy.clockTriggers() || hourly!=policy.hourly())minute=-1;
        awaitDisplay=false;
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
    private final Map<String,PetPlayer> pets=new HashMap<>();
    private final GlassCard.Session cards = new GlassCard.Session();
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
    private boolean phoneCharging,glassCharging;
    private int renderedCount, renderedIndex;
    private int glassLevel=-1,agentCount,agentIndex;
    private GlassAgentState agentState=GlassAgentState.waiting();
    private String renderedAgent="hidden";
    private GlassSessionRows[] agentRows=new GlassSessionRows[0];
    private String[] sourceLabels=new String[0];
    private String pageLabel="";
    private int sourceRoom,sourceSize,shownRows=-1;
    private final Map<String,Bitmap> providers=new HashMap<>();
    private final RectF logoRect=new RectF();
    private final Paint logoPaint=new Paint(Paint.ANTI_ALIAS_FLAG|Paint.FILTER_BITMAP_FLAG);
    private final PorterDuffColorFilter colorLogo=new PorterDuffColorFilter(TINTS[0],PorterDuff.Mode.SRC_IN);
    private long agentWindow, pageStarted;
    private static final int[] BAR_HEIGHTS={6,14,18,12,6};
    private final Path bolt=androidx.core.graphics.PathParser.createPathFromPathData("M29 8.5L22.8 15.5H26.2L25 20.5L31.2 13.5H27.8Z");
    private static final int CHARGE_PERIOD_MS=4000, CHARGE_LIFT_MS=1200;
    private int phoneLevel=-1;
    private String clockText="", dateText="";
    private final Runnable end = () -> ((Activity)getContext()).finish();
    private final Runnable tick = this::invalidate;

    WidgetView(Activity activity) {
        super(activity);
        setBackgroundColor(Color.BLACK);
        for (int i=0;i<ICONS.length;i++) symbol(GlassWidgets.KEYS[i],ICONS[i]);
        symbol("writingPage",GlassVoice.PAGE);
        symbol("writingPen",GlassVoice.PEN);
        symbol("pet","M5 10L3 3L10 6H14L21 3L19 10Q24 21 12 21Q0 21 5 10ZM9 12v1m6-1v1");
        // A half-height device badge masks the lower-left edge of the upright cell.
        symbol("phoneBattery","M10.5 11H15Q16.5 11 16.5 12.5V21.5Q16.5 23 15 23H10.5Q9 23 9 21.5V12.5Q9 11 10.5 11ZM12 20.5H13.5");
        symbol("battery","M1 16L3 11H5M17 16L15 11H13M1 16H7V18Q7 21 4 21Q1 21 1 18ZM7 17Q9 15 11 17M11 16H17V18Q17 21 14 21Q11 21 11 18Z");
        symbol("failed","M12 2L1 21h22ZM12 9v5m0 3v.1");
        symbol("waiting_connection","M4 12a8 8 0 1 1 8 8M4 7v5h5");
        symbol("unconfirmed","M12 3a9 9 0 1 1-.01 0M12 7v5l4 2");
        symbol("paused","M8 5v14M16 5v14");
        symbol("idle","M3 12l6 6L21 6");
        symbol("unknown","M3 12h4m3 0h4m3 0h4");
        symbol("monitor","M4 3h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V5q0-2 2-2M12 17v4m-5 0h10");
        // Two bundled masks, decoded once away from the display thread.
        android.content.res.AssetManager assets=activity.getAssets();
        java.util.concurrent.CompletableFuture.supplyAsync(()->{
            Map<String,Bitmap> loaded=new HashMap<>();
            for(String key:new String[]{"codex","dsh"}) {
                try(java.io.InputStream input=assets.open("providers/"+key+".png")){
                    loaded.put(key,BitmapFactory.decodeStream(input));
                }catch(java.io.IOException missing){
                    android.util.Log.w("RabiWidgets","No bundled mark for "+key);
                }
            }
            return loaded;
        }).thenAcceptAsync(loaded->{
            if(!closed){providers.putAll(loaded);invalidate();}
        },activity.getMainExecutor());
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
    void dispose() { closed = true; clearPets(); cards.clear(); handler.removeCallbacksAndMessages(null); }
    private void clearPets() {
        for (PetPlayer player:pets.values()) player.close();
        pets.clear();
    }
    private void reconcilePets(JSONArray next) {
        Iterator<Map.Entry<String,PetPlayer>> it=pets.entrySet().iterator();
        while(it.hasNext()) {
            Map.Entry<String,PetPlayer> slot=it.next();
            if(WidgetDelta.samePet(items,next,slot.getKey())) continue;
            policy.forget(slot.getKey());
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
            },this::invalidate,()->policy.trigger(key,SystemClock.elapsedRealtime()));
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
            phoneLevel=-1;phoneCharging=false;resetAgent();meter.reset();setVoice(GlassVoice.EMPTY);completion=GlassCompletion.EMPTY;question=GlassQuestion.EMPTY;readBattery();lines.clear(); expiry.clear(); status.clear(); started.clear(); session = id;
            profile = GlassWidgets.profile(Build.MODEL);
            if (profile.isEmpty()) profile = GlassWidgets.profile(Build.PRODUCT);
            if (profile.isEmpty() && "color".equals(command.optString("profile"))) profile = "color";
            if (profile.isEmpty() && "mono".equals(command.optString("profile"))) profile = "mono";
            policy=new GlassDisplay();minute=-1;clockDue=0;
            awaitDisplay=command.optBoolean("awaitDisplay");
            cards.clear();
            bindDisplayItems();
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
                    if(!retain.contains("agent"))resetAgent();
                    if(!retain.contains("question"))question=GlassQuestion.EMPTY;
                    if(!retain.contains("completed"))completion=GlassCompletion.EMPTY;
                    if(!retain.contains("voice")){meter.reset();setVoice(GlassVoice.EMPTY);}
                    if(!retain.contains("phoneBattery")){phoneLevel=-1;phoneCharging=false;}
                    lines.keySet().retainAll(retain);status.keySet().retainAll(retain);
                    expiry.keySet().retainAll(retain);started.keySet().retainAll(retain);
                    items=next;revision=target;
                    bindDisplayItems();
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
            if(command.has("level"))phoneLevel=level>=0 && level<=100?level:-1;
            phoneCharging=command.optBoolean("phoneCharging",phoneCharging);
            readBattery();
            long changedAt=SystemClock.elapsedRealtime();
            if(hadPhone && oldPhone!=phoneCharging)policy.trigger("phoneBattery",changedAt);
            if(hadGlass && oldGlass!=glassCharging)policy.trigger("battery",changedAt);
            JSONObject result=new JSONObject();
            try {
                GlassAgentState received=agentState.at(changedAt);
                result.put("rxAgent",received.status).put("rxCount",received.count)
                    .put("rxPartial",received.partial).put("drawAgent",renderedAgent);
                result.put("cardCount",cards.count()).put("rxCardSeq",cards.latest());
                if (cards.count()>0) result.put("cardAcks",cards.acknowledgements());
                result.put("level",phoneLevel).put("phoneCharging",phoneCharging)
                        .put("glassLevel",glassLevel).put("glassCharging",glassCharging)
                        .put("fps",fps).put("brightness",brightness).put("lit",drawn).put("pets",pets.size()).put("drawCount",renderedCount).put("drawIndex",renderedIndex);
            } catch (JSONException ignored) {}
            send("alive",result);
        }
        else if ("voiceLevel".equals(kind)) {
            long now=SystemClock.elapsedRealtime();
            int level=command.optInt("level",-2);
            boolean starting=!meter.active(now);
            if(meter.receive(level,now) && voice.end<=now){
                if(level<0)policy.forget("voice");
                else if(starting || level>0)policy.trigger("voice",now);
            }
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
                long eventAt=SystemClock.elapsedRealtime();
                if ("card".equals(kind)) {
                    String slot = GlassWidgets.id(item);
                    if (!slot.equals(command.opt("id"))) continue;
                    if (cards.receive(slot,command)) policy.trigger(slot,eventAt);
                    break;
                }
                if("question".equals(kind)){
                    long duration=1000L*policy.contentSeconds(kind,item.optInt("seconds",5));
                    GlassQuestion next=question.receive(command,eventAt,duration,GlassWidgets.isBrief(item));
                    if(next!=question){
                        question=next;
                        if(question.end>eventAt)policy.trigger(kind,eventAt);
                        else policy.forget(kind);
                    }
                    break;
                }
                if("completed".equals(kind)){
                    long duration=1000L*policy.contentSeconds(kind,item.optInt("seconds",5));
                    GlassCompletion next=completion.receive(command,eventAt,duration,GlassWidgets.isBrief(item));
                    if(next!=completion){
                        completion=next;
                        policy.trigger(kind,eventAt);
                    }
                    break;
                }
                if("voice".equals(kind)){
                    updateVoice(command,item,eventAt);
                    break;
                }
                if("agent".equals(kind)){
                    updateAgent(command,item,eventAt);
                    break;
                }
                policy.trigger(kind,eventAt);
                String value = GlassWidgets.isBrief(item) ? "" : command.optString("text");
                String state = command.optString("status");
                status.put(kind,state);
                lines.put(kind,value);
                long now = eventAt;
                started.put(kind,now);
                expiry.put(kind,now+1000L*policy.contentSeconds(kind,item.optInt("seconds",5)));
            }
        }
        handler.removeCallbacks(end);
        handler.postDelayed(end,45000);
        invalidate();
    }
    private void resetAgent() {
        agentState=GlassAgentState.waiting();
        agentRows=new GlassSessionRows[0];
        sourceLabels=new String[0];
        shownRows=-1;
        renderedCount=renderedIndex=0;
        renderedAgent="hidden";
    }
    private void updateAgent(JSONObject command,JSONObject item,long now) {
        GlassAgentState previous=agentState.at(now);
        GlassAgentState next=previous.receive(command,now,1000L*policy.contentSeconds("agent",item.optInt("seconds",5)));
        if(next==previous)return;
        if(next.triggersAfter(previous,command)){
            policy.trigger("agent",now);
            started.put("agent",now);
        }
        if(next.index!=previous.index || !next.title.equals(previous.title) || previous.count<=0)pageStarted=now;
        agentState=next;
        agentWindow=1000L*item.optInt("seconds",5);
        agentRows=next.count>0 && next.index>0?GlassSessionRows.read(command):new GlassSessionRows[0];
        sourceLabels=new String[agentRows.length];
        shownRows=-1;
    }
    private void readBattery(){
        WidgetBattery snapshot=WidgetBattery.read(getContext());
        glassLevel=snapshot.level;glassCharging=snapshot.charging;
    }
    private void send(String state) { send(state,new JSONObject()); }
    private void send(String state,JSONObject fields) {
        try {
            if("ready".equals(state))fields.put("preview",true).put("widgetApi",BuildConfig.VERSION_CODE).put("versionName",BuildConfig.VERSION_NAME);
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
    @Override protected void onWindowVisibilityChanged(int visibility) {
        super.onWindowVisibilityChanged(visibility);
        if(visibility==VISIBLE)invalidate();
        else if(handler!=null)handler.removeCallbacks(tick);
    }
    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        long now=SystemClock.elapsedRealtime(),wallNow=System.currentTimeMillis();
        frameAt=now;
        long wait=Long.MAX_VALUE;
        if(!awaitDisplay && policy.clockTriggers()){
            long current=wallNow/60000;
            if(minute!=current){
                boolean hourly=policy.hourly();
                int withinHour=hourly?Calendar.getInstance().get(Calendar.MINUTE):0;
                if(minute>=0 && current>minute)policy.clockBoundary(now,wallNow%60000,withinHour==0);
                minute=current;
                nextClockMinute=current+(hourly?60-withinHour:1);
                clockDue=0;
            }
            wait=nextClockMinute*60000-wallNow;
        }else minute=-1;
        handler.removeCallbacks(tick);
        renderedCount=renderedIndex=0;
        renderedAgent="hidden";
        question=question.expired(now);
        if(question.end>now)wait=Math.min(wait,question.end-now);
        completion=completion.expired(now);
        if(completion.end>now)wait=Math.min(wait,completion.end-now);
        GlassVoice currentVoice=voice.expired(now);
        if(currentVoice!=voice)setVoice(currentVoice);
        if(voice.end>now)wait=Math.min(wait,voice.end-now);
        wait=Math.min(wait,meter.remaining(now));
        long remaining=awaitDisplay?0:policy.remaining(now);
        drawn=draft!=null || remaining>0;
        // Black is transparent on the optical display. Stay subscribed, with no animation loop.
        if(!drawn){
            if(wait<Long.MAX_VALUE)handler.postDelayed(tick,wait);
            return;
        }
        if(draft==null)wait=Math.min(wait,remaining);
        float scale=Math.min(getWidth()/480f,getHeight()/640f);
        canvas.save();
        canvas.translate((getWidth()-480*scale)/2,(getHeight()-640*scale)/2);
        canvas.scale(scale,scale);
        canvas.clipRect(0,0,480,640);
        JSONArray display=draft==null?items:draft;
        for (int i=0;i<display.length();i++) {
            JSONObject item=display.optJSONObject(i);
            if (!GlassWidgets.visible(item)) continue;
            if (!shouldDraw(item)) continue;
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
                    int side=item.optInt("petSize",48),width=GlassWidgets.baseWidth(item);
                    int ax=GlassWidgets.anchor(item.optInt("x"),GlassWidgets.width(item),480);
                    boolean desktop=GlassWidgets.petBubble(item)&&"desktop".equals(item.optString("bubble"));
                    int dx=ax>0?width-side-4:desktop&&ax==0?(width-side)/2:4;
                    int dy=desktop&&GlassWidgets.anchor(item.optInt("y"),GlassWidgets.height(item),640)>=0?72:0;
                    glyph(canvas,key,item.optInt("x")+dx,item.optInt("y")+dy,side,tint(key));
                    continue;
                } else if ("card".equals(key)) {
                    GlassCard frame = cards.get(GlassWidgets.id(item));
                    if (frame != null || draft != null) drawCard(canvas,item,frame);
                    continue;
                } else if ("question".equals(key)) {
                    if(question.end>now)drawQuestion(canvas,item);
                    continue;
                } else if ("completed".equals(key)) {
                    wait=Math.min(wait,drawCompletion(canvas,item,now));
                    continue;
                } else if ("voice".equals(key)) {
                    wait=Math.min(wait,drawVoice(canvas,item,now));
                    continue;
                } else if ("clock".equals(key)) {
                    if(now>=clockDue){
                        long wall=System.currentTimeMillis();
                        clockText=android.text.format.DateFormat.format("HH:mm",wall).toString();
                        dateText=android.text.format.DateFormat.format("MM/dd E",wall).toString();
                        clockDue=now+60000-wall%60000;
                    }
                    text=clockText;wait=Math.min(wait,clockDue-now);
                } else if ("phoneBattery".equals(key) || "battery".equals(key)) {
                    boolean glass="battery".equals(key);
                    wait=Math.min(wait,drawBattery(canvas,item,key,glass?glassLevel:phoneLevel,
                            glass?glassCharging:phoneCharging));
                    continue;
                } else if ("agent".equals(key)) {
                    GlassAgentState snapshot=agentState.at(now);
                    if(snapshot.expires>now)wait=Math.min(wait,snapshot.expires-now);
                    text=snapshot.total;
                    renderedAgent=snapshot.status;
                    agentCount=Math.max(0,snapshot.count);
                    agentIndex=snapshot.index;
                    renderedCount=agentCount;
                    if(GlassWidgets.agentRows(item)>0 && agentRows.length>0)renderedIndex=agentIndex;
                } else {
                    long left=expiry.getOrDefault(key,0L)-now;
                    if(draft!=null){
                        text=GlassWidgets.isBrief(item)?"":GlassWidgets.NAMES[Arrays.asList(GlassWidgets.KEYS).indexOf(key)];
                    }else{
                        if (left<=0) continue;
                        wait=Math.min(wait,left); text=lines.get(key);
                    }
                }
                int width=GlassWidgets.baseWidth(item), height=GlassWidgets.baseHeight(item);
                int size=item.optInt("size",24);
                canvas.translate(item.optInt("x"),item.optInt("y"));
                boolean animate=draft==null && android.animation.ValueAnimator.areAnimatorsEnabled();
                int ay=GlassWidgets.anchor(item.optInt("y"),GlassWidgets.height(item),640);
                Long changed=started.get(key);
                long age=changed==null?GlassTicker.MOTION_MS:now-changed;
                boolean moving=animate && age>=0 && age<GlassTicker.MOTION_MS;
                if(moving)wait=Math.min(wait,frameDelay);
                float shift=moving?GlassTicker.barShift(age,2)*(ay>0?-1:1):0;
                int color=tint(key);
                if ("clock".equals(key)) {
                    boolean mini=item.optInt("scale")==75;
                    if(!mini)glyph(canvas,key,4,9,22,color);
                    int x=mini?4:32;
                    label(canvas,text,x,29,mini?20:Math.min(size,23)+2,width-x,false);
                    if(height>40)center(canvas,dateText,width,54,16);
                    continue;
                }
                if("agent".equals(key)){
                    long next=drawSessions(canvas,item,width,height,size,text,ay>0,now,animate,
                            moving?age:GlassTicker.MOTION_MS,color);
                    wait=Math.min(wait,next);
                } else {
                    String state=draft==null?status.getOrDefault(key,""):"";
                    String icon=symbols.containsKey(state)?state:key;
                    if("failed".equals(state) && "color".equals(profile))color=0xffff978f;
                    drawInfo(canvas,item,key,icon,text,width,height,size,shift,color,ay>0);
                }
            } finally {canvas.restore();}
        }
        canvas.restore();
        // Invalidate on vsync. Do not keep a frame callback running during idle or reading holds.
        if(wait==frameDelay && fps==60)postInvalidateOnAnimation();
        else if(wait<Long.MAX_VALUE)handler.postDelayed(tick,wait==frameDelay?wait-5:wait);
    }
    private int tint(String key) {
        if(!"color".equals(profile))return Color.WHITE;
        for(int n=0;n<GlassWidgets.KEYS.length;n++)if(GlassWidgets.KEYS[n].equals(key))return TINTS[n];
        return Color.WHITE;
    }
    private void stroke(int color,float width){
        paint.setStyle(Paint.Style.STROKE);
        paint.setColor(color);
        paint.setStrokeCap(Paint.Cap.ROUND);
        paint.setStrokeWidth(width);
    }
    private void glyph(Canvas c,String key,float x,float y,float side,int color){
        c.save();
        c.translate(x,y);
        c.scale(side/24f,side/24f);
        stroke(color,2);
        c.drawPath(symbols.get(key),paint);
        c.restore();
    }
    private void card(Canvas c,int w,float y,float height,float radius,int color){
        stroke(color,1.2f);
        paint.setAlpha(82);
        c.drawRoundRect(1,y,w-1,y+height,radius,radius,paint);
    }
    private void font(float size,boolean minor){
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(minor?0xccffffff:Color.WHITE);
        paint.setTextSize(size);
    }
    private String fit(String text,float room){
        return paint.measureText(text)<=room?text:
                TextUtils.ellipsize(text,paint,room,TextUtils.TruncateAt.END).toString();
    }
    private void label(Canvas c,String text,float x,float baseline,int size,int room,boolean minor){
        font(size,minor);
        c.drawText(fit(text,room),x,baseline,paint);
    }
    private void center(Canvas c,String text,int width,int baseline,int size){
        font(size,true);
        String line=fit(text,width-4);
        c.drawText(line,(width-paint.measureText(line))/2,baseline,paint);
    }
    private void ring(Canvas c,float x,float y,float angle,int color){
        stroke(color,2.3f);
        paint.setAlpha(69);
        c.drawCircle(x,y,8.5f,paint);
        paint.setColor(color);
        c.drawArc(x-8.5f,y-8.5f,x+8.5f,y+8.5f,angle,135,false,paint);
    }
    private void provider(Canvas c,String name,float x,float cy,int color){
        Bitmap logo=providers.get(name);
        if(logo==null){
            glyph(c,"agent",x,cy-14,28,color);
            return;
        }
        logoPaint.setColorFilter(color==Color.WHITE?null:colorLogo);
        logoRect.set(x,cy-14,x+28,cy+14);
        c.drawBitmap(logo,null,logoRect,logoPaint);
    }
    private String sourceLine(GlassSessionRows row,int room){
        if(row.pc.isEmpty())return fit(row.label,room);
        if(row.label.isEmpty())return fit(row.pc,room);
        String full=row.pc+" · "+row.label;
        if(paint.measureText(full)<=room)return full;
        String name="DeepSeek Harness".equals(row.label)?"DSH":row.label;
        String suffix=" · "+name;
        float space=room-paint.measureText(suffix);
        return space<paint.getTextSize()*2?fit(name,room):fit(row.pc,space)+suffix;
    }
    private void formatPage(int count,int room,int size){
        if(count==shownRows && sourceRoom==room && sourceSize==size)return;
        shownRows=count; sourceRoom=room; sourceSize=size;
        font(size,true);
        for(int n=0;n<count;n++)sourceLabels[n]=sourceLine(agentRows[n],room-7);
        pageLabel=count==0?"":agentIndex+"–"+(agentIndex+count-1)+" / "+agentCount;
    }
    private long drawSessions(Canvas c,JSONObject item,int w,int h,int size,String total,boolean bottom,
                              long now,boolean animate,long age,int color){
        int rows=GlassWidgets.agentRows(item);
        int head=bottom && rows>0?h-32:0;
        if(rows>0)card(c,w,head+1,30,15,color);
        stroke(color,2.1f);
        for(int n=0;n<BAR_HEIGHTS.length;n++){
            float cy=head+(rows==0?20:16)+GlassTicker.barShift(age,n)*(bottom?-1:1);
            float half=BAR_HEIGHTS[n]*.5f;
            c.drawLine(13+n*4.5f,cy-half,13+n*4.5f,cy+half,paint);
        }
        if(rows==0){
            label(c,total,42,28,23,w-45,false);
            return Long.MAX_VALUE;
        }
        // One shared phase, fixed stroke and arc length. No restart on heartbeat or page change.
        float angle=180+(animate?(now%3800L)*360f/3800f:0);
        long next=animate?frameDelay:Long.MAX_VALUE;
        label(c,"Agent 动态",41,head+22,18,110,false);
        label(c,total,181,head+22,18,44,false);
        if(agentCount==0){
            glyph(c,renderedAgent,155,head+7,18,color);
            String message="idle".equals(renderedAgent)?"空闲":"等待同步";
            font(15,true);
            c.drawText(message,w-12-paint.measureText(message),head+22,paint);
            return Long.MAX_VALUE;
        }
        ring(c,164,head+16,angle,color);
        if(agentIndex<1 || agentRows.length==0)return next;
        int count=Math.max(0,Math.min(Math.min(rows,agentRows.length),agentCount-agentIndex+1));
        int stride=GlassWidgets.agentPitch(item),secondary=Math.min(17,Math.max(15,size-8));
        formatPage(count,w-104,secondary);
        font(15,true);
        String page=fit(pageLabel,w-216);
        c.drawText(page,w-12-paint.measureText(page),head+22,paint);
        for(int n=0;n<count;n++){
            GlassSessionRows row=agentRows[n];
            int top=bottom?h-36-(count-n)*stride:36+n*stride;
            float mid=top+(stride-4)*.5f;
            card(c,w,top,stride-4,14,color);
            provider(c,row.provider,10,mid,color);
            ring(c,w-21,mid,angle,color);
            String source=sourceLabels[n];
            if(!source.isEmpty()){
                glyph(c,"monitor",48,mid+3,16,color);
                label(c,source,70,mid+17,secondary,w-104,true);
            }
            font(size-4,false);
            float room=w-87,baseline=mid+(source.isEmpty()?7:-2);
            float overflow=paint.measureText(row.title)-room;
            float dx=GlassTicker.offset(overflow,now-pageStarted,agentWindow,animate,room);
            c.save();
            if(c.clipRect(48,top,48+room,top+stride-4)){
                c.drawText(row.title,48-dx,baseline,paint);
                if(overflow>dx && !animate)next=Math.min(next,150);
            }
            c.restore();
        }
        return next;
    }
    private static final int[] LEVELS={8,14,22,12,18};
    private void drawInfo(Canvas c,JSONObject item,String key,String icon,String text,int w,int h,int size,
                          float shift,int color,boolean bottom){
        float mid=h/2f;
        if(GlassWidgets.isBrief(item)){
            glyph(c,icon,w/2f-13,mid-13+shift,26,color);
            return;
        }
        float top=bottom?GlassWidgets.baseHeight(item)-h:0;
        c.translate(0,top);
        card(c,w,1,h-2,16,color);
        if(h<50){
            glyph(c,icon,12,mid-11+shift,22,color);
            label(c,text,44,mid+7,Math.min(size,24)-2,w-56,false);
            return;
        }
        // Non-directory events have no provider metadata. Use their own glyph and actual content.
        glyph(c,icon,12,mid-13+shift,26,color);
        boolean audio="record".equals(key);
        if(audio && key.equals(icon)){
            stroke(color,2);
            for(int n=0;n<LEVELS.length;n++){
                float x=w-35+n*5,half=LEVELS[n]/2f;
                c.drawLine(x,mid-half,x,mid+half,paint);
            }
        }
        int room=w-(audio?86:60);
        int primary=Math.min(size,24)-4;
        font(primary,false);
        if(paint.measureText(text)<=room){
            c.drawText(text,48,mid+primary*.35f,paint);
            return;
        }
        int offset=0;
        for(int line=0;line<(h>70?3:2) && offset<text.length();line++){
            font(line==0?primary:17,line>0);
            int end=offset+paint.breakText(text,offset,text.length(),true,room,null);
            if(end>offset && Character.isHighSurrogate(text.charAt(end-1)))end--;
            if(end<=offset)break;
            boolean last=line==(h>70?2:1);
            String part=last?fit(text.substring(offset),room):text.substring(offset,end);
            c.drawText(part,48,26+line*25,paint);
            offset=end;
        }
    }
    private GlassQuestion question=GlassQuestion.EMPTY;
    private int firstLine(String text,int room) {
        int end=paint.breakText(text,true,room,null);
        return end>0 && Character.isHighSurrogate(text.charAt(end-1))?end-1:end;
    }
    private float answerLabel(Canvas c,String text,float x,int h,float room,int color) {
        font(16,false);
        float w=Math.max(54,Math.min(room,paint.measureText(text)+22));
        paint.setColor(color);
        paint.setAlpha(41);
        c.drawRoundRect(x,h-31,x+w,h-7,8,8,paint);
        font(16,false);
        String visible=fit(text,w-12);
        c.drawText(visible,x+(w-paint.measureText(visible))/2,h-13,paint);
        return x+w+8;
    }
    private void drawCard(Canvas c,JSONObject item,GlassCard frame) {
        int w=GlassWidgets.baseWidth(item), h=GlassWidgets.baseHeight(item), size=item.optInt("size",24);
        int accent=tint("agent");
        boolean brief=GlassWidgets.isBrief(item);
        c.translate(item.optInt("x"),item.optInt("y"));
        c.clipRect(0,0,w,h);
        card(c,w,1,h-2,12,accent);
        label(c,frame==null?"组件预览":frame.title,6,brief?26:28,size,w-12,false);
        if (brief || frame==null) return;
        label(c,frame.text,6,57,size-4,w-12,true);
        if (frame.progress<0) return;
        stroke(accent,3);
        paint.setAlpha(82);
        c.drawLine(6,68,w-6,68,paint);
        if (frame.progress>0) {
            paint.setAlpha(255);
            c.drawLine(6,68,6+(w-12)*frame.progress/100f,68,paint);
        }
    }
    private void drawQuestion(Canvas c,JSONObject item) {
        int w=GlassWidgets.baseWidth(item),h=GlassWidgets.baseHeight(item);
        int size=item.optInt("size",24)-4,color=tint("question");
        c.translate(item.optInt("x"),item.optInt("y"));
        c.clipRect(0,0,w,h);
        if(GlassWidgets.isBrief(item) || question.title.isEmpty()){
            glyph(c,"question",w/2f-13,h/2f-13,26,color);
            return;
        }
        boolean choices=h>=64 && !question.first.isEmpty(),inline=h<64 || (h==64 && choices);
        card(c,w,1,h-2,16,color);
        glyph(c,"question",12,h==44?11:6,22,color);
        if(!inline)label(c,"Agent 待答",42,23,16,w-56,true);
        int x=inline?42:14,room=w-x-14;
        font(size,false);
        String text=question.title;
        int end=h==120?firstLine(text,room):text.length();
        if(end<text.length()){
            c.drawText(text,0,end,x,48,paint);
            label(c,text.substring(end),x,72,size,room,false);
        }else{
            int y=h==44?29:inline?24:h==64?50:(h+(choices?6:36))/2;
            label(c,text,x,y,size,room,false);
        }
        if(choices){
            int limit=question.second.isEmpty()?w-28:(w-36-(question.extra>0?34:0))/2;
            float left=answerLabel(c,question.first,14,h,limit,color);
            if(!question.second.isEmpty())left=answerLabel(c,question.second,left,h,limit,color);
            if(question.extra>0)label(c,"+"+question.extra,left,h-13,16,30,true);
        }
    }

    private GlassCompletion completion=GlassCompletion.EMPTY;
    private final Path checkPath=new Path();

    private long drawCompletion(Canvas c,JSONObject item,long now) {
        if(completion.end<=now)return Long.MAX_VALUE;
        int w=GlassWidgets.baseWidth(item), h=GlassWidgets.baseHeight(item), color=tint("completed");
        float mid=h/2f;
        boolean brief=GlassWidgets.isBrief(item) || completion.row==null;
        boolean motion=draft==null && android.animation.ValueAnimator.areAnimatorsEnabled();
        c.translate(item.optInt("x"),item.optInt("y"));
        c.clipRect(0,0,w,h);
        if(!brief){
            GlassSessionRows row=completion.row;
            card(c,w,1,h-2,h==44?21:18,color);
            int size=item.optInt("size",24)-4, room=w-58;
            boolean source=!row.pc.isEmpty() || !row.label.isEmpty();
            float y=mid+(source?-2:7);
            String title=row.title.isEmpty()?"会话完成":row.title;
            font(size,false);
            if(h>=90 && paint.measureText(title)>room){
                int end=firstLine(title,room);
                y+=(size+3)/2f;
                c.drawText(title,0,end,44,y-size-3,paint);
                title=title.substring(end);
            }
            label(c,title,44,y,size,room,false);
            if(source){
                if(providers.containsKey(row.provider)){
                    c.save();
                    c.translate(44,y+4);
                    c.scale(18f/28,18f/28);
                    provider(c,row.provider,0,14,color);
                    c.restore();
                }else glyph(c,"monitor",44,y+5,16,color);
                font(15,true);
                c.drawText(sourceLine(row,w-80),66,y+18,paint);
            }
        }
        // Reveal the two strokes once. No halo or brightness pulse on the near-eye display.
        c.translate((brief?w*.5f:22)-12,mid-12);
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(color);
        c.drawCircle(12,12,12,paint);
        float t=motion?Math.min(1,(now-completion.start)/320f):1;
        checkPath.rewind();
        checkPath.moveTo(4,12);
        float first=Math.min(1,t*3);
        checkPath.lineTo(4+5*first,12+5*first);
        if(t>1f/3){
            float second=(t*3-1)*.5f;
            checkPath.lineTo(9+11*second,17-11*second);
        }
        stroke(Color.BLACK,2.4f);
        paint.setStrokeJoin(Paint.Join.ROUND);
        c.drawPath(checkPath,paint);
        paint.setStrokeJoin(Paint.Join.MITER);
        return t<1?Math.min(frameDelay,completion.end-now):completion.end-now;
    }

    private final GlassVoiceMeter meter=new GlassVoiceMeter();
    private GlassVoice voice=GlassVoice.EMPTY, measuredVoice;
    private int[] voiceBreaks;
    private float[] voiceWidths;
    private int voiceLines, voiceWidth, voiceSize;

    private void setVoice(GlassVoice next) {
        voice=next;
        measuredVoice=null;
        voiceBreaks=null;
        voiceWidths=null;
        policy.forget("voice");
    }
    private void updateVoice(JSONObject command,JSONObject item,long now) {
        long duration=1000L*policy.contentSeconds("voice",item.optInt("seconds",5));
        GlassVoice next=voice.receive(command,now,duration,GlassWidgets.isBrief(item));
        if(next==voice)return;
        setVoice(next);
        if(voice.end>now)policy.voiceStarted(now,voice.writing);
    }

    // Measure whole lines just once so that the visible prefix never changes its anchor.
    private void measureVoice(int width,int size) {
        if(measuredVoice==voice && voiceWidth==width && voiceSize==size)return;
        voiceWidth=width;
        voiceSize=size;
        measuredVoice=voice;
        voiceBreaks=new int[voice.length()+1];
        voiceWidths=new float[voice.length()];
        voiceLines=0;
        while(voiceBreaks[voiceLines]<voice.length()){
            int first=voiceBreaks[voiceLines],start=voice.offset(first);
            int count=paint.breakText(voice.text,start,voice.text.length(),true,width-12,null);
            int last=voice.fit(first,count);
            voiceWidths[voiceLines]=paint.measureText(voice.text,start,voice.offset(last));
            voiceBreaks[++voiceLines]=last;
        }
    }
    private long drawVoice(Canvas c,JSONObject item,long now) {
        long wait=voice.end-now;
        if(wait<=0 && !meter.active(now))return Long.MAX_VALUE;
        int w=GlassWidgets.baseWidth(item),h=GlassWidgets.baseHeight(item);
        boolean motion=draft==null && android.animation.ValueAnimator.areAnimatorsEnabled();
        c.translate(item.optInt("x"),item.optInt("y"));
        c.clipRect(0,0,w,h);
        // Foreground and background use the same meter. A pending request or a readable
        // result owns this slot until its deadline, even when more PCM arrives.
        if(wait<=0){
            float cx=w*.5f,cy=h*.5f,level=meter.levelAt(now,motion);
            int color=tint("voice");
            glyph(c,"voice",cx-23,cy-12,24,color);
            stroke(color,2.2f);
            for(int n=0;n<5;n++){
                float x=cx+4+4*n,half=GlassVoiceMeter.height(n,level)*.5f;
                c.drawLine(x,cy-half,x,cy+half,paint);
            }
            return motion && meter.moving(now)?Math.max(33,frameDelay):Long.MAX_VALUE;
        }
        long age=now-voice.start;
        if(voice.writing){
            int side=Math.min(32,h);
            c.translate((w-side)/2f,(h-side)/2f);
            c.scale(side/24f,side/24f);
            stroke(tint("voice"),1.5f);
            paint.setStrokeJoin(Paint.Join.ROUND);
            c.drawPath(symbols.get("writingPage"),paint);
            if(motion)c.translate(GlassVoice.penX(age),GlassVoice.penY(age));
            c.drawPath(symbols.get("writingPen"),paint);
            paint.setStrokeJoin(Paint.Join.MITER);
            return motion?Math.min(wait,Math.max(33,frameDelay)):wait;
        }
        if(GlassWidgets.isBrief(item) || voice.text.isEmpty())return wait;
        int size=Math.max(18,Math.min(26,item.optInt("size",24)-2)),pitch=size+4;
        font(size,false);
        measureVoice(w,size);
        int rows=Math.max(1,Math.min(3,h/pitch));
        int pages=(voiceLines+rows-1)/rows;
        long span=Math.max(1,(voice.end-voice.start)/pages);
        int page=(int)Math.min(pages-1,age/span);
        int from=page*rows,to=Math.min(voiceLines,from+rows);
        int length=voiceBreaks[to]-voiceBreaks[from];
        long elapsed=age-page*span;
        int shown=GlassVoice.shown(length,elapsed,span,motion);
        int limit=voiceBreaks[from]+shown;
        int ax=GlassWidgets.anchor(item.optInt("x"),GlassWidgets.width(item),480);
        float y=(h-(to-from)*pitch+pitch-paint.ascent()-paint.descent())/2f;
        for(int line=from;line<to && voiceBreaks[line]<limit;line++,y+=pitch){
            float x=ax<0?6:ax>0?w-6-voiceWidths[line]:(w-voiceWidths[line])/2;
            c.drawText(voice.text,voice.offset(voiceBreaks[line]),
                    voice.offset(Math.min(limit,voiceBreaks[line+1])),x,y,paint);
        }
        if(page+1<pages)wait=Math.min(wait,span-elapsed);
        return shown<length?Math.min(wait,frameDelay):wait;
    }

    private long drawBattery(Canvas canvas,JSONObject item,String key,int level,boolean charging) {
        float f=item.optInt("size",24)/24f;
        int width=GlassWidgets.baseWidth(item);
        int color=tint(key);
        long next=Long.MAX_VALUE;
        canvas.translate(item.optInt("x"),item.optInt("y"));
        canvas.save();
        canvas.translate(width/2f-38*f,18-12*f);
        canvas.scale(f,f);
        stroke(color,1.8f);
        paint.setStrokeJoin(Paint.Join.ROUND);
        canvas.drawRoundRect(20,4,34,24,3,3,paint);
        paint.setStyle(Paint.Style.FILL);
        canvas.drawRoundRect(24,0,30,2,1,1,paint);
        if(level>0){
            float fill=Math.max(1.5f,14*level/100f);
            canvas.drawRoundRect(23,21-fill,31,21,1,1,paint);
        }
        if(charging){
            canvas.save();
            // Only the bolt moves. During the hold wake once for the next lift.
            if(draft==null && android.animation.ValueAnimator.areAnimatorsEnabled()){
                long phase=frameAt%CHARGE_PERIOD_MS;
                if(phase<CHARGE_LIFT_MS){
                    float lift=(float)Math.sin(Math.PI*phase/CHARGE_LIFT_MS);
                    canvas.translate(0,-lift*lift);
                    next=Math.min(CHARGE_LIFT_MS-phase,Math.max(frameDelay,1000/15));
                }else next=CHARGE_PERIOD_MS-phase;
            }
            // Dark keyline keeps the bolt legible across the edge of the fill.
            stroke(Color.BLACK,2.5f);
            canvas.drawPath(bolt,paint);
            paint.setStyle(Paint.Style.FILL);
            paint.setColor(Color.WHITE);
            canvas.drawPath(bolt,paint);
            canvas.restore();
        }
        canvas.save();
        canvas.translate(3,0);
        Path badge=symbols.get(key);
        stroke(Color.BLACK,5);
        paint.setStyle(Paint.Style.FILL_AND_STROKE);
        canvas.drawPath(badge,paint);
        stroke(color,1.6f);
        canvas.drawPath(badge,paint);
        canvas.restore();
        paint.setStyle(Paint.Style.FILL);
        paint.setStrokeJoin(Paint.Join.MITER);
        String value=level<0?"–":String.valueOf(level);
        font(12,false);
        float unit=level<0?0:paint.measureText("%");
        paint.setTextSize(16);
        float digits=paint.measureText(value);
        canvas.translate(56,18);
        canvas.scale(Math.min(1,40/(digits+unit)),1);
        float x=-(digits+unit)/2;
        canvas.drawText(value,x,0,paint);
        if(level>=0){
            paint.setTextSize(12);
            canvas.drawText("%",x+digits,0,paint);
        }
        canvas.restore();
        if(item.optInt("scale")==130){
            String name="battery".equals(key)?"眼镜":"手机";
            center(canvas,charging?name+" · 充电中":name,width,47,13);
        }
        return next;
    }
    private static final int[] TINTS={0xff59e1ec,0xffffcc74,0xff99aaff,0xff64e6ac,0xffc7a2ff,0xffff938d,0xff85c6ff,0xffc0e786,0xffffb2d5,0xff67ddc7,0xff64e6ac};
    private static final String[] ICONS={"M3 9v6m4-10v14m5-16v18m5-15v12m4-9v6",
        "M3 4h18v13H10l-5 4v-4H3zM10 9a2 2 0 1 1 3 2l-1 1m0 2h.01",
        "M21 6H9V2L2 9l7 7v-4c6 0 9 3 12 9z",
        "M3 12l6 6L21 6m-7 12 7-7",
        "M9 6a3 3 0 0 1 6 0v6a3 3 0 1 1-6 0zM5 11v1a7 7 0 0 0 14 0v-1m-7 8v3",
        "M12 3a9 9 0 1 1-.01 0M12 9a3 3 0 1 1-.01 0",
        "M12 3a9 9 0 1 1-.01 0M12 7v5l4 2"};
}
