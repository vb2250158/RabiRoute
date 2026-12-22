package com.rabi.link

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import com.rabi.link.modules.rokid.GlassCardInstaller
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiRouteSdk
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.net.URI
import java.security.MessageDigest
import kotlin.concurrent.thread

internal class RabiPersonaWebTarget(
    private val origin: Uri,
    val path: String,
    roleId: String,
    val page: RabiPersonaPage,
    agent: MobileAgentDestination = MobileAgentDestination(),
) {
    val root: Uri = origin.buildUpon().encodedPath(path).build()
    val roleSettings = "/roles/${Uri.encode(roleId)}/config"
    val settings: Uri = root.buildUpon()
        .encodedFragment(if (page == RabiPersonaPage.AGENT_SERVICES) agent.fragment
            else roleSettings + (page.tab?.let { "?tab=$it" } ?: "")).build()

    fun includes(url: Uri): Boolean = url.scheme == origin.scheme && url.host.equals(origin.host, ignoreCase = true) &&
        url.userInfo == null && effectivePort(url) == effectivePort(origin) && url.encodedPath?.startsWith(path) == true &&
        url.pathSegments.none { it == "." || it == ".." }

    fun isRoleSettings(url: Uri): Boolean = includes(url) && url.encodedPath == path &&
        url.encodedFragment?.substringBefore('?') == roleSettings

    fun allowsFileSelection(url: Uri): Boolean = if (page == RabiPersonaPage.AGENT_SERVICES) {
        includes(url) && url.encodedPath == path &&
            url.encodedFragment?.substringBefore('?')?.matches(Regex("/roles/[^/]+/agent-sessions")) == true
    } else isRoleSettings(url)

    private fun effectivePort(url: Uri): Int = if (url.port != -1) url.port else if (url.scheme == "https") 443 else 80

    companion object {
        fun relayOrigin(address: String): Uri? {
            val url = runCatching { URI(address.trim()) }.getOrNull() ?: return null
            if (url.host.isNullOrBlank() || url.rawUserInfo != null || url.rawQuery != null || url.rawFragment != null ||
                url.rawPath.orEmpty().trim('/').isNotEmpty()) return null
            if (url.scheme != "https" && !(url.scheme == "http" && url.host in setOf("localhost", "127.0.0.1", "[::1]"))) return null
            return Uri.Builder().scheme(url.scheme).encodedAuthority(url.rawAuthority).build()
        }
    }
}

/** Opens the PC WebGUI through the currently authenticated app connection. */
class RabiPersonaWebActivity : Activity() {
    private lateinit var browser: WebView
    private lateinit var relay: RabiLinkRelayConfig
    private lateinit var origin: Uri
    private lateinit var workerId: String
    private var workerGuid: String? = null
    private lateinit var accountId: String
    private lateinit var roleId: String
    private lateinit var page: RabiPersonaPage
    @Volatile private var target: RabiPersonaWebTarget? = null
    private lateinit var progress: ProgressBar
    private lateinit var message: TextView
    private lateinit var reopen: View
    private var pendingFile: ValueCallback<Array<Uri>>? = null
    private var opening = false
    private var userInteractedWithPage = false
    private var agentDestination = MobileAgentDestination()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        relay = RabiLinkRelaySettings.load(this)
        accountId = RabiLinkRelaySettings.accountId(this)
        val base = RabiPersonaWebTarget.relayOrigin(intent.getStringExtra("origin").orEmpty())
        workerId = intent.getStringExtra("worker").orEmpty()
        workerGuid = intent.getStringExtra("workerGuid")
        roleId = intent.getStringExtra("role").orEmpty()
        page = RabiPersonaPage.entries.find { it.name == intent.getStringExtra("page") } ?: RabiPersonaPage.PROFILE
        if (page == RabiPersonaPage.AGENT_SERVICES) {
            agentDestination = runCatching {
                MobileAgentDestination(intent.getStringExtra("agentTab").orEmpty(),
                    intent.getStringExtra("sessionSource").orEmpty(), intent.getStringExtra("thread").orEmpty())
            }.getOrElse { finish(); return }
        }
        if (base == null || !relay.configured || base != RabiPersonaWebTarget.relayOrigin(relay.baseUrl) ||
            workerId.isBlank() || (if (page == RabiPersonaPage.AGENT_SERVICES) workerGuid.isNullOrBlank() else roleId.isBlank()) ||
            !MessageDigest.isEqual(connectionProof(relay, accountId), intent.getByteArrayExtra("connection") ?: ByteArray(0))) {
            finish()
            return
        }
        origin = base
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = true
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        message = RabiMobileUi.note(this, "").apply {
            visibility = View.GONE
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            setPadding(dp(16), dp(6), dp(16), dp(8))
        }
        browser = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
            setBackgroundColor(RabiMobileUi.background)
            webViewClient = client()
            webChromeClient = fileChooser()
            setOnTouchListener { _, event ->
                if (event.actionMasked == MotionEvent.ACTION_DOWN) userInteractedWithPage = true
                false
            }
        }
        reopen = RabiMobileUi.compactAction(this, "重新打开") { openSettings() }.apply { visibility = View.GONE }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(RabiMobileUi.surface)
            addView(LinearLayout(this@RabiPersonaWebActivity).apply {
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(8), 0, dp(8), 0)
                addView(RabiMobileUi.iconAction(this@RabiPersonaWebActivity, R.drawable.ic_ui_back,
                    if (page == RabiPersonaPage.AGENT_SERVICES) "返回 Agent 服务" else "返回角色配置") {
                    if (page == RabiPersonaPage.AGENT_SERVICES) finish() else goBack()
                },
                    LinearLayout.LayoutParams(dp(48), dp(48)))
                addView(RabiMobileUi.title(this@RabiPersonaWebActivity, page.label, 17f).apply {
                    maxLines = 1
                    ellipsize = android.text.TextUtils.TruncateAt.END
                }, LinearLayout.LayoutParams(0, -2, 1f))
                addView(reopen, LinearLayout.LayoutParams(-2, dp(48)))
            })
            addView(progress, LinearLayout.LayoutParams(-1, dp(3)))
            addView(message)
            addView(browser, LinearLayout.LayoutParams(-1, 0, 1f))
        })
        openSettings()
    }

    override fun onResume() {
        super.onResume()
        if (::browser.isInitialized && !currentConnection()) finish()
    }

    private fun client() = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (request.url.toString() == AgentGlassCardPreview.ACTION) {
                if (request.isForMainFrame && request.hasGesture()) previewGlassCard(view)
                return true
            }
            if (target?.includes(request.url) == true) return false
            if (request.isForMainFrame && request.hasGesture() && request.url.scheme in listOf("http", "https")) {
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
            }
            return true
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            if (target?.includes(request.url) == true || request.url.scheme in listOf("data", "blob")) return null
            return WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(byteArrayOf()))
        }

        override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
            if (target?.includes(Uri.parse(url)) == true) {
                progress.visibility = View.VISIBLE
                setMessage("")
            }
        }

        override fun onPageFinished(view: WebView, url: String) {
            val current = target ?: return
            val location = Uri.parse(url)
            if (!current.includes(location)) return
            progress.visibility = View.INVISIBLE
            if (current.page == RabiPersonaPage.AGENT_SERVICES && location.encodedPath == current.path)
                view.evaluateJavascript(AgentGlassCardPreview.script, null)
            applyRequestedSection(current)
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) showLoadError()
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
            if (target?.includes(request.url) != true) return
            if (response.responseHeaders?.entries?.any {
                    it.key.equals("x-rabilink-mobile-session", ignoreCase = true) && it.value == "expired"
                } == true) {
                closeSession()
                showLoadError("本次会话已结束，可用手机当前连接重新打开。")
            } else if (request.isForMainFrame && response.statusCode >= 400) showLoadError()
        }
    }

    private fun previewGlassCard(view: WebView) {
        val current = target ?: return
        val location = Uri.parse(view.url ?: return)
        if (current.page != RabiPersonaPage.AGENT_SERVICES || !current.includes(location) ||
            location.encodedPath != current.path || !AgentGlassCardPreview.isSession(location.encodedFragment)) return
        view.evaluateJavascript("window.rabiTakeGlassCard?.()") { result ->
            if (isDestroyed || isFinishing || target !== current || view.url != location.toString() || !currentConnection())
                return@evaluateJavascript
            val raw = AgentGlassCardPreview.decode(result)
            if (raw != null) GlassCardInstaller.show(this, raw)
            else Toast.makeText(this, "组件内容已变化，请重新点预览。", Toast.LENGTH_SHORT).show()
        }
    }

    private fun openSettings() {
        if (opening) return
        if (!currentConnection()) {
            finish()
            return
        }
        opening = true
        userInteractedWithPage = false
        browser.stopLoading()
        closeSession()
        browser.visibility = View.INVISIBLE
        setMessage("")
        progress.visibility = View.VISIBLE
        thread(name = "mobile-settings-session") {
            val result = runCatching {
                val session = RabiRouteSdk().openMobileSettingsSession(origin.toString(), relay.token, workerId, workerGuid)
                val path = session.getString("path")
                val secret = session.getString("secret")
                require(Regex("/mobile-settings/[A-Za-z0-9_-]{22}/").matches(path) &&
                    Regex("[A-Za-z0-9_-]{43}").matches(secret))
                RabiPersonaWebTarget(origin, path, roleId, page, agentDestination) to secret
            }
            runOnUiThread {
                if (isDestroyed || isFinishing) return@runOnUiThread
                if (!currentConnection()) {
                    finish()
                    return@runOnUiThread
                }
                result.fold({ (next, secret) ->
                    target = next
                    CookieManager.getInstance().setCookie(next.root.toString(), cookie(next, secret)) { accepted ->
                        if (target !== next || isDestroyed || isFinishing || !currentConnection()) {
                            CookieManager.getInstance().setCookie(next.root.toString(), cookie(next, "", "; Max-Age=0"))
                            if (!isDestroyed && !isFinishing && !currentConnection()) finish()
                            return@setCookie
                        }
                        opening = false
                        if (!accepted) showLoadError()
                        else {
                            browser.visibility = View.VISIBLE
                            browser.loadUrl(next.settings.toString())
                        }
                    }
                }, { error ->
                    opening = false
                    showLoadError(when ((error as? RabiHttpException)?.statusCode) {
                        401 -> "当前手机连接无法验证，请检查应用连接后重试。"
                        404 -> "所选电脑暂时不可用，请检查电脑连接。"
                        409 -> "所选电脑已变化，请返回电脑列表刷新后重试。"
                        else -> LOAD_ERROR
                    })
                })
            }
        }
    }

    private fun closeSession() {
        val current = target ?: return
        target = null
        CookieManager.getInstance().setCookie(current.root.toString(), cookie(current, "", "; Max-Age=0"), null)
    }

    private fun currentConnection() = RabiLinkRelaySettings.load(this) == relay &&
        RabiLinkRelaySettings.accountId(this) == accountId

    private fun applyRequestedSection(current: RabiPersonaWebTarget) {
        if (page == RabiPersonaPage.PROFILE || page == RabiPersonaPage.AGENT_SERVICES || userInteractedWithPage) return
        val select = when {
            page == RabiPersonaPage.PRIMARY_AGENT -> """
                const labels = ['主控 Agent', 'Primary Agent', 'メイン Agent'];
                const label = [...document.querySelectorAll('.persona-config-shell label')]
                    .find(element => labels.includes(element.textContent.trim()));
                const field = document.querySelector('.persona-config-shell .primary-agent-profile .primary-agent-select')
                    || label?.closest('.v-input');
                const add = [...document.querySelectorAll('.persona-config-shell a')]
                    .find(element => element.textContent.trim() === '前往消息连接器添加 Agent');
                const target = field || add;
                if (!target) return false;
                target.scrollIntoView({block: 'center'});
                return true;
            """.trimIndent()
            else -> """
                const labels = ${JSONArray(listOf(page.label, *page.legacyLabels))}.map(label => label.toLowerCase());
                const tab = [...document.querySelectorAll('.persona-page-tabs [role="tab"]')]
                    .find(element => labels.includes(element.textContent.trim().toLowerCase()));
                if (!tab || tab.disabled || tab.getAttribute('aria-disabled') === 'true') return false;
                if (tab.getAttribute('aria-selected') === 'true') return true;
                if (lastTab !== tab) {
                    lastTab = tab;
                    tab.click();
                }
                return false;
            """.trimIndent()
        }
        val script = """
            (() => {
                const expected = ${JSONObject.quote("#" + current.roleSettings)};
                if (window.rabiMobileSectionObserver === expected) return;
                window.rabiMobileSectionObserver = expected;
                let lastTab = null;
                let updatePending = false;
                let stopped = false;
                function apply() {
                    if (location.hash.split('?')[0] !== expected) return false;
                    $select
                }
                function onChange() {
                    if (stopped || updatePending) return;
                    updatePending = true;
                    requestAnimationFrame(() => {
                        updatePending = false;
                        if (!stopped && apply()) stop();
                    });
                }
                function stop() {
                    stopped = true;
                    observer.disconnect();
                    clearTimeout(deadline);
                    window.removeEventListener('hashchange', onChange);
                    window.removeEventListener('pointerdown', stop, true);
                    window.removeEventListener('keydown', stop, true);
                }
                const observer = new MutationObserver(onChange);
                const deadline = setTimeout(stop, 75000);
                observer.observe(document.documentElement, {
                    childList: true, subtree: true, attributes: true,
                    attributeFilter: ['aria-selected', 'aria-disabled', 'disabled'],
                });
                window.addEventListener('hashchange', onChange);
                window.addEventListener('pointerdown', stop, true);
                window.addEventListener('keydown', stop, true);
                onChange();
            })()
        """.trimIndent()
        browser.evaluateJavascript(script, null)
    }

    private fun showLoadError(text: String = if (page == RabiPersonaPage.AGENT_SERVICES)
        "暂时无法加载 Agent 服务，请检查所选电脑的连接。" else LOAD_ERROR) {
        progress.visibility = View.INVISIBLE
        browser.visibility = View.INVISIBLE
        setMessage(text)
    }

    private fun setMessage(text: String) {
        message.text = text
        message.visibility = if (text.isBlank()) View.GONE else View.VISIBLE
        reopen.visibility = message.visibility
    }

    private fun fileChooser() = object : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            if (target?.allowsFileSelection(Uri.parse(view.url.orEmpty())) != true ||
                params.mode !in listOf(FileChooserParams.MODE_OPEN, FileChooserParams.MODE_OPEN_MULTIPLE)) return false
            pendingFile?.onReceiveValue(null)
            pendingFile = callback
            val types = params.acceptTypes.filter { it.contains('/') }.distinct()
            val picker = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = types.singleOrNull() ?: "*/*"
                if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
            }
            try {
                startActivityForResult(picker, PICK_FILE)
            } catch (_: ActivityNotFoundException) {
                pendingFile = null
                callback.onReceiveValue(null)
                Toast.makeText(this@RabiPersonaWebActivity, "找不到系统文件选择器。", Toast.LENGTH_SHORT).show()
            }
            return true
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != PICK_FILE) return
        val callback = pendingFile ?: return
        pendingFile = null
        val items = WebChromeClient.FileChooserParams.parseResult(resultCode, data)
        val selected = items?.takeIf { target?.allowsFileSelection(Uri.parse(browser.url.orEmpty())) == true &&
            it.all { uri -> DocumentsContract.isDocumentUri(this, uri) } }
        callback.onReceiveValue(selected)
    }

    override fun onBackPressed() = goBack()

    private fun goBack() {
        val history = browser.copyBackForwardList()
        val prior = history.currentIndex - 1
        if (prior >= 0 && target?.includes(Uri.parse(history.getItemAtIndex(prior).url)) == true) browser.goBack()
        else finish()
    }

    override fun onDestroy() {
        pendingFile?.onReceiveValue(null)
        pendingFile = null
        closeSession()
        if (::browser.isInitialized) {
            browser.stopLoading()
            (browser.parent as? LinearLayout)?.removeView(browser)
            browser.destroy()
        }
        super.onDestroy()
    }

    private fun dp(value: Int) = RabiMobileUi.dp(this, value)

    companion object {
        private const val PICK_FILE = 732
        private const val LOAD_ERROR = "暂时无法加载角色配置，请检查角色所在的电脑。"

        private fun cookie(target: RabiPersonaWebTarget, value: String, expiry: String = "") =
            "__Secure-rabilink_mobile_settings=$value; Path=${target.path}; HttpOnly; Secure; SameSite=Strict$expiry"

        private fun connectionProof(relay: RabiLinkRelayConfig, accountId: String): ByteArray =
            MessageDigest.getInstance("SHA-256").digest("${relay.token}\u0000$accountId".toByteArray(Charsets.UTF_8))

        internal fun open(activity: Activity, origin: Uri, relay: RabiLinkRelayConfig, workerId: String,
            roleId: String, page: RabiPersonaPage, requestCode: Int, workerGuid: String? = null,
            agent: MobileAgentDestination = MobileAgentDestination()) {
            activity.startActivityForResult(Intent(activity, RabiPersonaWebActivity::class.java).apply {
                putExtra("origin", origin.toString())
                putExtra("connection", connectionProof(relay, RabiLinkRelaySettings.accountId(activity)))
                putExtra("worker", workerId)
                putExtra("workerGuid", workerGuid)
                putExtra("role", roleId)
                putExtra("page", page.name)
                if (page == RabiPersonaPage.AGENT_SERVICES) {
                    putExtra("agentTab", agent.tab)
                    putExtra("sessionSource", agent.source)
                    putExtra("thread", agent.thread)
                }
            }, requestCode)
        }
    }
}
