package com.rabi.link

import android.app.Activity
import android.app.AlertDialog
import android.app.DatePickerDialog
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.BaseAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ScrollView
import android.widget.TextView
import com.rabi.link.RabiPcHistory.Channel
import com.rabi.link.RabiPcHistory.Event
import com.rabi.link.RabiPcHistory.Source
import com.rabi.link.recording.RecordingTimeRuler
import com.rabiroute.sdk.RabiHttpException
import com.rabiroute.sdk.RabiLinkPc
import java.text.DateFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Date
import java.util.concurrent.Executors

internal class RabiPcHistoryView(
    private val activity: Activity,
    val connection: RabiLinkRelayConfig,
    private val returnToMessages: () -> Unit,
    private val openLocalCapture: () -> Unit,
) : AutoCloseable {
    val root = column().apply { setBackgroundColor(RabiMobileUi.background) }
    private val client = RabiPcHistory(activity, connection)
    private val previewStore = RabiPcHistoryPreview(activity, connection)
    private var header: View? = null
    private val conversationHistory = RabiPcConversationHistoryView(activity, client, previewStore, ::refreshScope) { reading ->
        if (!timeline) header?.visibility = if (reading) View.GONE else View.VISIBLE
    }
    private val worker = Executors.newFixedThreadPool(3)
    private val main = Handler(Looper.getMainLooper())
    private class Lane {
        val entries = linkedMapOf<String, Event>()
        var cursor: String? = null
        var loading = false
        var failed = false
        var indexPending = false
    }

    private val lanes = mutableMapOf<Source, Lane>()
    private var computer: RabiLinkPc? = null
    private var computers = emptyList<RabiLinkPc>()
    private var cachedComputers = emptyList<RabiComputerDirectoryCache.Computer>()
    private var readingDirectoryCache = connection.configured
    private var directoryLoading = false
    private var directoryLoaded = false
    private var directoryRefreshPending = false
    private var updateScopeChoices: (() -> Unit)? = null
    private var persona: RabiPcHistory.Persona? = null
    private var personasLoading = false
    private var personas = emptyList<RabiPcHistory.Persona>()
    private var channels = emptyList<Channel>()
    private var channel: Channel? = null
    private var opening = ""
    private var scopeRequest = 0
    private var generation = 0
    private var closed = false
    private var timeline = false
    private var focus = System.currentTimeMillis()
    private var selected: Event? = null
    private var renderedImagePath: String? = null
    private var events = emptyList<Event>()
    private lateinit var scopeLabel: TextView
    private lateinit var scopeAction: LinearLayout
    private lateinit var channelButton: Button
    private lateinit var status: TextView
    private lateinit var list: ListView
    private lateinit var older: Button
    private lateinit var detail: TextView
    private lateinit var image: ImageView
    private lateinit var date: Button
    private var ruler: RecordingTimeRuler? = null
    private val dateFormat = DateFormat.getDateInstance(DateFormat.MEDIUM)
    private val timeFormat = DateFormat.getTimeInstance(DateFormat.MEDIUM)

    fun closeTimeline(): Boolean {
        if (!timeline) return conversationHistory.back()
        timeline = false
        if (channel?.source == Source.CAPTURE) reset(null, read = false)
        render()
        refreshVisibleLedger()
        conversationHistory.refreshNonLedgerCatalog()
        return true
    }

    fun openMessageHistory() {
        if (timeline) closeTimeline()
        conversationHistory.returnToList()
    }

    private fun render() {
        root.removeAllViews()
        ruler = null
        renderedImagePath = null
        header = row().apply {
            setPadding(dp(4), dp(4), dp(10), dp(4))
            minimumHeight = dp(60)
            addView(RabiMobileUi.iconAction(activity, R.drawable.ic_ui_back, if (timeline) "返回消息记录" else "返回消息") {
                if (timeline) closeTimeline() else returnToMessages()
            }, fixed(48))
            scopeAction = column().apply {
                gravity = Gravity.CENTER_VERTICAL
                minimumHeight = dp(48)
                isFocusable = true
                setOnClickListener { chooseScope() }
                addView(RabiMobileUi.title(activity, if (timeline) "全天记录" else "消息记录", 21f).apply { maxLines = 1 })
                scopeLabel = text("选择电脑和角色", 12f).apply {
                    setTextColor(RabiMobileUi.muted)
                    maxLines = 1
                    ellipsize = android.text.TextUtils.TruncateAt.END
                    val arrow = RabiMobileUi.icon(activity, R.drawable.ic_ui_chevron, RabiMobileUi.muted).drawable
                    arrow.setBounds(0, 0, dp(14), dp(14))
                    setCompoundDrawablesRelative(null, null, arrow, null)
                    compoundDrawablePadding = dp(3)
                }.also { addView(it, LinearLayout.LayoutParams(-2, -2)) }
            }.also { addView(it, LinearLayout.LayoutParams(0, -2, 1f)) }
            if (timeline) {
                addView(RabiMobileUi.compactAction(activity, "本机采集", openLocalCapture))
            } else {
                addView(RabiMobileUi.labeledAction(activity, R.drawable.ic_ui_timeline, "全天记录") {
                    timeline = true
                    render()
                    ensureSources()
                })
            }
            visibility = if (!timeline && conversationHistory.isReading) View.GONE else View.VISIBLE
        }.also { root.addView(it) }
        if (!timeline) {
            root.addView(conversationHistory.root, LinearLayout.LayoutParams(-1, 0, 1f))
            renderRows()
            return
        }
        root.addView(row().apply {
            setPadding(dp(12), 0, dp(12), 0)
            channelButton = choice("全部来源", ::chooseChannel).also { addView(it, weighted()) }
            addView(RabiMobileUi.iconAction(activity, R.drawable.ic_ui_refresh, "刷新记录") {
                when {
                    computer == null -> refreshDirectory()
                    persona == null -> loadPersonas(computer!!)
                    else -> selectPersona(persona!!)
                }
            }, fixed(48))
        })
        if (timeline) {
            root.addView(row().apply {
                setPadding(dp(12), 0, dp(12), 0)
                date = choice("", ::chooseDate).also { addView(it, weighted()) }
                addView(RabiMobileUi.iconAction(activity, R.drawable.ic_ui_back, "上一个事件") { step(-1) }, fixed(48))
                addView(RabiMobileUi.compactAction(activity, "现在") { moveTo(System.currentTimeMillis()) })
                addView(RabiMobileUi.iconAction(activity, R.drawable.ic_ui_chevron, "下一个事件") { step(1) }, fixed(48))
            })
            ruler = RecordingTimeRuler(activity).apply {
                contentDescription = "全天记录时间轴，左右拖动，双指缩放"
                onMove = { time, finished ->
                    if (finished) moveTo(time, updateRuler = false)
                }
                root.addView(this, LinearLayout.LayoutParams(-1, dp(112)).apply { setMargins(dp(12), 0, dp(12), 0) })
            }
            detail = text("选择时间轴上的事件", 14f).apply {
                setPadding(dp(16), dp(8), dp(16), dp(4))
                maxLines = 4
                ellipsize = android.text.TextUtils.TruncateAt.END
                setOnClickListener { selected?.let(::showDetail) }
            }.also { root.addView(it) }
            image = ImageView(activity).apply {
                scaleType = ImageView.ScaleType.FIT_CENTER
                contentDescription = "采集画面"
                visibility = View.GONE
                setOnClickListener { selected?.let(::showDetail) }
            }.also { root.addView(it, LinearLayout.LayoutParams(-1, dp(132))) }
        }
        status = text("", 14f).apply { setPadding(dp(16), dp(6), dp(16), dp(6)) }.also { root.addView(it) }
        list = ListView(activity).apply {
            divider = android.graphics.drawable.ColorDrawable(RabiMobileUi.border)
            dividerHeight = dp(1)
            adapter = eventAdapter
            setOnItemClickListener { _, _, position, _ ->
                val event = events[position]
                if (timeline) select(event) else showDetail(event)
            }
        }.also { root.addView(it, LinearLayout.LayoutParams(-1, 0, 1f)) }
        older = RabiMobileUi.compactAction(activity, "加载更早的记录", ::nextPage)
            .also { root.addView(it, LinearLayout.LayoutParams(-1, dp(48))) }
        renderRows()
    }

    private val eventAdapter = object : BaseAdapter() {
        override fun getCount() = events.size
        override fun getItem(position: Int) = events[position]
        override fun getItemId(position: Int) = position.toLong()
        override fun getView(position: Int, recycled: View?, parent: ViewGroup): View {
            val view = (recycled as? LinearLayout) ?: column().apply {
                setPadding(dp(16), dp(9), dp(16), dp(9))
                addView(text("", 13f))
                addView(text("", 15f).apply { maxLines = 2; ellipsize = android.text.TextUtils.TruncateAt.END })
            }
            val event = events[position]
            (view.getChildAt(0) as TextView).text = "${stamp(event.time)}    ${event.title}"
            (view.getChildAt(1) as TextView).text = event.text.ifBlank { event.source.label }
            view.setBackgroundColor(if (timeline && selected?.id == event.id) RabiMobileUi.accentSurface else RabiMobileUi.surface)
            return view
        }
    }

    init {
        render()
        if (connection.configured) {
            submit({ RabiComputerDirectoryCache.read(activity, connection).orEmpty() to previewStore.read() }) { result ->
                if (RabiLinkRelaySettings.load(activity) != connection) return@submit
                val snapshot = result.getOrNull()
                cachedComputers = snapshot?.first.orEmpty()
                conversationHistory.restorePreview(snapshot?.second)
                readingDirectoryCache = false
                renderRows()
                refreshDirectory()
                updateScopeChoices?.invoke()
            }
        } else refreshDirectory()
    }

    private fun ledgerVisible() = !closed && !timeline && root.isShown &&
        root.windowVisibility == View.VISIBLE && !conversationHistory.isReading

    fun refreshVisibleLedger(invalidated: Boolean = false) {
        if (ledgerVisible() && RabiLinkRelaySettings.load(activity) == connection) {
            conversationHistory.refreshLedgerCatalog(invalidated)
        }
    }

    fun refreshForHistoryInvalidation(event: RabiPcHistory.CatalogInvalidation) {
        if (!ledgerVisible()) return
        val relay = RabiLinkRelaySettings.load(activity)
        if (relay == connection && event.matches(true, AiuiGlassesClient.accountScope(relay), computer)) {
            conversationHistory.refreshLedgerCatalog(invalidated = true)
        }
    }

    fun refreshDirectory(invalidated: Boolean = false) {
        if (!connection.configured) {
            opening = "请先在设置连接电脑"
            renderRows()
            return
        }
        if (readingDirectoryCache) return
        if (directoryLoading) {
            if (invalidated) directoryRefreshPending = true
            return
        }
        directoryLoading = true
        if (computer == null && cachedComputers.isEmpty() && conversationHistory.preview == null && !directoryLoaded) {
            opening = "正在读取已连接电脑…"
            renderRows()
        }
        submit(client::directory) { result ->
            directoryLoading = false
            if (RabiLinkRelaySettings.load(activity) != connection) return@submit
            result.onSuccess { directory ->
                directoryLoaded = true
                computers = directory.workers
                cachedComputers = computers.map { RabiComputerDirectoryCache.Computer(it.id, it.name) }
                RabiComputerDirectoryCache.save(activity, connection, computers)
                val current = computer?.let { active -> computers.firstOrNull { it.id == active.id && it.guid == active.guid } }
                val restored = conversationHistory.preview?.let { preview ->
                    computers.firstOrNull(preview::matches).also { if (it == null) conversationHistory.discardPreview() }
                }
                val preferred = current ?: restored
                    ?: computers.firstOrNull { it.id == directory.selectedTargetDeviceId && it.online }
                    ?: computers.firstOrNull { it.online }
                if (preferred != null) {
                    if (current == null || (persona == null && preferred.online && !personasLoading)) {
                        loadPersonas(preferred)
                    } else {
                        computer = preferred
                        renderRows()
                        if (preferred.online && !timeline) conversationHistory.refreshCatalog()
                    }
                } else {
                    if (computer != null) clearScope()
                    opening = "当前没有在线电脑"
                    renderRows()
                }
            }.onFailure { failure ->
                directoryLoaded = false
                computers = emptyList()
                if (failure is RabiHttpException && failure.statusCode in setOf(401, 403)) {
                    conversationHistory.discardPreview()
                    RabiComputerDirectoryCache.clear(activity, connection)
                    cachedComputers = emptyList()
                    clearScope()
                }
                opening = "电脑列表读取失败，点刷新重试"
                renderRows()
            }
            updateScopeChoices?.invoke()
            if (directoryRefreshPending) {
                directoryRefreshPending = false
                refreshDirectory()
            }
        }
    }

    private fun refreshScope() {
        val target = computer
        if (target != null && target.online && persona == null && !personasLoading) loadPersonas(target) else refreshDirectory()
    }

    private fun clearScope() {
        scopeRequest++
        personasLoading = false
        computer = null
        persona = null
        personas = emptyList()
        channels = emptyList()
        reset(null, read = false)
    }

    private fun loadPersonas(target: RabiLinkPc) {
        val ticket = ++scopeRequest
        computer = target
        persona = null
        personas = emptyList()
        channels = emptyList()
        opening = when {
            !target.online -> "这台电脑离线"
            conversationHistory.preview?.matches(target) == true -> ""
            else -> "正在读取角色…"
        }
        personasLoading = target.online
        reset(null, read = false)
        if (!target.online) return
        submit({ client.personas(target) }) { result ->
            if (ticket != scopeRequest) return@submit
            personasLoading = false
            result.onSuccess {
                personas = it
                val restoredRole = conversationHistory.preview?.takeIf { snapshot -> snapshot.matches(target) }?.let { snapshot ->
                    it.firstOrNull { role -> role.id == snapshot.roleId }.also { role ->
                        if (role == null) conversationHistory.discardPreview()
                    }
                }
                if (it.isEmpty()) { opening = "这台电脑暂无角色"; renderRows() }
                else selectPersona(restoredRole ?: it.first())
            }.onFailure {
                if (it is RabiPcHistory.AccessDenied) conversationHistory.discardPreview(target)
                opening = "角色读取失败，点刷新重试"
                renderRows()
            }
        }
    }

    private fun selectPersona(role: RabiPcHistory.Persona) {
        val target = computer ?: return
        val ticket = ++scopeRequest
        personasLoading = false
        val sameRole = persona?.id == role.id
        persona = role
        opening = ""
        if (!sameRole) channels = emptyList()
        reset(if (sameRole) channel else null)
        submit({ client.channels(target, role.id) }) { result ->
            if (ticket == scopeRequest) result.onSuccess { channels = it; renderRows() }
        }
    }

    private fun reset(filter: Channel?, read: Boolean = true) {
        generation++
        channel = filter
        lanes.clear()
        selected = null
        focus = System.currentTimeMillis()
        if (read && timeline) ensureSources() else renderRows()
    }

    private fun sources(): List<Source> = channel?.let { listOf(it.source) }
        ?: if (timeline) Source.entries else listOf(Source.ENDPOINT, Source.CHAT)

    private fun ensureSources() {
        sources().filterNot(lanes::containsKey).forEach { load(it, Lane().also { lane -> lanes[it] = lane }) }
        renderRows()
    }

    private fun nextPage() {
        for (source in sources()) {
            val lane = lanes[source] ?: continue
            if (!lane.loading && (lane.cursor != null || lane.failed || lane.indexPending)) load(source, lane)
        }
        renderRows()
    }

    private fun load(source: Source, lane: Lane) {
        val target = computer ?: return
        val role = persona ?: return
        val version = generation
        val filter = channel?.takeIf { it.source == source }
        val cursor = lane.cursor
        lane.loading = true
        lane.failed = false
        submit({ client.page(target, role.id, source, filter, cursor) }) { result ->
            if (version != generation) return@submit
            lane.loading = false
            result.onSuccess {
                it.events.forEach { event -> lane.entries[event.id] = event }
                lane.cursor = it.cursor?.takeIf { next -> next != cursor }
                lane.indexPending = it.indexPending
            }.onFailure { lane.failed = true }
            renderRows()
        }
    }

    private fun renderRows() {
        val preview = conversationHistory.preview?.takeIf { cached ->
            !timeline && (computer?.let(cached::matches) ?: true) && (persona?.id?.let { it == cached.roleId } ?: true)
        }
        val scope = listOfNotNull(persona?.name ?: preview?.roleName, computer?.name ?: preview?.computerName)
            .filter(String::isNotBlank).joinToString(" · ")
        scopeLabel.text = scope.ifBlank { "选择电脑和角色" }
        scopeAction.contentDescription = if (scope.isBlank()) "选择电脑和角色" else "选择电脑和角色，$scope"
        if (!timeline) {
            conversationHistory.updateScope(computer, persona, channels, opening)
            return
        }
        val activeLanes = sources().mapNotNull(lanes::get)
        val anchor = events.getOrNull(list.firstVisiblePosition)?.id
        val offset = list.getChildAt(0)?.top ?: 0
        events = activeLanes.flatMap { it.entries.values }.sortedWith(compareByDescending<Event> { it.time }.thenBy { it.id })
        channelButton.text = channel?.label ?: "全部来源"
        channelButton.isEnabled = persona != null
        val loading = activeLanes.any { it.loading }
        val partial = activeLanes.any { it.failed || it.indexPending }
        status.text = when {
            opening.isNotBlank() -> opening
            loading && events.isEmpty() -> "正在读取记录…"
            partial -> "部分来源暂不可用，点下方重试"
            events.isEmpty() -> "暂无记录"
            else -> ""
        }
        status.visibility = if (status.text.isEmpty()) View.GONE else View.VISIBLE
        eventAdapter.notifyDataSetChanged()
        if (anchor != null) events.indexOfFirst { it.id == anchor }.takeIf { it >= 0 }?.let { list.setSelectionFromTop(it, offset) }
        val canLoad = activeLanes.any { it.cursor != null || it.failed || it.indexPending }
        older.visibility = if (canLoad) View.VISIBLE else View.GONE
        older.isEnabled = !loading
        older.text = if (partial) "继续读取或重试" else "加载更早的记录"
        if (timeline) {
            val tracks = sources()
            ruler?.setEventTracks(tracks.map { source ->
                val color = when (source) {
                    Source.ENDPOINT -> RabiMobileUi.secondary
                    Source.CHAT -> RabiMobileUi.primary
                    Source.CAPTURE -> RabiMobileUi.warning
                }
                RecordingTimeRuler.EventTrack(source.label, color, events.filter { it.source == source }.map { it.time })
            })
            ruler?.setPosition(focus, false)
            date.text = dateFormat.format(Date(focus))
            showPreview()
        }
    }

    private fun select(event: Event) {
        selected = event
        focus = event.time
        ruler?.setPosition(focus, false)
        date.text = dateFormat.format(Date(focus))
        showPreview()
        eventAdapter.notifyDataSetChanged()
    }

    private fun showPreview() {
        val event = selected
        detail.text = if (event == null) "选择时间轴上的事件"
            else "${stamp(event.time)} · ${event.title}\n${event.text}"
        val path = event?.imagePath?.takeIf { it.isNotBlank() }
        if (path == null) {
            renderedImagePath = null
            image.setImageDrawable(null)
            image.visibility = View.GONE
            return
        }
        if (path == renderedImagePath) return
        renderedImagePath = path
        image.setImageDrawable(null)
        image.visibility = View.GONE
        val target = computer ?: return
        val role = persona ?: return
        submit({ client.captureImage(target, role.id, path) }) { result ->
            if (!timeline || selected?.id != event.id || computer?.id != target.id || persona?.id != role.id) return@submit
            result.onSuccess { image.setImageBitmap(it); image.visibility = View.VISIBLE }
                .onFailure { detail.text = detail.text.toString().trimEnd() + "\n画面暂不可用，点此重试" }
        }
    }

    private fun moveTo(time: Long, updateRuler: Boolean = true) {
        focus = time
        val window = ruler?.visibleRange()
        selected = events.filter { if (window == null || updateRuler) dateKey(it.time) == dateKey(time) else it.time in window }
            .minByOrNull { kotlin.math.abs(it.time - time) }
        if (updateRuler) ruler?.setPosition(time, false)
        date.text = dateFormat.format(Date(focus))
        events.indexOf(selected).takeIf { it >= 0 }?.let(list::setSelection)
        showPreview()
        eventAdapter.notifyDataSetChanged()
    }

    private fun step(direction: Int) {
        val index = events.indexOf(selected)
        val event = when {
            index >= 0 -> events.getOrNull(index - direction)
            direction < 0 -> events.firstOrNull { it.time <= focus }
            else -> events.lastOrNull { it.time >= focus }
        }
        if (event == null) {
            if (direction < 0 && lanes.values.any { it.cursor != null }) nextPage()
            return
        }
        select(event)
        list.setSelection(events.indexOf(event))
    }

    private fun chooseDate() {
        val day = dateKey(focus)
        DatePickerDialog(activity, { _, year, month, number ->
            val next = LocalDate.of(year, month + 1, number)
            val first = events.firstOrNull { dateKey(it.time) == next }
            if (first != null) {
                select(first)
                list.setSelection(events.indexOf(first))
            } else {
                val noon = next.atTime(12, 0).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
                moveTo(noon.coerceAtMost(System.currentTimeMillis()))
                if (events.lastOrNull()?.let { next < dateKey(it.time) } != false) nextPage()
            }
        }, day.year, day.monthValue - 1, day.dayOfMonth).apply { datePicker.maxDate = System.currentTimeMillis() }.show()
    }

    private fun chooseScope() {
        if (!connection.configured) return
        var target = computers.firstOrNull { it.id == computer?.id }
            ?: computers.firstOrNull { it.online } ?: computers.firstOrNull()
        var targetId = target?.id ?: computer?.id ?: cachedComputers.firstOrNull()?.id
        var roles = if (target != null && target.id == computer?.id) personas else emptyList()
        var visibleComputers = emptyList<RabiComputerDirectoryCache.Computer>()
        var visibleRoles = roles
        var ticket = 0
        var message = ""
        val search = RabiMobileUi.input(activity, "搜索电脑或角色").apply { isSingleLine = true }
        val computerList = ListView(activity).apply { choiceMode = ListView.CHOICE_MODE_SINGLE }
        val roleList = ListView(activity).apply { choiceMode = ListView.CHOICE_MODE_SINGLE }
        val state = text("", 13f).apply { setTextColor(RabiMobileUi.muted) }
        val stacked = activity.resources.configuration.screenWidthDp < 400
        val listHeight = (activity.resources.configuration.screenHeightDp * 0.48).toInt().coerceIn(168, 280)
        val choices = LinearLayout(activity).apply {
            orientation = if (stacked) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
            addView(column().apply {
                addView(RabiMobileUi.title(activity, "电脑", 14f))
                addView(computerList, LinearLayout.LayoutParams(-1, dp(if (stacked) listHeight / 3 else listHeight)))
            }, if (stacked) LinearLayout.LayoutParams(-1, -2) else LinearLayout.LayoutParams(0, -2, 2f))
            addView(column().apply {
                setPadding(if (stacked) 0 else dp(8), if (stacked) dp(8) else 0, 0, 0)
                addView(RabiMobileUi.title(activity, "角色", 14f))
                addView(state)
                addView(roleList, LinearLayout.LayoutParams(-1, dp(if (stacked) listHeight * 2 / 3 else listHeight)))
            }, if (stacked) LinearLayout.LayoutParams(-1, -2) else LinearLayout.LayoutParams(0, -2, 3f))
        }
        val dialog = AlertDialog.Builder(activity).setTitle("选择电脑和角色").setNegativeButton("取消", null)
            .setNeutralButton("刷新电脑列表", null)
            .setView(column().apply {
                setPadding(dp(16), 0, dp(16), 0)
                addView(search, LinearLayout.LayoutParams(-1, dp(46)).apply { bottomMargin = dp(10) })
                addView(choices)
            }).create()
        fun updateChoices() {
            val query = search.text.toString().trim()
            val live = computers.associateBy { it.id }
            visibleComputers = cachedComputers.filter { it.id == targetId || it.name.contains(query, true) }
            visibleRoles = roles.filter { it.name.contains(query, true) || target?.name?.contains(query, true) == true }
            computerList.adapter = ArrayAdapter(activity, android.R.layout.simple_list_item_single_choice,
                visibleComputers.map { row -> row.name.ifBlank { row.id } + when (live[row.id]?.online) {
                    true -> ""
                    false -> "（离线）"
                    null -> "（状态未确认）"
                } })
            visibleComputers.indexOfFirst { it.id == targetId }.takeIf { it >= 0 }?.let { computerList.setItemChecked(it, true) }
            roleList.adapter = ArrayAdapter(activity, android.R.layout.simple_list_item_single_choice, visibleRoles.map { it.name })
            visibleRoles.indexOfFirst { targetId == computer?.id && it.id == persona?.id }.takeIf { it >= 0 }?.let { roleList.setItemChecked(it, true) }
            state.text = message.ifBlank { if (visibleRoles.isEmpty()) "暂无匹配角色" else "" }
            state.visibility = if (state.text.isBlank()) View.GONE else View.VISIBLE
        }
        fun readRoles() {
            val requested = target
            val request = ++ticket
            roles = emptyList()
            message = when {
                requested == null && (readingDirectoryCache || directoryLoading) -> "正在更新电脑状态…"
                requested == null && !directoryLoaded -> "电脑状态未确认，点电脑名称重试"
                requested == null -> "暂无已连接的电脑"
                requested.online -> "正在读取角色…"
                else -> "这台电脑离线"
            }
            updateChoices()
            if (requested?.online != true) return
            submit({ client.personas(requested) }) {
                if (!dialog.isShowing || request != ticket) return@submit
                roles = it.getOrDefault(emptyList())
                message = if (it.isFailure) "角色读取失败，点电脑名称重试" else ""
                updateChoices()
            }
        }
        search.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = updateChoices()
            override fun afterTextChanged(s: Editable?) = Unit
        })
        computerList.setOnItemClickListener { _, _, position, _ ->
            targetId = visibleComputers[position].id
            target = computers.firstOrNull { it.id == targetId }
            if (target == null) refreshDirectory()
            readRoles()
        }
        roleList.setOnItemClickListener { _, _, position, _ ->
            val selectedComputer = target ?: return@setOnItemClickListener
            val choice = visibleRoles[position]
            if (computer?.id != selectedComputer.id) persona = null
            computer = selectedComputer
            personas = roles
            dialog.dismiss()
            selectPersona(choice)
        }
        updateScopeChoices = {
            val refreshed = computers.firstOrNull { it.id == targetId }
                ?: computers.firstOrNull { it.online } ?: computers.firstOrNull()
            val changed = target?.id != refreshed?.id || target?.online != refreshed?.online
            target = refreshed
            targetId = refreshed?.id ?: targetId
            if (changed || target == null) readRoles() else updateChoices()
        }
        dialog.setOnDismissListener { updateScopeChoices = null }
        dialog.show()
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener {
            refreshDirectory()
            if (target == null) readRoles()
        }
        dialog.window?.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
        if (!directoryLoaded) refreshDirectory()
        if (roles.isEmpty()) readRoles() else updateChoices()
    }

    private fun chooseChannel() {
        val options = channels + if (timeline) listOf(Channel(Source.CAPTURE, "", Source.CAPTURE.label)) else emptyList()
        picker("来源", listOf("全部来源") + options.map { it.label }) { reset(options.getOrNull(it - 1)) }
    }

    private fun picker(title: String, names: List<String>, select: (Int) -> Unit) {
        val query = EditText(activity).apply { hint = "搜索$title"; isSingleLine = true }
        val results = ListView(activity)
        val content = column().apply { setPadding(dp(16), 0, dp(16), 0); addView(query); addView(results, LinearLayout.LayoutParams(-1, dp(280))) }
        val dialog = AlertDialog.Builder(activity).setTitle(title).setView(content).setNegativeButton("取消", null).create()
        var visible = names.indices.toList()
        fun filter(value: String) {
            visible = names.indices.filter { names[it].contains(value, ignoreCase = true) }
            results.adapter = ArrayAdapter(activity, android.R.layout.simple_list_item_1, visible.map(names::get))
        }
        filter("")
        query.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = filter(s.toString())
            override fun afterTextChanged(s: Editable?) = Unit
        })
        results.setOnItemClickListener { _, _, index, _ -> dialog.dismiss(); select(visible[index]) }
        dialog.show()
    }

    private fun showDetail(event: Event) {
        val target = computer ?: return
        val role = persona ?: return
        val body = text(event.text.ifBlank { event.source.label }, 16f).apply { setPadding(dp(20), dp(14), dp(20), dp(14)) }
        val content = column().apply { addView(body) }
        val dialog = AlertDialog.Builder(activity).setTitle(event.title + " · " + stamp(event.time))
            .setView(ScrollView(activity).apply { addView(content) }).setPositiveButton("关闭", null).show()
        if (event.fullTextId.isNotBlank()) submit({ client.messageText(target, role.id, event) }) { result ->
            if (dialog.isShowing) body.text = result.getOrElse { event.text + "\n全文暂不可用" }
        }
        if (event.imagePath.isNotBlank()) submit({ client.captureImage(target, role.id, event.imagePath) }) { result ->
            if (!dialog.isShowing) return@submit
            result.onSuccess { bitmap -> content.addView(ImageView(activity).apply {
                adjustViewBounds = true
                contentDescription = "采集画面"
                setImageBitmap(bitmap)
            }, LinearLayout.LayoutParams(-1, -2)) }.onFailure { body.text = "画面暂不可用" }
        }
    }

    private fun <T> submit(task: () -> T, receive: (Result<T>) -> Unit) {
        worker.execute {
            val result = runCatching(task)
            main.post { if (!closed) receive(result) }
        }
    }

    override fun close() {
        closed = true
        conversationHistory.close()
        worker.shutdownNow()
        main.removeCallbacksAndMessages(null)
        client.close()
    }

    private fun dateKey(time: Long) = Instant.ofEpochMilli(time).atZone(ZoneId.systemDefault()).toLocalDate()
    private fun stamp(time: Long) = "${dateFormat.format(Date(time))} ${timeFormat.format(Date(time))}"
    private fun dp(value: Int) = RabiMobileUi.dp(activity, value)
    private fun row() = LinearLayout(activity).apply { gravity = Gravity.CENTER_VERTICAL }
    private fun column() = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    private fun text(value: String, size: Float) = TextView(activity).apply { text = value; textSize = size; setTextColor(RabiMobileUi.text) }
    private fun choice(value: String, onClick: () -> Unit) = RabiMobileUi.compactAction(activity, value, onClick).apply {
        maxLines = 1
        ellipsize = android.text.TextUtils.TruncateAt.END
    }
    private fun weighted() = LinearLayout.LayoutParams(0, dp(48), 1f)
    private fun fixed(value: Int) = LinearLayout.LayoutParams(dp(value), dp(value))
}
