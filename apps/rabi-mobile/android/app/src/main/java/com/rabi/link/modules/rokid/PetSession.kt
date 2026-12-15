package com.rabi.link.modules.rokid

import android.content.Context
import android.os.*
import com.rabi.link.*
import com.rabi.link.protocol.GlassPet
import com.rabi.link.protocol.GlassWidgets
import org.json.JSONObject
import kotlin.random.Random

/** One generation per layout. Asset ACKs are independent of the widget heartbeat. */
internal class PetSession(private val app:Context, private val slot:JSONObject,
                         private val send:(String,JSONObject)->Boolean) {
    private val loop=Handler(Looper.getMainLooper())
    private val refreshOwner=Any()
    private val actionOwner=Any()
    @Volatile private var alive=true
    @Volatile private var sequence=0L
    private val key=slot.getString("binding")
    private val connection=RabiLinkRelaySettings.load(app)
    private val owner=AiuiGlassesClient.accountScope(connection)
    private val brief=slot.optBoolean("brief")
    private var info:PetAssets.Info?=null
    private var idle:PetAssets.Clip?=null
    private var lastLine=""
    private var busy=false
    private var loading=false
    private var failures=0
    private var lastEvent=0L
    private data class ActivityHint(val working:Boolean,val status:String,val expires:Long)
    private val early=linkedMapOf<Pair<String,String>,ActivityHint>()
    private val ready=mutableSetOf<String>()
    private data class Play(val clip:PetAssets.Clip,val expiry:Long=0,val line:String="",val seq:Long=0) {
        val base get()=expiry==0L
    }
    private var transfer:Play?=null
    private var nextBase:Play?=null
    private var pending:Play?=null
    private var latest:Play?=null
    private var offset=-1
    private var retry=0
    // All pumps run on the main looper. Each pet owns its cancellable callbacks, but only
    // the chunk actually dispatched reserves the next slot for the whole glasses link.
    private companion object { var nextSend=0L }
    private val timeout=Runnable { if(++retry<=2)transmit() else finish() }
    private val pump=Runnable { transmit() }
    private fun current()=alive && RabiLinkRelaySettings.load(app)==connection
    private fun post(job:()->Unit){ if(alive)loop.post { if(current())job() } }
    fun checkAccount():PetSession {
        if(current())return this
        clear();close()
        return PetSession(app,slot,send).also { it.start() }
    }
    fun close() {
        alive=false;sequence++
        PetAssets.queue.cancel(refreshOwner)
        PetAssets.queue.cancel(actionOwner)
        early.clear()
        loop.removeCallbacksAndMessages(null)
        transfer=null;nextBase=null;pending=null;latest=null;idle=null;info=null
    }

    fun start()=refresh(false)
    private fun again(delay:Long) { loop.postDelayed({ if(current())refresh(true) },delay) }
    private fun refresh(speak:Boolean) {
        fun failed(){
            failures++
            again(if(failures==1)30000 else 240000)
        }
        if(!PetAssets.queue.submit(refreshOwner) {
            runCatching {
                PetAssets.Reader(app,::current).use { reader->
                    val computers=reader.computers()
                    val pc=if(slot.has("computer"))computers[slot.getString("computer")] else computers.values.firstOrNull()
                    val role=reader.roles(pc?:error("电脑离线")).firstOrNull { it.key==key }
                    if(role==null){
                        post { clear(); again(240000) }
                        return@use
                    }
                    val settings=reader.info(role,brief)
                    post {
                        if(info?.role?.binding?.optString("packId")!=role.binding.optString("packId") && info!=null)clear()
                        info=settings
                        val hint=early[role.pc.id to role.id]
                        early.clear()
                        if(hint!=null)animate(settings,hint)
                    }
                    val clip=reader.clip(role,"idle",first={ first->post {
                        if(idle==null){idle=first; enqueue(Play(first))}
                    }})
                    post {
                        failures=0
                        if(idle?.key!=clip.key || clip.key !in ready)enqueue(Play(clip))
                        idle=clip
                        if(speak && !busy && !loading && settings.lines.isNotEmpty() && transfer==null &&
                            SystemClock.elapsedRealtime()-lastEvent>30000){
                            val line=settings.lines.filter { it!=lastLine }.randomOrNull()?:settings.lines.first()
                            lastLine=line
                            enqueue(Play(clip,System.currentTimeMillis()+settings.bubble.durationMs,line,++sequence))
                        }
                        again(Random.nextLong(240000,360001))
                    }
                }
            }.onFailure { post { failed() } }
        })failed()
    }
    private fun clear() {
        sequence++
        early.clear()
        PetAssets.queue.cancel(actionOwner)
        loop.removeCallbacks(timeout);loop.removeCallbacks(pump)
        transfer=null;pending=null;nextBase=null;latest=null;idle=null;info=null
        busy=false;loading=false
        send("petClear",JSONObject())
    }

    fun activity(account:String,worker:String,role:String,working:Boolean,status:String) {
        if(account!=owner || status!="working" && status!="idle" && status!="failed")return
        val settings=info
        if(settings!=null && (settings.role.pc.id!=worker || role!=settings.role.id))return
        if(!current())return
        val hint=ActivityHint(working,status,System.currentTimeMillis()+if(working)15000 else 8000)
        if(settings!=null){animate(settings,hint);return}
        // Resolve the role from the trusted directory before matching events received during loading.
        val target=worker to role
        early.remove(target)
        if(early.size>=GlassWidgets.MAX_ITEMS)early.remove(early.keys.first())
        early[target]=hint
    }

    private fun animate(settings:PetAssets.Info,hint:ActivityHint) {
        // The relay activity event does not attest to cwd, model or agent type.
        if(settings.role.binding.optString("workScopeMode")=="custom")return
        val (working,status,expiry)=hint
        if(expiry<=System.currentTimeMillis())return
        if(busy==working && status!="failed")return
        busy=working
        lastEvent=SystemClock.elapsedRealtime()
        val seq=++sequence
        pending=null
        if(transfer?.base==false)finish()
        PetAssets.queue.cancel(actionOwner)
        loading=false
        send("petCancel",JSONObject())
        if(!settings.animated)return
        val phase=if(working)"working" else if(status=="failed")"failed" else "completed"
        val choice=settings.role.binding.optJSONObject("workAnimations")?.optJSONArray(phase)
        val action=if(choice!=null && choice.length()>0)choice.getString(Random.nextInt(choice.length()))
            else if(working)"working" else if(status=="failed")"concerned" else "success"
        loading=PetAssets.queue.submit(actionOwner) {
            val clip=runCatching {
                PetAssets.Reader(app){ current() && sequence==seq && System.currentTimeMillis()<expiry }.use {
                    it.clip(settings.role,action)
                }
            }.getOrNull()
            post {
                if(sequence==seq){
                    loading=false
                    if(clip!=null)enqueue(Play(clip,expiry,seq=seq))
                }
            }
        }
    }
    private fun valid(p:Play)=current() && (p.base || p.seq==sequence && p.expiry>System.currentTimeMillis())
    private fun enqueue(p:Play) {
        if(!valid(p))return
        if(p.clip.key in ready){ play(p);return }
        if(transfer!=null){
            if(p.base)nextBase=p else pending=p
            return
        }
        transfer=p;offset=-1;retry=0
        transmit()
    }
    private fun transmit() {
        val p=transfer?:return
        if(!valid(p)){finish();return}
        val msg=JSONObject().put("hash",p.clip.key)
        val data=p.clip.bytes
        if(offset<0)send("petOffer",msg.put("bytes",data.size))
        else {
            val now=SystemClock.elapsedRealtime()
            if(now<nextSend){loop.postDelayed(pump,nextSend-now);return}
            nextSend=now+GlassPet.PACE_MS
            val part=android.util.Base64.encodeToString(data,offset,minOf(GlassPet.CHUNK,data.size-offset),android.util.Base64.NO_WRAP)
            send("petChunk",msg.put("offset",offset).put("data",part))
        }
        loop.postDelayed(timeout,2200)
    }
    fun receipt(msg:JSONObject) {
        val hash=msg.optString("hash")
        if(msg.optString("state")=="petMiss") {
            if(ready.remove(hash))latest?.takeIf { it.clip.key==hash }?.let { enqueue(it) }
            return
        }
        val p=transfer?:return
        if(hash!=p.clip.key)return
        val pos=msg.optInt("offset",-2)
        if(pos==-1){
            ready.add(hash)
            if(valid(p))play(p)
            finish()
        }else if(pos in 0 until p.clip.bytes.size && pos==if(offset<0)0 else offset+GlassPet.CHUNK){
            loop.removeCallbacks(timeout);loop.removeCallbacks(pump)
            offset=pos;retry=0;transmit()
        }
    }
    private fun play(p:Play){
        val bubble=info?.bubble?:return
        if(p.line.isNotEmpty() && !bubble.enabled)return
        val ttl=if(p.base)0L else p.expiry-System.currentTimeMillis()
        if(!p.base && ttl !in 1..30000)return
        latest=p
        val packet=JSONObject().put("hash",p.clip.key).put("base",p.base).put("ms",p.clip.ms)
            .put("expires",p.expiry).put("ttl",ttl).put("text",p.line)
        send("petPlay",bubble.decorate(packet))
    }
    private fun finish(){
        loop.removeCallbacks(timeout);loop.removeCallbacks(pump)
        transfer=null
        val base=nextBase
        val action=pending
        nextBase=null;pending=null
        if(base!=null)enqueue(base)
        if(action!=null)enqueue(action)
    }
}
