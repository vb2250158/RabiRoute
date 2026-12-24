package com.rabi.link

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.Switch
import android.widget.TextView
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiLinkPc
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.Future

/** One visible role at a time. Keep the last page in memory only for the current account and route. */
internal class RoleProgressController(
    private val activity: Activity,
    private val transport: () -> RabiManagerHttpTransport,
) {
    private val preferences by lazy { activity.getSharedPreferences("role_chat_display", Activity.MODE_PRIVATE) }
    var enabled = false
        private set
    private val main = Handler(Looper.getMainLooper())
    private val reader = Executors.newSingleThreadExecutor()
    private var thread: MobileWorkspaceView? = null
    private var scope = ""
    private var target: Target? = null
    private var job: Future<*>? = null
    private var revision = 0L
    private var cached: Page? = null
    private var delay = 3000L
    private var refresh: () -> Unit = {}
    private val poll = Runnable { refresh() }
    private data class Target(val relay: RabiLinkRelayConfig, val workerId: String, val guid: String, val roleId: String,
                              val latest: String, val delivery: String)
    private data class Page(val json: String, val running: Boolean)

    lateinit var notice: TextView
        private set

    fun createSwitch(reload: () -> Unit): Switch {
        refresh = reload
        enabled = preferences.getBoolean("showProgress", false)
        notice = RabiMobileUi.note(activity, "").apply {
            visibility = View.GONE
            val inset = RabiMobileUi.dp(activity, 12)
            setPadding(inset, inset, inset, inset)
            setOnClickListener {
                visibility = View.GONE
                target = null
                refresh()
            }
        }
        return RabiMobileUi.styleSwitch(activity, Switch(activity)).apply {
            text = "查看过程"
            switchPadding = RabiMobileUi.dp(activity, 6)
            isChecked = enabled
            setOnCheckedChangeListener { _, checked ->
                enabled = checked
                preferences.edit().putBoolean("showProgress", checked).apply()
                notice.visibility = View.GONE
                if (checked) refresh() else {
                    pause()
                    thread?.showRoleProgress(scope, null)
                }
            }
        }
    }

    fun attach(view: MobileWorkspaceView, routeId: String) {
        if (thread !== view || scope != routeId) reset()
        thread = view
        scope = routeId
        if (!enabled) view.showRoleProgress(scope, null)
    }

    fun pause() {
        revision++
        main.removeCallbacks(poll)
        job?.cancel(true)
        job = null
    }

    fun reset() {
        pause()
        thread = null
        target = null
        cached = null
        scope = ""
        delay = 3000L
    }

    fun close() {
        reset()
        reader.shutdownNow()
    }

    private fun unavailable(message: String) {
        notice.text = "$message · 点此重试"
        notice.visibility = View.VISIBLE
    }

    fun update(relay: RabiLinkRelayConfig, roleId: String, worker: RabiLinkPc?, last: RabiChatStore.Message?, ready: Boolean) {
        val view = thread ?: return
        if (!enabled || last == null) return
        if (worker == null || !worker.online || roleId.isBlank()) {
            pause()
            if (ready) unavailable(if (roleId.isBlank()) "此角色暂无可查看的进展" else "电脑离线，暂时无法更新进展")
            return
        }
        val next = Target(relay, worker.id, worker.guid, roleId, last.id, last.deliveryState)
        val old = target
        if (old != next) {
            pause()
            target = next
            delay = 3000L
            if (old == null || old.copy(latest = next.latest, delivery = next.delivery) != next) {
                view.showRoleProgress(scope, null)
                cached = null
            }
            notice.visibility = View.GONE
        } else {
            view.showRoleProgress(scope, cached?.json)
            if (job != null || main.hasCallbacks(poll)) return
        }
        val recentQuestion = last.role == "user" && last.deliveryState != "failed" &&
            System.currentTimeMillis() - last.createdAt < 300_000L
        if (old == next && cached != null && cached?.running != true && !recentQuestion) {
            notice.visibility = View.GONE
            return
        }
        if (old == next && notice.visibility == View.VISIBLE && !recentQuestion && cached == null) return
        val ticket = ++revision
        val account = RabiLinkRelaySettings.accountId(activity)
        job = reader.submit {
            val result = runCatching {
                val updates = RoleChatProgress.load(roleId) { method, path, _ ->
                    if (Thread.currentThread().isInterrupted || RabiLinkRelaySettings.load(activity) != relay ||
                        RabiLinkRelaySettings.accountId(activity) != account) throw InterruptedException()
                    val response = transport().request(relay.baseUrl, relay.token, worker, method, path,
                        mapOf("accept" to "application/json"), ByteArray(0))
                    if (response.statusCode !in 200..299) throw RabiHttpException(response.statusCode, "History unavailable")
                    JSONObject(String(response.body, Charsets.UTF_8))
                } ?: return@runCatching null
                val encoded = JSONObject()
                for ((id, update) in updates) encoded.put(id, JSONObject()
                    .put("items", JSONArray(update.items)).put("running", update.running))
                Page(encoded.toString(), updates[last.id]?.running == true)
            }
            main.post {
                if (revision != ticket || !enabled || view !== thread) return@post
                job = null
                if (RabiLinkRelaySettings.load(activity) != relay || RabiLinkRelaySettings.accountId(activity) != account) return@post
                val page = result.getOrNull()
                if (page == null) {
                    unavailable(if (result.isFailure) "暂时无法读取进展" else "此角色暂无可查看进展的会话")
                    return@post
                }
                notice.visibility = View.GONE
                delay = if (cached == page) (delay * 2).coerceAtMost(12000L) else 3000L
                cached = page
                view.showRoleProgress(scope, page.json)
                if (page.running || recentQuestion) main.postDelayed(poll, delay)
            }
        }
    }
}
