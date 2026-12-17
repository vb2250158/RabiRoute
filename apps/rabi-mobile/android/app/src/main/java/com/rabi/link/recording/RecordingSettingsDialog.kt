package com.rabi.link.recording

import android.app.Activity
import android.app.AlertDialog
import android.view.View
import android.widget.*
import com.rabi.link.R
import com.rabi.link.RabiMobileUi
import java.util.Locale

internal fun Activity.showRecordingSettings() {
    fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    fun label(text: String, size: Float) = TextView(this).apply {
        this.text = text; textSize = size; setTextColor(RabiMobileUi.primary); setPadding(0, dp(6), 0, dp(6))
    }
    fun helpIcon(action: () -> Unit) = ImageButton(this).apply {
        setImageResource(R.drawable.ic_recording_help)
        imageTintList = android.content.res.ColorStateList.valueOf(RabiMobileUi.muted)
        setBackgroundColor(android.graphics.Color.TRANSPARENT)
        setPadding(dp(14),dp(14),dp(14),dp(14))
        setOnClickListener { action() }
    }

    val policy = EventSplitSettings.load(this)
    val panel = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20),dp(4),dp(20),dp(8)); setBackgroundColor(RabiMobileUi.surface) }
    val preview = RecordingPreview(this, policy)
    val presets = LinearLayout(this)
    val advanced = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    var refresh: () -> Unit = {}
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
            progressTintList = android.content.res.ColorStateList.valueOf(RabiMobileUi.secondary)
            thumbTintList = android.content.res.ColorStateList.valueOf(RabiMobileUi.secondary)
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
    panel.addView(label("仅调整本机后台转写。实时对话和唤醒词不受影响。",14f).apply { setTextColor(RabiMobileUi.muted) })
    panel.addView(presets)
    val explanation = label("", 13f).apply { setTextColor(RabiMobileUi.muted) }
    panel.addView(explanation)
    val detailButton = RabiMobileUi.secondary(this, "精细调整") {
        advanced.visibility = if (advanced.visibility == View.VISIBLE) View.GONE else View.VISIBLE
        refresh()
    }
    panel.addView(detailButton)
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
        thumbTintList = android.content.res.ColorStateList(arrayOf(intArrayOf(android.R.attr.state_checked),intArrayOf()),intArrayOf(RabiMobileUi.secondary,RabiMobileUi.muted))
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
        refresh()
    }
    val choices = listOf(6 to 9, 10 to 15, 25 to 30)
    val buttons = listOf("高灵敏", "标准", "抗噪").mapIndexed { index, name ->
        RabiMobileUi.secondary(this, name) {
            select(choices[index].first, choices[index].second)
        }.apply {
            setPadding(0, 0, 0, 0)
            presets.addView(this, LinearLayout.LayoutParams(0,dp(46),1f).apply {
                if (index > 0) marginStart = dp(6)
            })
        }
    }
    refresh = {
        val open = trigger.progress + 1
        val save = threshold.progress + 1
        val selected = choices.indexOf(open to save)
        buttons.forEachIndexed { index, view ->
            view.isSelected = selected == index
            view.background = android.graphics.drawable.GradientDrawable().apply {
                cornerRadius = dp(12).toFloat()
                setColor(if (view.isSelected) RabiMobileUi.accentSurface else RabiMobileUi.surface)
                setStroke(dp(1), if (view.isSelected) RabiMobileUi.secondary else RabiMobileUi.muted)
            }
        }
        val scene = when (selected) {
            0 -> "适合安静房间或轻声说话，细小杂音也可能触发。"
            1 -> "适合日常对话，兼顾轻声和环境音。"
            2 -> "适合街道或办公室，可能漏掉较轻的说话声。"
            else -> "自定义灵敏度。启动值越高，越不容易被杂音触发。"
        }
        val pause = 200 + silence.progress * 50
        val limit = 3 + maximum.progress
        explanation.text = "$scene\n停顿 ${pause} 毫秒后结束，每段最长 ${limit} 秒。"
        detailButton.text = if (advanced.visibility == View.VISIBLE) "收起精细调整" else "精细调整"
        preview.update(open, save, pause, limit * 1000)
    }
    refresh()
    val wrapper = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    wrapper.addView(preview, LinearLayout.LayoutParams(-1, dp(120)).apply { setMargins(dp(20), 0, dp(20), 0) })
    wrapper.addView(ScrollView(this).apply { addView(panel) })
    val dialog = AlertDialog.Builder(this).setTitle("后台转写灵敏度").setView(wrapper)
        .setPositiveButton("保存",null).setNegativeButton("取消",null)
        .setNeutralButton("恢复默认",null).create()
    dialog.setOnShowListener {
        listOf(AlertDialog.BUTTON_POSITIVE,AlertDialog.BUTTON_NEGATIVE,AlertDialog.BUTTON_NEUTRAL).forEach { dialog.getButton(it).setTextColor(RabiMobileUi.secondary) }
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener { silence.progress = 6; maximum.progress = 57; thresholdLine.isChecked = true; select(10,15) }
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            EventSplitSettings.save(this,200+silence.progress*50,(3+maximum.progress)*1000,trigger.progress+1,threshold.progress+1)
            EventSplitSettings.saveTranscribeLine(this,thresholdLine.isChecked)
            Toast.makeText(this,"已保存，从下一段录音生效",Toast.LENGTH_SHORT).show(); dialog.dismiss()
        }
    }
    dialog.show()
}
