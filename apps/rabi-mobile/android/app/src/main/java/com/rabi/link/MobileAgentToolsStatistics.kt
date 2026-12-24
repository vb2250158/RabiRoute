package com.rabi.link

import android.app.Activity
import android.app.DatePickerDialog
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Paint
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import com.rabi.link.MobileAgentToolsUsage as Usage
import com.rabi.link.MobileAgentToolsUsage.Counts
import com.rabi.link.MobileAgentToolsUsage.Range
import com.rabi.link.RabiMobileUi as Ui
import kotlinx.coroutines.*
import org.json.JSONObject
import java.text.NumberFormat
import java.time.LocalDate
import java.time.ZoneId

internal class MobileAgentToolsStatistics(host: MobileAgentToolsActivity, state: Bundle?) :
    MobileAgentToolsPage(host, "完整统计", "网页版跨电脑汇总") {
    private val initialDays = if (host.intent.getIntExtra("days", 7) == 1) 1 else 7
    private var preview = if (state == null) ZoneId.systemDefault().let { zone ->
        Usage.take(client.scope, client.workerId, client.workerGuid, zone, LocalDate.now(zone))
            ?.takeIf { it.range.days == initialDays.toLong() }
    } else null
    private var range = preview?.range ?: runCatching {
        Range(LocalDate.parse(state?.getString("from")), LocalDate.parse(state?.getString("to")), ZoneId.systemDefault())
    }.getOrElse { Range.recent(initialDays) }
    private var agent = state?.getString("agent")
    private var model = state?.getString("model")
    private var day = state?.getString("day")?.let { LocalDate.parse(it) }
    private var metric = 0
    private var offset = 0
    private var data: Usage.Snapshot? = null
    private var calls = Usage.Calls(range)
    private var callRows = emptyList<Usage.Row>()
    private var modelRead: Job? = null
    private var layoutJob: Job? = null
    private var export: List<Usage.Row>? = null
    private var calendar: DatePickerDialog? = null
    private val numbers = NumberFormat.getIntegerInstance()
    private val dates = Ui.compactAction(host, "") { pickDate() }
    private val details = column()
    private val modelsLabel = Ui.note(host, "")
    private val modelsButton = Ui.compactAction(host, "加入模型服务用量") { loadCalls() }
    private val metrics: List<Pair<String, (Counts) -> Long>> = listOf(
        "总 Token" to { it.total }, "缓存输入" to { it.cached }, "未命中缓存" to { it.uncached },
        "输出 Token" to { it.output }, "请求数" to { it.requests }
    )

    init {
        content.addView(row().apply {
            for ((days, label) in listOf(1 to "今天", 7 to "近 7 天", 30 to "近 30 天")) {
                addView(Ui.compactAction(host, label) { changeRange(Range.recent(days)) }, flexible())
            }
        })
        content.addView(dates, block())
        content.addView(status)
        content.addView(details)
        content.addView(Ui.insetDivider(host, 0, 0), block(12))
        content.addView(modelsLabel)
        content.addView(modelsButton, block())
        updateDates()
        modelsInfo()
        note("正在读取用量…")
    }

    override fun save(state: Bundle) {
        state.putString("from", range.start.toString())
        state.putString("to", range.end.toString())
        state.putString("agent", agent)
        state.putString("model", model)
        state.putString("day", day?.toString())
    }

    override fun stop() {
        super.stop()
        calendar?.dismiss()
    }

    private fun updateDates() {
        dates.text = "${range.start}  —  ${range.end}  ·  选择日期"
        dates.setTextColor(Ui.secondary)
        dates.background = Ui.panel(host, Ui.accentSurface, Ui.accentBorder)
    }

    private fun pickDate() {
        fun picker(date: LocalDate, title: String, picked: (LocalDate) -> Unit) = DatePickerDialog(host,
            { _, year, month, dateOfMonth -> picked(LocalDate.of(year, month + 1, dateOfMonth)) },
            date.year, date.monthValue - 1, date.dayOfMonth).apply { setTitle(title) }
        calendar = picker(range.start, "开始日期") { first ->
            val last = range.end.coerceIn(first, first.plusDays(89))
            calendar = picker(last, "结束日期（最多 90 天）") { end ->
                changeRange(Range(first, end, range.zone))
            }.apply {
                datePicker.minDate = first.atStartOfDay(range.zone).toInstant().toEpochMilli()
                datePicker.maxDate = first.plusDays(89).atStartOfDay(range.zone).toInstant().toEpochMilli()
                show()
            }
        }.also { it.show() }
    }

    private fun changeRange(next: Range) {
        if (next == range) return
        range = next
        agent = null
        model = null
        day = null
        data = null
        details.removeAllViews()
        layoutJob?.cancel()
        clearCalls()
        updateDates()
        reload(false)
    }

    override fun reload(force: Boolean) {
        val selected = range
        val recent = preview?.takeIf { !force && it.range == selected }
        preview = null
        note(if (data == null) "正在读取用量…" else "正在更新用量…")
        read {
            if (recent != null) {
                val borrowed = withContext(Dispatchers.Default) {
                    runCatching { Usage.snapshot(selected, JSONObject().put("data", recent.raw)) }.getOrNull()
                }
                if (!host.current() || selected != range) return@read
                if (borrowed != null && borrowed.hasData) {
                    data = borrowed
                    showReport()
                    note(statusText(borrowed), partial(borrowed))
                    return@read
                }
            }
            var attempt = 0
            while (true) {
                val snapshot = withContext(Dispatchers.IO) {
                    val response = if (force && attempt == 0) {
                        try { client.request(selected.path + "&refresh=1") }
                        catch (error: MobilePageFailure) {
                            if (error.status != 400) throw error
                            client.request(selected.path)
                        }
                    } else client.request(selected.path)
                    Usage.snapshot(selected, response)
                }
                if (!host.current() || selected != range) return@read
                if (snapshot.hasData && (!snapshot.collecting || snapshot.indexedAt != data?.indexedAt || data == null)) {
                    data = snapshot
                    showReport()
                }
                when {
                    snapshot.unavailable -> note("这台电脑暂未提供用量统计。" + previous(), true)
                    snapshot.hasData -> note(statusText(snapshot), partial(snapshot))
                    Usage.shouldPoll(snapshot.collecting, data != null, attempt) -> {
                        note("正在读取用量…")
                        attempt++
                        delay(2500L * attempt)
                        continue
                    }
                    else -> note("电脑仍在统计，稍后可刷新。" + previous())
                }
                return@read
            }
        }
    }

    private fun partial(value: Usage.Snapshot) = value.skipped > 0 ||
        value.coverage.any { it.state == "partial" || it.state == "unsupported" || it.failures > 0 }

    private fun statusText(value: Usage.Snapshot): String {
        val time = value.indexedAt?.let { raw ->
            runCatching { java.time.Instant.parse(raw).atZone(range.zone).toLocalTime().withNano(0) }.getOrNull()
        }
        return listOfNotNull(range.zone.id, time?.let { "更新于 $it" }, if (partial(value)) "部分记录缺失" else null,
            if (value.collecting) "电脑正在更新，稍后可刷新" else null)
            .joinToString(" · ")
    }

    private fun previous() = if (data == null) "" else " 已保留上次统计。"

    override fun failed(error: Exception) {
        if (error is MobilePageFailure && error.status in setOf(401, 403, 409)) {
            layoutJob?.cancel()
            data = null
            export = null
            clearCalls()
            details.removeAllViews()
        }
        note(errorLabel(error) + previous(), true)
    }

    private fun clearCalls() {
        modelRead?.cancel()
        calls = Usage.Calls(range)
        callRows = emptyList()
        modelsInfo()
        showReport()
    }

    private fun modelsInfo(warning: String? = null) {
        val started = callRows.isNotEmpty() || calls.unreported > 0 || calls.path?.contains("cursor=") != false
        modelsButton.isEnabled = true
        modelsButton.text = when {
            calls.path == null -> "重新读取模型服务用量"
            started -> "继续读取模型服务用量"
            else -> "加入模型服务用量"
        }
        modelsLabel.text = warning ?: when {
            !started -> "当前只统计 Agent。按需读取这台电脑的模型服务记录，每次最多 100 条。"
            else -> listOfNotNull(
                if (calls.path != null) "已读取部分模型服务记录" else "已读取所选时段的模型服务记录",
                if (calls.unreported > 0) "${calls.unreported} 次请求未报告用量" else null
            ).joinToString(" · ")
        }
    }

    private fun loadCalls() {
        if (!host.current() || modelRead?.isActive == true) return
        val prior = calls
        val ledger = if (prior.path == null) Usage.Calls(range) else prior
        val path = ledger.path ?: return
        modelsButton.isEnabled = false
        modelsLabel.text = "正在读取模型服务用量…"
        modelRead = host.jobs.launch {
            try {
                val rows = withContext(Dispatchers.IO) {
                    ledger.append(client.request(path))
                    ledger.rows
                }
                if (!client.current() || prior !== calls) return@launch
                calls = ledger
                callRows = rows
                modelsInfo()
                showReport()
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) {
                if (prior !== calls) return@launch
                if (error is MobilePageFailure && error.status in setOf(401, 403, 409)) {
                    callRows = emptyList()
                    calls = Usage.Calls(range)
                    export = null
                    showReport()
                }
                modelsInfo(if (error is MobilePageFailure) errorLabel(error) else "记录分页已变化，请刷新统计。")
            }
        }
    }

    private fun format(number: Long) = numbers.format(number)
    private fun modelName(name: String) = name.ifEmpty { "模型未记录" }

    private fun showReport() {
        layoutJob?.cancel()
        val snapshot = data
        val modelRows = callRows
        if (snapshot == null && modelRows.isEmpty()) {
            details.removeAllViews()
            return
        }
        val selected = range
        val selectedAgent = agent
        val selectedModel = model
        val selectedDay = day
        offset = 0
        layoutJob = host.jobs.launch {
            val (report, agents, models) = withContext(Dispatchers.Default) {
                val all = snapshot?.rows.orEmpty() + modelRows
                val agents = sortedSetOf<String>()
                val models = sortedSetOf<String>()
                for (row in all) {
                    agents += row.source.agent
                    if (selectedAgent == null || selectedAgent == row.source.agent) models += row.source.model
                }
                Triple(Usage.report(selected, all, selectedAgent, selectedModel, selectedDay), agents, models)
            }
            if (!client.current()) return@launch
            details.removeAllViews()
            details.addView(row().apply {
                addView(filterButton(agent ?: "全部 Agent 和服务") {
                    choose<String?>("Agent 或服务", listOf(null to "全部 Agent 和服务") + agents.map { it to it }) {
                        agent = it; model = null; showReport()
                    }
                }, flexible())
                addView(filterButton(model?.let(::modelName) ?: "全部模型") {
                    choose<String?>("模型", listOf(null to "全部模型") + models.map { it to modelName(it) }) {
                        model = it; showReport()
                    }
                }, flexible().apply { marginStart = dp(8) })
            })
            details.addView(summary(report), block(12))
            if (report.details.isNotEmpty()) {
                val items = column()
                details.addView(row().apply {
                    addView(Ui.title(host, "用量明细"), flexible())
                    addView(Ui.compactAction(host, "导出 CSV") { export(report.rows) })
                }, block(8))
                details.addView(items)
                renderItems(items, report)
            } else details.addView(Ui.note(host, "所选条件下没有用量记录。"))
            if (snapshot != null) {
                val coverage = snapshot.coverage.joinToString("\n") { source ->
                    val label = when (source.state) {
                        "ready" -> "已读取"
                        "partial" -> "部分记录缺失"
                        "empty" -> "暂无记录"
                        "missing" -> "未找到记录"
                        "unsupported" -> "未接入"
                        else -> "待确认"
                    }
                    source.agent + " · " + label + if (source.failures > 0) "（${source.failures} 项异常）" else ""
                }
                val skipped = if (snapshot.skipped > 0) "\n已跳过 ${snapshot.skipped} 条无效记录。" else ""
                details.addView(Ui.settingsGroup(host, R.drawable.ic_ui_records, "采集来源",
                    Ui.note(host, coverage.ifEmpty { "未报告来源。" } + skipped)), block(8))
            }
        }
    }

    private fun filterButton(label: String, select: () -> Unit) = Ui.compactAction(host, label, select).apply {
        background = Ui.panel(host, Ui.surface)
        singleLineLabel()
        contentDescription = label
    }

    private fun summary(report: Usage.Report) = Ui.card(host).apply {
        val n = report.totals
        addView(row().apply {
            addView(Ui.title(host, "总 Token", RabiLayoutTokens.BODY_TEXT), flexible())
            addView(Ui.compactAction(host, day?.toString() ?: "全部日期") {
                choose<LocalDate?>("日期", listOf(null to "全部日期") + report.trend.map { it.first to it.first.toString() }) {
                    day = it; showReport()
                }
            }.apply { setTextColor(Ui.secondary) })
        })
        addView(Ui.title(host, format(n.total), RabiLayoutTokens.DISPLAY_TEXT))
        addView(Ui.note(host, "输入 ${format(n.input)}   输出 ${format(n.output)}   请求 ${format(n.requests)}"))
        addView(Ui.note(host, "缓存输入 ${format(n.cached)}   未命中 ${format(n.uncached)}" +
            if (n.unknown > 0) "\n缓存状态未知 ${format(n.unknown)}" else ""))
        if (report.trend.size > 1) {
            addView(Ui.insetDivider(host, 0, 0))
            addView(row().apply {
                addView(Ui.label(host, "每日趋势"), flexible())
                addView(Ui.compactAction(host, metrics[metric].first) {
                    choose("趋势指标", metrics.mapIndexed { i, item -> i to item.first }) { metric = it; showReport() }
                }.apply { setTextColor(Ui.secondary) })
            })
            val points = report.trend.map { metrics[metric].second(it.second) }
            val maximum = points.maxOrNull() ?: 0L
            addView(object : View(host) {
                private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
                private val foregroundBar = Ui.secondary
                private val backgroundBar = Ui.accentBorder
                init { contentDescription = metrics[metric].first + "每日趋势，峰值 " + format(maximum) }
                override fun onDraw(canvas: Canvas) {
                    val step = width.toFloat() / points.size
                    val bar = (step * .7f).coerceAtMost(dp(28).toFloat())
                    val base = height.toFloat()
                    points.forEachIndexed { index, value ->
                        val x = step * (index + .5f)
                        paint.color = if (day == null || day == report.trend[index].first) foregroundBar else backgroundBar
                        val h = if (value > 0) (base * value / maximum).coerceAtLeast(1f) else 0f
                        canvas.drawRect(x - bar / 2, base - h, x + bar / 2, base, paint)
                    }
                }
            }, LayoutParams(-1, dp(92)))
            addView(row().apply {
                addView(Ui.label(host, range.start.toString().takeLast(5)), flexible())
                addView(Ui.label(host, "峰值 ${format(maximum)}"))
                addView(Ui.label(host, range.end.toString().takeLast(5)).apply { gravity = Gravity.END }, flexible())
            })
        }
    }

    private fun renderItems(items: LinearLayout, report: Usage.Report) {
        items.removeAllViews()
        val last = minOf(report.details.size, offset + 12)
        for (i in offset until last) {
            val (source, n) = report.details[i]
            items.addView(Ui.card(host).apply {
                addView(Ui.title(host, source.agent + " · " + modelName(source.model), RabiLayoutTokens.BODY_TEXT))
                addView(Ui.note(host, "${format(n.total)} Token   ${format(n.requests)} 次请求\n" +
                    "输入 ${format(n.input)}   输出 ${format(n.output)}\n" +
                    "缓存输入 ${format(n.cached)}   未命中 ${format(n.uncached)}" +
                    if (n.unknown > 0) "   未知 ${format(n.unknown)}" else ""))
            }, block(8))
        }
        fun move(delta: Int) {
            offset += delta
            renderItems(items, report)
            scroll.scrollTo(0, details.top + items.top)
        }
        if (offset > 0 || last < report.details.size) items.addView(row().apply {
            if (offset > 0) addView(Ui.compactAction(host, "上一页") { move(-12) }, flexible())
            if (last < report.details.size) addView(Ui.compactAction(host, "下一页") { move(12) }, flexible())
        })
    }

    private fun export(rows: List<Usage.Row>) {
        if (!host.current() || export != null) return
        export = rows
        try {
            host.startActivityForResult(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "text/csv"
                putExtra(Intent.EXTRA_TITLE, "rabi-usage-${range.start}-${range.end}.csv")
            }, EXPORT_REQUEST)
        } catch (_: Exception) {
            export = null
            host.notifyUser("无法打开系统文件选择器。")
        }
    }

    fun exportResult(request: Int, result: Int, intent: Intent?) {
        if (request != EXPORT_REQUEST) return
        val rows = export
        export = null
        if (result != Activity.RESULT_OK) return
        val uri = intent?.data?.takeIf { it.scheme == "content" } ?: return
        host.jobs.launch {
            val saved = withContext(Dispatchers.IO) {
                runCatching {
                    check(rows != null && client.current())
                    requireNotNull(host.contentResolver.openOutputStream(uri, "wt")).bufferedWriter().use {
                        Usage.writeCsv(it, host.computerName, rows)
                    }
                }.isSuccess
            }
            host.notifyUser(if (saved) "已导出用量明细。" else "导出未完成，请重新选择文件。")
        }
    }

    companion object { private const val EXPORT_REQUEST = 811 }
}
