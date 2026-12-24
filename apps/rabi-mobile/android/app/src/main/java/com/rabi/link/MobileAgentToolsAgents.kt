package com.rabi.link

import android.app.AlertDialog
import android.graphics.drawable.Drawable
import android.os.Bundle
import android.view.View
import android.widget.ImageView
import com.rabi.link.MobileAgentToolsDirectory as Directory
import com.rabi.link.MobileAgentToolsDirectory.Agent
import com.rabi.link.MobileAgentToolsDirectory.Skills
import com.rabi.link.RabiMobileUi as Ui
import kotlinx.coroutines.*
import java.util.UUID

/** Only the selected host is consulted. Expensive probes are limited to the expanded client. */
internal class MobileAgentToolsAgents(host: MobileAgentToolsActivity, state: Bundle?) :
    MobileAgentToolsPage(host, "Agent 端列表", "网页版节点设置") {
    private val search = Ui.input(host, "搜索 Agent")
    private val rows = column()
    private var entries = emptyList<Agent>()
    private val icons = mutableMapOf<String, Drawable.ConstantState?>()
    private var confirmed = false
    private var cached = false
    private var fromSessions = false
    private var expanded: String? = null
    private var inspection: Job? = null
    private var connection = ""
    private var skills: Skills? = null
    private var start = 0
    private var updating = false
    private var confirmation: AlertDialog? = null
    private var receipt: Pair<String, String>? = null
    private val filter = Runnable { render() }

    init {
        content.addView(search)
        content.addView(status, block(4))
        content.addView(rows)
        search.setText(state?.getString("query").orEmpty())
        search.onChange {
            start = 0
            search.removeCallbacks(filter)
            search.postDelayed(filter, 120)
        }
        note("正在读取这台电脑已安装的 Agent…")
    }

    override fun save(state: Bundle) { state.putString("query", search.text.toString()) }

    override fun start(force: Boolean) {
        super.start(force)
        if (confirmed) render()
    }

    override fun stop() {
        super.stop()
        inspection?.cancel()
        confirmation?.dismiss()
        search.removeCallbacks(filter)
        expanded = null
    }

    private suspend fun directory() = withContext(Dispatchers.IO) {
        Directory.installed(client.request(Directory.SETUP))
    }

    private fun localDirectory(): List<Agent> {
        val key = MobileAgentDirectory.key(client.workerId, client.workerGuid)
        val session = MobileAgentSync.snapshot()?.takeIf { it.relay == client.relay } ?: return emptyList()
        val pc = session.computers[key]?.takeUnless { it.denied } ?: return emptyList()
        return Directory.fromSessions(key, pc.directory?.endpoints.orEmpty())
    }

    override fun reload(force: Boolean) {
        if (updating) return
        inspection?.cancel()
        confirmed = false
        expanded = null
        if (entries.isEmpty()) {
            entries = localDirectory()
            fromSessions = entries.isNotEmpty()
        }
        render()
        note(if (fromSessions) "已显示会话目录，正在核对安装状态…" else "正在读取这台电脑已安装的 Agent…")
        read {
            // The Manager projects its saved snapshot onto currently published providers.
            // Do not run every provider's live installer checks just to display the list.
            val preview = if (force) emptyList() else withContext(Dispatchers.IO) {
                try { Directory.installed(client.request(Directory.CACHED)) }
                catch (error: MobilePageFailure) {
                    if (error.status != 400 && error.status != 404) throw error
                    emptyList()
                }
            }
            val useDirectory = !force && preview.isEmpty() && fromSessions
            val results = when {
                preview.isNotEmpty() -> preview
                useDirectory -> entries
                else -> directory()
            }
            val missing = results.map { it.type }.filterNot { icons.containsKey(it) }
            val logos = withContext(Dispatchers.IO) {
                missing.associateWith { type ->
                    val brand = MobileAgentDirectory.brand(type)
                    runCatching {
                        host.assets.open("agent-brands/$brand").use { Drawable.createFromStream(it, null)?.constantState }
                    }.getOrNull()
                }
            }
            if (!host.current()) return@read
            icons.putAll(logos)
            entries = results
            fromSessions = useDirectory
            cached = preview.isNotEmpty() || useDirectory
            confirmed = true
            receipt = null
            start = 0
            render()
        }
    }

    override fun failed(error: Exception) {
        confirmed = false
        if (error is MobilePageFailure && error.status in setOf(401, 403, 409)) {
            entries = emptyList()
            fromSessions = false
        }
        note(when {
            fromSessions -> "暂时无法核对安装状态。下方是这台电脑的会话目录。"
            entries.isNotEmpty() -> errorLabel(error) + " 下方是上次结果。"
            else -> errorLabel(error)
        }, true)
        render()
    }

    private fun render() {
        val query = search.text.toString().trim()
        val filtered = entries.filter { it.name.contains(query, true) || it.type.contains(query, true) }
        if (confirmed) note(when {
            entries.isEmpty() -> "这台电脑没有已确认安装的 Agent。"
            filtered.isEmpty() -> "没有匹配的 Agent。"
            fromSessions -> "来自会话目录，安装状态待确认。点开查看连接和技能，刷新可检查安装状态。"
            cached -> "上次检查到 ${entries.size} 个 Agent。点开查看连接和技能，刷新可重新检查安装状态。"
            else -> "共 ${filtered.size} 个 Agent，点开可检查连接和技能。"
        })
        rows.removeAllViews()
        if (start >= filtered.size) start = 0
        val last = minOf(start + 10, filtered.size)
        for (i in start until last) rows.addView(card(filtered[i]), block(8))
        if (start > 0 || last < filtered.size) rows.addView(row().apply {
            if (start > 0) addView(Ui.compactAction(host, "上一页") { turnPage(-10) }, flexible())
            if (last < filtered.size) addView(Ui.compactAction(host, "下一页") { turnPage(10) }, flexible())
        }, block(8))
    }

    private fun turnPage(delta: Int) {
        start += delta
        render()
        scroll.scrollTo(0, 0)
    }

    private fun card(agent: Agent) = Ui.card(host).apply {
        val open = expanded == agent.type
        val header = row().apply {
            minimumHeight = dp(48)
            val icon = icons[agent.type]?.newDrawable(resources)
            addView(if (icon == null) Ui.icon(host, R.drawable.ic_ui_agent, Ui.secondary)
                else ImageView(host).apply { setImageDrawable(icon); importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO },
                dp(24), dp(24))
            addView(Ui.title(host, agent.name).apply { singleLineLabel() }, flexible().apply { marginStart = dp(12) })
            addView(Ui.icon(host, R.drawable.ic_ui_chevron, Ui.muted).apply {
                rotation = if (open) 90f else 0f
            }, dp(20), dp(20))
        }
        val checks = row().apply {
            addView(checkCell("Hook", agent.hook, "已安装", "未安装"), flexible())
            addView(checkCell("MCP", agent.mcp, "已配置", "未配置"), flexible())
            addView(checkCell("额度统计", agent.quota, "已接入", "未接入"), flexible())
        }
        addView(column().apply {
            addView(header)
            addView(checks)
            isFocusable = true
            if (confirmed && !updating) {
                stateListAnimator = RabiMotion.press(this)
                setOnClickListener {
                    if (open) {
                        expanded = null
                        inspection?.cancel()
                        render()
                    } else inspect(agent)
                }
            }
        })
        if (open) {
            addView(Ui.insetDivider(host, 0, 0), block(10))
            addView(Ui.note(host, connection + (skills?.let { " · Skill ${it.label}" } ?: "")), block(4))
            if (updating) addView(Ui.note(host, "正在核对安装状态…"))
            else if (skills != null && confirmed && cached) {
                addView(Ui.compactAction(host, "重新检查安装状态") { reload(true) }, block(8))
            } else if (skills != null && confirmed) {
                addView(row().apply {
                    if (agent.canUpdateHook) addView(Ui.compactAction(host,
                        if (agent.hook.state == "missing") "安装 Hook" else "更新 Hook") { confirm(agent, false) }, flexible())
                    if (skills?.canUpdate == true) addView(Ui.compactAction(host,
                        if (skills == Skills.MISSING) "安装 Skill" else "更新 Skill") { confirm(agent, true) }, flexible())
                    addView(Ui.iconAction(host, R.drawable.ic_ui_refresh, "重新检查连接和技能") { inspect(agent) }, dp(48), dp(48))
                })
            }
        }
        receipt?.takeIf { it.first == agent.type }?.let { addView(Ui.note(host, it.second)) }
    }

    private fun checkCell(label: String, check: Directory.Check, ready: String, missing: String): View = column().apply {
        addView(Ui.label(host, label))
        addView(Ui.note(host, check.label(ready, missing)).apply {
            setPadding(0, 0, 0, dp(4))
            setTextColor(when (check.state) {
                "ready" -> Ui.secondary
                "failed", "missing" -> Ui.warning
                else -> Ui.muted
            })
        })
    }

    private fun inspect(agent: Agent) {
        inspection?.cancel()
        expanded = agent.type
        connection = "正在检查连接和技能…"
        skills = null
        render()
        inspection = host.jobs.launch {
            val scan = async(Dispatchers.IO) { runCatching { Directory.inspect(agent.type, client.request(agent.scanPath)) } }
            val inventory = async(Dispatchers.IO) { runCatching { Directory.skills(client.request(agent.skillsPath)) } }
            val result = scan.await()
            if (!host.current() || expanded != agent.type) return@launch
            connection = result.getOrElse { if (it is MobilePageFailure) errorLabel(it) else "连接状态待确认" }
            render()
            val found = inventory.await()
            if (!host.current() || expanded != agent.type) return@launch
            skills = found.getOrElse { if (it is MobilePageFailure && it.status == 404) Skills.UNSUPPORTED else Skills.FAILED }
            render()
        }
    }

    private fun confirm(agent: Agent, skill: Boolean) {
        val target = if (skill) "Skill" else "Hook"
        confirmation = AlertDialog.Builder(host).setTitle("在电脑上安装或更新 $target")
            .setMessage("将更新「${host.computerName}」上 ${agent.name} 的 Rabi $target 文件。")
            .setNegativeButton("取消", null)
            .setPositiveButton("继续") { _, _ -> install(agent, skill, target) }.show()
    }

    private fun install(agent: Agent, skill: Boolean, target: String) {
        if (updating || !confirmed || expanded != agent.type || !host.current()) return
        updating = true
        receipt = null
        render()
        host.jobs.launch {
            var requested = false
            var accepted = false
            var ready = false
            try {
                // A prompt may have stayed open while the computer changed. Recheck before any side effect.
                val verified = directory()
                val current = verified.find { it.type == agent.type }
                val offered = current != null && if (skill) withContext(Dispatchers.IO) {
                    Directory.skills(client.request(agent.skillsPath)).canUpdate
                } else current.canUpdateHook
                if (!host.current() || !offered || expanded != agent.type) return@launch
                requested = true
                val operationId = UUID.randomUUID().toString()
                accepted = withContext(Dispatchers.IO) {
                    runCatching { client.request(agent.installPath(skill), "POST", operationId = operationId).opt("ok") == true }
                        .getOrDefault(false)
                }
                // A lost response is never replayed. Read the installed state from its owner.
                val after = directory()
                val checked = after.find { it.type == agent.type }
                if (skill && checked != null) {
                    skills = withContext(Dispatchers.IO) { Directory.skills(client.request(agent.skillsPath)) }
                    ready = skills == Skills.READY
                } else ready = checked?.hook?.state == "ready"
                entries = after
                fromSessions = false
                cached = false
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) { if (host.current()) failed(error) }
            finally {
                updating = false
                receipt = agent.type to when {
                    !requested -> "未提交，请刷新后核对安装状态。"
                    ready && accepted -> "$target 已安装。"
                    ready -> "回执待确认，当前检查显示 $target 已安装。"
                    else -> "安装结果待确认，请先刷新检查。"
                }
                if (requested && !ready) confirmed = false
                if (host.current()) render()
            }
        }
    }
}
