package com.rabi.link.modules.rokid

import android.content.Context
import android.graphics.*
import android.net.Uri
import android.os.SystemClock
import com.rabi.link.*
import com.rabi.link.protocol.GlassPet
import com.rabi.link.protocol.GlassTicker
import com.rabi.link.protocol.GlassWidgets
import com.rabi.link.recording.TargetWorkerIdentity
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabiroute.sdk.RabiLinkPc
import com.rabiroute.sdk.RabiRouteSdk
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.*
import kotlin.math.roundToLong

/** Mirror the desktop idle-line timer's master switch. Companion notices and chat subtitles
 * have separate switches and are not sources of idle dialogue. */
internal data class DesktopPetBubble(
    val enabled:Boolean, val durationMs:Long, val skin:String, val ink:String, val outline:String
) {
    fun decorate(packet:JSONObject):JSONObject = packet.put("skin",skin).put("ink",ink).put("outline",outline)

    companion object {
        private val rgb=Regex("#[0-9a-fA-F]{6}")
        fun read(binding:JSONObject,brief:Boolean):DesktopPetBubble {
            val style=binding.optJSONObject("bubbleStyle")?:JSONObject()
            fun color(name:String, fallback:String)=style.optString(name)
                .takeIf { rgb.matches(it) }?.uppercase()?:fallback
            val seconds=style.optDouble("displaySeconds",12.0).takeIf { it.isFinite() }?:12.0
            return DesktopPetBubble(
                !brief && binding.optBoolean("bubbleEnabled",true),
                (seconds.coerceIn(2.0,30.0)*1000).roundToLong(),
                if(style.optString("skin")=="plain")"plain" else "cat-paw",
                color("textColor","#504650"),color("borderColor","#A58B98")
            )
        }
    }
}

/** One editor owns its requests. A slow computer cannot block switching to another,
 * and repeated taps never invalidate the only request that can still return data. */
internal class PetDirectoryRequests : AutoCloseable {
    private class Request(val host:String,val reload:Boolean)
    @Volatile private var latest:Request?=null
    private var pending:Request?=null
    private val pool=ThreadPoolExecutor(2,2,15,TimeUnit.SECONDS,ArrayBlockingQueue(1),
        // These two reads serve the open picker. Background asset downloads use a separate queue.
        ThreadFactory { job -> Thread(job, "pet-directory").apply { priority = Thread.NORM_PRIORITY } })
        .apply { allowCoreThreadTimeOut(true) }

    @Synchronized fun submit(host:String,reload:Boolean,work:(()->Boolean)->Unit) {
        if(pool.isShutdown)return
        if(pending?.let { it.host==host && (it.reload || !reload) }==true)return
        val request=Request(host,reload)
        latest=request
        pending=request
        pool.queue.clear()
        pool.execute {
            try {
                if(latest===request)work { latest===request }
            } finally {
                synchronized(this) { if(pending===request)pending=null }
            }
        }
    }

    @Synchronized override fun close() {
        latest=null
        pending=null
        pool.queue.clear()
        pool.shutdown()
    }
}

/** Serial, demand-driven reads through the same authenticated Manager channel as PC history.
 * Never accept URLs, role names or worker IDs from the WebView. */
internal object PetAssets {
    val queue=PetAssetQueue(GlassWidgets.MAX_ITEMS)
    data class Role(val key:String,val id:String,val title:String,val pc:RabiLinkPc,val binding:JSONObject)
    data class Clip(val bytes:ByteArray,val key:String=GlassPet.hash(bytes),val ms:Int=500)
    data class Info(val role:Role,val lines:List<String>,val bubble:DesktopPetBubble,val animated:Boolean)
    private fun digest(value:String)=GlassPet.hash(value.toByteArray())
    fun rolesFrom(account:String,pc:RabiLinkPc,bindings:JSONObject,personas:JSONArray):List<Role> =
        (0 until personas.length()).asSequence().mapNotNull {
            val p=personas.optJSONObject(it)?:return@mapNotNull null
            val id=p.opt("personaId") as? String?:return@mapNotNull null
            val binding=bindings.optJSONObject(id)?:return@mapNotNull null
            if(id.isBlank() || !binding.optBoolean("enabled") || (binding.opt("packId") as? String).isNullOrBlank())return@mapNotNull null
            val key=digest(listOf(account,pc.id,pc.guid,id).joinToString("\u0000"))
            Role(key,id,(p.opt("name") as? String).orEmpty().ifBlank { id }.take(80),pc,binding)
        }.take(100).toList()
    private var budgetStart=0L
    private var received=0L
    private const val WINDOW=300000L
    private const val BUDGET=16*1024*1024
    @Synchronized private fun reserve(limit:Int) {
        val now=SystemClock.elapsedRealtime()
        if(budgetStart==0L || now-budgetStart>=WINDOW){budgetStart=now;received=0}
        check(received+limit<=BUDGET)
        received+=limit
    }
    @Synchronized private fun account(delta:Int){received=(received+delta).coerceAtLeast(0)}
    private var lastFrame=0L
    private data class Catalog(val key:String,val states:JSONObject,val at:Long)
    private var catalog:Catalog?=null

    class Reader(private val context:Context,private val active:()->Boolean):AutoCloseable {
        private val config=RabiLinkRelaySettings.load(context)
        private val transport=lazy { RabiManagerHttpTransport(context) }
        private val directory=lazy { GlassDirectoryReader(context,config) }
        private val cache=GlassPet.Cache(File(context.cacheDir,"glass-pet-v1"),64)
        private val account=AiuiGlassesClient.accountScope(config)
        private fun checkActive() {
            check(active() && config.configured && config==RabiLinkRelaySettings.load(context))
        }
        private fun get(pc:RabiLinkPc,path:String,frame:Boolean=false,listing:Boolean=false):ByteArray {
            checkActive()
            val now=SystemClock.elapsedRealtime()
            val limit=if(frame) 1024*1024 else 2*1024*1024
            if(frame){
                val pause=lastFrame+500-now
                if(pause>0)Thread.sleep(pause)
                checkActive()
                lastFrame=SystemClock.elapsedRealtime()
            }
            reserve(limit)
            val reply=try {
                if(listing)directory.value.get(pc,path) else transport.value.request(config.baseUrl,config.token,pc,"GET",path,
                    mapOf("accept" to if(frame)"image/*" else "application/json"),ByteArray(0))
            }catch(e:Exception){
                PetAssets.account(-limit)
                throw e
            }
            PetAssets.account(reply.body.size-limit)
            checkActive()
            check(reply.statusCode==200 && reply.body.size in 1..limit)
            return reply.body
        }
        private fun json(pc:RabiLinkPc,path:String,listing:Boolean=false):JSONObject {
            val result=JSONObject(String(get(pc,path,listing=listing),Charsets.UTF_8))
            check(result.optInt("code")==0 && result.optBoolean("ok",true))
            return result.optJSONObject("data")?:result
        }
        fun computerKey(pc:RabiLinkPc)=digest(listOf(account,pc.id,pc.guid).joinToString("\u0000"))
        fun computers():Map<String,RabiLinkPc> {
            checkActive()
            val state=RabiRouteSdk(timeoutMs=5_000).getMobileState(config.baseUrl,config.token)
            val selected=TargetWorkerIdentity.load(context,config.baseUrl,config.token).ifBlank { state.selectedTargetDeviceId }
            checkActive()
            return state.workers.filter { it.online }.sortedByDescending { it.id==selected || it.guid==selected }.take(100).associateBy(::computerKey)
        }
        fun roles(pc:RabiLinkPc):List<Role> {
            val bindings=json(pc,"/api/desktop/settings",listing=true).getJSONObject("pets")
            if(bindings.length()==0)return emptyList()
            val roles=json(pc,"/api/personas",listing=true).getJSONArray("personas")
            return rolesFrom(account,pc,bindings,roles)
        }
        fun info(role:Role,brief:Boolean):Info {
            val b=role.binding
            val bubble=DesktopPetBubble.read(b,brief)
            val lines=if(!bubble.enabled)emptyList() else runCatching {
                val list=json(role.pc,root(role)+"/dialogue").getJSONObject("dialogue").getJSONArray("idle")
                (0 until list.length()).asSequence().mapNotNull { list.opt(it) as? String }
                    .map { GlassTicker.dialogue(it) }.filter { it.isNotBlank() }.distinct().take(20).toList()
            }.getOrDefault(emptyList())
            return Info(role,lines,bubble,b.optBoolean("workAnimationsEnabled",true))
        }
        private fun root(role:Role)="/api/desktop-pet/roles/"+Uri.encode(role.id)
        fun clip(role:Role,action:String,preview:Boolean=false,first:(Clip)->Unit={}):Clip {
            checkActive()
            val pack=role.binding.getString("packId")
            val root=root(role)
            val rev=if(pack=="library")json(role.pc,"$root/library",listing=true).getString("revision") else pack
            val key=digest("strip-v1:"+role.key+":"+pack+":"+rev)
            val slot=digest("$key:$action")
            val cover=digest("$slot:cover")
            cache.get(if(preview)cover else slot)?.let { return Clip(it,ms=if(action=="idle")500 else 250) }
            val now=SystemClock.elapsedRealtime()
            val states=catalog?.takeIf { it.key==key && now-it.at<WINDOW }?.states?:run {
                val packs=json(role.pc,"$root/packs?scope=runtime",listing=true).getJSONArray("packs")
                val match=(0 until packs.length()).map { packs.getJSONObject(it) }.first { it.optString("id")==pack }
                match.getJSONObject("states").also { catalog=Catalog(key,it,now) }
            }
            val state=states.optJSONObject(action)?:error("动作不可用")
            val urls=state.getJSONArray("assets")
            val samples=GlassPet.sample(urls.length())
            val prefix=if(pack=="library") "$root/library/assets/" else "$root/packs/"+Uri.encode(pack)+"/assets/"
            val strip=Bitmap.createBitmap(samples.size*48,48,Bitmap.Config.ARGB_8888)
            val paint=Paint(Paint.FILTER_BITMAP_FLAG)
            try {
                val canvas=Canvas(strip)
                for((index,frame) in samples.withIndex()){
                    checkActive()
                    val path=urls.getString(frame)
                    require(path.startsWith(prefix) && path.length<2048 && path.substring(prefix.length).split('/').all {
                        val name=Uri.decode(it)
                        name.isNotBlank() && name!=".." && name!="." && name.none { c->c in "/\\?#%" || c.code<32 }
                    })
                    val hit=if(index==0)cache.get(cover) else null
                    val raw=hit?:get(role.pc,path,true)
                    val bitmap=ImageDecoder.decodeBitmap(ImageDecoder.createSource(java.nio.ByteBuffer.wrap(raw))) { decoder,info,_->
                        val w=info.size.width
                        val h=info.size.height
                        require(w in 1..4096 && h in 1..4096 && w*h<=8388608)
                        decoder.allocator=ImageDecoder.ALLOCATOR_SOFTWARE
                        decoder.setTargetSize(maxOf(1,48*w/maxOf(w,h)),maxOf(1,48*h/maxOf(w,h)))
                    }
                    try { canvas.drawBitmap(bitmap,index*48+(48-bitmap.width)/2f,(48-bitmap.height)/2f,paint) }
                    finally { bitmap.recycle() }
                    if(index==0){
                        val bytes=hit?:run {
                            val image=Bitmap.createBitmap(strip,0,0,48,48)
                            try { png(image).also { cache.put(cover,it) } } finally { if(image!==strip)image.recycle() }
                        }
                        if(preview)return Clip(bytes)
                        if(samples.size>1 && action=="idle")first(Clip(bytes))
                    }
                }
                checkActive()
                val bytes=png(strip)
                cache.put(slot,bytes)
                return Clip(bytes,ms=if(action=="idle")500 else 250)
            } finally { strip.recycle() }
        }
        private fun png(b:Bitmap):ByteArray=ByteArrayOutputStream().use {
            check(b.compress(Bitmap.CompressFormat.PNG,100,it) && it.size()<=GlassPet.MAX)
            it.toByteArray()
        }
        override fun close() {
            if(transport.isInitialized())transport.value.close()
            if(directory.isInitialized())directory.value.close()
        }
    }
}
