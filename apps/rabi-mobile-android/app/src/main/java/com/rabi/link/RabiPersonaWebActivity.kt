package com.rabi.link

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.view.Gravity
import android.view.View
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
import org.json.JSONArray
import java.net.URI

internal class RabiPersonaWebTarget(
    val origin: Uri,
    val username: String,
    val workerId: String,
    val roleId: String,
    val page: RabiPersonaPage,
) {
    private val owner = origin.buildUpon().appendPath("manage").appendPath(username).build()
    private val computer = owner.buildUpon().appendPath(workerId).build()
    private val roleSettings = "/roles/${Uri.encode(roleId)}/config"
    val settings: Uri = computer.buildUpon().appendEncodedPath("")
        .encodedFragment(roleSettings + (page.tab?.let { "?tab=$it" } ?: "")).build()

    fun includes(url: Uri): Boolean = url.scheme == origin.scheme && url.host.equals(origin.host, ignoreCase = true) &&
        url.userInfo == null && effectivePort(url) == effectivePort(origin) && url.pathSegments.firstOrNull() == "manage"

    fun isOwnerConsole(url: Uri): Boolean = includes(url) && url.pathSegments == owner.pathSegments

    fun isComputerPage(url: Uri): Boolean = includes(url) && url.pathSegments.take(3) == computer.pathSegments

    fun isRoleSettings(url: Uri): Boolean = isComputerPage(url) && url.encodedFragment?.substringBefore('?') == roleSettings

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

/** Hosts the existing Relay management session and PC WebGUI, with no mobile token in the web context. */
class RabiPersonaWebActivity : Activity() {
    private lateinit var browser: WebView
    private lateinit var target: RabiPersonaWebTarget
    private lateinit var progress: ProgressBar
    private lateinit var message: TextView
    private lateinit var reopen: View
    private var pendingFile: ValueCallback<Array<Uri>>? = null
    private var awaitingLogin = false
    private var triedResume = false
    private var requestedSectionApplied = false

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val base = RabiPersonaWebTarget.relayOrigin(intent.getStringExtra("origin").orEmpty())
        val username = intent.getStringExtra("username").orEmpty()
        val worker = intent.getStringExtra("worker").orEmpty()
        val role = intent.getStringExtra("role").orEmpty()
        val page = RabiPersonaPage.entries.find { it.name == intent.getStringExtra("page") } ?: RabiPersonaPage.PROFILE
        if (base == null || username.isBlank() || worker.isBlank() || role.isBlank()) {
            finish()
            return
        }
        target = RabiPersonaWebTarget(base, username, worker, role, page)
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
            setBackgroundColor(RabiMobileUi.background)
            webViewClient = client()
            webChromeClient = fileChooser()
        }
        reopen = RabiMobileUi.compactAction(this, "重新打开") { openSettings() }.apply { visibility = View.GONE }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(RabiMobileUi.surface)
            addView(LinearLayout(this@RabiPersonaWebActivity).apply {
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(8), 0, dp(8), 0)
                addView(RabiMobileUi.iconAction(this@RabiPersonaWebActivity, R.drawable.ic_ui_back, "返回角色配置") { goBack() },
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
        if (state == null || browser.restoreState(state) == null) openSettings()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        if (::browser.isInitialized) browser.saveState(outState)
        super.onSaveInstanceState(outState)
    }

    private fun client() = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame || target.includes(request.url)) return false
            if (request.hasGesture() && request.url.scheme in listOf("http", "https")) {
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
            }
            return true
        }

        override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
            val current = Uri.parse(url)
            progress.visibility = View.VISIBLE
            if (target.isComputerPage(current)) setMessage("")
            if (target.includes(current) && current.pathSegments.size < 3) {
                awaitingLogin = true
                setMessage("请登录连接该角色的 RabiLink 账号「${target.username}」。登录后会打开角色配置。")
            }
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            resumeAfterLogin(view, url)
        }

        override fun onPageFinished(view: WebView, url: String) {
            progress.visibility = View.INVISIBLE
            resumeAfterLogin(view, url)
            applyRequestedSection(view, Uri.parse(url))
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) showLoadError()
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
            if (request.isForMainFrame && response.statusCode >= 400) showLoadError()
        }
    }

    private fun resumeAfterLogin(view: WebView, url: String) {
        if (!awaitingLogin || triedResume || !target.isOwnerConsole(Uri.parse(url))) return
        triedResume = true
        awaitingLogin = false
        view.post {
            if (!isDestroyed && !isFinishing && target.isOwnerConsole(Uri.parse(view.url.orEmpty()))) {
                view.loadUrl(target.settings.toString())
            }
        }
    }

    private fun openSettings() {
        awaitingLogin = false
        triedResume = false
        requestedSectionApplied = false
        browser.loadUrl(target.settings.toString())
    }

    private fun applyRequestedSection(view: WebView, url: Uri) {
        if (requestedSectionApplied || !target.isRoleSettings(url)) return
        val page = target.page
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
            page.legacyLabels.isNotEmpty() -> """
                const labels = ${JSONArray(listOf(page.label, *page.legacyLabels))}.map(label => label.toLowerCase());
                const tab = [...document.querySelectorAll('.persona-page-tabs [role="tab"]')]
                    .find(element => labels.includes(element.textContent.trim().toLowerCase()));
                if (!tab || tab.disabled || tab.getAttribute('aria-disabled') === 'true') return false;
                if (tab.getAttribute('aria-selected') !== 'true') tab.click();
                return true;
            """.trimIndent()
            else -> return
        }
        requestedSectionApplied = true
        // Older PC pages deep-link only some tabs. Drive the existing visible tab once as the page mounts.
        view.evaluateJavascript("""
            (() => {
                const address = location.hash.split('?')[0];
                const select = () => { $select };
                if (select()) return;
                const observer = new MutationObserver(() => {
                    if (location.hash.split('?')[0] !== address || select()) observer.disconnect();
                });
                observer.observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled']});
                setTimeout(() => observer.disconnect(), 30000);
            })()
        """.trimIndent(), null)
    }

    private fun showLoadError() {
        progress.visibility = View.INVISIBLE
        setMessage("暂时无法加载角色配置，请检查角色所在的电脑。")
    }

    private fun setMessage(text: String) {
        message.text = text
        message.visibility = if (text.isBlank()) View.GONE else View.VISIBLE
        reopen.visibility = message.visibility
    }

    private fun fileChooser() = object : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            if (!target.isComputerPage(Uri.parse(view.url.orEmpty())) ||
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
        val selected = items?.takeIf { target.isComputerPage(Uri.parse(browser.url.orEmpty())) &&
            it.all { uri -> DocumentsContract.isDocumentUri(this, uri) } }
        callback.onReceiveValue(selected)
    }

    override fun onBackPressed() = goBack()

    private fun goBack() {
        val history = browser.copyBackForwardList()
        val prior = history.currentIndex - 1
        if (prior >= 0 && target.isComputerPage(Uri.parse(history.getItemAtIndex(prior).url))) browser.goBack()
        else finish()
    }

    override fun onDestroy() {
        pendingFile?.onReceiveValue(null)
        pendingFile = null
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

        internal fun open(activity: Activity, target: RabiPersonaWebTarget, requestCode: Int) {
            activity.startActivityForResult(Intent(activity, RabiPersonaWebActivity::class.java).apply {
                putExtra("origin", target.origin.toString())
                putExtra("username", target.username)
                putExtra("worker", target.workerId)
                putExtra("role", target.roleId)
                putExtra("page", target.page.name)
            }, requestCode)
        }
    }
}
