package com.rabi.link

import android.app.AlertDialog
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.text.Editable
import android.text.InputType
import android.text.TextUtils
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.AbsListView
import android.widget.BaseAdapter
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import com.rabi.link.MobileThreadHistory.Message
import com.rabi.link.RabiMobileUi as Ui
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** Native conversation for a single computer session. The Activity owns the draft and delivery state. */
internal class MobileThreadView(
    activity: Context,
    title: String,
    subtitle: String,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onEarlier: () -> Unit,
    onSend: (String) -> Unit,
    onCheck: () -> Unit,
    onAttach: () -> Unit,
    onRemoveAttachment: () -> Unit,
    showProgress: Boolean,
    onProgress: (Boolean) -> Unit,
    supportsProgress: Boolean,
    private val loadImage: suspend (String) -> ByteArray = { error("Image unavailable") },
) : LinearLayout(activity) {
    private fun dp(value: Int) = Ui.dp(context, value)
    private fun square() = LayoutParams(dp(48), dp(48))
    private fun flexible() = LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f)
    private fun row() = LinearLayout(context).apply {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setBackgroundColor(Ui.surface)
    }

    private fun TextView.singleLineLabel() {
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
        setPadding(0, 0, 0, 0)
    }

    private val agentName = subtitle.ifBlank { "Agent" }
    private val fontSize = RabiMobileTheme.chatFontSize(activity).let {
        if (it == RabiMobileTheme.DEFAULT_CHAT_FONT_SIZE) RabiLayoutTokens.BODY_TEXT else it.toFloat()
    }
    private var agentIcon: Bitmap? = null
    private var userIcon: Bitmap? = null
    private var showUpdates = showProgress && supportsProgress
    private val expanded = mutableSetOf<String>()
    private var source = emptyList<Message>()
    private var hasMore = false
    private val zone = ZoneId.systemDefault()
    private val time = DateTimeFormatter.ofPattern("HH:mm")
    private val dateTime = DateTimeFormatter.ofPattern("M月d日 HH:mm")
    private val refresh = Ui.iconAction(activity, R.drawable.ic_ui_refresh, "刷新会话", action = onRefresh)
    private val progress = ProgressBar(activity, null, android.R.attr.progressBarStyleSmall).apply {
        visibility = GONE
        contentDescription = "正在读取会话"
    }
    private val earlier = Ui.compactAction(activity, "加载更早的消息", onEarlier).apply {
        setTextColor(Ui.secondary)
        visibility = GONE
    }
    private val empty = Ui.note(activity, "正在读取会话…").apply { gravity = Gravity.CENTER }
    private var items = emptyList<Message>()
    private val adapter = object : BaseAdapter() {
        override fun getCount() = items.size
        override fun getItem(position: Int) = items[position]
        override fun getItemId(position: Int) = position.toLong()
        override fun getViewTypeCount() = 4
        override fun getItemViewType(position: Int) = when (items[position].role) {
            "user" -> 1
            "progress" -> 2
            "step" -> 3
            else -> 0
        }
        override fun isEnabled(position: Int) = items[position].role == "progress"
        override fun areAllItemsEnabled() = false
        override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
            val item = getItem(position)
            val cell = convertView as? MessageRow ?: MessageRow(item.role)
            cell.bind(item, items.getOrNull(position - 1))
            return cell
        }
    }
    private val list = ListView(activity).apply {
        divider = null
        selector = ColorDrawable(Color.TRANSPARENT)
        setPadding(0, dp(4), 0, dp(8))
        setItemsCanFocus(true)
        transcriptMode = AbsListView.TRANSCRIPT_MODE_NORMAL
        // The wrapper keeps the header index constant while the button is hidden.
        addHeaderView(FrameLayout(context).apply {
            addView(earlier, FrameLayout.LayoutParams(-2, -2, Gravity.CENTER))
        }, null, true)
        adapter = this@MobileThreadView.adapter
    }
    private val notice = Ui.note(activity, "").apply {
        setPadding(dp(8), dp(6), dp(8), dp(6))
        accessibilityLiveRegion = ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val checkReceipt = Ui.compactAction(activity, "核对回执", onCheck)
    private val noticeBar = row().apply {
        setPadding(dp(8), 0, dp(4), 0)
        addView(notice, flexible())
        addView(checkReceipt)
        visibility = GONE
    }
    private val filename = Ui.note(activity, "").apply {
        singleLineLabel()
        ellipsize = TextUtils.TruncateAt.MIDDLE
        setTextColor(Ui.secondary)
    }
    private val removeFile = Ui.iconAction(activity, R.drawable.ic_ui_close, "移除附件", action = onRemoveAttachment)
    private val fileBar = row().apply {
        setPadding(dp(16), 0, dp(8), 0)
        addView(filename, flexible())
        addView(removeFile, square())
        visibility = GONE
    }
    private val attach = Ui.iconAction(activity, R.drawable.ic_ui_attach, "添加附件", action = onAttach)
    private val editor = Ui.input(activity, "输入消息").apply {
        setSingleLine(false)
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        minLines = 1
        maxLines = 5
        minHeight = dp(48)
        minimumHeight = dp(48)
        textSize = RabiLayoutTokens.BODY_TEXT + 1
        gravity = Gravity.START or Gravity.CENTER_VERTICAL
        setPadding(dp(14), dp(10), dp(14), dp(10))
        background = Ui.panel(context, Ui.inputSurface, Ui.border, RabiLayoutTokens.CARD_RADIUS.toInt())
    }
    private val send = Ui.iconAction(activity, R.drawable.ic_ui_send, "发送消息", filled = true) {
        onSend(draft())
    }
    private var allowSend = true

    init {
        orientation = VERTICAL
        setBackgroundColor(Ui.background)
        addView(row().apply {
            setPadding(dp(4), dp(4), dp(4), dp(4))
            addView(Ui.iconAction(context, R.drawable.ic_ui_back, "返回 Agent 服务", action = onBack), square())
            addView(LinearLayout(context).apply {
                orientation = VERTICAL
                addView(Ui.title(context, title).apply { singleLineLabel() })
                if (subtitle.isNotBlank()) addView(Ui.note(context, subtitle).apply {
                    singleLineLabel()
                    textSize = RabiLayoutTokens.CAPTION_TEXT
                })
            }, flexible())
            if (supportsProgress) {
                addView(Ui.styleSwitch(context, Switch(context)).apply {
                    text = "查看过程"
                    switchPadding = dp(6)
                    isChecked = showProgress
                    setOnCheckedChangeListener { _, checked ->
                        showUpdates = checked
                        displayRows()
                        onProgress(checked)
                    }
                }, LayoutParams(-2, -2))
            }
            addView(FrameLayout(context).apply {
                addView(refresh, FrameLayout.LayoutParams(-1, -1))
                addView(progress, FrameLayout.LayoutParams(dp(22), dp(22), Gravity.CENTER))
            }, square())
        })
        addView(Ui.insetDivider(context, 0, 0))
        addView(FrameLayout(context).apply {
            addView(list, FrameLayout.LayoutParams(-1, -1))
            addView(empty, FrameLayout.LayoutParams(-1, -2, Gravity.CENTER))
        }, LayoutParams(-1, 0, 1f))
        addView(Ui.insetDivider(context, 0, 0))
        addView(noticeBar)
        addView(fileBar)
        addView(row().apply {
            gravity = Gravity.BOTTOM
            setPadding(dp(4), dp(8), dp(12), dp(8))
            addView(attach, square())
            addView(editor, flexible().apply { marginEnd = dp(8) })
            addView(send, square())
        })
        editor.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) = updateSend()
        })
        updateSend()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        val inset = ((w - dp(760)) / 2).coerceAtLeast(0)
        setPadding(inset, 0, inset, 0)
        editor.maxLines = when {
            h < dp(280) -> 1
            h < dp(440) -> 3
            else -> 5
        }
    }

    fun messages(rows: List<Message>, hasEarlier: Boolean, scrollToEnd: Boolean = false) {
        if (source == rows && hasMore == hasEarlier && !scrollToEnd) return
        source = rows
        hasMore = hasEarlier
        expanded.retainAll(rows.mapTo(hashSetOf()) { it.key })
        displayRows(scrollToEnd)
    }

    fun avatars(agent: Bitmap?, user: Bitmap?) {
        agentIcon = agent
        userIcon = user
        for (i in 0 until list.childCount) (list.getChildAt(i) as? MessageRow)?.updateAvatar()
    }

    // Make every expanded step a recyclable list item, including very large turns.
    private fun displayRows(scrollToEnd: Boolean = false, toggled: String? = null) {
        val rows = if (!showUpdates) source.filterNot { it.role == "progress" } else buildList {
            for (message in source) {
                add(message)
                if (message.role == "progress" && message.key in expanded) {
                    message.progress.forEachIndexed { i, detail ->
                        add(Message("${message.key}:step:$i", "step", detail))
                    }
                }
            }
        }
        val hasEarlier = hasMore
        val showEarlier = hasEarlier && rows.isNotEmpty()
        val changed = items != rows || (earlier.visibility == VISIBLE) != showEarlier
        if (!changed && !scrollToEnd) return
        // The first child can be the paging control itself. Keep the message below
        // it at the same screen offset when the previous page is prepended.
        val first = if (toggled == null) (list.firstVisiblePosition - list.headerViewsCount).coerceAtLeast(0)
            else items.indexOfFirst { it.key == toggled }.coerceAtLeast(0)
        val anchor = items.getOrNull(first)?.key
        val child = first + list.headerViewsCount - list.firstVisiblePosition
        val top = (list.getChildAt(child)?.top ?: 0) - list.paddingTop
        val index = if (anchor == null) -1 else rows.indexOfFirst { it.key == anchor }
        val follow = scrollToEnd || items.isEmpty() || (toggled == null && index <= first && !list.canScrollVertically(1))
        earlier.visibility = if (showEarlier) VISIBLE else GONE
        empty.visibility = if (rows.isEmpty()) VISIBLE else GONE
        empty.text = "暂无消息"
        items = rows
        adapter.notifyDataSetChanged()
        if (rows.isEmpty()) return
        if (follow) {
            list.setSelection(list.count - 1)
        } else if (index >= 0) {
            list.setSelectionFromTop(index + list.headerViewsCount, top)
        }
    }

    fun status(text: String, busy: Boolean = false, pending: Boolean = false, canSend: Boolean = true) {
        progress.visibility = if (busy) VISIBLE else GONE
        refresh.visibility = if (busy) INVISIBLE else VISIBLE
        earlier.isEnabled = !busy
        noticeBar.visibility = if (text.isNotBlank() || pending) VISIBLE else GONE
        notice.text = text
        notice.setTextColor(if (pending) Ui.warning else Ui.muted)
        checkReceipt.visibility = if (pending) VISIBLE else GONE
        checkReceipt.isEnabled = !busy
        if (items.isEmpty()) empty.text = when {
            busy -> "正在读取会话…"
            text.isNotBlank() -> "点击右上角刷新"
            else -> "暂无消息"
        }
        allowSend = canSend
        attach.isEnabled = canSend
        removeFile.isEnabled = canSend
        updateSend()
    }

    private fun updateSend() {
        send.isEnabled = allowSend && (editor.text.isNotBlank() || fileBar.visibility == VISIBLE)
        send.alpha = if (send.isEnabled) 1f else 0.42f
    }

    fun attachment(name: String?) {
        filename.text = name
        fileBar.visibility = if (name.isNullOrBlank()) GONE else VISIBLE
        updateSend()
    }

    fun draft(): String = editor.text.toString()
    fun clearDraft() = editor.text.clear()
    fun restoreDraft(text: String) {
        editor.setText(text)
        editor.setSelection(editor.length())
    }

    private fun joins(previous: Message?, current: Message): Boolean {
        if (current.role == "step") return true
        if (previous == null || current.role == "progress") return false
        if (previous.role == "progress" || previous.role == "step") return current.role == "assistant"
        if (previous.role != current.role || previous.timestamp <= 0 ||
            current.timestamp - previous.timestamp !in 0L until 300_000L) return false
        return Instant.ofEpochMilli(previous.timestamp).atZone(zone).toLocalDate() ==
            Instant.ofEpochMilli(current.timestamp).atZone(zone).toLocalDate()
    }

    private fun fullText(value: String) {
        val content = ScrollView(context).apply {
            addView(MobileMarkdownView(context, fontSize, Ui.text).apply {
                setPadding(dp(20), dp(12), dp(20), dp(16))
                bind(value)
            })
        }
        AlertDialog.Builder(context).setView(content)
            .setNeutralButton("复制原文") { _, _ -> MobileMarkdownView.copy(context, value) }
            .setPositiveButton("关闭", null).show()
    }

    private inner class MessageRow(role: String) : LinearLayout(this@MobileThreadView.context) {
        private val outgoing = role == "user"
        private val step = role == "step"
        private val group = role == "progress"
        private val avatar = ImageView(context).apply {
            scaleType = ImageView.ScaleType.CENTER_CROP
            background = Ui.panel(context, if (outgoing) Ui.accentSurface else Ui.surface, Ui.border, 16)
            clipToOutline = true
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        }
        private val meta = Ui.note(context, "").apply {
            singleLineLabel()
            textSize = RabiLayoutTokens.CAPTION_TEXT
            setPadding(0, 0, 0, dp(4))
        }
        private val toggle = if (!group) null else Ui.compactAction(context, "") {
            val key = bound?.key ?: return@compactAction
            if (!expanded.add(key)) expanded.remove(key)
            displayRows(toggled = key)
        }.apply {
            setTextColor(Ui.secondary)
            gravity = Gravity.CENTER_VERTICAL or Gravity.START
            setPadding(0, 0, dp(8), 0)
            compoundDrawablePadding = dp(4)
        }
        private var bound: Message? = null
        private val body = MobileMarkdownView(context,
            if (group || step) RabiLayoutTokens.LABEL_TEXT else fontSize,
            if (group || step) Ui.muted else Ui.text).apply {
            if (group || step) {
                setPadding(dp(6), 0, 0, dp(5))
            } else {
                setPadding(dp(12), dp(9), dp(12), dp(9))
                val surface = if (outgoing) Ui.accentSurface else Ui.surface
                background = Ui.panel(context, surface, surface, RabiLayoutTokens.FIELD_RADIUS.toInt())
            }
        }
        private val imageLabel = if (group) Ui.note(context, "").apply {
            setPadding(0, 0, 0, 0)
            includeFontPadding = false
            visibility = GONE
        } else null
        private val pictures = MobileSessionImages(context, loadImage)
        private val more = Ui.compactAction(context, "查看全文") { bound?.let { fullText(it.text) } }
            .apply { setTextColor(Ui.secondary) }

        init {
            orientation = HORIZONTAL
            val column = LinearLayout(context).apply {
                orientation = VERTICAL
                gravity = if (outgoing) Gravity.END else Gravity.START
                addView(meta, LayoutParams(-2, -2))
                if (toggle != null) addView(toggle, LayoutParams(-2, -2))
                if (imageLabel != null) addView(imageLabel, LayoutParams(-2, -2))
                addView(body, LayoutParams(-2, -2))
                addView(more, LayoutParams(-2, -2))
                addView(pictures, LayoutParams(-2, -2))
            }
            val size = LayoutParams(dp(32), dp(32))
            if (!outgoing) addView(avatar, size)
            addView(column, flexible().apply { setMargins(dp(8), 0, dp(8), 0) })
            if (outgoing) addView(avatar, size)
        }

        fun updateAvatar() {
            if (avatar.visibility != VISIBLE) return
            val image = if (outgoing) userIcon else agentIcon
            if (image != null) {
                avatar.imageTintList = null
                avatar.setPadding(0, 0, 0, 0)
                avatar.setImageBitmap(image)
            } else {
                avatar.setImageResource(if (outgoing) R.drawable.ic_ui_account else R.drawable.ic_ui_agent)
                avatar.imageTintList = ColorStateList.valueOf(Ui.secondary)
                avatar.setPadding(dp(6), dp(6), dp(6), dp(6))
            }
        }

        fun bind(item: Message, previous: Message?) {
            bound = item
            val joined = joins(previous, item)
            avatar.visibility = if (joined) GONE else VISIBLE
            // Reserve the avatar column without reserving the height of a hidden avatar.
            setPaddingRelative(dp(if (joined && !outgoing) 44 else 12), dp(if (joined) 4 else 14),
                dp(if (joined && outgoing) 44 else 12), 0)
            meta.visibility = if (joined) GONE else VISIBLE
            if (!joined) {
                updateAvatar()
                val name = when {
                    outgoing -> "我"
                    item.role == "agent" -> "协作 Agent"
                    else -> agentName
                }
                meta.text = if (item.timestamp > 0) {
                    val instant = Instant.ofEpochMilli(item.timestamp).atZone(zone)
                    val formatter = if (instant.toLocalDate() == LocalDate.now(zone)) time else dateTime
                    "$name  ·  ${instant.format(formatter)}"
                } else name
            }
            pictures.bind(item.images)
            imageLabel?.visibility = if (item.images.isEmpty()) GONE else VISIBLE
            if (toggle != null && item.images.isNotEmpty()) {
                toggle.visibility = GONE
                imageLabel?.text = "已查看 ${item.images.size} 张图片"
                body.visibility = if (item.text.isBlank()) GONE else VISIBLE
                if (body.visibility == VISIBLE) body.bind(item.text)
                more.visibility = GONE
                return
            }
            if (toggle != null) {
                toggle.visibility = VISIBLE
                val open = item.key in expanded
                val icon = Ui.icon(context, R.drawable.ic_ui_chevron, Ui.secondary).drawable
                icon.setBounds(0, 0, dp(15), dp(15))
                toggle.setCompoundDrawablesRelative(if (open) null else icon, null, null, null)
                toggle.text = (if (item.running) "进行中 · " else "") + "${item.progress.size} 条进展" +
                    if (open) "  收起" else ""
                toggle.stateDescription = if (open) "已展开" else "已折叠"
                body.visibility = if (!open && item.running) VISIBLE else GONE
                if (body.visibility == VISIBLE) body.bind(item.progress.lastOrNull().orEmpty(), compact = true)
                more.visibility = GONE
                return
            }
            body.visibility = if (item.text.isBlank() && item.images.isNotEmpty()) GONE else VISIBLE
            val preview = MobileMarkdown.preview(item.text)
            val truncated = preview.length < item.text.length
            body.bind(preview, truncated = truncated)
            more.visibility = if (truncated) VISIBLE else GONE
        }
    }
}
