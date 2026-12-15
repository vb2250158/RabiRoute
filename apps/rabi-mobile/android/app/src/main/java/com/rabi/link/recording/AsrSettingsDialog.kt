package com.rabi.link.recording

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.text.TextUtils
import android.view.DragEvent
import android.view.Gravity
import android.view.View
import android.widget.*
import com.rabi.link.MainActivity
import com.rabi.link.R
import com.rabi.link.RabiLayoutTokens
import com.rabi.link.RabiLinkRelaySettings
import com.rabi.link.RabiComputerDirectoryCache
import com.rabi.link.RabiMobileUi
import com.rabi.link.RabiMotion
import com.rabi.link.assistant.VoiceComputerDirectory
import com.rabi.link.RabiComputerDirectoryCache.Computer
import com.rabiroute.sdk.RabiLinkAsrSettings
import com.rabi.link.transport.RabiManagerHttpTransport
import com.rabiroute.sdk.RabiRouteSdk

/** Server-owned ordering; edits are committed only by Save. */
object AsrSettingsDialog {
    /** Display and waveform are independent from the small connection indicator. */
    private class ComputerIcon(activity: Activity, private val online: Boolean?, private val asr: Boolean?,
                               private val surface: Int) : View(activity) {
        private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        private val ink = if (online == true) RabiMobileUi.secondary else RabiMobileUi.muted
        private val muted = RabiMobileUi.muted

        override fun onDraw(canvas: Canvas) {
            canvas.scale(width / 40f, height / 40f)
            stroke.style = Paint.Style.STROKE
            stroke.strokeWidth = 1.8f
            stroke.color = ink
            canvas.drawRoundRect(4f, 6f, 35f, 28f, 4f, 4f, stroke)
            canvas.drawLine(19.5f, 28f, 19.5f, 33f, stroke)
            canvas.drawLine(13f, 33f, 26f, 33f, stroke)
            if (asr == null) {
                canvas.drawLine(16f, 17f, 23f, 17f, stroke)
            } else {
                if (!asr) stroke.color = muted
                for (i in -2..2) {
                    val x = 19.5f + i * 4f
                    val h = when (i) { 0 -> 6f; -1, 1 -> 3.5f; else -> 1.5f }
                    canvas.drawLine(x, 17f - h, x, 17f + h, stroke)
                }
                if (!asr) {
                    stroke.color = surface
                    stroke.strokeWidth = 4.5f
                    canvas.drawLine(12f, 10f, 27f, 24f, stroke)
                    stroke.color = muted
                    stroke.strokeWidth = 1.8f
                    canvas.drawLine(12f, 10f, 27f, 24f, stroke)
                }
            }
            if (online != null) {
                stroke.color = surface
                stroke.style = Paint.Style.FILL
                canvas.drawCircle(34f, 28f, 6f, stroke)
                stroke.color = ink
                if (!online) stroke.style = Paint.Style.STROKE
                canvas.drawCircle(34f, 28f, if (online) 4f else 3f, stroke)
            }
        }
    }

    private class Grip(activity: Activity) : View(activity) {
        private val dots = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = RabiMobileUi.muted }
        override fun onDraw(canvas: Canvas) {
            canvas.scale(width / 48f, height / 48f)
            for (i in -1..1) {
                canvas.drawCircle(21f, 24f + i * 6f, 1.5f, dots)
                canvas.drawCircle(27f, 24f + i * 6f, 1.5f, dots)
            }
        }
    }

    fun show(activity: Activity, pinnedModel: Boolean = false, chooseModel: (() -> Unit)? = null) {
        val relay = RabiLinkRelaySettings.load(activity)
        fun toast(text: String) = Toast.makeText(activity, text, Toast.LENGTH_SHORT).show()
        fun openConnection() {
            activity.startActivity(Intent(activity, MainActivity::class.java)
                .putExtra("open_settings", true).putExtra("relay_settings", true))
        }
        if (!relay.configured) {
            AlertDialog.Builder(activity).setTitle("先连接 RabiLink")
                .setMessage("连接后可查看电脑和转写状态。")
                .setNegativeButton("取消", null)
                .setPositiveButton("连接设置") { _, _ -> openConnection() }.show()
            return
        }
        val directory = VoiceComputerDirectory(activity, relay)
        if (!directory.current()) return
        fun dp(value: Int) = RabiMobileUi.dp(activity, value)
        fun label(value: String, color: Int, size: Float) = TextView(activity).apply {
            text = value
            textSize = size
            setTextColor(color)
        }
        val summary = label("", RabiMobileUi.secondary, RabiLayoutTokens.CAPTION_TEXT)
        val progress = RabiMotion.inlineProgress(activity)
        val title = LinearLayout(activity).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(20), dp(16), dp(20), dp(8))
            addView(label("电脑与转写", RabiMobileUi.primary, 19f).apply {
                typeface = Typeface.DEFAULT_BOLD
                isAccessibilityHeading = true
            }, LinearLayout.LayoutParams(0, -2, 1f))
            addView(progress, LinearLayout.LayoutParams(dp(16), dp(16)).apply { marginEnd = dp(8) })
            addView(summary)
        }
        val rows = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), 0, dp(12), dp(6))
        }
        val scroll = ScrollView(activity).apply { addView(rows) }
        val dialog = AlertDialog.Builder(activity).setCustomTitle(title).setView(scroll)
            .setNegativeButton("取消", null).setPositiveButton("保存", null)
            .setNeutralButton("重新读取", null).create()
        dialog.show()
        dialog.window?.apply {
            setBackgroundDrawable(RabiMobileUi.panel(activity, RabiMobileUi.surface,
                RabiMobileUi.border, RabiLayoutTokens.CARD_RADIUS.toInt()))
            setLayout(minOf(dp(448), activity.resources.displayMetrics.widthPixels - dp(32)), -2)
        }
        val save = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
        val retry = dialog.getButton(AlertDialog.BUTTON_NEUTRAL)
        listOf(retry, dialog.getButton(AlertDialog.BUTTON_NEGATIVE), save).forEach { button ->
            button.stateListAnimator = RabiMotion.press(button)
            button.setTextColor(android.content.res.ColorStateList(
                arrayOf(intArrayOf(android.R.attr.state_enabled), intArrayOf()),
                intArrayOf(if (button === save) RabiMobileUi.secondary else RabiMobileUi.primary, RabiMobileUi.muted)))
        }
        save.typeface = Typeface.DEFAULT_BOLD
        save.isEnabled = false
        retry.setOnClickListener {
            dialog.dismiss()
            show(activity, pinnedModel, chooseModel)
        }
        fun active(): Boolean {
            if (!dialog.isShowing || activity.isFinishing || activity.isDestroyed) return false
            if (directory.current()) return true
            dialog.dismiss()
            return false
        }
        fun action(icon: Int, title: String, open: () -> Unit) {
            rows.addView(RabiMobileUi.labeledAction(activity, icon, title) {
                if (active()) { dialog.dismiss(); open() }
            }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
        }
        fun render(computers: List<Computer>, notice: String, settings: RabiLinkAsrSettings? = null,
                   connectionHelp: Boolean = false) {
            val providers = settings?.workers.orEmpty().map { it.id }
            val priority = VoiceComputerDirectory.priority(computers, providers).toMutableList()
            val editable = priority.isNotEmpty() && priority.size == providers.size
            val indexed = computers.associateBy { it.id }
            val ranked = priority.toSet()
            val other = computers.filterNot { it.id in ranked }
            save.isEnabled = editable
            progress.visibility = if (settings == null && !connectionHelp) View.VISIBLE else View.GONE
            val online = computers.count { it.online == true }
            summary.text = when {
                computers.isEmpty() -> ""
                computers.any { it.online == null } -> "${computers.size} 台"
                else -> "$online/${computers.size} 在线"
            }
            fun draw(moved: String? = null) {
                rows.removeAllViews()
                val hint = when {
                    notice.isNotEmpty() -> notice
                    priority.size != providers.size -> "列表有变化，请重新读取。"
                    priority.isEmpty() -> "请在电脑上启用并共享 ASR 模型。"
                    pinnedModel -> "已指定模型。改为「跟随配对电脑设置」后按顺序转写。"
                    priority.size > 1 -> "长按拖动排序。保存后会补转已有录音。"
                    else -> "保存后自动转写新录音，并补转已有录音。"
                }
                rows.addView(label(hint, RabiMobileUi.muted, RabiLayoutTokens.CAPTION_TEXT).apply {
                    setPadding(dp(8), 0, dp(8), dp(8))
                    accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
                })
                val first = priority.firstOrNull { indexed[it]?.online == true }
                fun row(pc: Computer, rank: Int? = null) {
                    val preferred = editable && pc.id == first
                    val asr = if (rank != null) true else pc.asr
                    val surface = if (preferred) RabiMobileUi.accentSurface else RabiMobileUi.surface
                    val item = LinearLayout(activity).apply {
                        gravity = Gravity.CENTER_VERTICAL
                        minimumHeight = dp(64)
                        setPadding(dp(8), dp(6), 0, dp(6))
                        if (preferred) background = RabiMobileUi.panel(activity, surface, RabiMobileUi.accentBorder)
                        addView(ComputerIcon(activity, pc.online, asr, surface).apply {
                            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                        }, LinearLayout.LayoutParams(dp(40), dp(40)).apply { marginEnd = dp(10) })
                    }
                    val info = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
                    val name = if (rank == null) pc.name else "${rank + 1}  ${pc.name}"
                    info.addView(label(name, RabiMobileUi.text, RabiLayoutTokens.BODY_TEXT).apply {
                        maxLines = 2
                        ellipsize = TextUtils.TruncateAt.END
                        if (preferred) typeface = Typeface.DEFAULT_BOLD
                    })
                    val state = when (pc.online) { true -> "在线"; false -> "离线"; null -> "待确认" }
                    val model = when (asr) {
                        true -> "提供 ASR 模型"
                        false -> "未提供 ASR 模型"
                        else -> "ASR 状态待确认"
                    }
                    val detail = when {
                        preferred -> "$state · ASR 优先"
                        asr == true -> "$state · ASR"
                        asr == false -> "$state · 无 ASR"
                        pc.online == null -> "状态待确认"
                        else -> "$state · ASR 待确认"
                    }
                    info.addView(label(detail, if (preferred) RabiMobileUi.secondary else RabiMobileUi.muted,
                        RabiLayoutTokens.CAPTION_TEXT).apply {
                        contentDescription = "$state，$model" + if (preferred) "，优先转写" else ""
                    })
                    info.isScreenReaderFocusable = true
                    item.addView(info, LinearLayout.LayoutParams(0, -2, 1f))
                    if (editable && rank != null && priority.size > 1) {
                        item.addView(Grip(activity).apply {
                            stateListAnimator = RabiMotion.press(this)
                            contentDescription = "拖动调整 ${pc.name} 的 ASR 优先级"
                            setOnLongClickListener { view ->
                                save.isEnabled && view.startDragAndDrop(ClipData.newPlainText("asr-worker", pc.id),
                                    View.DragShadowBuilder(item), pc.id, 0)
                            }
                        }, LinearLayout.LayoutParams(dp(48), dp(48)))
                        val resting = item.background
                        item.setOnDragListener { _, event ->
                            when (event.action) {
                                DragEvent.ACTION_DRAG_STARTED -> save.isEnabled && event.localState is String
                                DragEvent.ACTION_DRAG_ENTERED -> {
                                    item.background = RabiMobileUi.panel(activity, surface, RabiMobileUi.secondary)
                                    RabiMotion.haptic(item, RabiMotion.Haptic.LIGHT)
                                    true
                                }
                                DragEvent.ACTION_DRAG_EXITED, DragEvent.ACTION_DRAG_ENDED -> { item.background = resting; true }
                                DragEvent.ACTION_DROP -> {
                                    val from = priority.indexOf(event.localState as String)
                                    if (save.isEnabled && from >= 0 && from != rank) {
                                        val target = priority.removeAt(from)
                                        priority.add(rank, target)
                                        RabiMotion.haptic(item, RabiMotion.Haptic.MEDIUM)
                                        draw(target)
                                    }
                                    true
                                }
                                else -> true
                            }
                        }
                    }
                    rows.addView(item)
                    if (moved == pc.id) RabiMotion.expand(item, activity)
                }
                priority.forEachIndexed { index, id -> row(indexed.getValue(id), index) }
                if (priority.isNotEmpty() && other.isNotEmpty()) {
                    rows.addView(RabiMobileUi.insetDivider(activity, 8, 8))
                }
                other.forEach { row(it) }
                if (connectionHelp) action(R.drawable.ic_ui_settings, "连接设置", ::openConnection)
                if (chooseModel != null) action(R.drawable.ic_ui_mic, "选择识别模型", chooseModel)
            }
            draw()
            if (!editable) return
            save.setOnClickListener {
                if (!active()) return@setOnClickListener
                fun saving(value: Boolean) {
                    save.isEnabled = !value
                    retry.isEnabled = !value
                    progress.visibility = if (value) View.VISIBLE else View.GONE
                    for (index in 0 until rows.childCount) rows.getChildAt(index).isEnabled = !value
                }
                saving(true)
                val order = priority.toList()
                Thread {
                    val saved = runCatching {
                        check(directory.current())
                        RabiManagerHttpTransport(activity).use { transport ->
                            RabiRouteSdk(managerTransport = transport).mobileAsrSettings(relay.baseUrl, relay.token, order)
                        }.also { com.rabi.link.transport.AsrDirectory.update(relay, it) }
                    }
                    activity.runOnUiThread finish@{
                        if (!active()) return@finish
                        saving(false)
                        if (saved.isFailure) {
                            save.isEnabled = false
                            toast("未确认保存结果，请重新读取后检查")
                        } else if (runCatching { AllDayRecordingSettings.enableAsr(activity) }.isSuccess) {
                            dialog.dismiss()
                            toast("转写电脑已保存")
                        } else toast("优先级已保存，录音转录未启动，请重试保存")
                    }
                }.start()
            }
        }
        val preview = directory.preview()
        render(preview, "正在更新状态…")
        RabiMotion.expand(rows, activity)
        Thread {
            val state = runCatching { directory.refresh() }.getOrElse { error ->
                activity.runOnUiThread {
                    if (active()) {
                        if (error.message == "MOBILE_COMPUTER_AUTHORIZATION_CHANGED") {
                            render(emptyList(), "当前连接已失效，请重新登录。", connectionHelp = true)
                        } else {
                            val hint = if (preview.isEmpty()) "无法连接 RabiLink，请检查网络。"
                                else "更新失败，显示上次的列表。"
                            render(preview.map { Computer(it.id, it.name) }, hint, connectionHelp = true)
                        }
                    }
                }
                return@Thread
            }
            val computers = RabiComputerDirectoryCache.display(state.workers)
            val ownerId = state.rawJson.optString("connectionOwnerDeviceId")
            val owner = state.workers.firstOrNull { ownerId.isNotBlank() && (it.id == ownerId || it.guid == ownerId) }
            val unavailable = when {
                computers.isEmpty() -> "还没有连接电脑。"
                owner == null -> "指定配对电脑后可排序。"
                !owner.online -> "配对电脑上线后可排序。"
                else -> null
            }
            activity.runOnUiThread {
                if (active()) render(computers, unavailable ?: "正在读取转写顺序…", connectionHelp = unavailable != null)
            }
            if (unavailable != null || !directory.current()) return@Thread
            val loaded = runCatching {
                RabiManagerHttpTransport(activity).use { transport ->
                    RabiRouteSdk(managerTransport = transport).mobileAsrSettings(relay.baseUrl, relay.token)
                }
            }
            activity.runOnUiThread {
                if (active()) render(computers, if (loaded.isFailure) "暂时无法读取转写顺序。" else "",
                    loaded.getOrNull(), connectionHelp = loaded.isFailure)
            }
        }.start()
    }
}
