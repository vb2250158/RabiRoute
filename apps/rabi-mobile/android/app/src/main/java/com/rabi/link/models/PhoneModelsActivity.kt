package com.rabi.link.models

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import com.rabi.link.RabiMobileTheme
import com.rabi.link.RabiMobileUi
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

/** Dedicated, offline UI. Never install this bridge on a remote Manager page. */
class PhoneModelsActivity : Activity() {
    private lateinit var page: WebView
    private val models by lazy { PhoneModelStore(applicationContext) }
    private val source by lazy { PhoneModelSource(applicationContext) }
    private val worker = Executors.newSingleThreadExecutor()
    private val calls = Executors.newSingleThreadExecutor()
    private var pendingImport: Pair<Int, JSONObject>? = null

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
        @JavascriptInterface fun addVoiceService() = true
        @JavascriptInterface fun voiceCategory(): String = intent.getStringExtra("voice_category").orEmpty()
        @JavascriptInterface
        fun postMessage(json: String) {
            val message = runCatching { JSONObject(json) }.getOrNull() ?: return
            val id = message.optInt("requestId")
            val action = message.optString("action")
            val input = message.optJSONObject("payload") ?: JSONObject()
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (action == "close") { finish(); return@runOnUiThread }
                if (action == "importCodex") {
                    chooseLogin(id, input)
                    return@runOnUiThread
                }
                val queue = if (action in setOf("ask", "videoStatus", "discover")) calls else worker
                queue.execute {
                    val response = runCatching {
                        when (action) {
                            "list" -> models.list()
                            "save" -> models.save(input)
                            "remove" -> { models.remove(input.getString("id")); true }
                            "discover" -> models.discover(input.getString("id"))
                            "ask" -> models.ask(input.getString("id"), input.getString("prompt"),
                                input.optString("model"), input.optString("category"))
                            "videoStatus" -> models.videoStatus(input.getString("id"), input.getString("taskId"),
                                input.optString("model"), input.optString("category"))
                            "computers" -> source.computers()
                            "catalog" -> source.catalog(input.getString("computerId"))
                            "import" -> source.importModel(input, models)
                            else -> error("Unsupported operation")
                        }
                    }
                    finishCall(id, response)
                }
            }
        }
    }

    private fun finishCall(id: Int, response: Result<Any>) {
        val value = when (val result = response.getOrNull()) {
            is String -> JSONObject.quote(result)
            else -> result.toString()
        }
        val error = response.exceptionOrNull()?.let {
            JSONObject.quote((it as? IllegalArgumentException)?.message ?: "操作未完成，请稍后重试")
        }
        runOnUiThread {
            if (!isFinishing && !isDestroyed) page.evaluateJavascript("window.phoneModelResult($id,$value,$error)", null)
        }
    }

    @Suppress("DEPRECATION")
    private fun chooseLogin(id: Int, input: JSONObject) {
        if (pendingImport != null) return
        pendingImport = id to input
        try {
            startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
                putExtra(Intent.EXTRA_LOCAL_ONLY, true)
            }, PICK_LOGIN)
        } catch (_: Exception) {
            pendingImport = null
            finishCall(id, Result.failure(IllegalArgumentException("无法打开系统文件选择器")))
        }
    }

    @Deprecated("System document picker callback")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != PICK_LOGIN) return
        val (id, input) = pendingImport ?: return
        pendingImport = null
        val uri = data?.data
        if (resultCode != RESULT_OK || uri?.scheme != "content") {
            finishCall(id, Result.failure(IllegalArgumentException("未选择登录文件")))
            return
        }
        worker.execute {
            finishCall(id, runCatching {
                val bytes = readLogin(uri)
                try { models.importCodex(input, bytes) } finally { bytes.fill(0) }
            })
        }
    }

    private fun readLogin(uri: Uri): ByteArray {
        val output = ByteArrayOutputStream()
        try {
            checkNotNull(contentResolver.openInputStream(uri)).use { stream ->
                val buffer = ByteArray(8192)
                while (true) {
                    val n = stream.read(buffer)
                    if (n < 0) break
                    if (output.size() + n > PhoneCodex.MAX_FILE_BYTES) throw CodexProblem("请选择 1 MiB 以内的登录文件")
                    output.write(buffer, 0, n)
                }
            }
        } catch (e: CodexProblem) {
            throw e
        } catch (_: Exception) {
            throw CodexProblem("无法读取登录文件，请重新选择")
        }
        return output.toByteArray()
    }

    private companion object { const val PICK_LOGIN = 31 }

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
