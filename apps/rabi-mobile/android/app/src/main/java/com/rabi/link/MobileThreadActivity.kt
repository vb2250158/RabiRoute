package com.rabi.link

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Log
import com.rabi.link.MobileThreadDelivery.State
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiLinkPc
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException

/** The phone talks to the original PC through its authenticated Manager transport. */
class MobileThreadActivity : Activity() {
    private val jobs = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val transport by lazy { RabiManagerHttpTransport(applicationContext) }
    private val relay by lazy { RabiLinkRelaySettings.load(this) }
    private val account by lazy { RabiLinkRelaySettings.accountId(this) }
    private val device by lazy { requireNotNull(intent.getStringExtra("device")) }
    private val source by lazy { requireNotNull(intent.getStringExtra("source")) }
    private val thread by lazy { requireNotNull(intent.getStringExtra("thread")) }
    private val receiptKey by lazy { MobileAgentDirectory.key(intent.getStringExtra("scope").orEmpty(), device, source, thread) }
    private val receipts by lazy { getSharedPreferences("mobile_agent_outbox", MODE_PRIVATE) }
    private val timeline = MobileThreadTimeline()
    private lateinit var page: MobileThreadView
    private var observer: AutoCloseable? = null
    private var refreshJob: Job? = null
    private var reading = false
    private var progressEnabled = false
    private var needsReload = false
    private var writing = false
    private var picking = false
    private var loaded = false
    private var error = ""
    private var deliveryNotice = ""
    private var attachment: JSONObject? = null
    private var active = false
    private var pending: String? = null
    private var pendingText: String? = null
    private var lastUpdate = 0L
    private var running = false
    private var lastRead = 0L
    private var lastEndpoint: MobileAgentDirectory.Endpoint? = null
    @Volatile private var worker: RabiLinkPc? = null

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (!relay.configured || account.isBlank() ||
            intent.getStringExtra("scope") != RabiComputerDirectoryCache.scope(this, relay)) {
            finish()
            return
        }
        pending = receipts.getString(receiptKey, null)
        val provider = intent.getStringExtra("provider").orEmpty()
        val supportsProgress = provider == "dsh" || (provider == "codex" && intent.getBooleanExtra("host", false))
        progressEnabled = supportsProgress && receipts.getBoolean("showProgress", false)
        page = MobileThreadView(this, intent.getStringExtra("title").orEmpty(),
            intent.getStringExtra("subtitle").orEmpty(), ::finish, {
                MobileAgentSync.snapshot()?.refresh()
                read()
            }, { read(earlier = true) }, ::submit, { verify(manual = true) }, ::chooseFile, {
                attachment = null
                page.attachment(null)
            }, progressEnabled, { enabled ->
                progressEnabled = enabled
                receipts.edit().putBoolean("showProgress", enabled).apply()
                needsReload = true
                read()
            }, supportsProgress) { id ->
            val pc = requireNotNull(worker)
            val response = request(pc, "GET", MobileThreadHistory.imagePath(thread, id), null, false)
            check(signedIn() && pc.guid == worker?.guid && response.optInt("code", -1) == 0)
            MobileThreadHistory.imageBytes(response.getJSONObject("data"))
        }
        state?.getString("draft")?.let(page::restoreDraft)
        if (state?.getBoolean("file") == true) deliveryNotice = "请重新选择附件。"
        setContentView(page)
        jobs.launch {
            val (brand, avatar) = withContext(Dispatchers.IO) {
                val icon = MobileAgentDirectory.brand(provider)
                val brand = runCatching {
                    assets.open("agent-brands/$icon").use { BitmapFactory.decodeStream(it) }
                }.getOrNull()
                val avatar = runCatching {
                    RabiMobileAccountCache.load(applicationContext, relay.baseUrl, account)
                        ?.let { RabiMobileAccountCache.snapshot(it).avatar }
                }.getOrNull()
                brand to avatar
            }
            if (signedIn()) page.avatars(brand, avatar)
        }
        status()
    }

    override fun onSaveInstanceState(out: Bundle) {
        if (::page.isInitialized) {
            out.putString("draft", page.draft())
            out.putBoolean("file", attachment != null)
        }
        super.onSaveInstanceState(out)
    }

    override fun onStart() {
        super.onStart()
        if (!::page.isInitialized) return
        active = true
        observer = MobileAgentSync.observe(this, ::directoryChanged)
        directoryChanged()
        refreshJob = jobs.launch {
            while (isActive) {
                delay(1500)
                // Coalesce directory events. Renew only the foreground thread if events go quiet.
                val interval = when {
                    error.isNotEmpty() -> 12000L
                    running || pending != null -> 4500L
                    else -> 30000L
                }
                if (elapsed() - lastRead >= interval) read()
            }
        }
    }

    override fun onStop() {
        active = false
        observer?.close()
        observer = null
        refreshJob?.cancel()
        super.onStop()
    }

    override fun onDestroy() {
        jobs.cancel()
        if (::page.isInitialized) transport.close()
        super.onDestroy()
    }

    private fun elapsed() = android.os.SystemClock.elapsedRealtime()

    private fun signedIn() = account == RabiLinkRelaySettings.accountId(this) && relay == RabiLinkRelaySettings.load(this)

    private fun directoryChanged() {
        if (!active) return
        if (!signedIn()) return finish()
        val session = MobileAgentSync.snapshot()
        val node = session?.computers?.get(device)
        val pc = node?.worker?.takeIf { node.online && !node.denied }
        val owner = node?.directory?.endpoints?.singleOrNull { it.source == source && it.live }
        if (pc == null || owner == null || owner.agent != intent.getStringExtra("agent") ||
            owner.instance != intent.getStringExtra("instance") || owner.provider != intent.getStringExtra("provider") ||
            owner.host != intent.getBooleanExtra("host", false)) {
            worker = null
            lastEndpoint = null
            status()
            return
        }
        val resumed = worker == null
        worker = pc
        lastEndpoint = owner
        val row = owner.rows.firstOrNull { it.id == thread }
        val latest = row?.updated ?: 0L
        val changed = latest != lastUpdate || running != (row?.state == "running")
        running = row?.state == "running"
        lastUpdate = latest
        if (resumed && pending != null) verify(manual = false)
        if (resumed || changed && elapsed() - lastRead > 1000) read()
        status()
    }

    private fun status() {
        val note = when {
            worker == null -> "正在确认电脑连接，请稍候或点刷新。"
            writing -> if (pending == null) "正在发送…" else "正在核对发送结果…"
            pending != null -> "发送结果待确认，请核对原消息。"
            picking -> "正在读取附件…"
            deliveryNotice.isNotEmpty() -> deliveryNotice
            else -> error
        }
        page.status(note, busy = reading || writing, pending = pending != null && !writing,
            canSend = worker != null && loaded && !writing && !picking && pending == null)
    }

    private fun target() = MobileThreadTarget.from(requireNotNull(lastEndpoint), thread, intent.getStringExtra("title").orEmpty())

    private fun request(pc: RabiLinkPc, method: String, path: String, body: JSONObject?, delivery: Boolean): JSONObject {
        check(signedIn())
        val headers = mutableMapOf("accept" to "application/json")
        if (body != null) {
            headers["content-type"] = "application/json"
            (body.opt("deliveryId") as? String)?.let { headers["idempotency-key"] = it }
        }
        val response = transport.request(relay.baseUrl, relay.token, pc, method, path, headers,
            body?.toString()?.toByteArray(Charsets.UTF_8) ?: ByteArray(0))
        if (BuildConfig.DEBUG) Log.d(TAG, "$method " + (if (delivery) "delivery" else "history") +
            " via=" + response.transport + " HTTP " + response.statusCode)
        if (!delivery && response.statusCode !in 200..299) throw RabiHttpException(response.statusCode, "History unavailable")
        val result = JSONObject(String(response.body, Charsets.UTF_8))
        return result.put("_httpStatus", response.statusCode)
    }

    private fun read(earlier: Boolean = false) {
        val pc = worker ?: return
        if (reading || !active || writing) return
        val cursor = if (earlier) timeline.cursor ?: return else null
        val dest = target()
        val mode = progressEnabled
        if (!earlier) needsReload = false
        reading = true
        status()
        jobs.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    MobileThreadHistory.load(dest, cursor, mode) { method, path, body -> request(pc, method, path, body, false) }
                }
                if (!signedIn() || worker?.guid != pc.guid || mode != progressEnabled) return@launch
                timeline.accept(result, earlier, mode)
                error = ""
                loaded = true
                pending?.takeIf { timeline.contains(it) }?.let { finishDelivery(it, MobileThreadDelivery.Receipt(State.SENT)) }
                page.messages(timeline.rows, timeline.cursor != null)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (BuildConfig.DEBUG) Log.w(TAG, "history: " + e.javaClass.simpleName)
                error = when ((e as? RabiHttpException)?.statusCode) {
                    401, 403 -> "当前连接没有读取权限，请检查电脑授权。"
                    404 -> "未找到会话，请返回列表刷新。"
                    else -> "暂时无法读取消息，请点右上角刷新。"
                }
            } finally {
                lastRead = elapsed()
                reading = false
                status()
                if (needsReload) read()
            }
        }
    }

    private fun submit(raw: String) {
        val pc = worker ?: return
        if (!active || !loaded || writing || pending != null || picking) return
        val dest = target()
        val text = raw.trim()
        val file = attachment
        if (text.isEmpty() && file == null) return
        writing = true
        deliveryNotice = ""
        status()
        jobs.launch {
            val signature = withContext(Dispatchers.Default) { MobileAgentDirectory.key(text, file?.toString().orEmpty()) }
            val id = if (receipts.getString("$receiptKey.signature", null) == signature)
                receipts.getString("$receiptKey.retry", null) ?: MobileThreadDelivery.id() else MobileThreadDelivery.id()
            val files = JSONArray()
            if (file != null) files.put(file)
            val result = withContext(Dispatchers.IO) {
                if (!signedIn() || !receipts.edit().putString(receiptKey, id).putString("$receiptKey.signature", signature)
                        .remove("$receiptKey.retry").commit()) {
                    MobileThreadDelivery.Receipt(State.NOT_SENT, "无法保存发送记录，请稍后重试。")
                } else {
                    MobileThreadDelivery.send(dest, id, text, files) { method, path, body -> request(pc, method, path, body, true) }
                }
            }
            if (!signedIn()) return@launch finish()
            writing = false
            pending = id
            pendingText = text
            finishDelivery(id, result, text, file)
            if (result.state == State.UNKNOWN) jobs.launch {
                delay(3000)
                if (pending == id && active) verify(manual = false)
            }
        }
    }

    private fun verify(manual: Boolean) {
        val pc = worker ?: return
        val id = pending ?: return
        if (writing) return
        val dest = target()
        writing = true
        status()
        jobs.launch {
            val result = withContext(Dispatchers.IO) {
                val call = { method: String, path: String, body: JSONObject? -> request(pc, method, path, body, true) }
                if (manual) MobileThreadDelivery.check(dest, id, call) else MobileThreadDelivery.lookup(dest, id, call)
            }
            writing = false
            if (!signedIn()) return@launch finish()
            if (pending == id) finishDelivery(id, result)
            if (!loaded) read()
        }
    }

    private fun finishDelivery(id: String, result: MobileThreadDelivery.Receipt, sentText: String? = null, file: JSONObject? = null) {
        if (BuildConfig.DEBUG) Log.d(TAG, "receipt " + result.state + " " + id.takeLast(8))
        if (result.state != State.UNKNOWN) {
            pending = null
            val editor = receipts.edit().remove(receiptKey)
            if (result.state == State.NOT_SENT) editor.putString("$receiptKey.retry", id)
            else editor.remove("$receiptKey.retry").remove("$receiptKey.signature")
            editor.apply()
        }
        deliveryNotice = result.message
        if (result.state == State.SENT) {
            val original = sentText ?: pendingText
            if (original != null) {
                val caption = listOfNotNull(original.takeIf { it.isNotEmpty() }, (file ?: attachment)?.let { "附件：" + it.getString("name") })
                timeline.delivered(id, caption.joinToString("\n"))
                if (page.draft().trim() == original) page.clearDraft()
                attachment = null
                page.attachment(null)
                page.messages(timeline.rows, timeline.cursor != null, scrollToEnd = true)
            }
            deliveryNotice = "已发送"
            jobs.launch {
                delay(1500)
                if (deliveryNotice == "已发送") { deliveryNotice = ""; status() }
                read()
            }
        } else if (result.state == State.NOT_SENT && deliveryNotice.isBlank()) {
            deliveryNotice = "已确认未发送，可重新发送。"
        }
        if (pending == null) pendingText = null
        status()
        if (needsReload) read()
    }

    private fun chooseFile() {
        if (target().binding != null) {
            deliveryNotice = "当前 Agent 实例不支持上传附件。"
            return status()
        }
        startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), PICK_FILE)
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != PICK_FILE || resultCode != RESULT_OK) return
        val uri = data?.data ?: return
        picking = true
        status()
        jobs.launch {
            try {
                val file = withContext(Dispatchers.IO) { readFile(uri) }
                attachment = file
                page.attachment(file.getString("name"))
                deliveryNotice = ""
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                deliveryNotice = "附件读取失败，请选择不超过 10 MB 的文件。"
            } finally {
                picking = false
                status()
            }
        }
    }

    private fun readFile(uri: Uri): JSONObject {
        val column = OpenableColumns.DISPLAY_NAME
        val name = contentResolver.query(uri, arrayOf(column), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }?.substringAfterLast('/')?.substringAfterLast('\\')?.takeIf { it.isNotBlank() } ?: "附件"
        val bytes = ByteArrayOutputStream()
        val buffer = ByteArray(16384)
        requireNotNull(contentResolver.openInputStream(uri)).use { input ->
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                if (bytes.size() + count > 10 * 1024 * 1024) throw IOException("File too large")
                bytes.write(buffer, 0, count)
            }
        }
        return JSONObject().put("name", name).put("contentBase64", Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP))
    }

    companion object {
        private const val PICK_FILE = 11
        private const val TAG = "RabiAgentThread"

        internal fun intent(context: Context, relay: RabiLinkRelayConfig, owner: MobileAgentDirectory.Endpoint,
                            thread: String, title: String): Intent {
            val dest = MobileThreadTarget.from(owner, thread, title)
            return Intent(context, MobileThreadActivity::class.java)
                .putExtra("scope", RabiComputerDirectoryCache.scope(context, relay))
                .putExtra("device", owner.device).putExtra("source", dest.sourceId)
                .putExtra("agent", dest.agentId).putExtra("instance", owner.instance)
                .putExtra("host", owner.host).putExtra("provider", dest.provider)
                .putExtra("thread", dest.threadId).putExtra("title", title).putExtra("subtitle", owner.name)
        }
    }
}
