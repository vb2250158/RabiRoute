package com.rabi.link

import android.app.Activity
import android.app.AlertDialog
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.Button
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.PopupMenu
import android.widget.ScrollView
import android.widget.TextView
import com.rabi.link.RabiPcHistory.Channel
import com.rabi.link.RabiPcHistory.Conversation
import com.rabi.link.RabiPcHistory.Event
import com.rabi.link.RabiPcHistory.Source
import com.rabiroute.sdk.RabiLinkPc
import java.text.DateFormat
import java.util.Date
import java.util.concurrent.Executors

/** Channel, catalog and transcript use the selected persona's original PC owner. */
internal class RabiPcConversationHistoryView(
    private val activity: Activity,
    private val client: RabiPcHistory,
    private val previewStore: RabiPcHistoryPreview,
    private val retryScope: () -> Unit,
    private val readingChanged: (Boolean) -> Unit,
) : AutoCloseable {
    val root = column()
    private val tabs = row()
    private val tabScroll = HorizontalScrollView(activity).apply {
        isHorizontalScrollBarEnabled = false
        addView(tabs)
    }
    private val channelStrip = column()
    private val body = row()
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newFixedThreadPool(3)
    private val wide get() = activity.resources.configuration.screenWidthDp >= 700
    private val sidePanel get() = activity.resources.configuration.screenWidthDp >= 900
    private var computer: RabiLinkPc? = null
    private var roleId: String? = null
    private var role: RabiPcHistory.Persona? = null
    var preview: RabiPcHistoryPreview.Snapshot? = null
        private set
    private var scopeNotice = ""
    private var available = RabiPcHistory.historyChannels(emptyList())
    private var channel = available.first()
    private var conversations = emptyList<Conversation>()
    private var related = emptyList<Conversation>()
    private var messages = emptyList<Event>()
    private var catalogCursor: String? = null
    private var messageCursor: String? = null
    private var relatedCursor: String? = null
    private var selected: Conversation? = null
    private val parents = ArrayDeque<Conversation>()
    private val collapsed = mutableSetOf<String>()
    private var query = ""
    private var catalogTicket = 0
    @Volatile private var detailTicket = 0
    private var relatedTicket = 0
    private var catalogLoading = false
    private var catalogRefreshPending = false
    private var ledgerRefreshPending = false
    private var messagesLoading = false
    private var relatedLoading = false
    private var catalogError = ""
    private var messageError = ""
    private var relatedError = ""
    private var closed = false
    private var list: ListView? = null
    private var transcript: ListView? = null
    private var listStatus: TextView? = null
    private var detailStatus: TextView? = null
    private var relatedStatus: TextView? = null
    private var moreCatalog: Button? = null
    private var moreMessages: Button? = null
    private var moreRelated: Button? = null
    private val date = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
    private val searchLater = Runnable { if (channel.source != Source.ENDPOINT) loadCatalog() }
    private val isSessions get() = channel.id == RabiPcHistory.AGENT_SESSIONS
    private val relatedTitle get() = if (isSessions) "子 Agent" else "往来任务"
    private val hasRelated get() = isSessions || channel.id == "agent"
    val isReading get() = !wide && selected != null

    private data class CatalogRow(val title: String, val group: String? = null, val conversation: Conversation? = null,
                                  val preview: RabiPcHistoryPreview.Row? = null)
    private var visible = emptyList<CatalogRow>()
    private val catalogAdapter = adapter(
        { visible.size },
        { index -> visible[index] },
        { index ->
            val item = visible[index]
            val conversation = item.conversation
            val view = row().apply {
                setPadding(dp(if (isSessions && conversation != null) 26 else 14), dp(7), dp(10), dp(7))
                minimumHeight = dp(48)
                setBackgroundColor(if (conversation?.key != null && conversation.key == selected?.key) RabiMobileUi.accentSurface else RabiMobileUi.surface)
            }
            item.group?.let { group ->
                val expanded = group !in collapsed
                view.contentDescription = item.title + if (expanded) "，已展开" else "，已折叠"
                view.addView(RabiMobileUi.icon(activity, R.drawable.ic_ui_chevron, RabiMobileUi.muted).apply {
                    rotation = if (expanded) 90f else 0f
                }, LinearLayout.LayoutParams(dp(16), dp(16)).apply { marginEnd = dp(6) })
            }
            val labels = column().apply {
                addView(text(item.title, if (item.group == null) 15f else 13f).apply {
                    maxLines = 2
                    ellipsize = android.text.TextUtils.TruncateAt.END
                    if (item.group != null) {
                        setTextColor(RabiMobileUi.muted)
                        setTypeface(typeface, android.graphics.Typeface.BOLD)
                    }
                })
            }.also { view.addView(it, LinearLayout.LayoutParams(0, -2, 1f)) }
            conversation?.let {
                val secondary = listOf(it.preview.take(130), stamp(it.time)).filter(String::isNotBlank).joinToString("  ·  ")
                if (secondary.isNotBlank()) labels.addView(text(secondary, 12f).apply {
                    setTextColor(RabiMobileUi.muted)
                    maxLines = 2
                    ellipsize = android.text.TextUtils.TruncateAt.END
                })
                if (!wide) view.addView(RabiMobileUi.icon(activity, R.drawable.ic_ui_chevron, RabiMobileUi.muted),
                    LinearLayout.LayoutParams(dp(16), dp(16)).apply { marginStart = dp(5) })
            }
            item.preview?.let {
                val time = stamp(it.time)
                if (time.isNotBlank()) labels.addView(text(time, 12f).apply { setTextColor(RabiMobileUi.muted) })
            }
            view
        },
    )
    private val messageAdapter = adapter(
        { messages.size },
        { index -> messages[index] },
        { index ->
            val event = messages[index]
            column().apply {
                setPadding(dp(12), dp(7), dp(12), dp(7))
                addView(text(listOf(event.title, stamp(event.time)).filter(String::isNotBlank).joinToString("  ·  "), 12f)
                    .apply { setTextColor(RabiMobileUi.muted) }, LinearLayout.LayoutParams(-2, -2).apply { gravity = if (event.outgoing) Gravity.END else Gravity.START })
                val instruction = isSessions && event.outgoing && event.text.startsWith("# AGENTS.md instructions for ") &&
                    event.text.contains("<INSTRUCTIONS>") && event.text.contains("</INSTRUCTIONS>")
                val message = messageBubble(event.outgoing).apply {
                    if (instruction) {
                        addView(text("已注入的指令 · " + event.text.lineSequence().first(), 15f))
                    } else if (event.text.isNotBlank()) {
                        addView(MobileMarkdownView(activity, 15f, RabiMobileUi.text).apply {
                            bind(MobileMarkdown.preview(event.text, 1300, Int.MAX_VALUE),
                                truncated = event.text.length > 1300 || event.fullTextId.isNotBlank())
                        })
                    }
                    addSessionImages(event)
                    // Keep the action outside the markup even when the preview ends mid-code block.
                    if (instruction || event.text.length > 1300 || event.fullTextId.isNotBlank()) {
                        addView(action("展开全文") { showFullMessage(event) }.apply { setTextColor(RabiMobileUi.secondary) })
                        setOnClickListener { showFullMessage(event) }
                    }
                }
                addView(message, LinearLayout.LayoutParams(-2, -2).apply {
                    gravity = if (event.outgoing) Gravity.END else Gravity.START
                    topMargin = dp(4)
                })
            }
        },
    )
    private val relatedAdapter = adapter(
        { related.size },
        { index -> related[index] },
        { index -> text(related[index].title, 14f).apply { setPadding(dp(12), dp(12), dp(12), dp(12)); minimumHeight = dp(48) } },
    )

    init {
        channelStrip.addView(row().apply {
            addView(tabScroll, LinearLayout.LayoutParams(0, dp(48), 1f))
            if (!wide) {
                val more = RabiMobileUi.iconAction(activity, R.drawable.ic_ui_more, "查看全部消息渠道") {}
                more.setOnClickListener { showChannelMenu(more) }
                addView(more, fixed())
            }
        })
        channelStrip.addView(View(activity).apply { setBackgroundColor(RabiMobileUi.border) }, LinearLayout.LayoutParams(-1, dp(1)))
        root.addView(channelStrip)
        root.addView(body, LinearLayout.LayoutParams(-1, 0, 1f))
        renderTabs()
        renderBody()
    }

    fun restorePreview(snapshot: RabiPcHistoryPreview.Snapshot?) {
        preview = snapshot
        renderListState()
    }

    fun discardPreview(target: RabiLinkPc? = null, persona: String? = null) {
        previewStore.clear(target, persona)
        if (preview?.let { (target == null || it.matches(target)) && (persona == null || it.roleId == persona) } == true) {
            restorePreview(null)
        }
    }

    fun refreshCatalog() {
        if (roleId == null || !root.isShown || isReading) return
        if (catalogLoading) catalogRefreshPending = true else loadCatalog()
    }

    fun refreshLedgerCatalog(invalidated: Boolean = false) {
        if (roleId == null || !root.isShown || root.windowVisibility != View.VISIBLE || isReading || channel.source != Source.CHAT || isSessions) return
        if (catalogLoading) {
            if (invalidated) ledgerRefreshPending = true
        } else loadCatalog()
    }

    fun refreshNonLedgerCatalog() {
        if (channel.source != Source.CHAT || isSessions) refreshCatalog()
    }

    fun updateScope(target: RabiLinkPc?, persona: RabiPcHistory.Persona?, catalog: List<Channel>, notice: String) {
        val scopeChanged = computer?.id != target?.id || computer?.guid != target?.guid || roleId != persona?.id
        computer = target
        role = persona
        roleId = persona?.id
        scopeNotice = notice
        preview = preview?.takeIf { (target == null || it.matches(target)) && (persona == null || it.roleId == persona.id) }
        val next = RabiPcHistory.historyChannels(catalog)
        if (next != available) {
            available = next
            renderTabs()
        }
        if (scopeChanged || channel !in available) {
            resetCatalog()
            if (channel !in available) channel = available.first()
            renderTabs()
            renderBody()
            if (target != null && persona != null) loadCatalog()
        } else renderListState()
    }

    fun back(): Boolean {
        if (parents.isNotEmpty()) {
            choose(parents.removeLast())
            return true
        }
        if (selected == null || wide) return false
        returnToList()
        refreshNonLedgerCatalog()
        return true
    }

    fun returnToList() {
        if (!isReading) return
        parents.clear()
        clearDetail()
        renderBody()
        refreshLedgerCatalog()
    }

    private fun renderTabs() {
        tabs.removeAllViews()
        tabs.setPadding(dp(10), 0, dp(10), 0)
        var group = ""
        var activeCell: View? = null
        available.forEach { option ->
            val section = channelGroup(option)
            if (group.isNotEmpty() && section != group) tabs.addView(
                View(activity).apply { setBackgroundColor(RabiMobileUi.borderStrong) },
                LinearLayout.LayoutParams(dp(1), dp(20)).apply { marginStart = dp(3); marginEnd = dp(3) },
            )
            group = section
            val cell = FrameLayout(activity)
            val action = RabiMobileUi.compactAction(activity, option.label) { selectChannel(option) }.apply {
                isSelected = option == channel
                textSize = 13f
                setPadding(dp(8), 0, dp(8), 0)
                val color = if (isSelected) RabiMobileUi.secondary else RabiMobileUi.muted
                setTextColor(color)
                val glyph = RabiMobileUi.icon(activity, channelIcon(option), color).drawable
                glyph.setBounds(0, 0, dp(16), dp(16))
                setCompoundDrawablesRelative(glyph, null, null, null)
                compoundDrawablePadding = dp(5)
            }
            cell.addView(action, FrameLayout.LayoutParams(-2, -1))
            if (action.isSelected) {
                activeCell = cell
                cell.addView(View(activity).apply { setBackgroundColor(RabiMobileUi.secondary) },
                    FrameLayout.LayoutParams(-1, dp(2), Gravity.BOTTOM).apply { marginStart = dp(7); marginEnd = dp(7) })
            }
            tabs.addView(cell, LinearLayout.LayoutParams(-2, dp(48)))
        }
        tabScroll.post {
            val cell = activeCell ?: return@post
            val left = tabScroll.scrollX
            val right = left + tabScroll.width
            if (cell.left < left || cell.right > right) tabScroll.smoothScrollTo(cell.left.coerceAtLeast(0), 0)
        }
    }

    private fun selectChannel(option: Channel) {
        if (option == channel) return
        channel = option
        resetCatalog()
        renderTabs()
        renderBody()
        loadCatalog()
    }

    private fun showChannelMenu(anchor: View) {
        PopupMenu(activity, anchor).apply {
            val options = available.withIndex().groupBy { channelGroup(it.value) }
            for ((name, group) in options) {
                val subMenu = menu.addSubMenu(name)
                for ((index, option) in group) subMenu.add(1, index + 1, index, option.label).apply {
                    isCheckable = true
                    isChecked = option == channel
                }
            }
            setOnMenuItemClickListener { item ->
                available.getOrNull(item.itemId - 1)?.let(::selectChannel) != null
            }
            show()
        }
    }

    private fun channelGroup(option: Channel) = when (option.id) {
        "agent", RabiPcHistory.AGENT_SESSIONS -> "Agent"
        "panel", "replies" -> "角色"
        else -> "消息端"
    }

    private fun channelIcon(option: Channel) = when (option.id) {
        "agent" -> R.drawable.ic_ui_send
        "panel" -> R.drawable.ic_ui_account
        "replies" -> R.drawable.ic_ui_back
        "system" -> R.drawable.ic_ui_settings
        "rabilink" -> R.drawable.ic_ui_devices
        "speech" -> R.drawable.ic_ui_mic
        "heartbeat" -> R.drawable.ic_ui_pulse
        else -> R.drawable.ic_ui_messages
    }

    private fun renderBody() {
        body.removeAllViews()
        list = null; transcript = null
        listStatus = null; detailStatus = null; relatedStatus = null
        moreCatalog = null; moreMessages = null; moreRelated = null

        if (wide || selected == null) {
            body.addView(catalogPane(), if (wide) LinearLayout.LayoutParams(dp(284), -1) else fillPane())
        }
        if (wide || selected != null) body.addView(transcriptPane(), fillPane())
        if (sidePanel && selected != null && hasRelated) body.addView(relatedPane(), LinearLayout.LayoutParams(dp(196), -1))
        channelStrip.visibility = if (isReading) View.GONE else View.VISIBLE
        readingChanged(isReading)
        renderListState()
        renderDetailState()
    }

    private fun catalogPane() = column().apply {
        setBackgroundColor(RabiMobileUi.surface)
        addView(row().apply {
            setPadding(dp(2), dp(3), 0, dp(3))
            val search = RabiMobileUi.input(activity, "搜索会话或任务").apply {
                setSingleLine()
                textSize = 14f
                minHeight = 0
                minimumHeight = 0
                setPadding(dp(10), 0, dp(8), 0)
                val magnifier = RabiMobileUi.icon(activity, R.drawable.ic_ui_search, RabiMobileUi.muted).drawable
                magnifier.setBounds(0, 0, dp(16), dp(16))
                setCompoundDrawablesRelative(magnifier, null, null, null)
                compoundDrawablePadding = dp(6)
                setText(query)
                addTextChangedListener(object : TextWatcher {
                    override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                    override fun afterTextChanged(s: Editable?) = Unit
                    override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                        query = s.toString()
                        renderListState()
                        main.removeCallbacks(searchLater)
                        if (channel.source != Source.ENDPOINT) main.postDelayed(searchLater, 250)
                    }
                })
            }
            addView(search, LinearLayout.LayoutParams(0, dp(40), 1f).apply { marginStart = dp(10) })
            addView(RabiMobileUi.iconAction(activity, R.drawable.ic_ui_refresh, "刷新会话") {
                if (roleId == null) retryScope() else refreshCatalog()
            }, fixed())
        })
        listStatus = notice().also { addView(it) }
        list = ListView(activity).apply {
            adapter = catalogAdapter
            setOnItemClickListener { _, _, position, _ ->
                val row = visible[position]
                row.conversation?.let { parents.clear(); choose(it) } ?: row.group?.let {
                    if (!collapsed.add(it)) collapsed.remove(it)
                    renderListState()
                }
            }
        }.also { addView(it, verticalFill()) }
        moreCatalog = action("更多会话") { loadCatalog(more = true) }.also { addView(it) }
    }

    private fun transcriptPane() = column().apply {
        val conversation = selected
        if (conversation == null) {
            addView(notice().apply { text = "选择会话查看消息记录" })
            return@apply
        }
        addView(row().apply {
            if (!wide || parents.isNotEmpty()) addView(RabiMobileUi.iconAction(activity, R.drawable.ic_ui_back, "返回会话列表") { back() }, fixed())
            addView(column().apply {
                setPadding(dp(10), dp(6), 0, dp(6))
                addView(RabiMobileUi.title(activity, conversation.title, 18f).apply { maxLines = 2; ellipsize = android.text.TextUtils.TruncateAt.END })
                if (conversation.subtitle.isNotBlank()) addView(text(conversation.subtitle, 12f).apply {
                    setTextColor(RabiMobileUi.muted); maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.START
                })
            }, LinearLayout.LayoutParams(0, -2, 1f))
            if (hasRelated && !sidePanel) addView(action(relatedTitle, ::showRelated))
            addView(RabiMobileUi.iconAction(activity, R.drawable.ic_ui_refresh, "刷新正文") { loadMessages() }, fixed())
        })
        detailStatus = notice().also { addView(it) }
        moreMessages = action("加载更早的消息") { loadMessages(more = true) }.also { addView(it) }
        transcript = ListView(activity).apply { adapter = messageAdapter; divider = null }.also { addView(it, verticalFill()) }
    }

    private fun relatedPane() = column().apply {
        setBackgroundColor(RabiMobileUi.surface)
        addView(row().apply {
            addView(RabiMobileUi.title(activity, relatedTitle, 15f).apply { setPadding(dp(12), 0, 0, 0) }, LinearLayout.LayoutParams(0, -2, 1f))
            addView(RabiMobileUi.iconAction(activity, R.drawable.ic_ui_refresh, "刷新" + relatedTitle) { loadRelated() }, fixed())
        })
        relatedStatus = notice().also { addView(it) }
        addView(ListView(activity).apply {
            adapter = relatedAdapter
            setOnItemClickListener { _, _, index, _ -> chooseRelated(related[index]) }
        }, verticalFill())
        moreRelated = action("加载更多") { loadRelated(more = true) }.also { addView(it) }
    }

    private fun resetCatalog() {
        main.removeCallbacks(searchLater)
        catalogTicket++
        catalogLoading = false
        catalogError = ""
        catalogRefreshPending = false
        ledgerRefreshPending = false
        catalogCursor = null
        query = ""
        conversations = emptyList()
        collapsed.clear()
        parents.clear()
        clearDetail()
    }

    private fun clearDetail() {
        detailTicket++; relatedTicket++
        selected = null
        messages = emptyList()
        related = emptyList()
        messageCursor = null; relatedCursor = null
        messagesLoading = false; relatedLoading = false
        messageError = ""; relatedError = ""
    }

    private fun choose(conversation: Conversation) {
        clearDetail()
        selected = conversation
        renderBody()
        loadMessages()
        if (hasRelated) loadRelated()
    }

    private fun chooseRelated(conversation: Conversation) {
        selected?.let(parents::addLast)
        choose(conversation)
    }

    private fun loadCatalog(more: Boolean = false) {
        val target = computer ?: return
        val role = roleId ?: return
        val activeRole = this.role ?: return
        if (more && (catalogCursor == null || catalogLoading)) return
        val token = ++catalogTicket
        val source = channel
        val search = query.trim()
        val cursor = if (more) catalogCursor else null
        catalogLoading = true
        catalogError = ""
        renderListState()
        submit({ client.conversations(target, role, source, cursor, search) }) { result ->
            if (token != catalogTicket) return@submit
            catalogLoading = false
            result.onSuccess { page ->
                conversations = ((if (more) conversations else emptyList()) + page.rows).distinctBy { it.key }
                catalogCursor = page.cursor?.takeIf { it != cursor }
                if (page.partial) catalogError = "部分会话暂不可用"
                if (!more && search.isEmpty() && source == available.first() && !page.partial) {
                    preview = null
                    previewStore.save(target, activeRole, page.rows)
                }
                if (wide && selected == null) conversations.firstOrNull()?.let(::choose)
            }.onFailure {
                catalogError = if (it is RabiPcHistory.AccessDenied) {
                    discardPreview(target, role)
                    conversations = emptyList()
                    catalogCursor = null
                    parents.clear()
                    clearDetail()
                    renderBody()
                    "当前账号无法读取这台电脑的记录"
                } else "会话读取失败，点刷新重试"
            }
            renderListState()
            val refreshCatalog = catalogRefreshPending
            val refreshLedger = ledgerRefreshPending
            catalogRefreshPending = false
            ledgerRefreshPending = false
            if (refreshCatalog) loadCatalog()
            else if (refreshLedger && result.exceptionOrNull() !is RabiPcHistory.AccessDenied) refreshLedgerCatalog()
        }
    }

    private fun loadMessages(more: Boolean = false) {
        val target = computer ?: return
        val role = roleId ?: return
        val session = selected ?: return
        if (more && (messageCursor == null || messagesLoading)) return
        val token = ++detailTicket
        val source = channel
        val cursor = if (more) messageCursor else null
        messagesLoading = true
        messageError = ""
        renderDetailState()
        val viewedImages = isSessions && activity.getSharedPreferences("mobile_agent_outbox", Activity.MODE_PRIVATE)
            .getBoolean("showProgress", false)
        submit({ client.conversationMessages(target, role, source, session.key, cursor, viewedImages) { token == detailTicket } }) { result ->
            if (token != detailTicket) return@submit
            messagesLoading = false
            result.onSuccess { page ->
                val ordered = if (source.id == RabiPcHistory.AGENT_SESSIONS) page.events else page.events.sortedBy { it.time }
                val first = transcript?.firstVisiblePosition ?: 0
                val y = transcript?.getChildAt(0)?.top ?: 0
                val anchor = messages.getOrNull(first)?.id
                messages = (ordered + if (more) messages else emptyList()).distinctBy { it.id }
                messageCursor = page.cursor?.takeIf { it != cursor }
                if (page.indexPending) messageError = "部分消息仍在读取"
                renderDetailState()
                val oldPosition = if (more && anchor != null) messages.indexOfFirst { it.id == anchor } else -1
                if (oldPosition >= 0) transcript?.setSelectionFromTop(oldPosition, y)
                else if (messages.isNotEmpty()) transcript?.setSelection(messages.lastIndex)
            }.onFailure {
                messageError = if (it is RabiPcHistory.AccessDenied) {
                    messages = emptyList()
                    messageCursor = null
                    "当前账号无法读取这个会话"
                } else "正文读取失败，点刷新重试"
                renderDetailState()
            }
        }
    }

    private fun loadRelated(more: Boolean = false) {
        val target = computer ?: return
        val role = roleId ?: return
        val session = selected ?: return
        if (more && (relatedCursor == null || relatedLoading)) return
        val token = ++relatedTicket
        val source = channel
        val cursor = if (more) relatedCursor else null
        relatedLoading = true
        relatedError = ""
        renderDetailState()
        submit({ client.conversations(target, role, source, cursor, "", session.key) }) { result ->
            if (token != relatedTicket) return@submit
            relatedLoading = false
            result.onSuccess {
                related = ((if (more) related else emptyList()) + it.rows).distinctBy { row -> row.key }
                relatedCursor = it.cursor?.takeIf { next -> next != cursor }
            }.onFailure {
                relatedError = if (it is RabiPcHistory.AccessDenied) {
                    related = emptyList()
                    relatedCursor = null
                    "当前账号无法读取"
                } else "读取失败，点刷新重试"
            }
            renderDetailState()
        }
    }

    private fun renderListState() {
        val cachedRows = preview?.rows.orEmpty().takeIf {
            query.isBlank() && channel == available.first() && conversations.isEmpty()
        }.orEmpty()
        val matching = conversations.filter {
            query.isBlank() || it.title.contains(query, true) || it.subtitle.contains(query, true) || it.preview.contains(query, true)
        }
        visible = if (cachedRows.isNotEmpty()) cachedRows.map { CatalogRow(it.title, preview = it) }
        else if (isSessions) matching.groupBy { it.subtitle }.flatMap { (project, rows) ->
            val name = project.replace('\\', '/').trimEnd('/').substringAfterLast('/').ifBlank { "其他会话" }
            listOf(CatalogRow(name, group = project)) +
                if (project in collapsed) emptyList() else rows.map { CatalogRow(it.title, conversation = it) }
        } else matching.map { CatalogRow(it.title, conversation = it) }
        catalogAdapter.notifyDataSetChanged()
        showNotice(listStatus, when {
            cachedRows.isNotEmpty() && (catalogError.isNotBlank() || scopeNotice.isNotBlank()) -> "上次会话 · ${catalogError.ifBlank { scopeNotice }}"
            cachedRows.isNotEmpty() -> "已显示上次的会话，连接后可打开"
            scopeNotice.isNotBlank() -> scopeNotice
            roleId == null -> ""
            catalogLoading && visible.isEmpty() -> "正在读取会话…"
            catalogError.isNotBlank() -> catalogError
            visible.isEmpty() -> "暂无会话"
            else -> "${matching.size} 个会话"
        })
        moreCatalog?.apply { visibility = if (catalogCursor != null) View.VISIBLE else View.GONE; isEnabled = !catalogLoading }
    }

    private fun renderDetailState() {
        messageAdapter.notifyDataSetChanged()
        relatedAdapter.notifyDataSetChanged()
        showNotice(detailStatus, when {
            messageError.isNotBlank() -> messageError
            messagesLoading && messages.isEmpty() -> "正在读取正文…"
            messages.isEmpty() -> "此会话暂无消息"
            else -> ""
        })
        showNotice(relatedStatus, when {
            relatedError.isNotBlank() -> relatedError
            relatedLoading && related.isEmpty() -> "正在读取…"
            related.isEmpty() -> "暂无" + relatedTitle
            else -> ""
        })
        moreMessages?.apply { visibility = if (messageCursor != null) View.VISIBLE else View.GONE; isEnabled = !messagesLoading }
        moreRelated?.apply { visibility = if (relatedCursor != null) View.VISIBLE else View.GONE; isEnabled = !relatedLoading }
    }

    private fun showRelated() {
        val rows = related
        if (rows.isEmpty()) {
            AlertDialog.Builder(activity).setTitle(relatedTitle)
                .setMessage(relatedError.ifBlank { if (relatedLoading) "正在读取…" else "暂无" + relatedTitle })
                .setPositiveButton("关闭", null).show()
            return
        }
        val dialog = AlertDialog.Builder(activity).setTitle(relatedTitle)
            .setItems(rows.map { it.title }.toTypedArray()) { _, index -> chooseRelated(rows[index]) }
            .setNegativeButton("关闭", null)
        if (relatedCursor != null) dialog.setNeutralButton("加载更多") { _, _ -> loadRelated(more = true) }
        dialog.show()
    }

    private fun messageBubble(outgoing: Boolean) = object : LinearLayout(activity) {
        private val limit = dp((activity.resources.configuration.screenWidthDp * if (wide) 0.40 else 0.86).toInt())

        init {
            orientation = VERTICAL
            background = RabiMobileUi.panel(activity, if (outgoing) RabiMobileUi.accentSurface else RabiMobileUi.surface, RabiMobileUi.border, 14)
            setPadding(dp(12), dp(9), dp(12), dp(9))
        }

        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val cap = MeasureSpec.getMode(widthMeasureSpec) == MeasureSpec.UNSPECIFIED || MeasureSpec.getSize(widthMeasureSpec) > limit
            super.onMeasure(if (cap) MeasureSpec.makeMeasureSpec(limit, MeasureSpec.AT_MOST) else widthMeasureSpec, heightMeasureSpec)
        }
    }

    private fun LinearLayout.addSessionImages(event: Event) {
        if (!isSessions || event.images.isEmpty()) return
        val target = computer ?: return
        val session = selected?.key ?: return
        addView(MobileSessionImages(activity) { id -> client.sessionImage(target, session, id) }.apply {
            bind(event.images)
        }, LinearLayout.LayoutParams(-2, -2))
    }

    private fun showFullMessage(event: Event) {
        val content = MobileMarkdownView(activity, 16f, RabiMobileUi.text).apply { bind(event.text) }
        val body = column().apply {
            setPadding(dp(18), dp(12), dp(18), dp(12))
            addView(content)
            addSessionImages(event)
        }
        val dialog = AlertDialog.Builder(activity).setTitle(event.title)
            .setView(ScrollView(activity).apply { addView(body) }).setPositiveButton("关闭", null).show()
        val target = computer ?: return
        val role = roleId ?: return
        if (event.fullTextId.isNotBlank()) submit({ client.messageText(target, role, event) }) { result ->
            if (!dialog.isShowing) return@submit
            result.onSuccess { full -> content.bind(full) }
                .onFailure { body.addView(notice().apply { text = "全文暂不可用" }) }
        }
    }

    private fun <T> submit(work: () -> T, receive: (Result<T>) -> Unit) {
        worker.execute { val result = runCatching(work); main.post { if (!closed) receive(result) } }
    }

    override fun close() {
        closed = true
        worker.shutdownNow()
        main.removeCallbacksAndMessages(null)
    }

    private fun adapter(size: () -> Int, item: (Int) -> Any, view: (Int) -> View) = object : BaseAdapter() {
        override fun getCount() = size()
        override fun getItem(position: Int) = item(position)
        override fun getItemId(position: Int) = position.toLong()
        override fun getView(position: Int, recycled: View?, parent: ViewGroup): View = view(position)
    }
    private fun showNotice(view: TextView?, value: String) { view?.text = value; view?.visibility = if (value.isBlank()) View.GONE else View.VISIBLE }
    private fun stamp(time: Long) = if (time > 0) date.format(Date(time)) else ""
    private fun text(value: String, size: Float) = TextView(activity).apply { text = value; textSize = size; setTextColor(RabiMobileUi.text) }
    private fun notice() = text("", 13f).apply { setPadding(dp(12), dp(5), dp(12), dp(5)); setTextColor(RabiMobileUi.muted) }
    private fun action(value: String, click: () -> Unit) = RabiMobileUi.compactAction(activity, value, click)
    private fun dp(value: Int) = RabiMobileUi.dp(activity, value)
    private fun row() = LinearLayout(activity).apply { gravity = Gravity.CENTER_VERTICAL }
    private fun column() = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    private fun fillPane() = LinearLayout.LayoutParams(0, -1, 1f)
    private fun verticalFill() = LinearLayout.LayoutParams(-1, 0, 1f)
    private fun fixed() = LinearLayout.LayoutParams(dp(48), dp(48))
}
