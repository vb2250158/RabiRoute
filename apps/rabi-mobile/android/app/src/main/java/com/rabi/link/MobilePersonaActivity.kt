package com.rabi.link

import android.app.Activity
import android.app.AlertDialog
import android.os.Bundle
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import kotlinx.coroutines.*

/** Draw the phone UI before resolving a remote computer. No browser or remote shell on entry. */
internal class MobilePersonaActivity : Activity() {
    lateinit var section: RabiPersonaPage
        private set
    lateinit var roleId: String
        private set
    val rolePath get() = "/api/roles/" + MobilePersonaCatalog.segment(roleId)
    lateinit var client: MobilePageClient
        private set
    lateinit var body: LinearLayout
        private set
    var dirty = false
    private lateinit var progress: ProgressBar
    private lateinit var message: TextView
    private lateinit var retry: View
    private lateinit var reload: View
    private lateinit var web: View
    private lateinit var scroll: ScrollView
    private lateinit var pane: FrameLayout
    private val jobs = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var reading: Job? = null
    private var writing = false
    private var epoch = 0
    private var retryRead: (() -> Unit)? = null
    private var advancedOpen = false
    private var released = false

    private fun loadSection() {
        when (section) {
            RabiPersonaPage.PROFILE, RabiPersonaPage.PRIMARY_AGENT, RabiPersonaPage.EXPRESSION,
            RabiPersonaPage.MESSAGES -> MobilePersonaEditor(this).load()
            RabiPersonaPage.SKILLS, RabiPersonaPage.SHORTCUTS, RabiPersonaPage.AUTOMATION,
            RabiPersonaPage.APPEARANCE -> MobilePersonaLibrary(this).load()
            RabiPersonaPage.AGENT_SERVICES -> finish()
        }
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val relay = RabiLinkRelaySettings.load(this)
        val worker = intent.getStringExtra("worker").orEmpty()
        roleId = intent.getStringExtra("role").orEmpty()
        val requested = intent.getStringExtra("page")
        val selected = RabiPersonaPage.entries.singleOrNull { it.name == requested }
        if (selected == null || selected == RabiPersonaPage.AGENT_SERVICES || roleId.isBlank() || worker.isBlank()) {
            finish()
            return
        }
        section = selected
        client = MobilePageClient(this, relay, worker, intent.getStringExtra("workerGuid").orEmpty(),
            intent.getStringExtra("scope").orEmpty())
        if (!client.current()) return finish()
        val width = if (resources.configuration.screenWidthDp > 560) dp(560) else -1
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(toolbar())
            addView(RabiMobileUi.insetDivider(context, 0, 0), LinearLayout.LayoutParams(-1, 1))
            progress = ProgressBar(context, null, android.R.attr.progressBarStyleHorizontal).apply {
                isIndeterminate = true
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }
            addView(progress, LinearLayout.LayoutParams(-1, dp(3)))
            message = RabiMobileUi.note(context, "").apply {
                accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
                setPadding(dp(16), dp(8), dp(16), dp(8))
                visibility = View.GONE
            }
            addView(message)
            retry = RabiMobileUi.compactAction(context, "重新读取") { retryRead?.invoke() }.apply { visibility = View.GONE }
            addView(retry, LinearLayout.LayoutParams(-2, dp(48)).apply { marginStart = dp(8) })
            body = LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(16), dp(12), dp(16), dp(24))
            }
            scroll = ScrollView(context).apply {
                isFillViewport = true
                addView(body)
            }
            pane = FrameLayout(context).apply { addView(scroll) }
            addView(pane, LinearLayout.LayoutParams(-1, 0, 1f))
        }
        setContentView(FrameLayout(this).apply {
            setBackgroundColor(RabiMobileUi.background)
            addView(content, FrameLayout.LayoutParams(width, -1, Gravity.CENTER_HORIZONTAL))
        })
        loadSection()
    }

    private fun toolbar() = LinearLayout(this).apply {
        gravity = Gravity.CENTER_VERTICAL
        setBackgroundColor(RabiMobileUi.surface)
        setPadding(dp(4), dp(5), dp(4), dp(5))
        addView(RabiMobileUi.iconAction(context, R.drawable.ic_ui_back, "返回角色配置") { onBackPressed() })
        addView(LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            addView(RabiMobileUi.title(context, section.label, 17f).singleLine())
            addView(RabiMobileUi.note(context, intent.getStringExtra("subtitle").orEmpty()).singleLine().apply {
                setPadding(0, dp(2), 0, 0)
            })
        }, LinearLayout.LayoutParams(0, -2, 1f))
        reload = RabiMobileUi.iconAction(context, R.drawable.ic_ui_refresh, "刷新") {
            confirmDiscard { loadSection() }
        }
        addView(reload)
        web = RabiMobileUi.iconAction(context, R.drawable.ic_ui_more, "更多操作") {
            AlertDialog.Builder(context).setItems(arrayOf("网页版高级配置（需联网）")) { _, _ ->
                advanced()
            }.setNegativeButton("取消", null).show()
        }
        addView(web)
    }

    private fun TextView.singleLine() = apply {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
    }

    override fun onResume() {
        super.onResume()
        if (::client.isInitialized && !client.current()) finish()
    }

    override fun onBackPressed() {
        if (writing) {
            AlertDialog.Builder(this).setMessage("电脑正在处理修改。离开后可重新打开查看结果。")
                .setPositiveButton("离开") { _, _ -> finish() }.setNegativeButton("继续等待", null).show()
        } else confirmDiscard { finish() }
    }

    private fun confirmDiscard(action: () -> Unit) {
        if (!dirty) return action()
        AlertDialog.Builder(this).setMessage("还有未保存的修改，要放弃吗？")
            .setPositiveButton("放弃修改") { _, _ -> dirty = false; action() }
            .setNegativeButton("继续编辑", null).show()
    }

    /** Complex plugin-defined controls stay available only on an explicit request. */
    fun advanced() {
        if (writing || advancedOpen) return
        val base = RabiPersonaWebTarget.relayOrigin(client.relay.baseUrl)
            ?: return notice("请在连接设置中使用 HTTPS 地址。", true)
        inspect({ client.computer() }) { pc ->
            RabiPersonaWebActivity.open(this, base, client.relay, pc.id, roleId, section,
                ADVANCED_REQUEST, pc.guid)
            advancedOpen = true
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: android.content.Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == ADVANCED_REQUEST) {
            advancedOpen = false
            setResult(RESULT_OK)
            if (client.current() && !dirty) loadSection()
        }
    }

    fun card(): LinearLayout = RabiMobileUi.card(this).also {
        body.addView(it, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(12) })
    }

    fun showList(view: View) {
        pane.removeAllViews()
        pane.addView(view)
    }

    private fun clearContent() {
        body.removeAllViews()
        if (scroll.parent == null) showList(scroll)
        scroll.scrollTo(0, 0)
    }

    fun dp(value: Int) = RabiMobileUi.dp(this, value)

    fun notice(message: String, error: Boolean = false) {
        this.message.text = message
        this.message.setTextColor(if (error) RabiMobileUi.error else RabiMobileUi.muted)
        this.message.visibility = if (message.isBlank()) View.GONE else View.VISIBLE
    }

    fun <T> read(task: () -> T, render: (T) -> Unit) = submit(task, render, replace = true, mutation = false)
    fun <T> inspect(task: () -> T, render: (T) -> Unit) = submit(task, render, replace = false, mutation = false)
    fun <T> write(task: () -> T, done: (T) -> Unit) = submit(task, done, replace = false, mutation = true)
    fun <T> execute(task: () -> T, done: (T) -> Unit) =
        submit(task, done, replace = false, mutation = true, label = "正在执行快捷操作…")

    private fun busy(value: Boolean) {
        progress.visibility = if (value) View.VISIBLE else View.INVISIBLE
        reload.isEnabled = !value
        web.isEnabled = !writing
        retry.visibility = if (!value && retryRead != null) View.VISIBLE else View.GONE
    }

    private fun <T> submit(task: () -> T, render: (T) -> Unit, replace: Boolean, mutation: Boolean,
                           label: String = "正在保存…") {
        if (writing || isFinishing || released) return
        val editing = dirty
        val generation = ++epoch
        reading?.cancel()
        writing = mutation
        retryRead = null
        busy(true)
        notice(if (mutation) label else if (scroll.parent != null && body.childCount == 0) "正在读取…" else "")
        val job = jobs.launch {
            try {
                val result = withContext(Dispatchers.IO) { task() }
                if (generation != epoch || isFinishing || isDestroyed) return@launch
                if (!client.current()) return@launch finish()
                writing = false
                notice("")
                if (replace) {
                    if (!editing && dirty) {
                        notice("已保留刚才的修改。保存前可核对电脑内容。")
                        return@launch
                    }
                    clearContent()
                }
                render(result)
            } catch (error: CancellationException) {
                if (!client.current() && !isDestroyed) finish()
                throw error
            } catch (error: Exception) {
                if (generation != epoch || isFinishing || isDestroyed) return@launch
                if (!client.current()) return@launch finish()
                val known = error as? MobilePageFailure
                val invalidate = known?.status in listOf(401, 403) || known?.targetChanged == true
                if (invalidate) {
                    clearContent()
                    dirty = false
                }
                notice(known?.message ?: if (mutation) "保存结果待确认，请重新读取核对。"
                    else "暂时无法读取，请检查电脑连接。", true)
                if (invalidate) retryRead = ::loadSection
                else if (!mutation) retryRead = { submit(task, render, replace, false) }
            } finally {
                if (generation == epoch) {
                    writing = false
                    if (!isDestroyed) busy(false)
                }
                if (released && mutation) client.close()
            }
        }
        reading = job.takeUnless { mutation }
    }

    override fun onDestroy() {
        released = true
        epoch++
        jobs.cancel()
        if (::client.isInitialized && !writing) client.close()
        super.onDestroy()
    }

    companion object {
        private const val ADVANCED_REQUEST = 715
    }
}
