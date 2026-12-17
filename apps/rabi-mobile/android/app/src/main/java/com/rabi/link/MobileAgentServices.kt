package com.rabi.link

import android.app.Activity
import android.content.Context
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.View
import android.widget.Toast
import com.rabi.link.MobileAgentDirectory.Endpoint
import com.rabi.link.MobileAgentDirectory.PHONE
import com.rabi.link.MobileAgentDirectory.Period
import com.rabi.link.MobileAgentDirectory.Snapshot
import com.rabi.link.agent.PhoneAgentController
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiLinkPc
import com.rabiroute.sdk.RabiRouteSdk
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.ZoneId
import java.util.concurrent.Executors

/** The native owner resolves every WebView action against the current account and verified worker. */
internal class MobileAgentServices(
    private val activity: Activity,
    private val relay: RabiLinkRelayConfig,
    private val sdk: RabiRouteSdk,
    private val transport: RabiManagerHttpTransport,
    private val showing: () -> Boolean,
    private val openSettings: () -> Unit,
    private val openPhone: (String, String, String) -> Unit,
    private val openPc: (RabiLinkPc, MobileAgentDestination) -> Unit
) {
    companion object {
        /** For the home dashboard's existing IO pass. Does not open a network connection. */
        fun homePreview(context: Context): JSONArray {
            val app = context.applicationContext
            val relay = RabiLinkRelaySettings.load(app)
            if (!relay.configured || RabiLinkRelaySettings.accountId(app).isBlank()) return JSONArray()
            val scope = RabiComputerDirectoryCache.scope(app, relay)
            val prefs = app.getSharedPreferences("rabi_agent_services", Context.MODE_PRIVATE)
            val entries = MobileAgentPreview.decode(prefs.getString("recent", null), scope, System.currentTimeMillis())
            val phone = runCatching { MobileAgentDirectory.phone(PhoneAgentController.activityDirectory(app)) }.getOrNull()
            if (relay != RabiLinkRelaySettings.load(app) || scope != RabiComputerDirectoryCache.scope(app,relay)) return JSONArray()
            return MobileAgentPreview.home(entries, phone)
        }
    }

    private class Computer(val key: String, var name: String) {
        var worker: RabiLinkPc? = null
        var directory: Snapshot? = null
        var preview: MobileAgentPreview? = null
        var issue = ""
        var reading = false
        var readingRunning = false
        var paging = false
        val online get() = worker?.online == true
        private var receivedAt = 0L
        var verified: Boolean
            get() = System.currentTimeMillis() - receivedAt in 0L until MobileAgentPreview.ACTIVITY_MS
            set(value) { receivedAt = if (value) System.currentTimeMillis() else 0L }
        val live get() = online && verified && issue.isEmpty()

        fun projection(pinned: Set<String>): JSONObject {
            val sources = directory?.endpoints.orEmpty()
            val confirmed = live
            val status = when {
                worker?.online == false -> "offline"
                issue.isNotEmpty() -> "failed"
                !confirmed -> "syncing"
                directory?.ready == true && sources.all { it.live } -> "ready"
                sources.any { it.live } -> "partial"
                sources.any { it.sourceState == "unavailable" } -> "unavailable"
                sources.any { it.sourceState == "stale" || it.sourceState == "offline" } -> "stale"
                else -> "syncing"
            }
            val rows = MobileAgentDirectory.viewRows(sources, confirmed, pinned)
            // Only cache rows retained by capture() for a currently missing source are added here.
            if (directory == null || sources.any { !it.live } || directory?.ready != true) {
                val known = sources.flatMap { it.rows }.mapTo(hashSetOf()) { it.key }
                preview?.rows?.let { cached ->
                    for (i in 0 until cached.length()) {
                        val row = cached.getJSONObject(i)
                        if (row.getString("key") !in known) rows.put(row)
                    }
                }
            }
            return JSONObject().put("key", key).put("name", name).put("online", online)
                .put("offline", worker?.online == false).put("issue", issue).put("sync", status)
                .put("refreshing", reading && !paging && online && !confirmed)
                .put("agents", JSONArray().also { agents ->
                    if (confirmed) sources.forEach { agents.put(it.option()) }
                }).put("rows", rows).put("more", confirmed && directory?.next != null)
        }
    }

    private val app = activity.applicationContext
    private val account = RabiLinkRelaySettings.accountId(app)
    private val signedIn = account.isNotBlank() && relay.configured
    private val scope = RabiComputerDirectoryCache.scope(app, relay)
    private val preferences = app.getSharedPreferences("rabi_agent_services", Context.MODE_PRIVATE)
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newFixedThreadPool(4)
    private val tick = Runnable { refresh() }
    private val computers = linkedMapOf<String, Computer>()
    private val pinned = mutableSetOf<String>()
    private var brands = JSONObject()
    private var phone: Endpoint? = null
    private var phoneIssue = ""
    private var notice = ""
    private var started = false
    private var initialized = false
    private var readingRelay = false
    private var readingPhone = false
    private var receivedRelay = false
    private var usage: JSONObject? = null
    private var usageRequest = 0
    private var creating = false
    private var receipt: MobileAgentCreation.Receipt? = null
    private var pendingReview: String? = null
    @Volatile private var closed = false

    val view = MobileWorkspaceView(activity, MobileWorkspaceView.Surface.AGENT, ::action).apply {
        addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(v: View) = Unit
            override fun onViewDetachedFromWindow(v: View) = pause()
        })
    }

    fun current() = !closed && !activity.isDestroyed && !activity.isFinishing &&
        account == RabiLinkRelaySettings.accountId(app) && relay == RabiLinkRelaySettings.load(app)

    private fun visible() = showing() && view.isAttachedToWindow && current()

    private fun <T> read(work: () -> T, deliver: (Result<T>) -> Unit) {
        io.execute {
            val result = runCatching {
                check(current())
                work()
            }
            main.post { if (current()) deliver(result) }
        }
    }

    fun refresh() {
        if (!visible()) return
        if (!signedIn) return render()
        if (!started) {
            started = true
            render()
            read({
                val saved = MobileAgentPreview.decode(preferences.getString("recent", null), scope, System.currentTimeMillis())
                saved to preferences.getStringSet("pins-" + scope, emptySet()).orEmpty().toSet()
            }) { cached ->
                cached.getOrNull()?.let { (entries, pins) ->
                    pinned.addAll(pins)
                    entries.forEach { row -> computers[row.key] = Computer(row.key, row.name).apply { preview = row } }
                }
                initialized = true
                refresh()
            }
            read(::loadBrands) { result ->
                brands = result.getOrNull() ?: JSONObject()
                render()
            }
            return
        }
        if (!initialized) return
        main.removeCallbacks(tick)
        main.postDelayed(tick, 15_000)
        if (!readingPhone) {
            readingPhone = true
            read({ MobileAgentDirectory.phone(PhoneAgentController.activityDirectory(app)) }) { result ->
                readingPhone = false
                phone = result.getOrNull()
                phoneIssue = if (phone == null) "本机会话读取失败，请重试。" else ""
                render()
            }
        }
        if (!readingRelay) {
            readingRelay = true
            read({ sdk.getMobileState(relay.baseUrl, relay.token).workers }) { result ->
                readingRelay = false
                receivedRelay = true
                result.onSuccess(::acceptWorkers).onFailure { error ->
                    if (error.denied()) {
                        computers.clear()
                        usage = null
                        cache()
                        notice = "设备授权已失效，请重新登录。"
                    } else {
                        var changed = false
                        computers.values.forEach {
                            it.worker = null
                            it.verified = false
                            if (it.preview?.markHistorical() == true) changed = true
                        }
                        if (changed) cache()
                        notice = "暂时连不上电脑，先显示上次的记录。"
                    }
                }
                render()
            }
        }
        render()
    }

    private fun acceptWorkers(workers: List<RabiLinkPc>) {
        notice = ""
        val next = linkedMapOf<String, Computer>()
        val ids = workers.groupingBy { it.id }.eachCount()
        var changed = false
        for (pc in workers) {
            if (pc.id.isBlank() || pc.guid.isBlank() || ids[pc.id] != 1) continue
            val key = MobileAgentDirectory.key(pc.id, pc.guid)
            val node = computers[key] ?: Computer(key, pc.name)
            node.name = pc.name.ifBlank { pc.id }
            node.worker = pc
            if (!pc.online) {
                node.issue = ""
                node.verified = false
                if (node.preview?.markHistorical() == true) changed = true
            }
            next[key] = node
        }
        val removed = !next.keys.containsAll(computers.keys)
        computers.clear()
        computers.putAll(next)
        if (removed || changed) {
            if (usage?.optString("device") !in computers.keys) usage = null
            cache()
        }
        if (visible()) computers.values.filter { it.online }.forEach { load(it) }
    }

    private fun load(node: Computer, offset: Int? = null) {
        val pc = node.worker?.takeIf { it.online } ?: return
        if (node.reading) return
        val previous = node.directory
        val titles = if (offset == null) node.preview?.titles().orEmpty() else emptyMap()
        node.reading = true
        node.paging = offset != null
        read({
            if (offset == null) {
                val data = data(pc, MobileAgentDirectory.OVERVIEW)
                MobileAgentDirectory.overview(node.key, data, previous, titles)
            } else {
                val data = data(pc, MobileAgentDirectory.ranked(offset))
                MobileAgentDirectory.append(requireNotNull(previous), data, offset)
            }
        }) { result ->
            node.reading = false
            node.paging = false
            if (computers[node.key] !== node || !node.online) return@read
            result.onSuccess { directory ->
                node.issue = ""
                node.directory = directory
                node.verified = true
                node.preview = MobileAgentPreview.capture(node.key, node.name, directory, System.currentTimeMillis(), node.preview)
                    .takeIf { it.rows.length() > 0 }
                cache()
                if (offset == null && directory.needsRunning && !node.readingRunning && visible()) {
                    loadRunning(node, pc, directory, previous)
                }
            }.onFailure { error ->
                node.verified = false
                if (error.denied()) {
                    revoke(node)
                } else if (node.preview?.markHistorical() == true) cache()
                node.issue = when {
                    error.denied() -> "当前连接没有读取会话的权限。"
                    error is RabiHttpException && error.statusCode == 404 -> "请更新电脑上的 Rabi，再读取会话。"
                    error is java.net.SocketTimeoutException ||
                        (error is RabiHttpException && (error.statusCode == 408 || error.statusCode == 504)) -> "读取会话超时"
                    else -> "暂时无法同步会话"
                }
            }
            render()
        }
    }

    private fun revoke(node: Computer) {
        node.preview = null
        node.directory = null
        node.worker = null
        node.verified = false
        if (usage?.optString("device") == node.key) usage = null
        cache()
    }

    // Only truncated sources need an activity lookup. Render the first page immediately;
    // an optional read must not delay navigation, pagination or the next directory refresh.
    private fun loadRunning(node: Computer, pc: RabiLinkPc, snapshot: Snapshot, previous: Snapshot?) {
        node.readingRunning = true
        val pending = snapshot.pendingRunning(previous, System.currentTimeMillis())
        node.directory = pending
        read({ MobileAgentDirectory.running(snapshot, data(pc, MobileAgentDirectory.RUNNING)) }) { result ->
            node.readingRunning = false
            if (computers[node.key] !== node) return@read
            if (result.exceptionOrNull()?.denied() == true) {
                revoke(node)
                node.issue = "当前连接没有读取会话的权限。"
                render()
                return@read
            }
            if (node.directory !== pending) return@read
            node.directory = snapshot
            if (node.reading || !node.live || result.isFailure) {
                if (pending !== snapshot) render()
                return@read
            }
            val directory = result.getOrThrow()
            node.directory = directory
            node.preview = MobileAgentPreview.capture(node.key, node.name, directory, System.currentTimeMillis(), node.preview)
                .takeIf { it.rows.length() > 0 }
            cache()
            render()
        }
    }

    private fun cache() {
        val entries = computers.values.mapNotNull { it.preview }
        preferences.edit().putString("recent", MobileAgentPreview.encode(scope, entries)).apply()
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
        if (!visible()) return
        val devices = JSONArray()
        phone?.let { owner ->
            devices.put(JSONObject().put("key", PHONE).put("name", "这台手机").put("online", true)
                .put("phone", true).put("agents", JSONArray().put(owner.option()))
                .put("rows", MobileAgentDirectory.viewRows(listOf(owner), true, pinned)))
        }
        computers.values.forEach { devices.put(it.projection(pinned)) }
        val cold = !receivedRelay || readingPhone && phone == null ||
            computers.values.any { it.reading && it.directory == null }
        val issues = listOf(notice, phoneIssue).filter { it.isNotBlank() }.joinToString(" ")
        view.render(JSONObject().put("devices", devices).put("brands", brands)
            .put("loading", signedIn && cold).put("signIn", !signedIn).put("usage", usage)
            .put("notice", issues).put("moreLoading", computers.values.any { it.paging }))
        receipt?.let { result ->
            receipt = null
            view.evaluateJavascript("window.agentServiceReceipt(" + JSONObject.quote(result.message) + "," +
                result.sent + "," + result.checkFirst + ")", null)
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
        val worker = computer?.worker?.takeIf { it.online }
        when (action) {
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
                    openPc(node.worker!!, MobileAgentDestination(source = owner.source, thread = row.id))
                }
            }
            "agents", "usageWeb" -> {
                if (worker == null) return stale()
                openPc(worker, MobileAgentDestination(tab = if (action == "agents") "agents" else "usage"))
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
                    node.directory?.next?.let { load(node, it) }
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
                val key = "pending-" + scope
                val pending = preferences.getStringSet(key, emptySet()).orEmpty()
                preferences.edit().putStringSet(key, pending - signature).apply()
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
        val state = matching ?: JSONObject().put("device", node.key).put("days", period.days)
        usage = state.put("loading", true).put("notice", "")
        render()
        read({ period.project(node.key, data(pc, period.path)) }) { result ->
            if (generation != usageRequest || computers[node.key] !== node) return@read
            usage = result.getOrElse { error ->
                val note = when {
                    error.denied() -> "当前连接没有读取用量的权限。"
                    error is RabiHttpException && error.statusCode == 404 -> "这台电脑暂未提供用量统计。"
                    else -> "暂时无法读取用量，请稍后刷新。"
                }
                val previous = if (error.denied()) JSONObject().put("device", node.key).put("days", period.days) else state
                previous.put("loading", false).put("notice", note)
            }
            if (usage?.optBoolean("loading") == true) {
                if (attempt < 6) main.postDelayed({
                    if (generation == usageRequest && visible() && computers[node.key] === node)
                        loadUsage(node, period, generation, attempt + 1)
                }, 2500)
                else usage?.put("loading", false)?.put("notice", "电脑仍在统计用量，稍后可刷新。")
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
                    openPc(pc, MobileAgentDestination(source = owner.source, thread = outcome.thread))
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
        main.removeCallbacks(tick)
        usageRequest++
        if (usage?.optBoolean("loading") == true) usage?.put("loading", false)?.put("notice", "点击刷新，继续读取用量。")
    }

    fun release() {
        closed = true
        main.removeCallbacksAndMessages(null)
        io.shutdown()
        view.release()
    }
}
