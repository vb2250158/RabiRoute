package com.rabi.link.recording

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.Intent
import com.rabi.link.MainActivity
import android.view.DragEvent
import android.view.View
import android.widget.*
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.RabiComputerDirectoryCache
import com.rabi.link.RabiMobileUi
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiRouteSdk

/** Server-owned ordering; edits are committed only by Save. */
object AsrSettingsDialog {
    private const val DIRECTORY = "asr-computer-directory"

    fun show(activity: Activity, pinnedModel: Boolean = false, chooseModel: (() -> Unit)? = null) {
        val relay = RabiLinkRelaySettings.load(activity)
        fun toast(text: String) = Toast.makeText(activity, text, Toast.LENGTH_SHORT).show()
        fun openConnection() {
            activity.startActivity(Intent(activity, MainActivity::class.java)
                .putExtra("open_settings", true).putExtra("relay_settings", true))
        }
        if (!relay.configured) {
            AlertDialog.Builder(activity).setTitle("先连接 RabiLink")
                .setMessage("连接电脑后，就能选择用来转写录音的电脑。")
                .setNegativeButton("取消", null)
                .setPositiveButton("连接设置") { _, _ -> openConnection() }.show()
            return
        }
        fun request(priority: List<String>? = null) = com.rabi.link.transport.RabiManagerHttpTransport(activity).use { transport ->
            RabiRouteSdk(managerTransport = transport).mobileAsrSettings(relay.baseUrl, relay.token, priority)
        }
        fun dp(value: Int) = (value * activity.resources.displayMetrics.density).toInt()
        val rows = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(16),dp(8),dp(16),dp(8)) }
        val scroll = ScrollView(activity).apply { addView(rows) }
        val status = TextView(activity).apply {
            text = "正在读取转写电脑列表…"
            setTextColor(RabiMobileUi.muted)
        }
        val cached = RabiComputerDirectoryCache.read(activity, relay, DIRECTORY).orEmpty()
        rows.addView(status)
        if (cached.isNotEmpty()) {
            status.text = "正在刷新，以下是上次读取的顺序。"
            cached.forEachIndexed { index, worker ->
                rows.addView(TextView(activity).apply {
                    text = "${index + 1}. ${worker.name}"
                    setTextColor(RabiMobileUi.muted)
                    setPadding(0, dp(12), 0, dp(12))
                })
            }
        }
        val dialog = AlertDialog.Builder(activity).setTitle("转写电脑").setView(scroll)
            .setNegativeButton("取消", null).setPositiveButton("保存", null)
            .setNeutralButton("重新读取", null).create()
        dialog.show()
        val button = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
        button.isEnabled = false
        fun setSaving(saving: Boolean) {
            button.isEnabled = !saving
            dialog.getButton(AlertDialog.BUTTON_NEUTRAL).isEnabled = !saving
            for (index in 0 until rows.childCount) rows.getChildAt(index).isEnabled = !saving
        }
        val retry = dialog.getButton(AlertDialog.BUTTON_NEUTRAL)
        retry.visibility = View.GONE
        retry.setOnClickListener {
            dialog.dismiss()
            show(activity, pinnedModel, chooseModel)
        }
        fun action(label: String, open: () -> Unit) {
            rows.addView(Button(activity).apply {
                text = label
                setOnClickListener { dialog.dismiss(); open() }
            })
        }
        Thread {
            val loaded = runCatching { request() }
            activity.runOnUiThread {
                if(!dialog.isShowing || activity.isFinishing || activity.isDestroyed) return@runOnUiThread
                if (relay != RabiLinkRelaySettings.load(activity)) {
                    dialog.dismiss()
                    return@runOnUiThread
                }
                val settings = loaded.getOrElse { error ->
                    if (error is RabiHttpException && error.statusCode in listOf(401, 403)) {
                        RabiComputerDirectoryCache.clear(activity, relay, DIRECTORY)
                        rows.removeAllViews()
                        rows.addView(status)
                    }
                    val reason = when {
                        error is RabiHttpException && error.statusCode in listOf(401, 403) ->
                            "当前连接没有读取权限。请在连接设置中核对账号和授权。"
                        error.message == "MOBILE_OWNER_PC_NOT_CONFIGURED" ->
                            "当前连接还没有指定电脑。请先在连接设置中连接电脑。"
                        else -> "无法读取列表。请检查手机网络，确认配对电脑已启动 RabiRoute 并连接到 RabiLink。"
                    }
                    status.text = reason + if (rows.childCount > 1) "\n以下是上次的顺序，重新读取后才能修改。" else ""
                    action("连接设置", ::openConnection)
                    retry.visibility = View.VISIBLE
                    return@runOnUiThread
                }
                RabiComputerDirectoryCache.save(activity, relay, settings.workers, DIRECTORY)
                val workers = settings.workers.toMutableList()
                fun render() {
                    rows.removeAllViews()
                    status.text = when {
                        workers.isEmpty() -> "还没有电脑提供语音识别。请在电脑上启动 RabiRoute，启用语音识别模型并允许共享，再重新读取。"
                        workers.none { it.online } -> "转写电脑都离线了。请在其中一台电脑上启动 RabiRoute，连接 RabiLink 后重新读取。"
                        pinnedModel -> "语音助手已指定识别模型。要使用下方顺序，请在模型设置中选择「跟随配对电脑设置」并保存。"
                        workers.size == 1 -> "保存后会自动转写新录音，并补转已有的本地录音。"
                        else -> "长按右侧手柄拖动排序，优先使用靠上的在线电脑。保存后会自动转写新录音，并补转已有的本地录音。"
                    }
                    rows.addView(status)
                    if (workers.none { it.online }) {
                        retry.visibility = View.VISIBLE
                        action("连接设置", ::openConnection)
                    }
                    if (chooseModel != null && (pinnedModel || workers.none { it.online })) {
                        action("选择识别模型", chooseModel)
                    }
                    workers.forEachIndexed { index, worker ->
                        val row = LinearLayout(activity).apply { gravity = android.view.Gravity.CENTER_VERTICAL; minimumHeight = dp(64) }
                        row.addView(TextView(activity).apply {
                            text = "${index + 1}. ${worker.name}\n${if(worker.online) "在线" else "离线"}${if(worker.id == settings.selectedWorkerId) " · 当前优先" else ""}"
                            textSize = 14f; setTextColor(if(worker.online) RabiMobileUi.textColor() else RabiMobileUi.muted)
                        }, LinearLayout.LayoutParams(0,-2,1f))
                        if (workers.size > 1) row.addView(TextView(activity).apply {
                            text = "☰"; textSize = 22f; gravity = android.view.Gravity.CENTER; setTextColor(RabiMobileUi.muted)
                            contentDescription = "拖动调整 ${worker.name} 的 ASR 优先级"
                            setOnLongClickListener { view -> button.isEnabled && view.startDragAndDrop(ClipData.newPlainText("asr-worker", worker.id), View.DragShadowBuilder(row), worker.id, 0) }
                        }, LinearLayout.LayoutParams(dp(48),dp(48)))
                        row.setOnDragListener { _, event ->
                            when(event.action) {
                                DragEvent.ACTION_DRAG_STARTED -> event.localState is String
                                DragEvent.ACTION_DRAG_ENTERED -> { row.alpha = .5f; true }
                                DragEvent.ACTION_DRAG_EXITED, DragEvent.ACTION_DRAG_ENDED -> { row.alpha = 1f; true }
                                DragEvent.ACTION_DROP -> {
                                    val from = workers.indexOfFirst { it.id == event.localState }
                                    val to = workers.indexOfFirst { it.id == worker.id }
                                    if(from >= 0 && to >= 0 && from != to) { workers.add(to,workers.removeAt(from)); render() }
                                    true
                                }
                                else -> true
                            }
                        }
                        rows.addView(row)
                    }
                }
                render()
                if (workers.isEmpty()) return@runOnUiThread
                button.isEnabled = true
                button.setOnClickListener {
                        setSaving(true)
                        val priority = workers.map { it.id }
                        Thread {
                            val saved = runCatching {
                                val current = RabiLinkRelaySettings.load(activity)
                                check(current.baseUrl == relay.baseUrl && current.token == relay.token) { "RabiLink 已切换" }
                                request(priority).also {
                                    com.rabi.link.transport.AsrDirectory.update(relay, it)
                                    if (RabiLinkRelaySettings.load(activity) == relay)
                                        RabiComputerDirectoryCache.save(activity, relay, it.workers, DIRECTORY)
                                }
                            }
                            activity.runOnUiThread finishSave@{
                                if(activity.isFinishing || activity.isDestroyed || !dialog.isShowing) return@finishSave
                                if (relay != RabiLinkRelaySettings.load(activity)) {
                                    dialog.dismiss()
                                    return@finishSave
                                }
                                setSaving(false)
                                if(saved.isSuccess) {
                                    val activated = runCatching { AllDayRecordingSettings.enableAsr(activity) }
                                    if(activated.isSuccess) { dialog.dismiss(); toast("转写电脑已保存") }
                                    else toast("优先级已保存，录音转录未启动，请重试保存")
                                }
                                else toast("未确认保存结果，请重新打开检查")
                            }
                        }.start()
                }
            }
        }.start()
    }
}
