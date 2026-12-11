package com.rabi.link

import android.app.Activity
import android.content.Intent
import android.content.res.ColorStateList
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import kotlin.math.roundToInt

class RabiAppearanceActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(12), dp(16), dp(16))
            setBackgroundColor(RabiMobileUi.background)
        }
        content.addView(LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(RabiMobileUi.iconAction(this@RabiAppearanceActivity, R.drawable.ic_ui_back, "返回") { finish() }, LinearLayout.LayoutParams(dp(48), dp(48)))
            addView(RabiMobileUi.title(this@RabiAppearanceActivity, "皮肤与外观", 20f), LinearLayout.LayoutParams(0, -2, 1f))
        })
        content.addView(RabiMobileUi.note(this, "选择后立即生效，自动保存在这台手机。"))
        content.addView(chatFontSettings(), LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(12) })
        val selected = RabiMobileTheme.preference(this)
        val ids = resources.getStringArray(R.array.mobile_theme_ids)
        val names = resources.getStringArray(R.array.mobile_theme_names)
        val descriptions = resources.getStringArray(R.array.mobile_theme_descriptions)
        ids.forEachIndexed { index, id ->
            val palette = when (id) {
                "light" -> RabiThemeTokens.light
                "dark" -> RabiThemeTokens.dark
                else -> if (RabiMobileTheme.systemDark()) RabiThemeTokens.dark else RabiThemeTokens.light
            }
            val card = RabiMobileUi.card(this)
            if (selected == id) card.background = RabiMobileUi.panel(this, RabiMobileUi.surface, RabiMobileUi.secondary)
            card.addView(RabiMobileUi.title(this, names[index]))
            card.addView(RabiMobileUi.note(this, descriptions[index]))
            val preview = LinearLayout(this).apply {
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(12), dp(12), dp(12), dp(12))
                background = RabiMobileUi.panel(this@RabiAppearanceActivity, palette.getValue("canvas"), palette.getValue("border"))
            }
            listOf("surface", "accent-strong", "text").forEach { token ->
                preview.addView(TextView(this).apply {
                    background = RabiMobileUi.panel(this@RabiAppearanceActivity, palette.getValue(token), palette.getValue("border"), 8)
                    importantForAccessibility = android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO
                }, LinearLayout.LayoutParams(dp(28), dp(28)).apply { marginEnd = dp(8) })
            }
            preview.addView(TextView(this).apply {
                text = "消息与记录"; setTextColor(palette.getValue("text")); textSize = 14f
            }, LinearLayout.LayoutParams(0, -2, 1f))
            card.addView(preview, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(4); bottomMargin = dp(12) })
            card.addView(RabiMobileUi.secondary(this, if (selected == id) "已选择" else "使用${names[index].substringBefore(" ·")}") {
                if (RabiMobileTheme.save(this, id)) recreate()
                else Toast.makeText(this, "皮肤未保存，请重试", Toast.LENGTH_SHORT).show()
            }.apply { isEnabled = selected != id })
            content.addView(card, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(12) })
        }
        setContentView(ScrollView(this).apply { setBackgroundColor(RabiMobileUi.background); addView(content) })
    }

    private fun chatFontSettings(): LinearLayout {
        val size = RabiMobileTheme.chatFontSize(this)
        val value = RabiMobileUi.note(this, "")
        val preview = TextView(this).apply {
            text = "这是一条聊天消息。\n拖动滑条试试看。"
            setTextColor(RabiMobileUi.text)
            setPadding(dp(12), dp(8), dp(12), dp(8))
            background = RabiMobileUi.panel(this@RabiAppearanceActivity, RabiMobileUi.inputSurface, RabiMobileUi.border)
        }
        fun showSize(fontSize: Int) {
            value.text = fontSize.toString()
            preview.textSize = fontSize.toFloat()
            preview.setLineHeight(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_SP, fontSize * 1.5f, resources.displayMetrics,
            ).roundToInt())
        }
        showSize(size)
        return RabiMobileUi.card(this).apply {
            addView(LinearLayout(this@RabiAppearanceActivity).apply {
                gravity = Gravity.CENTER_VERTICAL
                addView(RabiMobileUi.title(this@RabiAppearanceActivity, "聊天字号"), LinearLayout.LayoutParams(0, -2, 1f))
                addView(value)
            })
            addView(SeekBar(this@RabiAppearanceActivity).apply {
                min = RabiMobileTheme.chatFontSizes.first
                max = RabiMobileTheme.chatFontSizes.last
                progress = size
                keyProgressIncrement = 1
                minimumHeight = dp(48)
                contentDescription = "聊天字号"
                stateDescription = size.toString()
                val tint = ColorStateList.valueOf(RabiMobileUi.secondary)
                progressTintList = tint
                thumbTintList = tint
                setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                    override fun onProgressChanged(bar: SeekBar, progress: Int, fromUser: Boolean) {
                        if (!fromUser) return
                        showSize(progress)
                        bar.stateDescription = progress.toString()
                        RabiMobileTheme.saveChatFontSize(this@RabiAppearanceActivity, progress)
                    }
                    override fun onStartTrackingTouch(bar: SeekBar) = Unit
                    override fun onStopTrackingTouch(bar: SeekBar) = Unit
                })
            }, LinearLayout.LayoutParams(-1, -2))
            addView(preview, LinearLayout.LayoutParams(-1, -2))
        }
    }

    private fun dp(value: Int) = RabiMobileUi.dp(this, value)

    companion object {
        fun open(activity: Activity) { activity.startActivity(Intent(activity, RabiAppearanceActivity::class.java)) }
    }
}
