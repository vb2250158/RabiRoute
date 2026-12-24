package com.rabi.link

import android.app.AlertDialog
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.rabi.link.MobilePersonaEditorData.Edit
import com.rabi.link.MobilePersonaEditorData.Expression
import com.rabi.link.MobilePersonaEditorData.Session
import com.rabi.link.MobilePersonaEditorData.Snapshot
import com.rabi.link.RabiMobileUi as Ui

internal class MobilePersonaEditor(private val page: MobilePersonaActivity) {
    private val data = MobilePersonaEditorData(page.roleId, page.rolePath) { path, method, body, operationId ->
        page.client.request(path, method, body, operationId)
    }

    fun load() {
        when (page.section) {
            RabiPersonaPage.PROFILE -> page.read(data::document, ::profile)
            RabiPersonaPage.PRIMARY_AGENT -> page.read(data::agents, ::agents)
            RabiPersonaPage.MESSAGES -> page.read({
                val pc = page.client.computer()
                data.routes(pc.id, pc.guid)
            }, ::connectors)
            RabiPersonaPage.EXPRESSION -> page.read(data::expression, ::expression)
            else -> error("Unexpected role section")
        }
    }

    private fun profile(snapshot: Snapshot<String>) {
        val document = input("人格正文", snapshot.value, 10)
        page.card().apply {
            addView(Ui.title(page, "人格正文"))
            addView(Ui.note(page, "在这里编辑角色名称和 Markdown 正文。"))
            addView(document)
        }
        controls(snapshot, listOf(document), data::document, data::saveDocument,
            draft = { document.text.toString() }, changed = { !it.contentEquals(document.text) },
            display = { document.setText(it) }, describe = { it })
    }

    private fun expression(snapshot: Snapshot<Expression>) {
        val words = input("每行一个唤醒词", snapshot.value.words.joinToString("\n"), 3)
        val style = input("语言风格技能地址", snapshot.value.styleUrl, 1)
        page.card().apply {
            addView(Ui.title(page, "语音唤醒"))
            addView(Ui.note(page, "每行一个唤醒词。清空后将无法通过关键词唤醒角色。"))
            addView(words)
        }
        val preview = Ui.note(page, "").apply { visibility = View.GONE }
        var savedUrl = snapshot.value.styleUrl
        val rules = Ui.compactAction(page, "查看已保存的表达规则") {
            val source = savedUrl
            page.inspect({ data.style(source) }) { summary ->
                if (style.text.toString().trim() != source) return@inspect
                preview.text = buildList {
                    if (summary.language.isNotBlank()) add(summary.language)
                    addAll(summary.checks)
                }.joinToString("\n").ifBlank { "未设置表达规则。" }
                preview.visibility = View.VISIBLE
            }
        }
        fun updateRules() {
            preview.visibility = View.GONE
            rules.visibility = if (savedUrl.isNotBlank() && style.text.toString().trim() == savedUrl) View.VISIBLE else View.GONE
        }
        observe(style, ::updateRules)
        updateRules()
        page.card().apply {
            addView(Ui.title(page, "文字表达"))
            addView(Ui.note(page, "填写电脑上的语言风格技能地址。留空会关闭外发消息的风格检查。"))
            addView(style)
            addView(rules)
            addView(preview)
        }
        controls(snapshot, listOf(words, style), data::expression, data::saveExpression,
            draft = { base ->
                val text = words.text.toString()
                val url = style.text.toString().trim()
                if (text == base.words.joinToString("\n")) base.copy(styleUrl = url) else Expression.fromInput(text, url)
            },
            display = { words.setText(it.words.joinToString("\n")); style.setText(it.styleUrl) },
            describe = { "唤醒词\n" + it.words.joinToString("\n").ifBlank { "未设置" } +
                "\n\n语言风格技能地址\n" + it.styleUrl.ifBlank { "未设置" } },
            rebase = Expression::rebase,
            valid = { value ->
                if (!value.validStyle) style.error = "请填写有效的语言风格地址，最多 4096 个字符。"
                value.validStyle
            },
            accepted = { savedUrl = it.styleUrl; updateRules() })
        val card = page.card()
        card.addView(Ui.title(page, "角色声线"))
        val details = Ui.note(page, "").apply { visibility = View.GONE }
        card.addView(details)
        card.addView(Ui.compactAction(page, "查看声线设置") {
            page.inspect(data::voice) { voice ->
                details.text = if (voice == null) "电脑没有返回该角色的声线设置。" else buildList {
                    add(if (voice.ready) "已配置角色声线" else "使用模型默认声线")
                    add(listOfNotNull(voice.model, voice.language, voice.speed?.let { "$it 倍速" })
                        .filter(String::isNotBlank).joinToString(" · "))
                    add(voice.instructions)
                }.filter(String::isNotBlank).joinToString("\n")
                details.visibility = View.VISIBLE
            }
        })
    }

    private fun agents(items: List<MobilePersonaEditorData.Agent>) {
        if (items.isEmpty()) page.card().addView(Ui.note(page, "这位角色还没有关联路线。"))
        for (item in items) page.card().apply {
            addView(Ui.label(page, item.route))
            addView(Ui.title(page, item.label.ifBlank { item.provider.ifBlank { "暂无主控 Agent 信息" } }))
            if (item.session.isNotBlank() || item.bound)
                addView(Ui.note(page, item.session.ifBlank { "已绑定会话" }))
        }
        page.body.addView(Ui.secondary(page, "更换主控 Agent 或会话（网页版）") { page.advanced() })
    }

    private fun connectors(items: List<MobilePersonaEditorData.Route>) {
        if (items.isEmpty()) page.card().addView(Ui.note(page, "这位角色还没有关联路线。"))
        for (item in items) page.card().apply {
            addView(Ui.title(page, item.name))
            if (item.connectors.isEmpty()) addView(Ui.note(page, "暂无消息连接器状态。"))
            for (connection in item.connectors) addView(LinearLayout(page).apply {
                gravity = Gravity.CENTER_VERTICAL
                minimumHeight = page.dp(44)
                addView(Ui.title(page, connection.name, 15f), LinearLayout.LayoutParams(0, -2, 1f))
                addView(Ui.note(page, connection.summary.ifBlank { "状态待确认" }).apply {
                    gravity = Gravity.END
                    setPadding(page.dp(8), page.dp(6), 0, page.dp(6))
                }, LinearLayout.LayoutParams(0, -2, 1f))
            })
        }
        page.body.addView(Ui.secondary(page, "管理连接器和发送规则（网页版）") { page.advanced() })
    }

    private fun input(label: String, value: String, lines: Int) = Ui.input(page, label).apply {
        contentDescription = label
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        if (lines > 1) {
            setSingleLine(false)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            minLines = lines
            maxLines = lines + 4
            gravity = Gravity.TOP or Gravity.START
            isVerticalScrollBarEnabled = true
            setPadding(page.dp(12), page.dp(12), page.dp(12), page.dp(12))
            // A long document scrolls inside the field. Release the page at either end.
            var lastY = 0f
            setOnTouchListener { view, event ->
                val inside = when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> view.canScrollVertically(1) || view.canScrollVertically(-1)
                    MotionEvent.ACTION_MOVE -> view.canScrollVertically(if (event.y < lastY) 1 else -1)
                    else -> false
                }
                view.parent?.requestDisallowInterceptTouchEvent(inside)
                lastY = event.y
                false
            }
        } else inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        setText(value)
    }

    private fun observe(input: EditText, change: () -> Unit) = input.addTextChangedListener(object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
        override fun afterTextChanged(s: Editable?) = change()
    })

    private fun <T> controls(
        snapshot: Snapshot<T>, inputs: List<EditText>, read: () -> Snapshot<T>, write: (Edit<T>) -> Snapshot<T>,
        draft: (T) -> T, display: (T) -> Unit, describe: (T) -> String,
        changed: (T) -> Boolean = { draft(it) != it },
        rebase: (T, T, T) -> T = { mine, _, _ -> mine }, valid: (T) -> Boolean = { true },
        accepted: (T) -> Unit = {}
    ) {
        val session = Session(snapshot)
        lateinit var save: View
        fun update() {
            page.dirty = session.needsCheck || changed(session.base.value)
            save.isEnabled = page.dirty && !session.needsCheck && !session.base.archived
            save.alpha = if (save.isEnabled) 1f else 0.5f
        }
        fun accept(latest: Snapshot<T>) {
            session.accept(latest)
            inputs.forEach { it.isEnabled = !latest.archived }
            accepted(latest.value)
            update()
            if (latest.archived) page.notice("角色已归档，当前只能查看。")
        }
        save = Ui.primary(page, "保存") {
            val current = draft(session.base.value)
            if (!save.isEnabled || !valid(current)) return@primary
            val edit = session.begin(current)
            update()
            page.write({ write(edit) }) { latest ->
                // The user can keep typing while the computer saves the frozen edit.
                accept(latest)
                page.notice(if (page.dirty) "已保存上次提交的内容。还有新修改未保存。" else "已保存到电脑。")
            }
        }
        val compare = Ui.secondary(page, "核对电脑内容") {
            page.inspect(read) { latest ->
                val previous = session.base.value
                val mine = draft(previous)
                when {
                    mine == latest.value -> {
                        accept(latest)
                        page.notice("手机与电脑内容一致。")
                    }
                    previous == latest.value -> {
                        accept(latest)
                        page.notice("电脑内容未变，手机草稿已保留。")
                    }
                    mine == previous && !session.needsCheck -> {
                        display(latest.value)
                        accept(latest)
                        page.notice("已显示电脑上的最新内容。")
                    }
                    else -> compareDraft(describe(latest.value)) { keepDraft ->
                        display(if (keepDraft) rebase(mine, previous, latest.value) else latest.value)
                        accept(latest)
                        page.notice(if (page.dirty) "已保留手机修改，请核对后保存。" else "已显示电脑上的最新内容。")
                    }
                }
            }
        }
        page.body.addView(LinearLayout(page).apply {
            addView(compare, LinearLayout.LayoutParams(0, -2, 1.45f))
            addView(save, LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = page.dp(10) })
        }, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = page.dp(12) })
        inputs.forEach { observe(it, ::update) }
        accept(snapshot)
    }

    private fun compareDraft(text: String, select: (Boolean) -> Unit) {
        val content = ScrollView(page).apply {
            addView(TextView(page).apply {
                setPadding(page.dp(24), page.dp(16), page.dp(24), page.dp(16))
                textSize = 15f
                setText(text)
                setTextIsSelectable(true)
            })
        }
        AlertDialog.Builder(page).setTitle("电脑上的最新内容").setView(content)
            .setNegativeButton("取消", null)
            .setNeutralButton("放弃草稿") { _, _ -> select(false) }
            .setPositiveButton("保留草稿") { _, _ -> select(true) }
            .show()
    }
}
