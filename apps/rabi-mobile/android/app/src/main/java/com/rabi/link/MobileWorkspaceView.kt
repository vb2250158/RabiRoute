package com.rabi.link

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** Renders the bundled mobile workspace and forwards only structured UI actions. */
internal class MobileWorkspaceView(
    context: Context,
    private val surface: Surface,
    private val onAction: (JSONObject) -> Boolean,
) : WebView(context) {
    enum class Surface(val resource: String, val channel: String, val renderFunction: String) {
        WORKSPACE("mobile-home", "mobileWorkspace", "renderMobileHome"),
        THREAD("mobile-thread", "mobileThread", "renderMobileThread"),
        AGENT("mobile-agent-services", "mobileAgents", "renderAgentServices"),
        PHONE("phone-agent", "phoneAgent", "renderPhoneAgent"),
    }

    private val main = Handler(Looper.getMainLooper())
    private var loaded = false
    private var disposed = false
    private var snapshot: String? = null
    private var presentedSnapshot: String? = null
    private var roleProgress: String? = null
    val hasContent: Boolean get() = presentedSnapshot != null

    init {
        setBackgroundColor(Color.TRANSPARENT)
        settings.javaScriptEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.blockNetworkLoads = true
        addJavascriptInterface(WorkspaceBridge(), surface.channel)
        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

            override fun onPageFinished(view: WebView, url: String) {
                if (!disposed) {
                    loaded = true
                    presentedSnapshot = null
                    presentSnapshot()
                }
            }
        }
        val app = context.applicationContext
        val prepared = documents[surface]
        if (prepared != null) loadDocument(prepared)
        else loader.execute {
            val html = document(app, surface)
            // View.post waits for attachment. An idle, preloaded Agent page must finish before its first tap.
            main.post { if (!disposed) loadDocument(html) }
        }
    }

    private fun loadDocument(html: String) {
        loadDataWithBaseURL("https://appassets.androidplatform.net", html, "text/html", "UTF-8", null)
    }

    fun render(value: JSONObject) {
        if (disposed) return
        style(value)
        present(value.toString())
    }

    /** Capture theme on Main and encode a frozen model off Main. The caller owns cancellation. */
    suspend fun renderPrepared(value: JSONObject, prepare: (JSONObject) -> Unit, current: () -> Boolean) {
        if (disposed) return
        style(value)
        val encoded = withContext(Dispatchers.Default) {
            prepare(value)
            value.toString()
        }
        if (!disposed && current()) present(encoded)
    }

    private fun style(value: JSONObject) {
        if (surface == Surface.THREAD) value.put("chatFontSize", RabiMobileTheme.chatFontSize(context))
        value.put("dark", RabiMobileTheme.isDark())
        value.put("palette", JSONObject().apply {
            put("canvas", cssColor(RabiMobileUi.background))
            put("surface", cssColor(RabiMobileUi.surface))
            put("text", cssColor(RabiMobileUi.text))
            put("muted", cssColor(RabiMobileUi.muted))
            put("border", cssColor(RabiMobileUi.border))
            put("input", cssColor(RabiMobileUi.inputSurface))
            put("accent", cssColor(RabiMobileUi.secondary))
            put("error", cssColor(RabiMobileUi.error))
            put("incoming", cssColor(androidx.core.graphics.ColorUtils.blendARGB(RabiMobileUi.background, RabiMobileUi.border, .42f)))
            put("outgoing", cssColor(androidx.core.graphics.ColorUtils.blendARGB(RabiMobileUi.accentSurface, RabiMobileUi.accentBorder, .32f)))
        })
    }

    private fun present(encoded: String) {
        if (encoded == snapshot) return
        snapshot = encoded
        presentSnapshot()
    }

    // Keep progress outside the transcript. Toggling it must not encode the messages or reset the composer.
    fun showRoleProgress(scope: String, encoded: String?) {
        if (disposed || surface != Surface.THREAD || roleProgress == encoded) return
        roleProgress = encoded
        if (loaded && presentedSnapshot != null) {
            evaluateJavascript("window.updateRoleProgress?.(${JSONObject.quote(scope)},$encoded)", null)
        }
    }

    private fun presentSnapshot() {
        if (loaded && (isAttachedToWindow || surface == Surface.AGENT)) snapshot?.let { encoded ->
            if (encoded == presentedSnapshot) return
            presentedSnapshot = encoded
            val model = if (roleProgress == null) encoded else "Object.assign($encoded,{roleProgress:$roleProgress})"
            evaluateJavascript("window.${surface.renderFunction}($model)", null)
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        presentSnapshot()
    }

    fun release() {
        if (disposed) return
        disposed = true
        (parent as? ViewGroup)?.removeView(this)
        snapshot = null
        roleProgress = null
        presentedSnapshot = null
        main.removeCallbacksAndMessages(null)
        removeJavascriptInterface(surface.channel)
        stopLoading()
        destroy()
    }

    inner class WorkspaceBridge {
        @JavascriptInterface
        fun postMessage(value: String) {
            if (value.length > 100_000) return
            val message = runCatching { JSONObject(value) }.getOrNull() ?: return
            main.post {
                if (disposed || !isAttachedToWindow || onAction(message)) return@post
                val state = snapshot?.let { JSONObject(it) } ?: return@post
                state.put("allowSubmitAgain", true)
                if (message.optString("action") == "questionAnswer") {
                    state.put("rejectedQuestion", message.optString("id"))
                }
                evaluateJavascript("window.${surface.renderFunction}($state)", null)
            }
        }
    }

    private fun cssColor(color: Int): String = String.format(Locale.ROOT, "#%06x", color and 0xFFFFFF)

    companion object {
        // Only immutable bundled assets are shared. No WebView, Activity or account state is retained.
        private val documents = ConcurrentHashMap<Surface, String>()
        private val loader = ThreadPoolExecutor(0, 1, 10, TimeUnit.SECONDS, LinkedBlockingQueue())

        fun warm(context: Context, surface: Surface) {
            if (documents.containsKey(surface)) return
            val app = context.applicationContext
            loader.execute { document(app, surface) }
        }

        private fun document(app: Context, surface: Surface): String =
            documents.computeIfAbsent(surface) {
                val markdown = if (surface == Surface.THREAD || surface == Surface.PHONE) app.assets.open("web/chat-markdown.js")
                    .bufferedReader(Charsets.UTF_8).use { it.readText() } else ""
                val timeScript = app.assets.open("web/mobile-chat-time.js").bufferedReader(Charsets.UTF_8).use { it.readText() }
                var html = app.assets.open("web/${surface.resource}.html").bufferedReader(Charsets.UTF_8).use { it.readText() }
                    .replace("<script src=\"mobile-chat-time.js\"></script>", "<script>$timeScript</script>")
                    .replace("<script src=\"chat-markdown.js\"></script>", "<script>$markdown</script>")
                val parts = when (surface) {
                    Surface.WORKSPACE -> listOf("mobile-dashboard.css", "mobile-illustrations.js", "mobile-dashboard.js")
                    Surface.AGENT -> listOf("mobile-agent-services.css", "mobile-agent-workspaces.js", "mobile-agent-services.js")
                    Surface.PHONE -> listOf("mobile-agent-services.css", "phone-agent.css", "phone-agent.js")
                    Surface.THREAD -> emptyList()
                }
                for (file in parts) {
                    val source = app.assets.open("web/$file").bufferedReader(Charsets.UTF_8).use { it.readText() }
                    html = if (file.endsWith(".css")) {
                        html.replace("""<link rel="stylesheet" href="$file">""", "<style>$source</style>")
                    } else html.replace("""<script src="$file"></script>""", "<script>$source</script>")
                }
                html
            }

        fun avatarUri(bitmap: Bitmap): String? {
            val width = bitmap.width
            val height = bitmap.height
            if (width <= 0 || height <= 0 || bitmap.isRecycled) return null
            val ratio = minOf(1.0, 96.0 / maxOf(width, height))
            val image = if (ratio == 1.0) bitmap else Bitmap.createScaledBitmap(
                bitmap, (width * ratio).toInt().coerceAtLeast(1), (height * ratio).toInt().coerceAtLeast(1), true,
            )
            return ByteArrayOutputStream().use {
                if (!image.compress(Bitmap.CompressFormat.PNG, 100, it)) return null
                "data:image/png;base64," + Base64.encodeToString(it.toByteArray(), Base64.NO_WRAP)
            }
        }
    }
}
