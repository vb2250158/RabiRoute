package com.rabi.link.modules.rokid

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.SystemClock
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import com.rabi.link.MobileAgentSync
import com.rabi.link.RabiLinkRelayConfig
import com.rabi.link.RabiLinkRelaySettings
import org.json.JSONObject

/** Local editor only. The page has no network, file access or navigation. */
class RokidGlassesActivity : Activity() {
    private val authorization = RokidAuthorizationFlow()
    private lateinit var editor: WebView
    private val preferences by lazy { getSharedPreferences("rokid_probe", MODE_PRIVATE) }
    private val token get() = preferences.getString("rokid_token", "").orEmpty()
    private var ready = false
    private var shownUpdateMode = ""
    private val refresh: () -> Unit = {
        if (ready && !isFinishing) {
            val status = JSONObject.quote(GlassWidgetLink.status(this))
            val action = JSONObject.quote(GlassWidgetLink.action(this))
            val info = GlassWidgetLink.updateInfo(this)
            shownUpdateMode = info.getString("mode")
            editor.evaluateJavascript("connection(${GlassWidgetLink.enabled(this)},$status,$action,${JSONObject.quote(GlassWidgetLink.displayProfile())},${GlassWidgetLink.canPreview()})",null)
            editor.evaluateJavascript("updateInfo($info)",null)
        }
    }
    private var resumed = false
    private var agents: AutoCloseable? = null
    private var owner: Pair<String, RabiLinkRelayConfig>? = null
    private var feed = GlassAgentFeed()
    private var agentPage = JSONObject()
    private var previous: String? = null
    private var posted = false
    private val showWidgetStatus = Runnable {
        posted = false
        if (!resumed || !ready || isFinishing || dead) return@Runnable
        val snapshot = GlassWidgetLink.previewStatus(agentPage)
        if (snapshot != previous) {
            previous = snapshot
            editor.evaluateJavascript("applyStatus(JSON.parse(" + JSONObject.quote(snapshot) + "))", null)
        }
    }
    private val statusChanged: () -> Unit = {
        // A shared refresh can update both the phone projection and the current glass page.
        if (resumed && ready && !posted) posted = editor.post(showWidgetStatus)
    }
    private val expiry = Runnable { updatePage() }

    private fun updatePage() {
        editor.removeCallbacks(expiry)
        if (!resumed) return
        val now = SystemClock.elapsedRealtime()
        agentPage = feed.preview(now)
        feed.nextExpiry(now)?.let { editor.postDelayed(expiry, it - now) }
        statusChanged()
    }

    private fun observeAgents(running: MobileAgentSync.Running) {
        if (!resumed) return
        val account = RabiLinkRelaySettings.accountId(this) to RabiLinkRelaySettings.load(this)
        if (account != owner) {
            feed = GlassAgentFeed()
            owner = account
        }
        if (feed.update(running, SystemClock.elapsedRealtime()) != GlassAgentFeed.Change.NONE) updatePage()
    }
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        editor = WebView(this).apply {
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.blockNetworkLoads = true
            settings.javaScriptEnabled = true
            webChromeClient = WebChromeClient()
            webViewClient = object: WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView,request: android.webkit.WebResourceRequest) = true
            }
            addJavascriptInterface(EditorBridge(),"GlassEditor")
        }
        setContentView(editor)
        val alignment = assets.open("glass-alignment.js").bufferedReader().use { it.readText() }
        val html = assets.open("glass-widgets.html").bufferedReader().use { it.readText() }
            .replace("<!--ALIGN_WIDGET-->", "<script>$alignment</script>")
            .replace("<!--CODEX_ICON-->", providerIcon("codex"))
            .replace("<!--DSH_ICON-->", providerIcon("dsh"))
        editor.loadDataWithBaseURL("https://appassets.androidplatform.net",html,"text/html","UTF-8",null)
    }
    override fun onStart() {
        super.onStart()
        GlassWidgetLink.observer = refresh
        GlassWidgetLink.start(this)
        refresh()
    }
    override fun onResume() {
        super.onResume()
        resumed = true
        GlassWidgetLink.statusObserver = statusChanged
        GlassWidgetLink.resumed(this)
        agents = MobileAgentSync.observeRunning(applicationContext, ::observeAgents)
        statusChanged()
    }
    override fun onPause() {
        resumed = false
        agents?.close()
        agents = null
        if (GlassWidgetLink.statusObserver === statusChanged) GlassWidgetLink.statusObserver = null
        editor.removeCallbacks(expiry)
        editor.removeCallbacks(showWidgetStatus)
        posted = false
        previous = null
        owner = null
        feed = GlassAgentFeed()
        agentPage = JSONObject()
        GlassWidgetLink.liveLayout(this,"")
        if(ready)editor.evaluateJavascript("setLive(false)",null)
        GlassWidgetLink.paused(this)
        super.onPause()
    }
    override fun onStop() {
        if (GlassWidgetLink.observer === refresh) GlassWidgetLink.observer = null
        super.onStop()
    }
    override fun onDestroy() {
        dead=true
        petRequests.close()
        PetAssets.queue.cancel(previewOwner)
        ready = false
        editor.destroy()
        super.onDestroy()
    }
    @Deprecated("Editor confirms unsaved layout changes")
    override fun onBackPressed() {
        if(ready) editor.evaluateJavascript("leave()",null) else finish()
    }
    @Volatile private var dead=false
    @Volatile private var previewId=""
    private val previewOwner=Any()
    @Volatile private var directory=emptyMap<String,com.rabiroute.sdk.RabiLinkPc>()
    private val petRequests=PetDirectoryRequests()
    @Volatile private var roster=emptyList<PetAssets.Role>()
    private fun result(js:String,active:()->Boolean={true}) = runOnUiThread {
        if(!dead && ready && !isFinishing && active())editor.evaluateJavascript(js,null)
    }
    private fun providerIcon(key: String): String =
        assets.open("providers/$key.png").use {
            android.util.Base64.encodeToString(it.readBytes(), android.util.Base64.NO_WRAP)
        }

    private inner class EditorBridge {
        @JavascriptInterface fun cards(): String = runCatching {
            GlassCardInstaller.cards(applicationContext)
        }.getOrDefault("[]")
        @JavascriptInterface fun installCard(raw: String) = runOnUiThread {
            if (!dead && ready && !isFinishing && hasWindowFocus()) GlassCardInstaller.show(this@RokidGlassesActivity, raw) {
                result("window.reloadCards()")
            }
        }
        @JavascriptInterface fun removeCard(id: String) = runOnUiThread {
            if (!dead && ready && !isFinishing && hasWindowFocus()) GlassCardInstaller.remove(this@RokidGlassesActivity, id) {
                result("window.reloadCards()")
            }
        }
        @JavascriptInterface fun copyCardPrompt() = runOnUiThread {
            if (!dead && ready && !isFinishing && hasWindowFocus()) GlassCardInstaller.copyPrompt(this@RokidGlassesActivity)
        }
        @JavascriptInterface fun pets(requested:String,reload:Boolean) {
            petRequests.submit(requested,reload) { active ->
                var message="电脑列表读取失败，请刷新"
                runCatching {
                    PetAssets.Reader(applicationContext,active).use { reader->
                        val pcs=if(reload || directory.isEmpty())reader.computers() else directory
                        if(!active())return@use
                        val hosts=org.json.JSONArray()
                        pcs.forEach { (id,pc)->hosts.put(JSONObject().put("id",id).put("name",pc.name.take(80))) }
                        val computer=requested.ifBlank { pcs.keys.firstOrNull().orEmpty() }
                        runOnUiThread { if(active())directory=pcs }
                        result("petHosts($hosts,"+JSONObject.quote(computer)+")",active)
                        val pc=pcs[computer]
                        if(pc==null){
                            val reason=if(pcs.isEmpty())"暂无在线电脑" else "电脑已离线"
                            runOnUiThread { if(active())roster=emptyList() }
                            result("petOptions([],"+JSONObject.quote(reason)+")",active)
                            return@use
                        }
                        message="桌宠读取失败，请切换电脑或刷新"
                        check(reader.computerKey(pc)==computer)
                        val rows=reader.roles(pc)
                        if(!active())return@use
                        runOnUiThread { if(active())roster=rows }
                        val list=org.json.JSONArray()
                        for(role in rows)list.put(JSONObject().put("id",role.key).put("name",role.title)
                            .put("pc",role.pc.name.take(80)).put("computer",computer))
                        result("petOptions($list,'')",active)
                    }
                }.onFailure {
                    if(active())result("petOptions([],"+JSONObject.quote(message)+")",active)
                }
            }
        }
        @JavascriptInterface fun preview(id:String) {
            val role=roster.firstOrNull { it.key==id }?:run {
                if(id.matches(Regex("[a-f0-9]{64}")))result("petImage('$id','')")
                return
            }
            previewId=id
            if(!PetAssets.queue.submit(previewOwner) {
                val data=runCatching {
                    val clip=PetAssets.Reader(applicationContext){!dead && previewId==id}.use {
                        check(it.computerKey(role.pc) in directory)
                        it.clip(role,"idle",true)
                    }
                    android.util.Base64.encodeToString(clip.bytes,android.util.Base64.NO_WRAP)
                }.getOrDefault("")
                if(previewId==id)result("petImage('$id','$data')")
            })result("petImage('$id','')")
        }
        @JavascriptInterface fun liveLayout(raw:String) = runOnUiThread {
            if(!dead && ready && !isFinishing)GlassWidgetLink.liveLayout(this@RokidGlassesActivity,raw)
        }
        @JavascriptInterface fun load() = GlassWidgetLink.layout(applicationContext)
        @JavascriptInterface fun loadDisplay() = GlassWidgetLink.display(applicationContext).toString()
        @JavascriptInterface fun saveWithDisplay(layout:String,display:String) = runCatching {
            GlassWidgetLink.save(applicationContext,layout,display)
        }.getOrDefault(false)
        @JavascriptInterface fun save(value:String) = runCatching { GlassWidgetLink.save(applicationContext,value) }.getOrDefault(false)
        @JavascriptInterface fun close() = runOnUiThread { finish() }
        @JavascriptInterface fun ready() = runOnUiThread {
            if (dead || isFinishing) return@runOnUiThread
            ready = true
            refresh()
            statusChanged()
        }
        @JavascriptInterface fun openCompanion() = runOnUiThread {
            if (!dead && ready && !isFinishing && hasWindowFocus()) {
                val result = runCatching { RokidCompanion.open(this@RokidGlassesActivity) }
                    .getOrDefault("无法打开乐奇 App")
                if (!result.startsWith("正在")) retry(result)
            }
        }
        @JavascriptInterface fun runUpdate() = runOnUiThread {
            val activity = this@RokidGlassesActivity
            if (dead || !ready || isFinishing || !hasWindowFocus()) return@runOnUiThread
            if (shownUpdateMode == GlassWidgetLink.updateMode(activity)) {
                when (shownUpdateMode) {
                    "off" -> {
                        GlassWidgetLink.enable(activity, true)
                        if (!GlassWidgetLink.authorized(activity)) requestConnection()
                    }
                    "auth" -> requestConnection()
                    "connect" -> activity.connect()
                    "install", "failed", "update" -> GlassWidgetLink.retry(activity, allowInstall = true)
                }
            }
            refresh()
        }
        @JavascriptInterface fun enable(on:Boolean) = runOnUiThread {
            GlassWidgetLink.enable(applicationContext,on)
            if(on && !GlassWidgetLink.authorized(applicationContext)) requestConnection()
            refresh()
        }
        @JavascriptInterface fun connect() = runOnUiThread {
            if (GlassWidgetLink.enabled(applicationContext)) requestConnection()
        }
    }
    private fun retry(message:String) {
        Toast.makeText(this,message,Toast.LENGTH_LONG).show()
        refresh()
    }
    private fun connect() {
        if(GlassWidgetLink.enabled(this)) GlassWidgetLink.retry(this)
    }
    private fun hasBluetoothPermission() =
        checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED

    private fun requestConnection() {
        if (!hasBluetoothPermission()) {
            requestPermissions(arrayOf(Manifest.permission.BLUETOOTH_CONNECT), BLUETOOTH_REQUEST)
            return
        }
        if (token.isNotBlank()) {
            connect()
            return
        }
        runCatching {
            val request = authorization.request(this, ROKID_REQUEST)
            when {
                request.resultCode == RESULT_OK -> acceptAuthorization(request.resultCode, request.intent)
                request.intent != null -> startActivityForResult(request.intent, ROKID_REQUEST)
                else -> retry("请在手机上安装并打开乐奇 App，再授权连接。")
            }
        }.onFailure { retry("无法打开乐奇授权，请打开乐奇 App 后重试。") }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != BLUETOOTH_REQUEST) return
        if (hasBluetoothPermission()) requestConnection()
        else retry("请允许附近设备权限，才能连接眼镜。")
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == ROKID_REQUEST) acceptAuthorization(resultCode, data)
    }

    private fun acceptAuthorization(resultCode: Int, data: Intent?) {
        val granted = authorization.tokenFrom(authorization.parseResult(resultCode, data))
        if (granted.isBlank()) {
            retry("请在乐奇 App 完成授权。")
            return
        }
        preferences.edit().putString("rokid_token", granted).apply()
        connect()
    }

    private companion object {
        const val ROKID_REQUEST = 1
        const val BLUETOOTH_REQUEST = 2
    }
}
