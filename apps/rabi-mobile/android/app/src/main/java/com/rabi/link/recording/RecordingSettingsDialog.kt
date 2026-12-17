package com.rabi.link.recording

import android.app.Activity
import android.app.Dialog
import android.view.Gravity
import android.content.res.ColorStateList
import android.view.View
import android.widget.*
import com.rabi.link.R
import com.rabi.link.RabiMotion
import com.rabi.link.RabiMotionTokens
import com.rabi.link.RabiMobileUi
import java.util.Locale

internal fun Activity.showRecordingSettings() {
    fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    fun label(text: String, size: Float) = TextView(this).apply {
        this.text = text; textSize = size; setTextColor(RabiMobileUi.primary); setPadding(0, dp(6), 0, dp(6))
    }
    fun helpIcon(action: () -> Unit) = ImageButton(this).apply {
        setImageResource(R.drawable.ic_recording_help)
        imageTintList = ColorStateList.valueOf(RabiMobileUi.muted)
        setBackgroundColor(android.graphics.Color.TRANSPARENT)
        setPadding(dp(14),dp(14),dp(14),dp(14))
        setOnClickListener { action() }
    }

    val policy = EventSplitSettings.load(this)
    val panel = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20),dp(4),dp(20),dp(8)); setBackgroundColor(RabiMobileUi.surface) }
    val preview = RecordingPreview(this, policy)
    val presets = LinearLayout(this).apply {
        setPadding(dp(4),dp(4),dp(4),dp(4))
        background = RabiMobileUi.panel(context, RabiMobileUi.background, RabiMobileUi.background, 16)
    }
    val advanced = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    var refresh: () -> Unit = {}
    var animatePreset = false
    fun slider(title: String, minimum: Int, maximum: Int, step: Int, initial: Int, unit: String, hint: String, fractional: Boolean = false, changed: (Int) -> Unit = {}): SeekBar {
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
        advanced.addView(heading)
        advanced.addView(explanation)
        val track = SeekBar(this).apply {
            max = (maximum-minimum)/step
            progress = (initial-minimum)/step
            minimumHeight = dp(48)
            progressTintList = ColorStateList.valueOf(RabiMobileUi.secondary)
            thumbTintList = ColorStateList.valueOf(RabiMobileUi.secondary)
            fun updateValue(value: Int) {
                current.text = if(fractional) String.format(Locale.ROOT,"%.3f",(minimum+value*step)/1000.0) else "${minimum+value*step} $unit"
                contentDescription = "$title，${current.text}"
            }
            updateValue(progress)
            setOnSeekBarChangeListener(object: SeekBar.OnSeekBarChangeListener {
                override fun onProgressChanged(bar: SeekBar?, value: Int, fromUser: Boolean) { updateValue(value); if (fromUser) { changed(value); refresh() } }
                override fun onStartTrackingTouch(bar: SeekBar?) { }
                override fun onStopTrackingTouch(bar: SeekBar?) { }
            })
        }
        advanced.addView(track,LinearLayout.LayoutParams(-1,dp(48)))
        return track
    }
    panel.addView(presets)
    val explanation = label("", 13f).apply { setTextColor(RabiMobileUi.muted) }
    panel.addView(explanation)
    val detailButton = RabiMobileUi.compactAction(this, "精细调整") {
        advanced.visibility = if (advanced.visibility == View.VISIBLE) View.GONE else View.VISIBLE
        if (advanced.visibility == View.VISIBLE) RabiMotion.expand(advanced,this)
        refresh()
    }
    val expand = RabiMobileUi.icon(this, R.drawable.ic_ui_chevron, RabiMobileUi.muted)
    val detailRow = LinearLayout(this).apply {
        gravity = Gravity.CENTER_VERTICAL
        addView(RabiMobileUi.icon(context, R.drawable.ic_ui_tune, RabiMobileUi.secondary),dp(20),dp(20))
        addView(detailButton,LinearLayout.LayoutParams(0,dp(48),1f))
        addView(expand,dp(20),dp(20))
        setOnClickListener { detailButton.performClick() }
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    detailButton.gravity = Gravity.CENTER_VERTICAL or Gravity.START
    panel.addView(detailRow)
    panel.addView(advanced.apply { visibility = View.GONE })
    lateinit var peakSlider: SeekBar
    var preferredPeak = Math.round(policy.transcribeThreshold*1000).toInt() - 1
    val trigger = slider("录音启动阈值",1,300,1,Math.round(policy.recordThreshold*1000).toInt(),"","转写阈值不能低于启动阈值。自动适应环境噪声时，实际门槛可能更高",true) {
        peakSlider.min = it
        peakSlider.progress = maxOf(it, preferredPeak)
    }
    val threshold = slider("转写阈值",1,300,1,Math.round(policy.transcribeThreshold*1000).toInt(),"","整段峰值需达到此值，且累计有声时长达标才保存并转写",true) { preferredPeak = it }
    peakSlider = threshold
    threshold.min = trigger.progress
    val silence = slider("静音收尾",200,3000,50,policy.silenceMs,"毫秒","连续静音多久后拆分事件")
    val maximum = slider("最长语音",3,120,1,policy.maxMs/1000,"秒","达到上限时自动拆分，录音继续")
    val thresholdLine = Switch(this).apply {
        text = "显示转写参考线"
        isChecked = EventSplitSettings.showTranscribeLine(this@showRecordingSettings)
        minHeight = dp(48); textSize = 14f; setTextColor(RabiMobileUi.text)
        thumbTintList = ColorStateList(arrayOf(intArrayOf(android.R.attr.state_checked),intArrayOf()),intArrayOf(RabiMobileUi.secondary,RabiMobileUi.muted))
    }
    val lineHelp = label("音柱达到转写阈值时变绿。隐藏不影响录音与分段。",12f).apply { visibility = View.GONE; setTextColor(RabiMobileUi.muted) }
    advanced.addView(LinearLayout(this).apply {
        gravity = android.view.Gravity.CENTER_VERTICAL
        addView(thresholdLine,LinearLayout.LayoutParams(0,-2,1f))
        addView(helpIcon { lineHelp.visibility = if(lineHelp.visibility == View.GONE) View.VISIBLE else View.GONE }.apply { contentDescription = "参考线说明" },LinearLayout.LayoutParams(dp(48),dp(48)))
    })
    advanced.addView(lineHelp)
    if (this is RabiRecordingHubActivity) panel.addView(RabiMobileUi.secondary(this,"电脑长期保存") { RecordingArchiveSettingsPanel.show(this) })
    fun select(open: Int, save: Int) {
        trigger.progress = open - 1
        threshold.min = trigger.progress
        preferredPeak = save - 1
        threshold.progress = preferredPeak
        animatePreset = true
        refresh()
        animatePreset = false
    }
    val choices = listOf(6 to 9, 10 to 15, 25 to 30)
    val symbols = listOf(R.drawable.ic_recording_soft, R.drawable.ic_ui_mic, R.drawable.ic_recording_noise)
    val buttons = listOf("高灵敏", "标准", "抗噪").mapIndexed { index, name ->
        RabiMobileUi.secondary(this, name) {
            select(choices[index].first, choices[index].second)
        }.apply {
            val symbol = context.getDrawable(symbols[index])!!.mutate()
            symbol.setBounds(0,0,dp(21),dp(21))
            setCompoundDrawables(null,symbol,null,null)
            compoundDrawablePadding = dp(4)
            textSize = 13f
            gravity = Gravity.CENTER
            setPadding(0, dp(8), 0, dp(8))
            presets.addView(this, LinearLayout.LayoutParams(0,-2,1f))
        }
    }
    refresh = {
        val open = trigger.progress + 1
        val save = threshold.progress + 1
        val selected = choices.indexOf(open to save)
        buttons.forEachIndexed { index, view ->
            if (animatePreset && selected == index && !view.isSelected) {
                RabiMotion.haptic(view,RabiMotion.Haptic.LIGHT)
                RabiMotion.expand(explanation,view.context)
            }
            view.isSelected = selected == index
            val ink = if (view.isSelected) RabiMobileUi.onAccent else RabiMobileUi.muted
            val fill = if (view.isSelected) RabiMobileUi.secondary else RabiMobileUi.background
            view.setTextColor(ink)
            view.compoundDrawableTintList = ColorStateList.valueOf(ink)
            view.background = RabiMobileUi.panel(view.context, fill, fill, 12)
        }
        val scene = when (selected) {
            0 -> "适合安静房间或轻声说话，细小杂音也可能触发。"
            1 -> "适合日常对话，兼顾轻声和环境音。"
            2 -> "适合街道或办公室，可能漏掉较轻的说话声。"
            else -> "自定义灵敏度。提高启动值可减少误触发。"
        }
        val pause = 200 + silence.progress * 50
        val limit = 3 + maximum.progress
        explanation.text = "$scene\n停顿 ${pause} 毫秒后结束，每段最长 ${limit} 秒。"
        detailButton.text = if (advanced.visibility == View.VISIBLE) "收起精细调整" else "精细调整"
        val angle = if (advanced.visibility == View.VISIBLE) -90f else 90f
        if (expand.tag != angle) {
            expand.tag = angle
            expand.animate().cancel()
            if (!expand.isLaidOut || RabiMotion.reduced(expand.context)) expand.rotation = angle
            else expand.animate().rotation(angle).setDuration(RabiMotionTokens.DURATION_ENTER).start()
        }
        preview.update(open, save, pause, limit * 1000, animatePreset)
    }
    refresh()
    val dialog = Dialog(this).apply {
        requestWindowFeature(android.view.Window.FEATURE_NO_TITLE)
        setTitle("后台转写灵敏度")
    }
    val wrapper = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(0,dp(10),0,dp(12))
        background = RabiMobileUi.panel(context, RabiMobileUi.surface, RabiMobileUi.surface, 24)
    }
    val title = LinearLayout(this).apply {
        setPadding(dp(20),0,dp(8),0)
        gravity = Gravity.CENTER_VERTICAL
        addView(label("后台转写灵敏度",18f).apply {
            setTypeface(typeface,android.graphics.Typeface.BOLD)
            isAccessibilityHeading = true
        },LinearLayout.LayoutParams(0,-2,1f))
        addView(RabiMobileUi.iconAction(context,R.drawable.ic_ui_close,"取消") { dialog.cancel() },dp(48),dp(48))
    }
    wrapper.addView(title)
    wrapper.addView(label("仅本机生效，不影响实时对话和唤醒词",13f).apply {
        setTextColor(RabiMobileUi.muted)
        setPadding(dp(20),0,dp(20),dp(10))
    })
    wrapper.addView(preview, LinearLayout.LayoutParams(-1, dp(120)).apply { setMargins(dp(20), 0, dp(20), dp(8)) })
    wrapper.addView(ScrollView(this).apply { addView(panel) },LinearLayout.LayoutParams(-1,-2,1f))
    val actions = LinearLayout(this).apply {
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(12),dp(6),dp(18),0)
        addView(RabiMobileUi.labeledAction(context,R.drawable.ic_ui_refresh,"恢复默认") {
            silence.progress = 6
            maximum.progress = 57
            thresholdLine.isChecked = true
            select(10,15)
        }.apply { background = null; setTextColor(RabiMobileUi.secondary) },-2,dp(48))
        addView(Space(context),LinearLayout.LayoutParams(0,0,1f))
        addView(RabiMobileUi.primary(context,"保存") {
            EventSplitSettings.save(this@showRecordingSettings,200+silence.progress*50,(3+maximum.progress)*1000,trigger.progress+1,threshold.progress+1)
            EventSplitSettings.saveTranscribeLine(this@showRecordingSettings,thresholdLine.isChecked)
            Toast.makeText(context,"已保存，从下一段录音生效",Toast.LENGTH_SHORT).show()
            dialog.dismiss()
        },dp(112),dp(48))
    }
    wrapper.addView(actions)
    dialog.setContentView(wrapper)
    dialog.window?.setBackgroundDrawableResource(android.R.color.transparent)
    dialog.show()
    val bounds = windowManager.currentWindowMetrics.bounds
    dialog.window?.setLayout(minOf(dp(480),bounds.width()-dp(24)),android.view.ViewGroup.LayoutParams.WRAP_CONTENT)
}
