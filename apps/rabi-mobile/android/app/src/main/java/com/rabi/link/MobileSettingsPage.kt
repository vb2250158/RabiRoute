package com.rabi.link

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.RippleDrawable
import android.text.Editable
import android.text.TextUtils
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

internal enum class SettingsTone {
    TEAL, INFO, RED, GREEN, WARM, GRAY;

    fun colors(): Pair<Int, Int> = when (this) {
        TEAL -> RabiMobileUi.secondary to RabiMobileUi.accentSurface
        INFO -> RabiMobileTheme.color("info-text") to RabiMobileTheme.color("info-surface")
        RED -> RabiMobileUi.error to RabiMobileTheme.color("error-surface")
        GREEN -> RabiMobileTheme.color("success-text") to RabiMobileTheme.color("success-surface")
        WARM -> RabiMobileUi.warning to RabiMobileTheme.color("warning-surface")
        GRAY -> RabiMobileUi.muted to RabiMobileTheme.color("subtle")
    }
}

/** Settings own a scroll position and filter. The activity keeps navigation and service state. */
internal class MobileSettingsPage(context: Context, onAccount: () -> Unit) : LinearLayout(context) {
    private fun dp(value: Int) = RabiMobileUi.dp(context, value)
    private fun full() = LayoutParams(-1, -2)
    private val title = RabiMobileUi.title(context, "设置", 23f).apply { isAccessibilityHeading = true }
    private val query = RabiMobileUi.input(context, "搜索设置")
    private val search = RabiMobileUi.iconAction(context, R.drawable.ic_ui_search, "搜索设置") { toggleSearch() }
    private val clear = RabiMobileUi.iconAction(context, R.drawable.ic_ui_close, "清空搜索") {
        query.text.clear()
        focusSearch()
    }.apply { visibility = GONE }
    private val searchField = FrameLayout(context)
    private val cancel = RabiMobileUi.title(context, "取消", RabiLayoutTokens.BODY_TEXT).apply {
        gravity = Gravity.CENTER
        visibility = GONE
        minimumWidth = dp(56)
        minimumHeight = dp(48)
        isFocusable = true
        setTextColor(RabiMobileUi.secondary)
        stateListAnimator = RabiMotion.press(this)
        setOnClickListener { closeSearch() }
    }
    private var previousScrollY = 0
    private val scroll = ScrollView(context).apply { isVerticalScrollBarEnabled = false }
    private val body = LinearLayout(context).apply { orientation = VERTICAL }
    private val empty = RabiMobileUi.note(context, "没找到相关设置\n试试「唤醒」「模型」或「设备」").apply {
        gravity = Gravity.CENTER
        accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
        visibility = GONE
    }
    private val footer = RabiMobileUi.note(context, "RabiLink  ${BuildConfig.VERSION_NAME}  ·  ${BuildConfig.VERSION_CODE}").apply {
        gravity = Gravity.CENTER
        textSize = 13f
    }
    private val avatar = RabiMobileUi.avatar(context, "个人账号").apply {
        clipToOutline = true
        background = RabiMobileUi.panel(context, RabiMobileUi.accentSurface, Color.TRANSPARENT, 25)
        setPadding(0, 0, 0, 0)
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    private class Group(val heading: TextView?, val card: LinearLayout) {
        val rows = mutableListOf<Row>()
    }
    private class Row(
        val header: LinearLayout,
        val name: TextView,
        val caption: TextView,
        val keywords: String,
        val divider: View,
        val panel: View?,
    ) {
        var expanded = false
        fun describe(value: String) {
            caption.text = value
            caption.visibility = if (value.isBlank()) GONE else VISIBLE
            header.stateDescription = if (panel == null) value.ifBlank { null }
                else listOf(value, if (expanded) "已展开" else "已收起").filter { it.isNotBlank() }.joinToString("，")
        }
    }

    private val groups = mutableListOf<Group>()
    private val account: Row

    init {
        orientation = VERTICAL
        setBackgroundColor(RabiMobileUi.background)
        query.apply {
            setPaddingRelative(dp(14), 0, dp(48), 0)
            setOnFocusChangeListener { _, focused ->
                background = RabiMobileUi.panel(context, RabiMobileUi.inputSurface,
                    if (focused) RabiMobileUi.secondary else RabiMobileUi.borderStrong)
            }
            imeOptions = EditorInfo.IME_ACTION_SEARCH
            setOnEditorActionListener { _, action, _ ->
                if (action == EditorInfo.IME_ACTION_SEARCH) hideKeyboard()
                action == EditorInfo.IME_ACTION_SEARCH
            }
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(s: Editable?) {
                    clear.visibility = if (s.isNullOrEmpty()) GONE else VISIBLE
                    filter()
                    scroll.scrollTo(0, 0)
                }
            })
        }
        addView(LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(64)
            setPaddingRelative(dp(20), dp(6), dp(8), dp(6))
            addView(title, LayoutParams(0, -2, 1f))
            searchField.apply {
                visibility = GONE
                addView(query, FrameLayout.LayoutParams(-1, -2, Gravity.CENTER_VERTICAL))
                addView(clear, FrameLayout.LayoutParams(dp(48), dp(48), Gravity.END or Gravity.CENTER_VERTICAL))
            }
            addView(searchField, LayoutParams(0, -2, 1f))
            addView(cancel, LayoutParams(-2, -2))
            addView(search, LayoutParams(dp(48), dp(48)))
        }, full())
        scroll.addView(body, android.widget.FrameLayout.LayoutParams(-1, -2))
        addView(scroll, LayoutParams(-1, 0, 1f))
        body.setPadding(dp(20), 0, dp(20), dp(20))
        body.addView(empty, full().apply { topMargin = dp(32) })
        group("")
        account = row("个人账号", avatar, "账号 头像 昵称 状态 登出 退出登录", "", null, null, onAccount)
        body.addView(footer, full().apply { topMargin = dp(12) })
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val inset = ((MeasureSpec.getSize(widthMeasureSpec) - dp(600)) / 2).coerceAtLeast(0)
        if (paddingLeft != inset) setPadding(inset, 0, inset, 0)
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }

    fun showAccount(name: String, detail: String, bitmap: Bitmap?) {
        account.name.text = name
        account.header.contentDescription = name
        account.describe(detail)
        if (bitmap != null) avatar.setImageBitmap(bitmap)
        else avatar.setImageResource(R.drawable.ic_persona_avatar_placeholder)
        if (query.text.isNotBlank()) filter()
    }

    fun group(label: String) {
        val heading = label.takeIf { it.isNotEmpty() }?.let {
            RabiMobileUi.title(context, it, RabiLayoutTokens.TITLE_TEXT).apply {
                isAccessibilityHeading = true
                gravity = Gravity.CENTER_VERTICAL
                minimumHeight = dp(44)
            }
        }
        val card = LinearLayout(context).apply {
            orientation = VERTICAL
            clipToOutline = true
            background = RabiMobileUi.panel(context, RabiMobileUi.surface, radius = RabiLayoutTokens.CARD_RADIUS.toInt())
        }
        if (heading != null) body.addView(heading, body.indexOfChild(footer), full().apply {
            topMargin = dp(12)
            bottomMargin = dp(3)
        })
        body.addView(card, body.indexOfChild(footer), full())
        groups += Group(heading, card)
    }

    fun item(
        label: String,
        icon: Int,
        tone: SettingsTone = SettingsTone.TEAL,
        detail: String = "",
        keywords: String = "",
        panel: View? = null,
        control: View? = null,
        action: (() -> Unit)? = null,
    ) {
        require((action != null) xor (panel != null))
        val (ink, tint) = tone.colors()
        val tile = RabiMobileUi.icon(context, icon, ink).apply {
            background = RabiMobileUi.panel(context, tint, Color.TRANSPARENT, RabiLayoutTokens.CONTROL_RADIUS.toInt())
            setPadding(dp(9), dp(9), dp(9), dp(9))
        }
        row(label, tile, keywords, detail, panel, control, action)
    }

    private fun row(
        label: String, image: View, keywords: String, detail: String,
        panel: View?, control: View?, action: (() -> Unit)?,
    ): Row {
        val group = groups.last()
        val person = image === avatar
        val divider = RabiMobileUi.insetDivider(context, 65, 15).apply {
            visibility = if (group.rows.isEmpty()) GONE else VISIBLE
        }
        group.card.addView(divider, LayoutParams(-1, 1))
        val name = RabiMobileUi.title(context, label, if (person) 19f else 16f).apply {
            typeface = Typeface.create(Typeface.DEFAULT, if (person) 650 else 540, false)
            includeFontPadding = false
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
        }
        val caption = TextView(context).apply {
            setTextColor(RabiMobileUi.muted)
            textSize = 13f
            includeFontPadding = false
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
        }
        val chevron = RabiMobileUi.icon(context, R.drawable.ic_ui_chevron, RabiMobileUi.muted).apply {
            if (panel != null) rotation = 90f
        }
        val header = LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(if (person) 86 else 60)
            val vertical = dp(if (person) 18 else if (control != null) 5 else 11)
            val side = dp(if (person) 18 else 15)
            setPaddingRelative(side, vertical, side, vertical)
            isFocusable = true
            contentDescription = label
            accessibilityDelegate = object : AccessibilityDelegate() {
                override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                    super.onInitializeAccessibilityNodeInfo(host, info)
                    info.className = Button::class.java.name
                }
            }
            stateListAnimator = RabiMotion.press(this)
            background = RippleDrawable(ColorStateList.valueOf(RabiMobileUi.accentBorder), null,
                RabiMobileUi.panel(context, Color.WHITE, Color.TRANSPARENT, 10))
            val size = dp(if (person) 50 else 38)
            addView(image, LayoutParams(size, size).apply { marginEnd = dp(12) })
            addView(LinearLayout(context).apply {
                orientation = VERTICAL
                importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                addView(name, full())
                addView(caption, full().apply { topMargin = dp(3) })
            }, LayoutParams(0, -2, 1f).apply { marginEnd = dp(8) })
            if (control != null) addView(control, LayoutParams(-2, -2))
            else addView(chevron, LayoutParams(dp(17), dp(17)))
        }
        val entry = Row(header, name, caption, keywords, divider, panel)
        entry.describe(detail)
        header.setOnClickListener {
            hideKeyboard()
            if (panel != null) {
                entry.expanded = !entry.expanded
                entry.describe(entry.caption.text.toString())
                panel.animate().cancel()
                panel.visibility = if (entry.expanded) VISIBLE else GONE
                entry.name.setTextColor(if (entry.expanded) RabiMobileUi.secondary else RabiMobileUi.primary)
                chevron.animate().rotation(if (entry.expanded) -90f else 90f)
                    .setDuration(if (RabiMotion.reduced(context)) 0L else RabiMotionTokens.DURATION_ENTER).start()
                if (entry.expanded) {
                    RabiMotion.expand(panel, context)
                    revealHeader(entry)
                }
            } else action?.invoke()
        }
        group.card.addView(header, full())
        if (panel != null) {
            panel.visibility = GONE
            panel.background = null
            panel.setPadding(dp(16), 0, dp(16), dp(16))
            group.card.addView(panel, full())
        }
        group.rows += entry
        return entry
    }

    private fun revealHeader(row: Row) {
        val header = row.header
        scroll.post {
            if (!header.isShown) return@post
            val y = (header.parent as View).top + header.top
            if (RabiMotion.reduced(context)) scroll.scrollTo(0, y) else scroll.smoothScrollTo(0, y)
        }
    }

    private fun find(label: String) = groups.asSequence().flatMap { it.rows }.first { it.name.text == label && it !== account }

    fun describe(label: String, value: String) {
        find(label).describe(value)
        if (query.text.isNotBlank()) filter()
    }

    fun openPanel(label: String) {
        closeSearch()
        val row = find(label)
        if (!row.expanded) row.header.performClick() else revealHeader(row)
    }

    private fun toggleSearch() {
        previousScrollY = scroll.scrollY
        title.visibility = GONE
        search.visibility = GONE
        cancel.visibility = VISIBLE
        searchField.visibility = VISIBLE
        RabiMotion.expand(searchField, context)
        focusSearch()
    }

    private fun focusSearch() {
        query.requestFocus()
        query.post {
            if (query.isShown && query.hasFocus())
                context.getSystemService(InputMethodManager::class.java)?.showSoftInput(query, InputMethodManager.SHOW_IMPLICIT)
        }
    }

    fun closeSearch(): Boolean {
        if (searchField.visibility != VISIBLE) return false
        hideKeyboard()
        query.setText("")
        searchField.visibility = GONE
        cancel.visibility = GONE
        title.visibility = VISIBLE
        search.visibility = VISIBLE
        scroll.post { if (searchField.visibility != VISIBLE) scroll.scrollTo(0, previousScrollY) }
        return true
    }

    private fun hideKeyboard() {
        if (searchField.visibility == VISIBLE) {
            context.getSystemService(InputMethodManager::class.java)?.hideSoftInputFromWindow(windowToken, 0)
            query.clearFocus()
        }
    }

    private fun filter() {
        val words = query.text.toString().trim().split(Regex("\\s+"))
        var found = false
        for (group in groups) {
            var count = 0
            for (row in group.rows) {
                val searchable = listOf(group.heading?.text ?: "", row.name.text, row.caption.text, row.keywords).joinToString(" ")
                val match = words.all { searchable.contains(it, ignoreCase = true) }
                row.header.visibility = if (match) VISIBLE else GONE
                row.divider.visibility = if (match && count > 0) VISIBLE else GONE
                row.panel?.visibility = if (match && row.expanded) VISIBLE else GONE
                if (match) count++
            }
            group.card.visibility = if (count > 0) VISIBLE else GONE
            group.heading?.visibility = group.card.visibility
            if (count > 0) found = true
        }
        empty.visibility = if (found) GONE else VISIBLE
        footer.visibility = if (query.text.isBlank()) VISIBLE else GONE
    }
}
