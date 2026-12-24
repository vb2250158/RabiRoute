package com.rabi.link

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.text.TextUtils
import android.view.Gravity
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import com.rabi.link.RabiMobileUi as Ui
import com.rabiroute.sdk.RabiLinkPc
import kotlinx.coroutines.*

/** No Web session, page assets or adapter scans are needed to present either native tool. */
class MobileAgentToolsActivity : Activity() {
    internal lateinit var client: MobilePageClient
        private set
    internal lateinit var computerName: String
        private set
    internal val jobs = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var page: MobileAgentToolsPage
    private lateinit var destination: MobileAgentDestination
    private var foreground = false
    private var openingWeb = false
    private var reloadAfterWeb = false

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val tab = intent.getStringExtra("tab")
        val id = intent.getStringExtra("worker").orEmpty()
        val guid = intent.getStringExtra("workerGuid").orEmpty()
        if ((tab != "agents" && tab != "usage") || id.isBlank() || guid.isBlank()) {
            finish()
            return
        }
        destination = MobileAgentDestination(tab)
        client = MobilePageClient(this, RabiLinkRelaySettings.load(this), id, guid, intent.getStringExtra("scope").orEmpty())
        if (!client.current()) {
            finish()
            return
        }
        computerName = intent.getStringExtra("computer").orEmpty().ifBlank { "所选电脑" }
        page = if (tab == "agents") MobileAgentToolsAgents(this, state) else MobileAgentToolsStatistics(this, state)
        setContentView(FrameLayout(this).apply {
            setBackgroundColor(Ui.background)
            addView(page, FrameLayout.LayoutParams(
                minOf(resources.displayMetrics.widthPixels, Ui.dp(this@MobileAgentToolsActivity, 720)),
                ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER_HORIZONTAL))
        })
    }

    override fun onStart() {
        super.onStart()
        foreground = true
        if (!::page.isInitialized || !client.current()) { finish(); return }
        page.start(reloadAfterWeb)
        reloadAfterWeb = false
    }

    override fun onStop() {
        foreground = false
        if (::page.isInitialized) page.stop()
        super.onStop()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        if (::page.isInitialized) page.save(outState)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        jobs.cancel()
        if (::client.isInitialized) client.close()
        super.onDestroy()
    }

    internal fun current(): Boolean {
        if (!foreground || isFinishing || isDestroyed) return false
        if (client.current()) return true
        finish()
        return false
    }

    internal fun notifyUser(message: String) {
        if (current()) Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
    }

    /** Only reached from a deliberately chosen, labelled advanced action. */
    internal fun openAdvanced() {
        if (openingWeb || !current()) return
        val origin = RabiPersonaWebTarget.relayOrigin(client.relay.baseUrl)
            ?: return notifyUser("此连接暂不支持网页版。")
        openingWeb = true
        try {
            RabiPersonaWebActivity.open(this, origin, client.relay, client.workerId, "",
                RabiPersonaPage.AGENT_SERVICES, WEB_REQUEST, client.workerGuid, destination)
        } catch (_: Exception) {
            openingWeb = false
            notifyUser("暂时无法打开网页版。")
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == WEB_REQUEST) {
            openingWeb = false
            reloadAfterWeb = true
        } else if (::page.isInitialized && client.current()) {
            (page as? MobileAgentToolsStatistics)?.exportResult(requestCode, resultCode, data)
        }
    }

    companion object {
        private const val WEB_REQUEST = 810
        internal fun intent(context: Context, relay: RabiLinkRelayConfig, pc: RabiLinkPc,
                            destination: MobileAgentDestination, days: Int): Intent =
            Intent(context, MobileAgentToolsActivity::class.java)
                .putExtra("scope", RabiComputerDirectoryCache.scope(context, relay))
                .putExtra("worker", pc.id).putExtra("workerGuid", pc.guid)
                .putExtra("computer", pc.name).putExtra("tab", destination.tab).putExtra("days", days)
    }
}

internal abstract class MobileAgentToolsPage(
    protected val host: MobileAgentToolsActivity, title: String, advancedLabel: String
) : LinearLayout(host) {
    protected val client get() = host.client
    protected fun dp(value: Int) = Ui.dp(host, value)
    protected fun row() = LinearLayout(host).apply { orientation = HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
    protected fun column() = LinearLayout(host).apply { orientation = VERTICAL }
    protected fun flexible() = LayoutParams(0, -2, 1f)
    protected fun block(top: Int = 0) = LayoutParams(-1, -2).apply { topMargin = dp(top) }
    protected fun TextView.singleLineLabel() { maxLines = 1; ellipsize = TextUtils.TruncateAt.END }
    protected val content = column()
    protected val scroll = ScrollView(host)
    protected val status = Ui.note(host, "").apply {
        accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
        setPadding(0, dp(6), 0, dp(6))
    }
    private val progress = RabiMotion.inlineProgress(host)
    private val refresh = Ui.iconAction(host, R.drawable.ic_ui_refresh, "刷新") { reload(true) }
    private var reader: Job? = null
    private var needsRead = true
    private var sheet: AlertDialog? = null

    init {
        orientation = VERTICAL
        val size = dp(RabiLayoutTokens.COMFORTABLE_TARGET.toInt())
        addView(row().apply {
            setPadding(dp(4), dp(4), dp(4), dp(4))
            addView(Ui.iconAction(host, R.drawable.ic_ui_back, "返回 Agent 服务") { host.finish() }, size, size)
            addView(column().apply {
                addView(Ui.title(host, title).apply { singleLineLabel() })
                addView(Ui.note(host, host.computerName).apply { singleLineLabel(); setPadding(0, 0, 0, 0) })
            }, flexible())
            addView(FrameLayout(host).apply {
                addView(refresh, FrameLayout.LayoutParams(-1, -1))
                addView(progress, FrameLayout.LayoutParams(dp(24), dp(24), Gravity.CENTER))
            }, size, size)
            addView(Ui.iconAction(host, R.drawable.ic_ui_more, "更多操作") {
                sheet = AlertDialog.Builder(host).setItems(arrayOf(advancedLabel + "（需联网）")) { _, _ ->
                    host.openAdvanced()
                }.setNegativeButton("取消", null).show()
            }, size, size)
        })
        addView(Ui.insetDivider(host, 0, 0))
        scroll.addView(content, FrameLayout.LayoutParams(-1, -2))
        content.setPadding(dp(16), dp(12), dp(16), dp(20))
        addView(scroll, LayoutParams(-1, 0, 1f))
        busy(false)
    }

    open fun start(force: Boolean) {
        if (needsRead || force) {
            needsRead = false
            reload(false)
        }
    }

    open fun stop() {
        sheet?.dismiss()
        sheet = null
        if (reader?.isActive == true) needsRead = true
        reader?.cancel()
        busy(false)
    }

    abstract fun save(state: Bundle)
    protected abstract fun reload(force: Boolean)
    protected abstract fun failed(error: Exception)

    protected fun note(text: String, warning: Boolean = false) {
        status.text = text
        status.setTextColor(if (warning) Ui.warning else Ui.muted)
        status.visibility = if (text.isEmpty()) GONE else VISIBLE
    }

    private fun busy(value: Boolean) {
        progress.visibility = if (value) VISIBLE else GONE
        refresh.visibility = if (value) GONE else VISIBLE
    }

    protected fun read(work: suspend () -> Unit) {
        if (!host.current()) return
        reader?.cancel()
        reader = host.jobs.launch {
            busy(true)
            try { work() }
            catch (error: CancellationException) {
                if (isActive && host.current()) failed(error)
                throw error
            }
            catch (error: Exception) { if (isActive && host.current()) failed(error) }
            finally { if (isActive) busy(false) }
        }
    }

    protected fun errorLabel(error: Exception) = when (error) {
        is MobilePageFailure -> error.message ?: "读取失败，请刷新重试。"
        is UnsupportedOperationException -> "电脑版本暂未提供这项检查。"
        else -> "暂时无法读取，请刷新重试。"
    }

    protected fun <T> choose(title: String, entries: List<Pair<T, String>>, accept: (T) -> Unit) {
        sheet = mobilePageChoice(host, title, entries, accept)
    }
}
