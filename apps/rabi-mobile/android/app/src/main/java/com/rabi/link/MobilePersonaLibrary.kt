package com.rabi.link

import android.app.AlertDialog
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import com.rabi.link.MobilePersonaCatalog.Catalog
import com.rabi.link.MobilePersonaCatalog.Companion.labels
import com.rabi.link.MobilePersonaCatalog.Companion.text
import com.rabi.link.MobilePersonaCatalog.Entry
import com.rabi.link.RabiMobileUi as Ui
import java.text.DateFormat
import java.util.Date

internal class MobilePersonaLibrary(private val page: MobilePersonaActivity) {
    private val data = MobilePersonaCatalog(page.roleId) { path, method, body, id ->
        page.client.request(path, method, body, id)
    }

    fun load() {
        when (page.section) {
            RabiPersonaPage.SKILLS -> page.read(data::skills, ::catalog)
            RabiPersonaPage.SHORTCUTS -> page.read(data::shortcuts, ::catalog)
            RabiPersonaPage.AUTOMATION -> page.read(data::automations, ::catalog)
            RabiPersonaPage.APPEARANCE -> page.read(data::pet, ::pet)
            else -> error("Unsupported collection")
        }
    }

    private fun column() = LinearLayout(page).apply { orientation = LinearLayout.VERTICAL }
    private fun dp(value: Int) = page.dp(value)

    private fun catalog(initial: Catalog) {
        var snapshot = initial
        val adapter = Rows(initial.items)
        val filter = Ui.input(page, "搜索" + page.section.label)
        val count = Ui.note(page, "")
        val list = ListView(page).apply {
            this.adapter = adapter
            divider = null
            dividerHeight = dp(8)
            clipToPadding = false
            setPadding(0, 0, 0, dp(20))
        }
        fun update() {
            val words = filter.text.toString().trim().lowercase().split(Regex("\\s+")).filter(String::isNotEmpty)
            adapter.items = if (words.isEmpty()) snapshot.items else snapshot.items.filter { it.matches(words) }
            adapter.notifyDataSetChanged()
            count.text = when {
                snapshot.items.isEmpty() -> "暂无" + page.section.label
                adapter.count == 0 -> "没有匹配的结果"
                words.isEmpty() -> "${adapter.count} 项"
                else -> "${adapter.count} / ${snapshot.items.size} 项"
            } + if (snapshot.skipped == 0) "" else " · ${snapshot.skipped} 项暂时无法读取"
        }
        filter.onChange { update(); list.setSelection(0) }
        list.setOnItemClickListener { _, _, position, _ ->
            val item = adapter.items.getOrNull(position) ?: return@setOnItemClickListener
            when (page.section) {
                RabiPersonaPage.SKILLS -> page.inspect({ data.document(item.id) }) { content ->
                    detail(item.title, content.ifBlank { "暂无正文" }).show()
                }
                RabiPersonaPage.SHORTCUTS -> shortcut(item)
                RabiPersonaPage.AUTOMATION -> automation(item, snapshot.revision) { latest ->
                    snapshot = latest
                    update()
                }
                else -> Unit
            }
        }
        update()
        page.showList(column().apply {
            setPadding(dp(16), dp(12), dp(16), 0)
            addView(filter)
            addView(count)
            addView(list, LinearLayout.LayoutParams(-1, 0, 1f))
        })
    }

    private inner class Rows(var items: List<Entry>) : BaseAdapter() {
        override fun getItem(position: Int) = items[position]
        override fun getItemId(position: Int) = position.toLong()
        override fun getCount() = items.size
        override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
            val holder = convertView?.tag as? Row ?: Row()
            val item = items[position]
            holder.title.text = item.title
            holder.subtitle.text = item.summary
            holder.subtitle.visibility = if (item.summary.isBlank()) View.GONE else View.VISIBLE
            holder.extra.text = item.tags
            holder.extra.visibility = if (item.tags.isBlank()) View.GONE else View.VISIBLE
            return holder.view
        }
    }

    private inner class Row {
        val title = Ui.title(page, "", 16f).apply { maxLines = 2; ellipsize = TextUtils.TruncateAt.END }
        val subtitle = Ui.note(page, "").apply { maxLines = 2; ellipsize = TextUtils.TruncateAt.END }
        val extra = Ui.label(page, "").apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            setTextColor(Ui.secondary)
            setPadding(0, dp(4), 0, 0)
        }
        val view = Ui.card(page).apply {
            tag = this@Row
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(column().apply { addView(title); addView(subtitle); addView(extra) },
                LinearLayout.LayoutParams(0, -2, 1f))
            addView(Ui.icon(page, R.drawable.ic_ui_chevron, Ui.muted),
                LinearLayout.LayoutParams(dp(20), dp(20)).apply { marginStart = dp(10) })
        }
    }

    private fun detail(title: String, text: String) = AlertDialog.Builder(page).setTitle(title)
        .setView(ScrollView(page).apply {
            addView(Ui.note(page, text).apply {
                setTextColor(Ui.text)
                textSize = RabiLayoutTokens.BODY_TEXT
                setTextIsSelectable(true)
                setPadding(dp(22), dp(12), dp(22), dp(12))
            })
        }).setNegativeButton("关闭", null)

    private fun shortcut(item: Entry) {
        val row = item.raw
        val program = row.optJSONObject("executable")?.optJSONArray("steps")
        val steps = if (program == null) {
            val plain = row.optJSONArray("steps")
            (0 until (plain?.length() ?: 0)).mapNotNull { i -> plain?.opt(i) as? String }
        } else (0 until program.length()).mapNotNull { i ->
            val step = program.optJSONObject(i) ?: return@mapNotNull null
            step.text("label").ifBlank { step.text("action") }.ifBlank { step.text("id") }
        }
        val description = listOf(item.tags, row.text("description"),
            steps.mapIndexed { index, text -> "${index + 1}. $text" }.joinToString("\n"),
            row.text("successCondition").takeIf { it.isNotBlank() }?.let { "完成条件\n$it" }.orEmpty())
            .filter(String::isNotBlank).joinToString("\n\n")
        val dialog = detail(item.title, description.ifBlank { item.id })
            .setNeutralButton("执行记录") { _, _ ->
                page.inspect({ data.history(item.id) }) { history ->
                    val formatter = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
                    val records = history.joinToString("\n\n") { run ->
                        val time = if (run.started > 0L) formatter.format(Date(run.started)) else ""
                        listOf(time, MobilePersonaCatalog.runState(run.state)).filter(String::isNotBlank)
                            .joinToString(" · ") + "\n" + run.steps.joinToString("\n")
                    }
                    detail(item.title + " · 执行记录", records.ifBlank { "暂无执行记录" }).show()
                }
            }
        if (program != null && item.raw.text("revision").isNotBlank()) {
            val action = MobileShortcutDialog(page, item)
            dialog.setPositiveButton(if (action.pending()) "核对上次执行" else "选择设备") { _, _ -> action.open() }
        }
        dialog.show()
    }

    private fun automation(item: Entry, revision: String, changed: (Catalog) -> Unit) {
        val enabled = item.raw.optBoolean("enabled", true)
        val verb = if (enabled) "停用" else "启用"
        val trigger = item.raw.getJSONObject("trigger")
        val action = item.raw.getJSONObject("action")
        val summary = listOf(item.tags, item.summary, trigger.labels("triggerIds"), trigger.text("regex"),
            action.text("message"), action.text("template")).filter(String::isNotBlank).joinToString("\n\n")
        detail(item.title, summary).setPositiveButton(verb) { _, _ ->
            page.write({ data.toggleRule(item, revision) }) { latest ->
                changed(latest)
                page.notice("已$verb「${item.title}」。")
            }
        }.show()
    }

    private fun pet(binding: MobilePersonaCatalog.Pet) {
        page.body.removeAllViews()
        page.card().apply {
            addView(Ui.title(page, "桌宠形象", 17f))
            addView(Ui.note(page, binding.pack.ifBlank { "未指定形象包" }))
            addView(Ui.secondary(page, "查看动作库") {
                page.inspect(data::animations) { names ->
                    detail("动作库", names.joinToString("\n").ifBlank { "暂无动作" }).show()
                }
            })
        }
        if (binding.options.isEmpty()) return
        val settings = page.card()
        binding.options.forEachIndexed { index, option ->
            if (index > 0) settings.addView(Ui.insetDivider(page, 0, 0), LinearLayout.LayoutParams(-1, 1))
            val indicator = Ui.styleSwitch(page, Switch(page)).apply {
                isChecked = option.enabled
                isClickable = false
                isFocusable = false
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }
            settings.addView(LinearLayout(page).apply {
                gravity = Gravity.CENTER_VERTICAL
                minimumHeight = dp(54)
                isFocusable = true
                stateDescription = if (option.enabled) "已开启" else "已关闭"
                stateListAnimator = RabiMotion.press(this)
                addView(Ui.title(page, option.label, 15f), LinearLayout.LayoutParams(0, -2, 1f))
                addView(indicator)
                setOnClickListener {
                    val verb = if (option.enabled) "关闭" else "开启"
                    AlertDialog.Builder(page).setMessage("在电脑上$verb「${option.label}」？")
                        .setNegativeButton("取消", null).setPositiveButton(verb) { _, _ ->
                            page.write({ data.togglePet(option) }) { latest ->
                                pet(latest)
                                page.notice("已$verb「${option.label}」。")
                            }
                        }.show()
                }
            })
        }
    }
}
