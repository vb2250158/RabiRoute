package com.rabi.link.models

import android.app.Activity
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import com.rabi.link.RabiMobileTheme
import com.rabi.link.RabiMobileUi
import org.json.JSONObject
import java.util.concurrent.Executors

/** Dedicated, offline UI. Never install this bridge on a remote Manager page. */
class PhoneModelsActivity : Activity() {
    private lateinit var page: WebView
    private val models by lazy { PhoneModelStore(applicationContext) }
    private val source by lazy { PhoneModelSource(applicationContext) }
    private val worker = Executors.newSingleThreadExecutor()
    private val calls = Executors.newSingleThreadExecutor()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val html = assets.open("web/mobile-models.html").bufferedReader().use { it.readText() }
        val theme = if (RabiMobileTheme.isDark()) "dark" else "light"
        page = WebView(this).apply {
            setBackgroundColor(RabiMobileUi.background)
            isSaveEnabled = false
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            settings.apply {
                allowContentAccess = false
                allowFileAccess = false
                blockNetworkLoads = true
                javaScriptEnabled = true
            }
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
            }
            addJavascriptInterface(Bridge(), "phoneModels")
            loadDataWithBaseURL("https://models.invalid/", html.replace("<html ", "<html data-theme=\"$theme\" "), "text/html", "UTF-8", null)
        }
        setContentView(page)
    }

    private inner class Bridge {
        @JavascriptInterface
        fun postMessage(json: String) {
            val message = runCatching { JSONObject(json) }.getOrNull() ?: return
            val id = message.optInt("requestId")
            val action = message.optString("action")
            val input = message.optJSONObject("payload") ?: JSONObject()
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (action == "close") { finish(); return@runOnUiThread }
                val queue = if (action == "ask") calls else worker
                queue.execute {
                    val response = runCatching {
                        when (action) {
                            "list" -> models.list()
                            "save" -> models.save(input)
                            "remove" -> { models.remove(input.getString("id")); true }
                            "ask" -> models.ask(input.getString("id"), input.getString("prompt"))
                            "computers" -> source.computers()
                            "catalog" -> source.catalog(input.getString("computerId"))
                            "import" -> source.importModel(input, models)
                            else -> error("Unsupported operation")
                        }
                    }
                    val value = when (val result = response.getOrNull()) {
                        is String -> JSONObject.quote(result)
                        else -> result.toString()
                    }
                    val error = response.exceptionOrNull()?.let {
                        val reason = (it as? IllegalArgumentException)?.message
                        JSONObject.quote(reason ?: "操作未完成，请稍后重试")
                    }
                    runOnUiThread {
                        if (!isFinishing && !isDestroyed) {
                            page.evaluateJavascript("window.phoneModelResult($id,$value,$error)", null)
                        }
                    }
                }
            }
        }
    }

    @Deprecated("Use page navigation")
    override fun onBackPressed() {
        page.evaluateJavascript("window.phoneModelBack?.() ?? false") { if (it != "true") finish() }
    }

    override fun onDestroy() {
        worker.shutdownNow()
        calls.shutdownNow()
        page.removeJavascriptInterface("phoneModels")
        page.destroy()
        super.onDestroy()
    }
}
