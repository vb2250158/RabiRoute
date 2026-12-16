package com.rabi.link.recording

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.*
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.os.*
import android.view.View
import android.widget.*
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.rabi.link.*
import com.rabi.link.modules.rokid.RabiLiveRecordingController
import com.rabi.link.modules.rokid.RokidGlassesActivity
import com.rabi.link.modules.wearable.WearableHealthSettingsActivity
import java.text.SimpleDateFormat
import java.util.*

/** A view of the unified recording owner, never an owner of capture hardware or queues. */
@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
class RabiRecordingHubActivity : Activity() {
    companion object {
        fun showAddDevice(activity: Activity) {
            AlertDialog.Builder(activity).setTitle("添加设备").setItems(arrayOf("眼镜", "手表 / 手环")) { _, index ->
                val page = if (index == 0) RokidGlassesActivity::class.java else WearableHealthSettingsActivity::class.java
                activity.startActivity(Intent(activity, page))
            }.show()
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private var page = "records"
    private var active = false
    private var durationStartedAt = 0L
    private var signalDeadline = 0L
    private val signalExpired = Runnable { signalDeadline = 0L; refreshRuntime() }
    private val durationTick = object : Runnable {
        override fun run() {
            if (!active || durationStartedAt == 0L) return
            val label = recordingDuration ?: return
            val elapsed = (System.currentTimeMillis() - durationStartedAt).coerceAtLeast(0L)
            val seconds = elapsed / 1000
            label.text = String.format(Locale.ROOT, "%02d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
            main.postDelayed(this, 1000 - elapsed % 1000)
        }
    }
    private lateinit var body: LinearLayout
    private var status: TextView? = null
    private var recordingToggle: CompoundButton? = null
    private var assistantEntry: View? = null
    private var recordingTitle: TextView? = null
    private class DeviceCard(val root: View, val title: String, val subtitle: TextView) {
        fun update(next: String) {
            if (subtitle.text == next) return
            subtitle.text = next
            root.contentDescription = "$title，$next，打开管理"
        }
    }
    private val deviceCards = mutableMapOf<String, DeviceCard>()
    private var glassesAuthorized = false
    private var shownHealthAt = 0L
    private var recordingDuration: TextView? = null
    private var recoveryAction: View? = null
    private var updatingToggle = false
    private var reviewPanel: RecordingReviewPanel? = null
    private var live: RabiLiveRecordingController? = null
    private val videoChanged: () -> Unit = { main.post { if (active) refreshRuntime() } }
    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) { refreshRuntime() }
    }
    // Old home launches and missing extras land on the single recording timeline.
    private fun resolvePage(value: String?) = if(value in listOf("records", "devices")) value!! else "records"
    private fun settings() = AllDayRecordingSettings.load(this)
    private fun runtime() = getSharedPreferences("rabi_conversation_runtime", MODE_PRIVATE)
    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        if (RabiLinkRelaySettings.requireSignIn(this)) return
        page = resolvePage(saved?.getString("page") ?: intent.getStringExtra("page"))
        // Historical launch extras navigate only. They never grant consent to start capture.
        render()
    }
    override fun onNewIntent(value: Intent?) {
        super.onNewIntent(value); setIntent(value)
        if (RabiLinkRelaySettings.requireSignIn(this)) return
        page = resolvePage(value?.getStringExtra("page")); render()
    }
    override fun onSaveInstanceState(out: Bundle) { out.putString("page", page); super.onSaveInstanceState(out) }
    override fun onStart() {
        super.onStart()
        if (isFinishing || RabiLinkRelaySettings.requireSignIn(this)) return
        active = true
        ContextCompat.registerReceiver(this, receiver, IntentFilter("com.rabi.link.conversation.RUNTIME_UPDATED"), ContextCompat.RECEIVER_NOT_EXPORTED)
        if (page == "devices") refreshDeviceSettings()
        if (page == "records" && reviewPanel == null) render() else refreshRuntime()
    }
    override fun onStop() {
        if (active) unregisterReceiver(receiver)
        active = false
        main.removeCallbacks(signalExpired)
        signalDeadline = 0L
        main.removeCallbacks(durationTick)
        durationStartedAt = 0L
        live?.unlisten(videoChanged); live = null; reviewPanel?.close(); reviewPanel = null; super.onStop()
    }
    override fun onDestroy() { main.removeCallbacksAndMessages(null); super.onDestroy() }
    override fun onBackPressed() {
        if (page == "devices" && intent.getStringExtra("page") != "devices") {
            page = "records"
            render()
            return
        }
        if (isTaskRoot) startActivity(Intent(this, MainActivity::class.java).putExtra("open_messages", true))
        finish()
    }
    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    private fun label(text: String, size: Float = 15f) = TextView(this).apply {
        this.text = text; textSize = size; setTextColor(RabiMobileUi.primary); setPadding(0, dp(6), 0, dp(6))
    }
    private fun button(text: String, click: () -> Unit) = RabiMobileUi.secondary(this, text, click)
    private fun section(title: String): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL; setPadding(dp(16), dp(12), dp(16), dp(12)); background = RabiMobileUi.panel(this@RabiRecordingHubActivity, RabiMobileUi.surface)
        dividerDrawable = android.graphics.drawable.GradientDrawable().apply { setColor(android.graphics.Color.TRANSPARENT); setSize(1, dp(8)) }
        showDividers = LinearLayout.SHOW_DIVIDER_MIDDLE
        layoutParams = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(12) }
        addView(label(title, 20f).apply { typeface = Typeface.DEFAULT_BOLD })
    }.also { body.addView(it) }
    private fun render() {
        reviewPanel?.close(); reviewPanel = null; status = null; recoveryAction = null; recordingToggle = null; assistantEntry = null; recordingTitle = null; recordingDuration = null
        deviceCards.clear()
        shownHealthAt = 0L
        main.removeCallbacks(durationTick)
        durationStartedAt = 0L
        val frame = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(RabiMobileUi.background) }
        val header = LinearLayout(this).apply { gravity = android.view.Gravity.CENTER_VERTICAL; setPadding(dp(8), dp(2), dp(8), dp(2)) }
        header.addView(RabiMobileUi.iconAction(this, R.drawable.ic_ui_back, "返回", action = ::onBackPressed), LinearLayout.LayoutParams(dp(48), dp(48)))
        val heading = if (page == "devices") "记录设备" else "本机采集"
        header.addView(RabiMobileUi.title(this, heading, 22f), LinearLayout.LayoutParams(0, -2, 1f))
        header.setBackgroundColor(RabiMobileUi.background)
        header.minimumHeight = dp(56)
        val captureHeader = LinearLayout(this).apply {
            gravity = android.view.Gravity.CENTER_VERTICAL
            setPadding(dp(16), 0, dp(12), 0)
        }
        if(page == "records") {
            recordingTitle = TextView(this).apply {
                textSize = 12f; setTextColor(RabiMobileUi.secondary)
                maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END
                contentDescription = "实际录制状态"
            }.also { captureHeader.addView(it, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(6) }) }
            recordingDuration = TextView(this).apply {
                textSize = 12f; setTextColor(RabiMobileUi.text)
                contentDescription = "本次开启时长，并非实际录音覆盖"
            }.also { captureHeader.addView(it,LinearLayout.LayoutParams(-2,-2).apply { marginEnd = dp(4) }) }
            recordingToggle = RecordingToggleView(this).apply {
                isChecked = settings().autoResume || settings().running; contentDescription = "开始或暂停记录"
                setOnCheckedChangeListener { _, checked ->
                    if(!updatingToggle) {
                        if(checked) startRecording() else serviceAction { RabiConversationService.pauseRecording(this@RabiRecordingHubActivity) }
                        refreshRuntime()
                    }
                }
            }.also { captureHeader.addView(it,LinearLayout.LayoutParams(dp(48),dp(48))) }
            assistantEntry = RabiMobileUi.compactAction(this, "语音助手", ::openAssistant)
                .also { captureHeader.addView(it) }
            val more = RabiMobileUi.iconAction(this,R.drawable.ic_ui_more,"记录更多操作") {}
            more.setOnClickListener {
                PopupMenu(this,more).apply {
                    menu.add("设备"); menu.add("采集设置"); menu.add("转写设置"); menu.add("存储管理")
                    setOnMenuItemClickListener { item ->
                        when(item.title.toString()) {
                            "设备" -> { page = "devices"; render() }
                            "采集设置" -> showEventSplitSettings()
                            "转写设置" -> AsrSettingsDialog.show(this@RabiRecordingHubActivity)
                            "存储管理" -> RecordingStorageDialog.show(this@RabiRecordingHubActivity)
                        }; true
                    }; show()
                }
            }
            header.addView(more,LinearLayout.LayoutParams(dp(48),dp(48)))
        }
        val deviceToolbar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = android.view.Gravity.CENTER_VERTICAL
            setPadding(dp(16),0,dp(16),dp(12))
        }
        if(page == "devices") {
            val firstRow = LinearLayout(this)
            val secondRow = LinearLayout(this)
            firstRow.addView(RabiMobileUi.labeledAction(this,R.drawable.ic_ui_tune,"记录设置") { showEventSplitSettings() },LinearLayout.LayoutParams(0,-2,1f).apply { marginEnd = dp(8) })
            firstRow.addView(RabiMobileUi.labeledAction(this,R.drawable.ic_ui_add,"添加设备") {
                showAddDevice(this)
            },LinearLayout.LayoutParams(0,-2,1f))
            secondRow.addView(RabiMobileUi.labeledAction(this,R.drawable.ic_ui_connection,"连接与电脑") {
                startActivity(Intent(this,MainActivity::class.java).putExtra("open_settings",true).putExtra("relay_settings",true))
            }.apply { contentDescription = "配置 RabiLink" },LinearLayout.LayoutParams(0,-2,1f).apply { marginEnd = dp(8) })
            secondRow.addView(RabiMobileUi.labeledAction(this,R.drawable.ic_ui_volume,"转写设置") { AsrSettingsDialog.show(this) },LinearLayout.LayoutParams(0,-2,1f))
            deviceToolbar.addView(firstRow)
            deviceToolbar.addView(secondRow,LinearLayout.LayoutParams(-1,-2).apply { topMargin = dp(8) })
        }
        frame.addView(header)
        if (page == "records") frame.addView(captureHeader)
        if(page == "devices") {
            frame.addView(deviceToolbar)
            frame.addView(RabiMobileUi.labeledAction(this,R.drawable.ic_ui_storage,"存储管理") { RecordingStorageDialog.show(this) },LinearLayout.LayoutParams(-1,dp(48)).apply {
                marginStart = dp(16); marginEnd = dp(16); bottomMargin = dp(12)
            })
        }
        body = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(16), 0, dp(16), dp(12)) }
        if(page == "records") {
            reviewPanel = RecordingReviewPanel(this, ::share)
            val feedback = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL; setPadding(dp(18),0,dp(18),dp(8))
                status = label("",12f).apply { setTextColor(RabiMobileUi.warning); visibility = View.GONE }.also { addView(it) }
                recoveryAction = RabiMobileUi.compactAction(this@RabiRecordingHubActivity,"检查并恢复记录") {
                    if(RabiConversationService.recordingSaveError().isNotBlank() || runtime().getString("allDayStatus", "").orEmpty().let { it.contains("storage_low") || it.contains("空间不足") }) RecordingStorageDialog.show(this@RabiRecordingHubActivity)
                    else if (settings().isAssistantAudioTranscription()) openAssistant() else startRecording()
                }.apply { visibility = View.GONE }.also { addView(it) }
            }
            frame.addView(feedback)
            frame.addView(reviewPanel!!.view,LinearLayout.LayoutParams(-1,0,1f))
        } else {
            frame.addView(ScrollView(this).apply { addView(body) }, LinearLayout.LayoutParams(-1, 0, 1f))
            renderDevices()
            if (active) refreshDeviceSettings()
        }
        setContentView(frame); refreshRuntime()
    }
    private fun serviceAction(action: () -> Unit) {
        runCatching(action).onFailure { toast("操作未完成：${it.message ?: "系统未允许启动服务"}") }
        refreshRuntime()
    }
    private fun chooseRelayComputer() {
        if(!RabiLinkRelaySettings.load(this).configured) {
            startActivity(Intent(this,MainActivity::class.java).putExtra("open_settings",true).putExtra("relay_settings",true))
        } else RabiComputerPicker.show(this) { if (page == "devices") refreshDeviceSettings() }
    }
    private fun transitionPending(): Boolean = runtime().getString("allDayStatus", "").orEmpty().let { it.contains("正在停止") || it.contains("正在保存") }
    private fun openAssistant() = startActivity(Intent(this, com.rabi.link.assistant.MobileAssistantActivity::class.java))
    private fun startRecording() {
        if(transitionPending()) { toast("正在保存上一段，请完成后再开始"); return }
        RabiConversationService.rememberRecordingRequest(this)
        val value = settings()
        val required = mutableListOf<String>()
        if(com.rabi.link.location.LocationController.requested(this) && !com.rabi.link.location.LocationController.permitted(this)) {
            required.add(Manifest.permission.ACCESS_FINE_LOCATION)
            required.add(Manifest.permission.ACCESS_COARSE_LOCATION)
        }
        if(value.mode == "audio") required.add(Manifest.permission.RECORD_AUDIO)
        if(value.mode == "audio" || value.mode == "video") {
            required.add(Manifest.permission.BLUETOOTH_CONNECT)
            required.add(Manifest.permission.BLUETOOTH_SCAN)
        }
        val missing = required.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if(missing.isNotEmpty()) {
            val requested = getPreferences(MODE_PRIVATE)
            val critical = when(value.mode) {
                "audio" -> missing.filter { it == Manifest.permission.RECORD_AUDIO }
                "video" -> missing.filter { it == Manifest.permission.BLUETOOTH_CONNECT || it == Manifest.permission.BLUETOOTH_SCAN }
                "location" -> if(com.rabi.link.location.LocationController.permitted(this)) emptyList() else missing
                else -> emptyList()
            }
            if(critical.any { requested.getBoolean(it,false) && !shouldShowRequestPermissionRationale(it) }) {
                startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,android.net.Uri.parse("package:$packageName")))
                return
            }
            requested.edit().apply { missing.forEach { putBoolean(it,true) } }.apply()
            requestPermissions(missing.toTypedArray(),9044); return
        }
        if(Build.VERSION.SDK_INT >= 33 && !notificationPermissionChecked && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            notificationPermissionChecked = true
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 9045); return
        }
        serviceAction { RabiConversationService.startRecording(this) }
    }
    private var notificationPermissionChecked = false
    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, grants: IntArray) {
        super.onRequestPermissionsResult(code, permissions, grants)
        if(code == 9044) {
            if(grants.isNotEmpty() && grants.all { it == PackageManager.PERMISSION_GRANTED }) startRecording()
            else if(settings().mode == "audio" && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                toast("眼镜权限未授予，先使用手机录音")
                serviceAction { RabiConversationService.startRecording(this) }
            } else if(settings().mode == "location" && com.rabi.link.location.LocationController.permitted(this)) {
                serviceAction { RabiConversationService.startRecording(this) }
            } else if(settings().mode == "health" || (settings().mode == "video" && checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED && checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED)) {
                toast("定位权限未授予，继续已允许的采集")
                serviceAction { RabiConversationService.startRecording(this) }
            } else toast("所需采集权限未授予，请在设置中检查")
        } else if(code == 9045) {
            if(grants.firstOrNull() != PackageManager.PERMISSION_GRANTED) toast("通知未获授权，系统可能隐藏通知栏入口；可在应用内暂停记录")
            startRecording() // Notification denial alone does not prohibit an Android foreground service.
        }
    }
    private fun refreshRuntime() {
        if(!active) return
        val value = settings()
        val ownerAvailable = RabiConversationService.recordingOwnerAvailable()
        if (value.running && !ownerAvailable) {
            // Keep the saved switch; foreground lifecycle restores the capture owner.
            runtime().edit().putString("allDayStatus","记录已开启，等待恢复采集")
                .putLong("captureLastReceivedAt",0).putBoolean("captureHasSignal",false).apply()
        }
        reviewPanel?.refreshLive()
        val current = RabiConversationService.currentVideo()
        if(current !== live) { live?.unlisten(videoChanged); live = current; current?.listen(videoChanged) }
        val data = runtime()
        val now = System.currentTimeMillis()
        val lastReceived = when(value.mode) {
            "health" -> data.getLong("healthLastReceivedAt",0)
            "location" -> data.getLong("locationLastReceivedAt",0)
            else -> data.getLong("captureLastReceivedAt",0)
        }
        val signal = RecordingSignal.read(value.running && ownerAvailable, value.mode, value.windowStartedAt,
            lastReceived, now, data.getString("actualAudioSource", ""), data.getBoolean("captureHasSignal", false),
            current?.receiving == true)
        val deadline = if (signal.remainingMs > 0L) now + signal.remainingMs else 0L
        if (deadline != signalDeadline) {
            main.removeCallbacks(signalExpired)
            signalDeadline = deadline
            if (deadline > 0L) main.postDelayed(signalExpired, signal.remainingMs)
        }
        if (page == "devices") {
            deviceCards["phone"]?.update(signal.phoneSubtitle)
            deviceCards["glasses"]?.update(signal.glassesSubtitle(glassesAuthorized))
            val healthAt = data.getLong("healthLastReceivedAt", 0)
            if (shownHealthAt != healthAt) {
                shownHealthAt = healthAt
                deviceCards["watch"]?.update(if (healthAt > 0) "最近同步 ${date(healthAt)}" else "尚未收到健康数据")
            }
            return
        }
        updatingToggle = true
        recordingToggle?.isChecked = value.autoResume || value.running
        val receiving = signal.receiving
        val actualStatus = data.getString("allDayStatus", "").orEmpty()
        val presentation = RecordingStatusPresentation.from(value.running,value.autoResume,receiving,actualStatus,RabiConversationService.recoveringRecording(),RabiConversationService.recordingSaveInProgress(),RabiConversationService.recordingSaveError())
        val description = if (receiving && signal.sourceName.isNotBlank() && presentation.detail.isBlank())
            "${presentation.title} · ${signal.sourceName}" else presentation.title
        recordingTitle?.apply {
            if (text != presentation.title) text = presentation.title
            if (contentDescription != description) contentDescription = description
            setTextColor(if (presentation.recoverable) RabiMobileUi.warning else RabiMobileUi.secondary)
        }
        val startedAt = if (receiving && (value.mode == "audio" || value.mode == "video")) value.windowStartedAt else 0L
        if (startedAt != durationStartedAt) {
            main.removeCallbacks(durationTick)
            durationStartedAt = startedAt
            if (startedAt > 0L) durationTick.run()
        }
        recordingDuration?.visibility = if (durationStartedAt > 0) View.VISIBLE else View.GONE
        recordingToggle?.stateDescription = description
        recordingToggle?.isEnabled = !transitionPending()
        val useAssistant = value.isAssistantAudioTranscription()
        recordingToggle?.visibility = if (useAssistant) View.GONE else View.VISIBLE
        assistantEntry?.visibility = if (useAssistant) View.VISIBLE else View.GONE
        updatingToggle = false
        status?.apply { text = presentation.detail; visibility = if(text.isBlank()) View.GONE else View.VISIBLE }
        recoveryAction?.visibility = if(presentation.recoverable) View.VISIBLE else View.GONE
        (recoveryAction as? TextView)?.text = when {
            RabiConversationService.recordingSaveError().isNotBlank() || actualStatus.contains("storage_low") || actualStatus.contains("空间不足") -> "管理存储"
            actualStatus.contains("权限") -> "授予权限"
            else -> "检查并恢复记录"
        }
    }
    private fun showStreamGuide() {
        val panel = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(18), dp(12), dp(18), dp(12)) }
        panel.addView(label("1. 眼镜与手机连接同一 Wi-Fi 或手机热点。\n2. 在记录页开启记录。\n3. 在乐奇原生直播填写以下地址和密钥并开播。\n4. 返回记录页确认真实画面。"))
        val current = RabiConversationService.currentVideo()
        val addresses = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        panel.addView(addresses)
        val refreshAddresses: () -> Unit = {
            addresses.removeAllViews()
            if(current == null) addresses.addView(label("尚未建立视频接收连接。"))
            else {
                val endpoints = current.urls()
                if (endpoints.isEmpty()) addresses.addView(label("接收器就绪后显示当前推流地址。"))
                else {
                    endpoints.forEach { url -> addresses.addView(button("复制推流地址") {
                        if (url in current.urls()) copy(url) else toast("当前推流地址已失效")
                    }) }
                    addresses.addView(button("复制推流密钥") {
                        if (current.urls().isNotEmpty()) copy(current.streamKey) else toast("接收已停止")
                    })
                }
            }
        }
        refreshAddresses()
        panel.addView(label("Rabi 暂停会停止手机接收；乐奇原生相机仍需在乐奇结束直播。自动安装／开播未验收，不自动启用。", 13f))
        val dialog = AlertDialog.Builder(this).setTitle("眼镜开播").setView(panel).setPositiveButton("完成", null).show()
        current?.listen(refreshAddresses)
        dialog.setOnDismissListener { current?.unlisten(refreshAddresses) }
    }
    private fun share(entry: RecordingStore.Entry) {
        runCatching {
            check(entry.files.isNotEmpty()) { "没有可分享文件" }
            val uris = ArrayList(entry.files.map { FileProvider.getUriForFile(this, "$packageName.files", it) })
            val send = Intent(if(uris.size == 1) Intent.ACTION_SEND else Intent.ACTION_SEND_MULTIPLE).apply {
                type = if(entry.kind == "video") "video/mp4" else "audio/wav"
                if(uris.size == 1) putExtra(Intent.EXTRA_STREAM, uris.first()) else putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                clipData = ClipData.newUri(contentResolver, "原始记录", uris.first()).apply { uris.drop(1).forEach { addItem(ClipData.Item(it)) } }
            }
            startActivity(Intent.createChooser(send, "分享原始记录"))
        }.onFailure { toast(it.message ?: "无法分享，原文件保留") }
    }
    private fun refreshDeviceSettings() {
        glassesAuthorized = !getSharedPreferences("rokid_probe", MODE_PRIVATE).getString("rokid_token", "").isNullOrBlank()
        val selected = RabiLinkRelaySettings.computers(this).firstOrNull { RabiLinkRelaySettings.isActive(this, it) }
        deviceCards["computer"]?.update(selected?.name?.let { "$it · 点击切换" } ?: "点击选择 RabiLink 电脑")
    }

    private fun renderDevices() {
        fun card(kind: String, title: String, subtitle: String, more: (() -> Unit)? = null, open: () -> Unit): View = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setPadding(dp(16),dp(16),dp(16),dp(14))
            background = RabiMobileUi.panel(this@RabiRecordingHubActivity,RabiMobileUi.surface,RabiMobileUi.surface,22)
            isClickable = true; isFocusable = true; contentDescription = "$title，$subtitle，打开管理"
            setOnClickListener { open() }
            val top = LinearLayout(this@RabiRecordingHubActivity).apply { gravity = android.view.Gravity.CENTER_VERTICAL }
            top.addView(DeviceGlyphView(this@RabiRecordingHubActivity,kind),LinearLayout.LayoutParams(dp(40),dp(40)))
            if (more == null) {
                top.addView(View(this@RabiRecordingHubActivity), LinearLayout.LayoutParams(0, 1, 1f))
                top.addView(RabiMobileUi.icon(this@RabiRecordingHubActivity, R.drawable.ic_ui_chevron, RabiMobileUi.muted),
                    LinearLayout.LayoutParams(dp(18), dp(18)))
            } else {
                top.addView(View(this@RabiRecordingHubActivity), LinearLayout.LayoutParams(0, 1, 1f))
                top.addView(RabiMobileUi.iconAction(this@RabiRecordingHubActivity, R.drawable.ic_ui_more, "眼镜设置", action = more),
                    LinearLayout.LayoutParams(dp(48), dp(48)))
            }
            addView(top)
            addView(View(this@RabiRecordingHubActivity),LinearLayout.LayoutParams(1,0,1f))
            addView(label(title,17f).apply { typeface = Typeface.DEFAULT_BOLD; setPadding(0,0,0,dp(3)) })
            val description = label(subtitle,12f).apply { setTextColor(RabiMobileUi.muted); setPadding(0,0,0,0); maxLines = 2 }
            addView(description)
            deviceCards[kind] = DeviceCard(this, title, description)
        }
        val cards = listOf(
            card("phone","手机","本机 · 自动参与录音") {
                AlertDialog.Builder(this).setTitle("手机").setMessage("手机会在眼镜没有供声时自动录音。音频转写由语音助手开关控制。")
                    .setPositiveButton("位置记录") { _, _ -> startActivity(Intent(this, com.rabi.link.location.LocationSettingsActivity::class.java)) }
                    .setNegativeButton("完成",null).show()
            },
            card("glasses","眼镜","待连接", more = ::showGlassesSettings, open = ::openGlasses),
            card("watch","手表 / 手环","尚未收到健康数据") { startActivity(Intent(this,WearableHealthSettingsActivity::class.java)) },
            card("computer","电脑","点击选择 RabiLink 电脑") { chooseRelayComputer() }
        )
        cards.chunked(2).forEach { pair ->
            body.addView(LinearLayout(this).apply {
                pair.forEachIndexed { index, tile -> addView(tile,LinearLayout.LayoutParams(0,dp(158),1f).apply { if(index == 0) marginEnd = dp(10) }) }
                if(pair.size == 1) addView(View(this@RabiRecordingHubActivity),LinearLayout.LayoutParams(0,dp(158),1f))
            },LinearLayout.LayoutParams(-1,-2).apply { bottomMargin = dp(10) })
        }
    }
    private fun openGlasses() {
        startActivity(Intent(this, RokidGlassesActivity::class.java))
    }

    private fun showGlassesSettings() {
        val items = if (RabiConversationService.currentVideo() != null) arrayOf("AIUI 设置", "视频开播步骤") else arrayOf("AIUI 设置")
        AlertDialog.Builder(this).setTitle("眼镜设置").setItems(items) { _, index ->
            if (index == 0) com.rabi.link.AiuiGlassesSettingsDialog.show(this) else showStreamGuide()
        }.show()
    }

    private fun helpIcon(action: () -> Unit) = ImageButton(this).apply {
        setImageResource(R.drawable.ic_recording_help)
        imageTintList = android.content.res.ColorStateList.valueOf(RabiMobileUi.muted)
        setBackgroundColor(android.graphics.Color.TRANSPARENT)
        setPadding(dp(14),dp(14),dp(14),dp(14))
        setOnClickListener { action() }
    }
    private fun showEventSplitSettings() {
        val policy = EventSplitSettings.load(this)
        val panel = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20),dp(4),dp(20),dp(8)); setBackgroundColor(RabiMobileUi.surface) }
        fun slider(title: String, minimum: Int, maximum: Int, step: Int, initial: Int, unit: String, hint: String, fractional: Boolean = false): SeekBar {
            val heading = LinearLayout(this).apply { gravity = android.view.Gravity.CENTER_VERTICAL }
            heading.addView(label(title,14f),LinearLayout.LayoutParams(0,-2,1f))
            val current = label("",14f).apply { setTextColor(RabiMobileUi.secondary) }
            heading.addView(current)
            val range = if(fractional) "0.001–0.300" else "$minimum–$maximum $unit"
            val explanation = label("$hint。范围 $range。保存后分段参数从下一段生效。",12f).apply {
                setTextColor(RabiMobileUi.muted); visibility = View.GONE
            }
            heading.addView(helpIcon {
                explanation.visibility = if(explanation.visibility == View.GONE) View.VISIBLE else View.GONE
            }.apply { contentDescription = "${title}说明" },LinearLayout.LayoutParams(dp(48),dp(48)))
            panel.addView(heading)
            panel.addView(explanation)
            val track = SeekBar(this).apply {
                max = (maximum-minimum)/step
                progress = (initial-minimum)/step
                minimumHeight = dp(48)
                progressTintList = android.content.res.ColorStateList.valueOf(RabiMobileUi.secondary)
                thumbTintList = android.content.res.ColorStateList.valueOf(RabiMobileUi.secondary)
                fun updateValue(value: Int) {
                    current.text = if(fractional) String.format(Locale.ROOT,"%.3f",(minimum+value*step)/1000.0) else "${minimum+value*step} $unit"
                    contentDescription = "$title，${current.text}"
                }
                updateValue(progress)
                setOnSeekBarChangeListener(object: SeekBar.OnSeekBarChangeListener {
                    override fun onProgressChanged(bar: SeekBar?, value: Int, fromUser: Boolean) { updateValue(value) }
                    override fun onStartTrackingTouch(bar: SeekBar?) { }
                    override fun onStopTrackingTouch(bar: SeekBar?) { }
                })
            }
            panel.addView(track,LinearLayout.LayoutParams(-1,dp(48)))
            return track
        }
        val threshold = slider("声音阈值",1,300,1,Math.round(policy.signalThreshold*1000).toInt(),"","越低越容易判为有效声音；参考线同步显示",true)
        val silence = slider("静音收尾",200,3000,50,policy.silenceMs,"毫秒","连续静音多久后拆分事件")
        val maximum = slider("最长语音",3,120,1,policy.maxMs/1000,"秒","达到上限时自动拆分，录音继续")
        val thresholdLine = Switch(this).apply {
            text = "显示转写参考线"
            isChecked = EventSplitSettings.showTranscribeLine(this@RabiRecordingHubActivity)
            minHeight = dp(48); textSize = 14f; setTextColor(RabiMobileUi.text)
            thumbTintList = android.content.res.ColorStateList(arrayOf(intArrayOf(android.R.attr.state_checked),intArrayOf()),intArrayOf(RabiMobileUi.secondary,RabiMobileUi.muted))
        }
        val lineHelp = label("参考线标出当前声音阈值；达到时音柱变绿，不表示已完成转写。隐藏不影响录音与分段。",12f).apply { visibility = View.GONE; setTextColor(RabiMobileUi.muted) }
        panel.addView(LinearLayout(this).apply {
            gravity = android.view.Gravity.CENTER_VERTICAL
            addView(thresholdLine,LinearLayout.LayoutParams(0,-2,1f))
            addView(helpIcon { lineHelp.visibility = if(lineHelp.visibility == View.GONE) View.VISIBLE else View.GONE }.apply { contentDescription = "参考线说明" },LinearLayout.LayoutParams(dp(48),dp(48)))
        })
        panel.addView(lineHelp)
        panel.addView(button("电脑长期保存") { RecordingArchiveSettingsPanel.show(this) })
        val dialog = AlertDialog.Builder(this).setTitle("记录设置").setView(ScrollView(this).apply { addView(panel) })
            .setPositiveButton("保存",null).setNegativeButton("取消",null)
            .setNeutralButton("恢复默认",null).create()
        dialog.setOnShowListener {
            listOf(AlertDialog.BUTTON_POSITIVE,AlertDialog.BUTTON_NEGATIVE,AlertDialog.BUTTON_NEUTRAL).forEach { dialog.getButton(it).setTextColor(RabiMobileUi.secondary) }
            dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener { threshold.progress = 14; silence.progress = 6; maximum.progress = 57; thresholdLine.isChecked = true }
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                EventSplitSettings.save(this,200+silence.progress*50,(3+maximum.progress)*1000,threshold.progress+1)
                EventSplitSettings.saveTranscribeLine(this,thresholdLine.isChecked)
                toast("已保存，拆分参数从下一段生效"); dialog.dismiss()
            }
        }
        dialog.show()
    }
    private fun copy(value: String) { getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("眼镜开播参数", value)); toast("已复制") }
    private fun toast(value: String) = Toast.makeText(this, value, Toast.LENGTH_SHORT).show()
    private fun date(value: Long) = if(value <= 0) "时间未知" else SimpleDateFormat("MM月dd日 HH:mm:ss", Locale.CHINA).format(Date(value))
}
