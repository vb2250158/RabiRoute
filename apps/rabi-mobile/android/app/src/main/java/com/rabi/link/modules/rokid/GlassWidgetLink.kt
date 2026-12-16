package com.rabi.link.modules.rokid

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import java.lang.ref.WeakReference
import android.net.wifi.WifiManager
import android.content.Context
import android.content.BroadcastReceiver
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import com.rabi.link.RabiConversationService
import com.rabi.link.protocol.GlassDisplay
import com.rabi.link.protocol.GlassWidgets
import com.rabi.link.protocol.WidgetBattery
import com.rabi.link.protocol.WidgetDelta
import org.json.JSONArray
import com.rokid.cxr.link.utils.GlassInfo
import org.json.JSONObject
import java.util.UUID

/** One CUSTOMAPP connection for the phone. Recording can borrow the same CXR callbacks. */
object GlassWidgetLink {
    private val main = Handler(Looper.getMainLooper())
    private val timer = Handler(Looper.getMainLooper())
    @Volatile private var current: Session? = null
    @Volatile private var recording: RokidCxrController.Listener? = null
    private val wake = CompanionWakeGate()
    private var foreground = WeakReference<Activity>(null)
    private var wakeRetry: Runnable? = null

    fun resumed(activity:Activity) {
        foreground = WeakReference(activity)
        if (!enabled(activity) || !authorized(activity)) return
        tryWake()
        if (current == null && wakeRetry == null) reconnect(activity.applicationContext)
    }

    fun paused(activity:Activity) {
        if (foreground.get() === activity) foreground.clear()
    }

    private fun reconnect(c:Context) {
        if (!enabled(c) || !authorized(c)) return
        RabiConversationService.widgetPreferenceChanged(true)
        start(c)
    }

    private fun serviceReady() {
        wake.reset()
        wakeRetry?.let { main.removeCallbacks(it) }
        wakeRetry = null
    }

    private fun tryWake() {
        val activity=foreground.get() ?: return
        if (activity.isFinishing || activity.isDestroyed || !authorized(activity)) return
        if (!wake.take(SystemClock.elapsedRealtime(), true, enabled(activity), current?.link?.isCxrConnected==true)) return
        val context=activity.applicationContext
        val message=runCatching { RokidCompanion.open(activity) }.getOrDefault("请打开乐奇 App 后重试")
        update(message)
        if (!message.startsWith("正在")) return
        val retry=Runnable {
            wakeRetry=null
            if (current?.link?.isCxrConnected == true || !enabled(context)) return@Runnable
            current?.close()
            reconnect(context)
        }
        wakeRetry=retry
        main.postDelayed(retry,3000)
    }

    private val working = mutableSetOf<Pair<String,String>>()
    private val personas=mutableMapOf<Pair<String,String>,String>()
    private val labels = mutableMapOf<Pair<String,String>,String>()
    private var scope = ""
    var observer: (() -> Unit)? = null
    private var state = "已关闭"
    private var install = false
    private var profile = ""
    fun displayProfile() = profile
    fun widgetStatus(): String = current?.statusJson ?: "{}"
    @JvmStatic fun acceptingVoiceSince(): Long = current?.voiceSince ?: 0L
    fun canPreview() = current?.let { it.live && it.supportsPreview } == true
    fun liveLayout(activity:Activity,raw:String) {
        if(foreground.get()===activity && canPreview()) current?.preview(raw)
    }
    private fun profileChanged(value:String) {
        if (value != profile) { profile=value; observer?.invoke() }
    }
    private fun prefs(c: Context) = c.getSharedPreferences("rokid_probe",Context.MODE_PRIVATE)
    @JvmStatic fun enabled(c: Context) = prefs(c).getBoolean("widgetEnabled",false)
    fun layout(c: Context) = prefs(c).getString("widgetLayout",GlassWidgets.DEFAULT)!!
    fun display(c: Context): JSONObject = runCatching {
        GlassDisplay.normalize(JSONObject(prefs(c).getString("widgetDisplay","{}") ?: "{}"))
    }.getOrElse { GlassDisplay.normalize(JSONObject()) }
    private fun token(c: Context) = prefs(c).getString("rokid_token","").orEmpty()
    fun authorized(c: Context) = token(c).isNotBlank() &&
        c.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT)==PackageManager.PERMISSION_GRANTED
    fun status(c: Context) = if (enabled(c)) state else "已关闭"
    fun updateMode(c: Context): String = when {
        !enabled(c) -> "off"
        !authorized(c) -> "auth"
        else -> current?.updateMode() ?: "connect"
    }
    fun updateInfo(c: Context): JSONObject = JSONObject()
        .put("bundled", GlassAppUpdate.BUNDLED)
        .put("installed", current?.appUpdate?.version.orEmpty())
        .put("scale", current?.appUpdate?.supportsScale == true)
        .put("mode", updateMode(c))
    fun action(c: Context) = when {
        !enabled(c) -> ""
        !authorized(c) -> "连接眼镜"
        current?.updateMode()=="busy" -> ""
        install -> "安装 / 更新"
        state=="已保存 · 等待眼镜确认" -> "重试同步"
        state.startsWith("已连接") || state.startsWith("正在同步") || state.startsWith("请在眼镜") -> ""
        else -> "重新连接"
    }
    private fun update(text:String) { state=text; observer?.invoke() }

    fun save(c: Context, text: String, displayText: String? = null): Boolean {
        val checked = GlassWidgets.layout(text).toString()
        val policy = displayText?.let { GlassDisplay.normalize(JSONObject(it)).toString() }
        val layoutChanged = checked != layout(c)
        val edit = prefs(c).edit().putString("widgetLayout",checked)
        if (policy != null) edit.putString("widgetDisplay",policy)
        if (!edit.commit()) return false
        main.post {
            current?.takeIf { it.live }?.let {
                if (policy != null) it.refreshDisplay()
                if (layoutChanged) it.saveChanges()
            }
        }
        return true
    }
    fun enable(c: Context,on:Boolean) {
        prefs(c).edit().putBoolean("widgetEnabled",on).apply()
        if (!on) {
            shutdown()
            RabiConversationService.widgetPreferenceChanged(false)
        } else {
            RabiConversationService.widgetPreferenceChanged(true)
            start(c)
        }
    }
    fun shutdown() {
        serviceReady()
        recording=null
        timer.removeCallbacksAndMessages(null)
        current?.close()
        working.clear(); labels.clear();personas.clear(); scope=""
        install=false
        profileChanged("")
        update("已关闭")
    }
    fun start(c:Context) {
        if (!enabled(c) || current!=null) return
        if (!authorized(c)) { update("需要在手机授权连接"); return }
        open(c.applicationContext)
    }
    fun retry(c:Context, allowInstall:Boolean = false) {
        if(current?.updateMode()=="busy")return
        if (install && current?.link?.isLinkReady==true) {
            if (allowInstall) current?.upload()
            return
        }
        current?.takeIf { it.live && it.hasPendingLayout() }?.let { it.retryChanges(); return }
        serviceReady()
        current?.close()
        RabiConversationService.widgetPreferenceChanged(true)
        start(c)
    }
    private fun open(c:Context): RokidCxrController? {
        timer.removeCallbacksAndMessages(null)
        install=false
        profileChanged("")
        val session = runCatching { Session(c) }.getOrNull() ?: run { update("无法启动乐奇服务"); return null }
        current=session
        session.waitFor("正在连接乐奇服务…",25000)
        // The SDK binds with BIND_AUTO_CREATE. Give that silent path priority.
        timer.postDelayed({
            if (current===session && !session.link.isCxrConnected) {
                wake.unavailable()
                update("等待乐奇服务启动")
                tryWake()
            }
        },4000)
        if (!runCatching { session.link.connectGlassAppSession(token(c)) }.getOrDefault(false)) {
            session.lost()
            wake.unavailable()
            update("乐奇服务未连接")
            tryWake()
            return null
        }
        return session.link
    }
    @JvmStatic fun borrow(c:Context, listener:RokidCxrController.Listener):RokidCxrController? {
        recording=listener
        val session=current
        if (session!=null) {
            if (session.link.isLinkReady) listener.onGlassBtConnectionChanged(true)
            return session.link
        }
        val link=open(c.applicationContext)
        if (link==null) { recording=null; sessionRetry(c.applicationContext) }
        return link
    }
    private fun sessionRetry(c:Context) {
        timer.postDelayed({ if(enabled(c) && current==null) start(c) },15000)
    }
    @JvmStatic fun release(link:RokidCxrController) : Boolean {
        recording=null
        return current?.link===link
    }
    fun route(account:String,worker:String,route:String,title:String,persona:String) {
        if(scope!=account){labels.clear();personas.clear();working.clear();scope=account}
        labels[worker to route]=title
        personas[worker to route]=persona
    }
    @JvmStatic fun activity(account:String,worker:String,route:String,status:String) {
        main.post {
            val session=current?.takeIf { it.live }?:return@post
            // Route events have no native thread identity. They are hints only.
            session.agents?.refresh()
            if(account!=scope)return@post
            val key=worker to route
            val label=labels[key]?:return@post
            if(status=="working") working.add(key) else working.remove(key)
            if(!session.supportsDirectory)session.show("agent",label,status,working.size)
            val persona=personas[key]?:return@post
            val busy=working.any { it.first==worker && personas[it]==persona }
            session.pets.values.forEach { it.activity(account,worker,persona,busy,status) }
        }
    }
    @JvmStatic @JvmOverloads fun event(kind:String, text:String?, state:String="") {
        if (text.isNullOrBlank()) return
        val owner = current ?: return
        val since = owner.voiceSince
        main.post {
            if (current !== owner || (kind=="voice" && (since==0L || since!=owner.voiceSince)))return@post
            owner.show(kind,text,state)
        }
    }

    private class Session(val context:Context):RokidCxrController.Listener {
        val link=RokidCxrController(context,this)
        var appUpdate=GlassAppUpdate()
            private set
        fun updateMode()=appUpdate.mode(stage,install)
        var live=false
        var supportsPreview=false
        private var previewSeq=0L
        private var previewing=false
        fun preview(raw:String) {
            if(raw.isEmpty() && !previewing)return
            val packet=JSONObject().put("seq",++previewSeq)
            if(raw.isNotEmpty()){
                if(raw.length>1024)return
                val rows=runCatching { org.json.JSONArray(raw) }.getOrNull()?:return
                val compatible=appUpdate.previewRows(rows)
                if(compatible==null){
                    if(previewing)preview("")
                    return
                }
                packet.put("rows",compatible)
                if(!previewing && !showBattery)ping(true)
                previewing=true
            }else previewing=false
            send("preview",packet)
        }
        val pets=mutableMapOf<String,PetSession>()
        var agents:GlassAgentSession?=null
        var supportsDirectory=false
        @Volatile var voiceSince=0L
        @Volatile var statusJson="{}"
        private var seconds=0
        private var agentRows=1
        private var rotateAgents=true
        private val status=JSONObject()
        private val agentFields=listOf("count","index","text","source","status","titles","srcs","refs")
        private var applied=JSONArray()
        private var revision=0L
        private var inFlight:JSONArray?=null
        private var pendingPacket:JSONObject?=null
        private var sentTimes=0
        private val resend=Runnable { transmitChanges() }

        fun hasPendingLayout() = inFlight!=null
        fun retryChanges() { sentTimes=0;transmitChanges() }
        fun saveChanges(){
            if(!live || inFlight!=null)return
            if(!supportsDirectory){sync();return}
            val next=appUpdate.compatibleLayout(GlassWidgets.layout(layout(context)))
            val changes=WidgetDelta.diff(applied,next)
            if(changes.length()==0){update(if(install)"已连接，请更新眼镜端" else "已连接");return}
            inFlight=next
            pendingPacket=JSONObject().put("revision",revision+1).put("changes",changes)
                .put("previewSeq",previewSeq)
            retryChanges()
        }
        private fun transmitChanges() {
            val packet=pendingPacket?:return
            if(current!==this || !live)return
            timer.removeCallbacks(resend)
            if(++sentTimes>3){
                update("已保存 · 等待眼镜确认")
                return
            }
            update("正在同步布局…")
            send("delta",packet)
            timer.postDelayed(resend,1800)
        }
        private fun appliedChanges(number:Long) {
            val next=inFlight?:return
            if(!live || number!=revision+1)return
            timer.removeCallbacks(resend)
            inFlight=null; pendingPacket=null
            val before=applied
            applied=next;revision=number
            if(com.rabi.link.BuildConfig.DEBUG)android.util.Log.d("RabiWidgets",
                "Layout applied revision=$revision items="+next.length()+" retainedPet="+WidgetDelta.samePet(before,next))
            bindWidgets(before)
            saveChanges()
        }
        private fun bindWidgets(before:JSONArray?) {
            var period=0
            var rows=1
            var rotate=true
            var voice=false
            var phone=false
            val petSlots=mutableMapOf<String,JSONObject>()
            for(i in 0 until applied.length()) {
                val item=applied.getJSONObject(i)
                if(!GlassWidgets.visible(item))continue
                when(item.optString("k")){
                    "phoneBattery" -> phone=true
                    "voice" -> voice=true
                    "agent" -> if(supportsDirectory) {
                        period=item.optInt("seconds",5)
                        rows=GlassWidgets.agentRows(item)
                        rotate=item.optBoolean("rotate",true)
                    }
                    "pet" -> petSlots[GlassWidgets.id(item)]=item
                }
            }
            if(!voice)voiceSince=0L else if(voiceSince==0L)voiceSince=System.currentTimeMillis()
            for(petId in pets.keys.toList()) {
                if(!WidgetDelta.samePet(before,applied,petId))pets.remove(petId)?.close()
            }
            for((petId,slot) in petSlots) {
                if(petId in pets)continue
                val pet=PetSession(context,slot) { kind,data -> send(kind,data.put("petId",petId)) }
                pets[petId]=pet
                pet.start()
            }
            if(period!=seconds || rows!=agentRows || rotate!=rotateAgents) {
                seconds=period
                agentRows=rows
                rotateAgents=rotate
                if(period==0){
                    agents?.close();agents=null
                    for(key in agentFields)status.remove(key)
                    statusJson=status.toString()
                }else{
                    agents?.configure(rows,rotate,period)
                    checkAgents()
                }
            }
            if(phone!=showBattery) {
                showBattery=phone;confirmedBattery=-1
                if(phone && before!=null)ping()
            }
        }
        private fun stopWidgets(){
            if(watchingDisplay){
                context.unregisterReceiver(screenReceiver)
                watchingDisplay=false
            }
            policy=null
            watchBrightness(false)
            timer.removeCallbacks(resend)
            inFlight=null;pendingPacket=null;revision=0L
            showBattery=false;confirmedBattery=-1
            voiceSince=0L
            agents?.close();agents=null
            pets.values.forEach { it.close() }
            pets.clear()
            seconds=0
            status.keys().asSequence().toList().forEach { status.remove(it) }
            statusJson="{}"
        }
        private fun agentFrame(packet:JSONObject): Boolean {
            if(!packet.has("titles")){
                val titles=JSONArray()
                packet.optString("text").takeIf { it.isNotBlank() }?.let { titles.put(it) }
                packet.put("titles",titles)
            }
            // JSONObject.put(key, null) also clears a previous page's optional metadata.
            for (key in agentFields) status.put(key,packet.opt(key))
            statusJson=status.toString()
            return send("agent", packet)
        }
        private fun checkAgents() {
            if(seconds==0 || agents?.current()==true)return
            agents?.close()
            agents=GlassAgentSession(context,seconds,::agentFrame,agentRows,rotateAgents).also { it.start() }
        }
        private var stage="connect"
        private var id=""
        private var last=0L
        private var attempts=0
        private var showBattery=false
        private var confirmedBattery=-1
        private var confirmedCharging=false
        private var watchingDisplay=false
        private var policy:JSONObject?=null
        private var watchingBrightness=false
        private var lastBrightness=-1
        private val brightnessRange by lazy {
            // Some ROMs store higher-resolution backlight values than Android's 1..255.
            fun limit(name:String, fallback:Int)=runCatching {
                val res=context.resources
                res.getInteger(res.getIdentifier(name,"integer","android"))
            }.getOrDefault(fallback)
            val max=limit("config_screenBrightnessSettingMaximum",255).takeIf { it>0 }?:255
            val min=limit("config_screenBrightnessSettingMinimum",1).takeIf { it in 0 until max }?:0
            min..max
        }
        private fun phoneBrightness():Int {
            val raw=runCatching {
                Settings.System.getInt(context.contentResolver,Settings.System.SCREEN_BRIGHTNESS,-1)
            }.getOrDefault(-1)
            if(raw<0)return -1
            val range=brightnessRange
            if(raw>range.last)return -1
            val span=range.last-range.first
            return (((raw.coerceAtLeast(range.first)-range.first)*100L+span/2)/span).toInt()
        }
        private val brightnessChange=Runnable {
            if(current===this && live && watchingBrightness) {
                val value=phoneBrightness()
                if(value!=lastBrightness)send("display",withDisplay(JSONObject(),value))
            }
        }
        private val brightnessObserver=object:ContentObserver(main) {
            override fun onChange(selfChange:Boolean) {
                // Read once at the end of each window, including the final slider position.
                if(watchingBrightness && !main.hasCallbacks(brightnessChange))
                    main.postDelayed(brightnessChange,250L)
            }
        }
        private fun watchBrightness(follow:Boolean) {
            if(follow==watchingBrightness)return
            val resolver=context.contentResolver
            if(follow){
                watchingBrightness=runCatching {
                    val uri=Settings.System.getUriFor(Settings.System.SCREEN_BRIGHTNESS)
                    resolver.registerContentObserver(uri,false,brightnessObserver)
                }.isSuccess
            }else{
                watchingBrightness=false
                main.removeCallbacks(brightnessChange)
                resolver.unregisterContentObserver(brightnessObserver)
            }
        }
        private val screenReceiver=object:BroadcastReceiver(){
            override fun onReceive(c:Context,intent:Intent) {
                if(current===this@Session && live && watchingDisplay)sendDisplay()
            }
        }
        fun refreshDisplay(){
            // Scale, multi-instance layouts and display policies all start at widget API 18.
            if(!live || !appUpdate.supportsScale)return
            val settings=display(context)
            policy=appUpdate.compatibleDisplay(settings)
            watchBrightness(policy?.optBoolean("follow")==true)
            if(!watchingDisplay){
                val filter=IntentFilter().apply {
                    addAction(Intent.ACTION_SCREEN_OFF)
                    addAction(Intent.ACTION_SCREEN_ON)
                    addAction(Intent.ACTION_USER_PRESENT)
                }
                // A missed system notification still converges on the next heartbeat.
                watchingDisplay=runCatching {
                    if(Build.VERSION.SDK_INT>=33)context.registerReceiver(screenReceiver,filter,Context.RECEIVER_NOT_EXPORTED)
                    else context.registerReceiver(screenReceiver,filter)
                }.isSuccess
            }
            sendDisplay()
        }
        private fun withDisplay(packet:JSONObject, observed:Int?=null):JSONObject {
            val settings=policy?:return packet
            val off=context.getSystemService(PowerManager::class.java)?.isInteractive==false
            val locked=context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked==true
            lastBrightness=if(settings.optBoolean("follow"))observed?:phoneBrightness()
                else settings.optInt("brightness",-1).takeIf { it in 0..100 }?:-1
            return packet.put("display",settings).put("locked",locked).put("off",off).put("brightness",lastBrightness)
        }
        private fun sendDisplay() { send("display",withDisplay(JSONObject())) }
        private fun ping(previewStart:Boolean=false) {
            val ping=JSONObject()
            val power=WidgetBattery.read(context)
            if(power.level in 0..100 || status.has("level")) {
                status.put("level",power.level).put("phoneCharging",power.charging)
                statusJson=status.toString()
                if(previewStart || ((showBattery || previewing) && (power.level!=confirmedBattery || power.charging!=confirmedCharging)))
                    ping.put("level",power.level).put("phoneCharging",power.charging)
            }
            send("ping",withDisplay(ping))
        }
        init { link.disableDiagnosticAudioBuffer() }
        fun close() {
            if(current!==this)return
            stopWidgets()
            current=null
            timer.removeCallbacksAndMessages(null)
            if (id.isNotEmpty()) runCatching { send("stop") }
            if(stage=="open"||stage=="sync"||live)runCatching { link.stopGlassAsrApp() }
            live=false
            runCatching { link.disconnect() }
        }
        fun lost() {
            if(current!==this)return
            appUpdate=GlassAppUpdate()
            profileChanged("")
            stopWidgets()
            if(recording!=null && link.isLinkReady){
                live=false;stage="connect";working.clear()
                update("等待眼镜连接")
                timer.removeCallbacksAndMessages(null)
                timer.postDelayed({if(current===this && link.isLinkReady) checkLink()},12000)
                return
            }
            val borrowed=recording!=null
            close();working.clear();install=false;update("等待眼镜连接")
            timer.postDelayed({
                if (borrowed && enabled(context)) RabiConversationService.widgetPreferenceChanged(true)
                start(context)
            },15000)
        }
        fun waitFor(label:String,timeout:Long=15000) {
            update(label)
            timer.removeCallbacksAndMessages(null)
            timer.postDelayed({lost()},timeout)
        }
        private fun callback(task:()->Unit) {
            main.post {if(current===this)runCatching(task).onFailure { lost() }}
        }
        private fun checkLink(){
            if (!link.isCxrConnected) {
                if (stage!="connect") lost()
                return
            }
            serviceReady()
            if (!link.isGlassBtConnected) {
                // Keep the service bound while the user puts on the glasses.
                appUpdate=GlassAppUpdate()
                timer.removeCallbacksAndMessages(null)
                stopWidgets();stage="bluetooth";live=false;install=false;working.clear()
                profileChanged("")
                update("乐奇已连接，等待眼镜蓝牙")
                return
            }
            if(stage=="connect" || stage=="bluetooth") {
                stage="check";waitFor("正在检查眼镜端…")
                runCatching { link.getGlassDeviceInfo() }
                link.queryGlassAsrApp()
            }
        }
        override fun onCxrConnectionChanged(connected:Boolean)=callback {
            recording?.onCxrConnectionChanged(connected);checkLink()
        }
        override fun onGlassBtConnectionChanged(connected:Boolean)=callback {
            recording?.onGlassBtConnectionChanged(connected);checkLink()
        }
        override fun onGlassAppInstallationChecked(installed:Boolean)=callback {
            if(stage!="check" && stage!="verify")return@callback
            appUpdate.queried(installed)
            // A legacy build starts its own microphone. Never auto-launch it before migration.
            if(!installed || !prefs(context).getBoolean("widgetInstalled14",false)){
                timer.removeCallbacksAndMessages(null);stage="install";install=true
                update(if(installed)"需要更新眼镜端" else "需要安装眼镜端")
            }else launch()
        }
        fun upload(){
            if(context.getSystemService(WifiManager::class.java)?.isWifiEnabled == false) {
                update("请开启手机 WLAN，再点更新")
                return
            }
            if(stage=="ready" && install) {
                stopWidgets()
                live=false
                send("stop")
                stage="install"
            }
            if(stage!="install")return
            appUpdate.beginUpload()
            install=false;stage="upload";waitFor("正在安装，有提示时请在眼镜上确认",120000)
            Thread({
                val file=runCatching { RokidCxrController.copyBundledGlassApp(context) }
                callback { if(stage=="upload")link.installGlassAsrApp(file.getOrThrow().absolutePath) }
            },"rabi-widgets-install").start()
        }
        override fun onGlassAppInstallationFinished(success:Boolean)=callback {
            if(stage!="upload")return@callback
            if(!success){
                if(appUpdate.recheckAfterFailure() && link.isLinkReady){
                    stage="verify"
                    waitFor("正在核对眼镜应用版本…")
                    timer.postDelayed({
                        if(current===this && stage=="verify") {
                            runCatching { link.queryGlassAsrApp() }.onFailure { lost() }
                        }
                    },1800)
                    return@callback
                }
                stage="install";install=true;timer.removeCallbacksAndMessages(null)
                update("未能确认安装，请在乐奇中检查")
            }else{
                prefs(context).edit().putBoolean("widgetInstalled14",true).apply()
                launch()
            }
        }
        private fun launch(){
            stage="open";waitFor("正在打开眼镜端…");link.startGlassAsrApp()
        }
        override fun onGlassAppOpened(success:Boolean)=callback {
            if(stage!="open")return@callback
            if(success)sync() else lost()
        }
        private fun send(kind:String,data:JSONObject=JSONObject()):Boolean =
            runCatching { link.sendWidgets(data.put("session",id).put("event",kind).toString()) }.getOrDefault(false)
        fun sync() {
            stopWidgets()
            applied=appUpdate.compatibleLayout(GlassWidgets.layout(layout(context)))
            id=UUID.randomUUID().toString()
            live=false;supportsPreview=false;previewing=false;stage="sync";attempts=0
            update("等待眼镜确认布局…")
            timer.removeCallbacksAndMessages(null)
            push()
        }
        private fun push(){
            if(current!==this || live)return
            if(++attempts>6){
                stage="install";install=true;update("未收到眼镜回执，请检查版本")
                return
            }
            send("layout",JSONObject().put("profile",profile).put("items",applied).put("awaitDisplay",true))
            timer.postDelayed({push()},1800)
        }
        private fun heartbeat(){
            if(current!==this||!live)return
            if(SystemClock.elapsedRealtime()-last>35000){lost();return}
            if(hasPendingLayout() && sentTimes>3)retryChanges()
            for(entry in pets.entries)entry.setValue(entry.value.checkAccount())
            checkAgents()
            ping()
            timer.postDelayed({ heartbeat() },15000)
        }
        fun show(kind:String,text:String,state:String,count:Int=0) {
            if (!live)return
            val items=applied
            for(i in 0 until items.length()){
                val item=items.getJSONObject(i)
                if(item.getString("k")!=kind)continue
                val value=if(item.optBoolean("brief")) "" else text.trim().lineSequence().first().take(56)
                send(kind,JSONObject().put("text",value).put("status",state).put("count",count))
                break
            }
        }
        override fun onNativeVoiceProtocol(payload:String,channel:String,clientId:String)=callback {
            if(clientId!=GlassWidgets.REPLY){recording?.onNativeVoiceProtocol(payload,channel,clientId);return@callback}
            val msg=runCatching { JSONObject(payload.removePrefix(GlassWidgets.PREFIX)) }.getOrNull()?:return@callback
            if(id.isEmpty()||msg.optString("session")!=id)return@callback
            last=SystemClock.elapsedRealtime()
            when(msg.optString("state")){
                "ready" -> if(stage=="sync"){
                    msg.optString("profile").takeIf { it=="mono" || it=="color" }?.let { profileChanged(it) }
                    timer.removeCallbacksAndMessages(null)
                    supportsPreview=msg.optBoolean("preview",false)
                    supportsDirectory=msg.optInt("widgetApi")>=16
                    install=appUpdate.ready(msg.optInt("widgetApi"),msg.optString("versionName"))
                    live=true;stage="ready";update(if(install)"已连接，请更新眼镜端" else "已连接")
                    refreshDisplay()
                    bindWidgets(null)
                    heartbeat()
                    // A user can save again while the first full layout is awaiting ready.
                    if(WidgetDelta.diff(applied,appUpdate.compatibleLayout(GlassWidgets.layout(layout(context)))).length()>0)saveChanges()
                }
                "applied" -> appliedChanges(msg.optLong("revision",-1))
                "previewing" -> if(live && previewing) android.util.Log.d("RabiWidgets","Live layout acknowledged")
                "alive" -> if(live) {
                    agents?.acknowledge(msg.optString("rxAgent"),msg.optInt("rxCount",-1))
                    if(com.rabi.link.BuildConfig.DEBUG && msg.has("drawCount")) {
                        android.util.Log.d("RabiWidgets","Rendered agents="+msg.optInt("drawCount")+
                            " rxAgent="+msg.optString("rxAgent")+" rxCount="+msg.optInt("rxCount",-1)+
                            " drawAgent="+msg.optString("drawAgent")+
                            " index="+msg.optInt("drawIndex")+" phoneCharging="+msg.optBoolean("phoneCharging")+
                            " glassCharging="+msg.optBoolean("glassCharging")+" lit="+msg.optBoolean("lit")+" pets="+msg.optInt("pets")+
                            " fps="+msg.optInt("fps")+" brightness="+msg.optInt("brightness",-1))
                    }
                    if(showBattery || previewing) {
                        confirmedBattery=msg.optInt("level",-1)
                        confirmedCharging=msg.optBoolean("phoneCharging")
                    }
                    val level=msg.optInt("glassLevel",-1)
                    if(msg.has("glassLevel")) {
                        status.put("glassLevel",level).put("glassCharging",msg.optBoolean("glassCharging"))
                        statusJson=status.toString()
                    }
                }
                "petAck","petMiss" -> if(live)pets[msg.optString("petId","pet")]?.receipt(msg)
                "interrupt" -> if(live)RabiConversationService.interruptWidgetPlayback()
            }
        }
        override fun onAudioPcm(data:ByteArray?,offset:Int,length:Int) {
            if(current===this) recording?.onAudioPcm(data,offset,length)
        }
        override fun onPhoto(data:ByteArray?)=callback {recording?.onPhoto(data)}
        override fun onGlassDeviceInfo(info:GlassInfo?)=callback {
            recording?.onGlassDeviceInfo(info)
            if (!live) profileChanged(GlassWidgets.profile(info?.deviceName))
        }
        override fun onGlassAppResult(result:String?,summary:String?,error:String?) {}
        override fun onLog(line:String?) {}
    }
}
