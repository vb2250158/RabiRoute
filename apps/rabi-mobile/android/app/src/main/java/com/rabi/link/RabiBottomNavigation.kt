package com.rabi.link

import android.animation.AnimatorSet
import android.animation.ObjectAnimator
import android.animation.StateListAnimator
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.RippleDrawable
import android.view.Gravity
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.animation.PathInterpolator
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.graphics.ColorUtils

internal class RabiBottomNavigation(
    context: Context,
    private val onSelect: (String) -> Unit,
) : FrameLayout(context) {
    private data class Tab(val button: View, val icon: ImageView, val label: TextView)

    private val tabs = linkedMapOf<String, Tab>()
    private val easing = PathInterpolator(RabiMotionTokens.EASE_ENTER[0], RabiMotionTokens.EASE_ENTER[1],
        RabiMotionTokens.EASE_ENTER[2], RabiMotionTokens.EASE_ENTER[3])
    private val indicator = View(context).apply {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        background = RabiMobileUi.panel(
            context, ColorUtils.blendARGB(RabiMobileUi.surface, RabiMobileUi.secondary, .14f), Color.TRANSPARENT, 18,
        )
    }
    private val destinations = LinearLayout(context).apply {
        setPadding(dp(12), 0, dp(12), 0)
        gravity = Gravity.CENTER_VERTICAL
    }
    private var selected = ""
    private val unreadBadge = TextView(context).apply {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        includeFontPadding = false
        textSize = 10f
        gravity = Gravity.CENTER
        minimumWidth = dp(18)
        minimumHeight = dp(18)
        setPadding(dp(4), 0, dp(4), 0)
        setTextColor(RabiMobileUi.surface)
        background = RabiMobileUi.panel(context, RabiMobileUi.error, RabiMobileUi.surface, 12)
        visibility = GONE
    }
    private var unreadCount = 0

    init {
        setBackgroundColor(RabiMobileUi.surface)
        setPadding(0, dp(4), 0, dp(4))
        addView(indicator, LayoutParams(dp(48), dp(28), Gravity.TOP or Gravity.LEFT).apply { topMargin = dp(6) })
        addView(destinations, LayoutParams(-1, -2))
        addView(unreadBadge, LayoutParams(-2, -2, Gravity.TOP or Gravity.LEFT).apply { topMargin = dp(1) })
        addView(View(context).apply {
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            setBackgroundColor(RabiMobileUi.border)
        }, LayoutParams(-1, 1).apply { topMargin = -dp(4) })

        val ids = resources.getStringArray(R.array.mobile_navigation_ids)
        val names = resources.getStringArray(R.array.mobile_navigation_names)
        val icons = resources.obtainTypedArray(R.array.mobile_navigation_icons)
        try {
            ids.forEachIndexed { index, id ->
                val symbol = RabiMobileUi.icon(context, icons.getResourceId(index, 0), RabiMobileUi.muted)
                val name = TextView(context).apply {
                    text = names[index]
                    textSize = 12f
                    gravity = Gravity.CENTER
                    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
                }
                val button = LinearLayout(context).apply {
                    orientation = LinearLayout.VERTICAL
                    gravity = Gravity.CENTER
                    isFocusable = true
                    minimumHeight = dp(58)
                    setPadding(dp(4), dp(4), dp(4), dp(4))
                    background = RippleDrawable(
                        ColorStateList.valueOf(RabiMobileUi.accentBorder),
                        RabiMobileUi.panel(context, Color.TRANSPARENT, Color.TRANSPARENT, 18), null,
                    )
                    accessibilityDelegate = object : AccessibilityDelegate() {
                        override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                            super.onInitializeAccessibilityNodeInfo(host, info)
                            info.className = Button::class.java.name
                        }
                    }
                    if (id == "assistant") {
                        symbol.background = RabiMobileUi.panel(context, RabiMobileUi.secondary, Color.TRANSPARENT, 24)
                        symbol.setPadding(dp(10), dp(10), dp(10), dp(10))
                        addView(symbol, LinearLayout.LayoutParams(dp(44), dp(44)))
                        setPadding(0, 0, 0, 0)
                    } else addView(symbol, LinearLayout.LayoutParams(dp(21), dp(21)))
                    addView(name, LinearLayout.LayoutParams(-2, -2).apply { topMargin = dp(3) })
                    val touchTarget = this
                    stateListAnimator = StateListAnimator().apply {
                        addState(intArrayOf(android.R.attr.state_pressed), pressScale(touchTarget, RabiMotionTokens.SCALE_PRESS, RabiMotionTokens.DURATION_PRESS))
                        addState(intArrayOf(), pressScale(touchTarget, 1f, RabiMotionTokens.DURATION_EXIT))
                    }
                    setOnClickListener {
                        if (id != selected) RabiMotion.haptic(touchTarget, RabiMotion.Haptic.LIGHT)
                        onSelect(id)
                    }
                }
                destinations.addView(button, LinearLayout.LayoutParams(0, -2, 1f))
                tabs[id] = Tab(button, symbol, name)
            }
        } finally {
            icons.recycle()
        }
    }

    fun unread(count: Int) {
        if (count == unreadCount) return
        unreadCount = count
        unreadBadge.text = if (count > 99) "99+" else count.toString()
        unreadBadge.visibility = if (count > 0) VISIBLE else GONE
        tabs["messages"]?.let { describe("messages", it) }
    }

    private fun describe(key: String, tab: Tab) {
        val unread = if (key == "messages" && unreadCount > 0) "，$unreadCount 条未读消息" else ""
        tab.button.contentDescription = "${tab.label.text}$unread${if (key == selected) "，已选择" else ""}"
    }

    fun select(id: String, animate: Boolean = false) {
        val changed = id != selected
        selected = id
        for ((key, tab) in tabs) {
            val active = key == id
            val color = if (active || key == "assistant") RabiMobileUi.secondary else RabiMobileUi.muted
            tab.button.isSelected = active
            describe(key, tab)
            tab.icon.setColorFilter(if (key == "assistant") RabiMobileUi.onAccent else color)
            tab.label.setTextColor(color)
            tab.label.typeface = if (active) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
        }
        indicator.visibility = if (tabs.containsKey(id)) VISIBLE else INVISIBLE
        if (changed || !animate) positionIndicator(animate && isLaidOut && !RabiMotion.reduced(context))
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        if (changed) positionIndicator(animate = false)
        if (unreadBadge.visibility == VISIBLE) tabs["messages"]?.button?.let {
            val center = destinations.left + it.left + it.width / 2
            unreadBadge.translationX = (center + dp(6) - unreadBadge.left).toFloat()
        }
    }

    private fun positionIndicator(animate: Boolean) {
        val button = tabs[selected]?.button ?: return
        val target = destinations.left + button.left + (button.width - indicator.width) / 2f - indicator.left
        indicator.animate().cancel()
        if (animate) indicator.animate().translationX(target).setDuration(RabiMotionTokens.DURATION_ENTER).setInterpolator(easing).start()
        else indicator.translationX = target
    }

    private fun pressScale(view: View, scale: Float, millis: Long) = AnimatorSet().apply {
        playTogether(
            ObjectAnimator.ofFloat(view, View.SCALE_X, scale),
            ObjectAnimator.ofFloat(view, View.SCALE_Y, scale),
        )
        duration = millis
        interpolator = easing
    }

    private fun dp(value: Int) = RabiMobileUi.dp(context, value)
}
