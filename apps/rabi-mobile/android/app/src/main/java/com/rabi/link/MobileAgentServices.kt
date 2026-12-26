package com.rabi.link

import android.app.Activity
import android.content.Context
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.View
import android.widget.Toast
import com.rabi.link.MobileAgentSession.Computer
import com.rabi.link.MobileAgentDirectory.PHONE
import com.rabi.link.MobileAgentDirectory.Period
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiLinkPc
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.Executors

/** The native owner resolves every WebView action against the current account and verified worker. */
internal class MobileAgentServices(
    private val activity: Activity,
    private val relay: RabiLinkRelayConfig,
    private val transport: RabiManagerHttpTransport,
    private val showing: () -> Boolean,
    private val openSettings: () -> Unit,
    private val openPhone: (String, String, String) -> Unit,
    private val openTools: (RabiLinkPc, MobileAgentDestination, Int) -> Unit,
    private val openThread: (MobileAgentDirectory.Endpoint, String, String) -> Unit
) {
    // Session state belongs to Main. Hold immutable snapshot references while formatting the list.
    private class Device(node: Computer) {
        val name = node.name
        val key = node.key
        val online = node.online
        val offline = node.worker?.online == false
        val issue = node.issue
        val pageIssue = node.pageIssue
        val directory = node.directory
        val preview = node.preview
        val live = node.live
        val paging = node.paging
        val reading = node.reading
    }

    private fun Device.projection(pinned: Set<String>): JSONObject {
        val sources = directory?.endpoints.orEmpty()
        val confirmed = live
        val status = when {
            offline -> "offline"
            issue.isNotEmpty() -> "failed"
            !confirmed && directory != null -> "stale"
            !confirmed -> "syncing"
            else -> directory?.syncStatus(preview) ?: "syncing"
        }
        val rows = MobileAgentDirectory.viewRows(sources, confirmed, pinned)
        // Only cache rows retained by capture() for a currently missing source are added here.
        if (directory == null || sources.any { !it.live } || !directory.ready) {
            val known = sources.flatMap { it.rows }.mapTo(hashSetOf()) { it.key }
            preview?.rows?.let { cached ->
                for (i in 0 until cached.length()) {
                    val row = cached.getJSONObject(i)
                    if (row.getString("key") !in known) rows.put(row)
                }
            }
        }
        return JSONObject().put("key", key).put("name", name).put("online", online)
            .put("offline", offline).put("issue", issue.ifBlank { pageIssue }).put("sync", status)
            .put("refreshing", reading && !paging && online && !confirmed)
            .put("agents", JSONArray().also { agents ->
                if (confirmed) sources.forEach { agents.put(it.option()) }
            }).put("rows", rows).put("more", confirmed && directory?.next != null)
    }

    private val app = activity.applicationContext
    private val account = RabiLinkRelaySettings.accountId(app)
    private val signedIn = account.isNotBlank() && relay.configured
    private val scope = RabiComputerDirectoryCache.scope(app, relay)
    private val preferences = app.getSharedPreferences("rabi_agent_services", Context.MODE_PRIVATE)
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newFixedThreadPool(4)
    private val session get() = MobileAgentSync.snapshot()?.takeIf { it.relay == relay && it.account == account }
    private val computers get() = session?.computers.orEmpty()
    private val phone get() = session?.phone
    private val pinned = mutableSetOf<String>()
    private var brands = JSONObject()
    private var started = false
    private var preparingFirstPage = false
    private val paint = Runnable { render() }
    private val rendering = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var preparing: Job? = null
    private var usage: JSONObject? = null
    private var selectedDevice: String? = null

    fun selectComputer(pc: RabiLinkPc) {
        selectedDevice = MobileAgentDirectory.key(pc.id, pc.guid)
        changed()
    }
    private var usageRequest = 0
    private var creating = false
    private var receipt: MobileAgentCreation.Receipt? = null
    private var pendingReview: String? = null
    @Volatile private var closed = false

    val view = MobileWorkspaceView(activity, MobileWorkspaceView.Surface.AGENT, ::action).apply {
        addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(v: View) = resume()
            override fun onViewDetachedFromWindow(v: View) = pause()
        })
    }

    fun current() = !closed && !activity.isDestroyed && !activity.isFinishing &&
        account == RabiLinkRelaySettings.accountId(app) && relay == RabiLinkRelaySettings.load(app)

    private fun visible() = showing() && view.isAttachedToWindow && current()
    private fun canPaint() = visible() || (preparingFirstPage && current())

    private fun <T> read(work: () -> T, deliver: (Result<T>) -> Unit) {
        io.execute {
            val result = runCatching {
                check(current())
                work()
            }
            main.post { if (current()) deliver(result) }
        }
    }

    /** Preload only the initial session list. Requests and navigation still require a visible page. */
    fun prepare() {
        if (!signedIn || !current() || view.isAttachedToWindow || started) return
        preparingFirstPage = true
        start()
    }

    fun resume() {
        if (!visible()) return
        preparingFirstPage = false
        start()
    }

    private fun start() {
        if (signedIn && !started) {
            started = true
            pinned.addAll(preferences.getStringSet("pins-" + scope, emptySet()).orEmpty())
            read(::loadBrands) { result ->
                brands = result.getOrNull() ?: JSONObject()
                changed()
            }
        }
        changed()
    }

    fun changed() {
        if (!canPaint()) return
        main.removeCallbacks(paint)
        if (preparingFirstPage) main.postDelayed(paint, 100L) else main.post(paint)
    }

    private fun refresh() {
        session?.refresh()
        changed()
    }

    private fun Throwable.denied() = this is RabiHttpException && (statusCode == 401 || statusCode == 403)

    private fun request(pc: RabiLinkPc, path: String, body: JSONObject?): MobileAgentCreation.Response {
        check(current())
        val headers = mutableMapOf("accept" to "application/json")
        if (body != null) {
            headers["content-type"] = "application/json"
            headers["idempotency-key"] = body.getString("deliveryId")
        }
        val response = transport.request(relay.baseUrl, relay.token, pc, if (body == null) "GET" else "POST",
            path, headers, body?.toString()?.toByteArray(Charsets.UTF_8) ?: ByteArray(0))
        val json = runCatching { JSONObject(String(response.body, Charsets.UTF_8)) }.getOrNull() ?: JSONObject()
        return MobileAgentCreation.Response(response.statusCode, json)
    }

    private fun data(pc: RabiLinkPc, path: String): JSONObject {
        val result = request(pc, path, null)
        if (!result.ok) throw RabiHttpException(result.status, "Agent service unavailable")
        return result.body.getJSONObject("data")
    }

    private fun loadBrands() = JSONObject().apply {
        for (name in listOf("codex","dsh","grokBot","workbuddy","antigravity","claude","cursor","gemini")) {
            runCatching {
                app.assets.open("agent-brands/" + name).use { stream ->
                    if (name in listOf("claude", "gemini", "cursor")) {
                        put(name, "data:image/svg+xml;base64," + Base64.encodeToString(stream.readBytes(), Base64.NO_WRAP))
                    } else {
                        val image = BitmapFactory.decodeStream(stream) ?: return@use
                        try { put(name, MobileWorkspaceView.avatarUri(image)) } finally { image.recycle() }
                    }
                }
            }
        }
    }

    private fun render() {
        if (!canPaint()) return
        val model = session
        val nodes = model?.computers?.values.orEmpty().map(::Device)
        val local = model?.phone
        val pins = pinned.toSet()
        val selection = selectedDevice
        val cold = model == null || !model.receivedRelay ||
            (nodes.none { it.live || it.issue.isNotEmpty() } &&
                (!model.readPhone || nodes.any { it.reading && it.directory == null }))
        if (usage != null && computers[usage?.optString("device")]?.denied != false) {
            usage = null
            MobileAgentToolsUsage.forget(scope)
        }
        val issues = listOfNotNull(model?.notice, model?.phoneIssue).filter { it.isNotBlank() }.joinToString(" ")
        val value = JSONObject().put("brands", brands).put("loading", signedIn && cold)
            .put("signIn", !signedIn).put("sharedWorkspaces", signedIn).put("usage", usage)
            .put("notice", issues).put("moreLoading", nodes.any { it.paging })
        preparing?.cancel()
        preparing = rendering.launch {
            view.renderPrepared(value, { frame ->
                val devices = JSONArray()
                local?.let { owner ->
                    devices.put(JSONObject().put("key", PHONE).put("name", "这台手机").put("online", true)
                        .put("phone", true).put("agents", JSONArray().put(owner.option()))
                        .put("rows", MobileAgentDirectory.viewRows(listOf(owner), true, pins)))
                }
                nodes.forEach { devices.put(it.projection(pins)) }
                frame.put("devices", devices)
                selection?.let { frame.put("selectDevice", it) }
            }) { canPaint() && model === session }
            if (!visible() || model !== session) return@launch
            if (selection == selectedDevice) selectedDevice = null
            receipt?.let { result ->
                receipt = null
                view.evaluateJavascript("window.agentServiceReceipt(" + JSONObject.quote(result.message) + "," +
                    result.sent + "," + result.checkFirst + ")", null)
            }
        }
    }

    private fun action(message: JSONObject): Boolean {
        if (!visible()) return false
        val action = message.optString("action")
        if (action == "settings") {
            openSettings()
            return true
        }
        if (!signedIn) return false
        val key = message.optString("key")
        val device = message.optString("device")
        val computer = computers[device]
        val worker = computer?.takeIf { it.online }?.worker
        when (action) {
            "sharedWorkspace" -> {
                val id = message.optString("id")
                val body = message.optJSONObject("body") ?: return false
                if (!MobileSharedWorkspaces.valid(id, body)) return false
                read({ MobileSharedWorkspaces.request(relay, body) }) { result ->
                    val reply = result.getOrElse { JSONObject().put("code", -1).put("errorCode", "WORKSPACE_UNAVAILABLE") }
                    val args = JSONArray().put(id).put(reply)
                    if (current()) view.evaluateJavascript("window.agentWorkspaceReply?.(...$args)", null)
                }
            }
            "refresh" -> refresh()
            "phoneNew", "phoneFiles", "phoneSessions" -> {
                if (phone == null) return stale()
                val draft = if (action == "phoneNew") message.optString("draft") else ""
                if (draft.length > 12_000) return false
                openPhone(action, "", draft)
            }
            "open" -> {
                val local = phone?.rows?.find { it.key == key }
                if (local != null) openPhone("phoneSession", local.id, "")
                else {
                    val now = System.currentTimeMillis()
                    val node = computers.values.find { pc -> pc.live && pc.directory?.endpoints?.any {
                        it.live && it.rows.any { row -> row.key == key && row.current(now) }
                    } == true } ?: return stale()
                    val owner = node.directory!!.endpoints.first { it.live && it.rows.any { row -> row.key == key } }
                    val row = owner.rows.first { it.key == key }
                    openThread(owner, row.id, row.title)
                }
            }
            "agents", "usageDetails" -> {
                if (worker == null || worker.guid.isBlank()) return stale()
                val days = if (message.optInt("days") == 1) 1 else 7
                openTools(worker, MobileAgentDestination(tab = if (action == "agents") "agents" else "usage"), days)
            }
            "pin" -> {
                val known = phone?.rows?.any { it.key == key } == true || computers.values.any { node ->
                    node.directory?.endpoints?.any { it.rows.any { row -> row.key == key } } == true
                }
                if (!known) return stale()
                if (!pinned.add(key)) pinned.remove(key)
                preferences.edit().putStringSet("pins-" + scope, pinned.toSet()).apply()
                render()
            }
            "more" -> {
                computers.values.filter { it.live && (device.isEmpty() || it.key == device) }.forEach { node ->
                    node.more()
                }
                render()
            }
            "usage" -> {
                val days = message.optInt("days")
                if (days != 1 && days != 7) return false
                if (worker == null) return stale()
                val zone = ZoneId.systemDefault()
                loadUsage(computer, Period(days, LocalDate.now(zone), zone), ++usageRequest)
            }
            "closeUsage" -> usageRequest++
            "checked" -> {
                val signature = pendingReview ?: return false
                if (creating) return false
                val pendingKey = "pending-" + scope
                val pending = preferences.getStringSet(pendingKey, emptySet()).orEmpty()
                preferences.edit().putStringSet(pendingKey, pending - signature).apply()
                pendingReview = null
            }
            "create" -> {
                if (creating) return true
                val owner = computers.values.filter { it.live }.flatMap { it.directory?.endpoints.orEmpty() }
                    .find { it.key == key && it.canCreate } ?: return stale()
                val node = computers[owner.device] ?: return stale()
                val create = runCatching {
                    MobileAgentCreation(owner, message.getString("workspace"), message.getString("prompt").trim())
                }.getOrNull() ?: return stale()
                submit(node, create)
            }
            else -> return false
        }
        return true
    }

    private fun stale(): Boolean {
        Toast.makeText(activity, "会话或设备已变更，正在刷新。", Toast.LENGTH_SHORT).show()
        refresh()
        return false
    }

    private fun loadUsage(node: Computer, period: Period, generation: Int, attempt: Int = 0) {
        val pc = node.worker?.takeIf { it.online } ?: return
        val matching = usage?.takeIf { it.optString("device") == node.key && it.optInt("days") == period.days }
        val state = matching?.let { JSONObject(it.toString()) } ?: JSONObject().put("device", node.key).put("days", period.days)
        usage = state.put("loading", true).put("notice", "")
        render()
        MobileAgentToolsUsage.forget(scope)
        read({
            val raw = data(pc, period.path)
            period.project(node.key, raw) to raw
        }) { result ->
            if (generation != usageRequest || computers[node.key] !== node || node.denied) return@read
            usage = result.map { (projected, raw) ->
                if (node.online && node.worker?.guid == pc.guid)
                    MobileAgentToolsUsage.remember(scope, pc.id, pc.guid, period.days, period.end, period.zone, raw)
                if (projected.optBoolean("loading") && !projected.has("totals") && matching?.has("totals") == true)
                    state else projected
            }.getOrElse { error ->
                val note = when {
                    error.denied() -> "当前连接没有读取用量的权限。"
                    error is RabiHttpException && error.statusCode == 404 -> "这台电脑暂未提供用量统计。"
                    else -> "暂时无法读取用量，请稍后刷新。"
                }
                val previous = if (error.denied()) JSONObject().put("device", node.key).put("days", period.days) else JSONObject(state.toString())
                previous.put("loading", false).put("notice", note)
            }
            if (usage?.optBoolean("loading") == true) {
                val hasReport = usage?.has("totals") == true
                if (MobileAgentToolsUsage.shouldPoll(true, hasReport, attempt)) main.postDelayed({
                    if (generation == usageRequest && visible() && computers[node.key] === node)
                        loadUsage(node, period, generation, attempt + 1)
                }, 2500L * (attempt + 1))
                else usage?.put("loading", false)?.put("notice", if (hasReport) "已显示最近一次统计，稍后可刷新。"
                    else "电脑仍在统计用量，稍后可刷新。")
            }
            render()
        }
    }

    private fun submit(node: Computer, creation: MobileAgentCreation) {
        val pc = requireNotNull(node.worker)
        val owner = creation.owner
        val pending = "pending-" + scope
        creating = true
        read({
            val latest = MobileAgentDirectory.overview(node.key, data(pc, MobileAgentDirectory.OVERVIEW))
            check(latest.endpoints.any { it.key == owner.key && it.instance == owner.instance &&
                it.provider == owner.provider && it.agent == owner.agent && it.canCreate })
            if (preferences.getStringSet(pending, emptySet()).orEmpty().contains(creation.signature)) {
                MobileAgentCreation.Receipt("这条请求的结果待确认，请先检查原会话。", checkFirst = true)
            } else {
                // Persist only the intent fingerprint. An interrupted Activity must not silently re-send.
                val inFlight = preferences.getStringSet(pending, emptySet()).orEmpty() + creation.signature
                check(preferences.edit().putStringSet(pending, inFlight).commit())
                val result = creation.submit { path, body -> request(pc, path, body) }
                if (!result.checkFirst) preferences.edit().putStringSet(pending, inFlight - creation.signature).apply()
                result
            }
        }) { result ->
            creating = false
            val outcome = result.getOrElse { MobileAgentCreation.Receipt("未能确认 Agent 的连接状态。请检查设备后再试。") }
            pendingReview = if (outcome.checkFirst) creation.signature else null
            receipt = outcome
            render()
            if (visible()) {
                refresh()
                if (outcome.sent && outcome.thread != null && computers[node.key] === node && node.online) {
                    openThread(owner, outcome.thread, MobileAgentDirectory.UNTITLED)
                }
            }
        }
    }

    fun back(fallback: () -> Unit) {
        view.evaluateJavascript("window.agentServicesBack()") { consumed ->
            if (consumed != "true" && visible()) fallback()
        }
    }

    fun pause() {
        preparingFirstPage = false
        main.removeCallbacks(paint)
        preparing?.cancel()
        usageRequest++
        if (usage?.optBoolean("loading") == true) usage = usage?.let { JSONObject(it.toString()).put("loading", false).put("notice", "点击刷新，继续读取用量。") }
    }

    fun release() {
        closed = true
        MobileAgentToolsUsage.forget(scope)
        main.removeCallbacksAndMessages(null)
        rendering.cancel()
        io.shutdown()
        view.release()
    }
}
