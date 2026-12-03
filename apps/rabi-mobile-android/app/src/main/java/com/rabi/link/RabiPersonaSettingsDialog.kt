package com.rabi.link

import android.app.Activity
import android.app.AlertDialog
import android.graphics.drawable.Drawable
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.core.widget.doAfterTextChanged
import com.rabi.link.RabiPersonaSettingsClient.Field
import com.rabi.link.RabiPersonaSettingsClient.Save
import com.rabi.link.RabiPersonaSettingsClient.Snapshot

internal class RabiPersonaSettingsDialog(
    private val activity: Activity,
    name: String,
    avatar: Drawable?,
    private val client: RabiPersonaSettingsClient,
    dismissed: () -> Unit,
) {
    private data class Editor(
        var saved: Snapshot? = null,
        var draft: String = "",
        var pending: Save? = null,
        var reload: Boolean = false,
        var message: String = "",
    )

    private val editors = Field.entries.associateWith { Editor() }
    private var field = Field.KEYWORDS
    private val editor get() = editors.getValue(field)
    private var busy = false
    private var applying = false
    private val status = RabiMobileUi.note(activity, "").apply {
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val fieldLabel = RabiMobileUi.label(activity, "")
    private val input = RabiMobileUi.input(activity, "").apply {
        id = View.generateViewId()
        setSingleLine(false)
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
        gravity = Gravity.TOP or Gravity.START
        setPadding(dp(12), dp(10), dp(12), dp(10))
    }
    private val keywords = RabiMobileUi.secondary(activity, "语音唤醒") { select(Field.KEYWORDS) }
    private val document = RabiMobileUi.secondary(activity, "人格正文") { select(Field.DOCUMENT) }
    private val saveButton = RabiMobileUi.primary(activity, "保存") { submit() }
    private val closeButton = RabiMobileUi.secondary(activity, "关闭") { dismiss() }
    private val dialog: AlertDialog

    init {
        val profile = LinearLayout(activity).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(RabiConversationListUi(activity).avatar(name, 48).apply {
                avatar?.constantState?.newDrawable()?.let(::setImageDrawable)
            }, LinearLayout.LayoutParams(dp(48), dp(48)).apply { marginEnd = dp(12) })
            addView(LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL
                addView(RabiMobileUi.title(activity, name))
                if (client.roleId != name) addView(RabiMobileUi.note(activity, client.roleId))
            }, LinearLayout.LayoutParams(0, -2, 1f))
        }
        val form = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            isFocusableInTouchMode = true
            setPadding(dp(20), dp(12), dp(20), dp(16))
            addView(profile)
            addView(LinearLayout(activity).apply {
                addView(keywords, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(8) })
                addView(document, LinearLayout.LayoutParams(0, -2, 1f))
            }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(12) })
            fieldLabel.labelFor = input.id
            addView(fieldLabel)
            addView(input, LinearLayout.LayoutParams(-1, -2))
            addView(status)
            addView(LinearLayout(activity).apply {
                gravity = Gravity.END
                addView(closeButton)
                addView(saveButton, LinearLayout.LayoutParams(-2, -2).apply { marginStart = dp(8) })
            })
        }
        dialog = AlertDialog.Builder(activity).setTitle("角色配置")
            .setView(ScrollView(activity).apply { addView(form) }).create()
        dialog.setOnDismissListener { dismissed() }
        input.doAfterTextChanged {
            if (!applying) {
                editor.draft = it.toString()
                renderControls()
            }
        }
    }

    fun show() {
        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN or
            WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        dialog.show()
        select(Field.KEYWORDS)
    }

    fun dismiss() = dialog.dismiss()

    private fun select(next: Field) {
        field = next
        input.clearFocus()
        render()
        if (editor.saved == null && editor.message.isEmpty()) read()
    }

    private fun render() {
        val wakeWords = field == Field.KEYWORDS
        fieldLabel.text = if (wakeWords) "唤醒词 · 每行一个" else "persona.md"
        input.hint = if (wakeWords) "输入唤醒词" else "输入人格正文（Markdown）"
        input.minLines = if (wakeWords) 3 else 8
        input.maxLines = if (wakeWords) 4 else 10
        applying = true
        if (input.text.toString() != editor.draft) input.setText(editor.draft)
        applying = false
        renderControls()
    }

    private fun renderControls() {
        val current = editor
        val archived = current.saved?.archived == true || editors[Field.KEYWORDS]?.saved?.archived == true
        keywords.isEnabled = !busy && field != Field.KEYWORDS
        document.isEnabled = !busy && field != Field.DOCUMENT
        input.isEnabled = !busy && !archived && current.saved != null && current.pending == null
        val canClose = !busy || current.pending == null
        closeButton.isEnabled = canClose
        dialog.setCancelable(canClose)
        saveButton.text = when {
            current.pending != null && !busy -> "确认保存结果"
            current.saved == null || current.reload -> "重新读取"
            else -> "保存"
        }
        saveButton.isEnabled = !busy && (current.pending != null || current.saved == null || current.reload ||
            (!archived && current.draft != current.saved?.text))
        saveButton.alpha = if (saveButton.isEnabled) 1f else 0.55f
        status.text = current.message.ifEmpty { if (archived) "此角色已归档。" else "" }
        status.visibility = if (status.text.isEmpty()) View.GONE else View.VISIBLE
    }

    private fun submit() {
        val current = editor
        val pending = current.pending
        val saved = current.saved
        when {
            pending != null -> save(pending)
            saved == null || current.reload -> read()
            else -> save(Save(field, saved.revision, current.draft))
        }
    }

    private fun read() {
        val selected = field
        val keepDraft = editor.reload
        execute("正在读取角色配置…", { client.read(selected) }) { result ->
            result.fold(onSuccess = {
                editor.saved = it
                if (!keepDraft) editor.draft = it.text
                editor.reload = false
                editor.message = if (keepDraft) "请核对电脑版本，再保存你的编辑。" else ""
                if (keepDraft && editor.draft != it.text) showComputerVersion(it.text)
            }, onFailure = { editor.message = failureMessage(it, "暂时无法读取角色配置，请检查角色电脑是否在线。") })
        }
    }

    private fun save(change: Save) {
        editor.pending = change
        execute("正在保存到角色电脑…", { client.save(change) }) { result ->
            result.fold(onSuccess = {
                editor.pending = null
                editor.saved = it
                editor.draft = it.text
                editor.message = "已保存到角色电脑。"
            }, onFailure = {
                if (it is RabiPersonaSettingsClient.Rejected) {
                    editor.pending = null
                    editor.reload = it.status == 412 || it.status == 409
                    editor.message = if (editor.reload) "电脑上的配置已有更新。重新读取后可继续编辑。"
                        else failureMessage(it, "保存失败，请检查角色电脑。")
                } else {
                    editor.message = "保存结果待确认。点「确认保存结果」查询这次保存。"
                }
            })
        }
    }

    private fun execute(message: String, work: () -> Snapshot, complete: (Result<Snapshot>) -> Unit) {
        busy = true
        editor.message = message
        renderControls()
        Thread {
            val result = runCatching(work)
            activity.runOnUiThread {
                if (!dialog.isShowing || activity.isDestroyed) return@runOnUiThread
                busy = false
                complete(result)
                render()
            }
        }.start()
    }

    private fun failureMessage(error: Throwable, fallback: String): String =
        (error as? RabiPersonaSettingsClient.Rejected)?.message ?: fallback

    private fun showComputerVersion(value: String) {
        val body = RabiMobileUi.note(activity, value.ifEmpty { "（空白）" }).apply {
            setTextIsSelectable(true)
            setPadding(dp(24), dp(12), dp(24), dp(16))
        }
        AlertDialog.Builder(activity).setTitle("电脑上的最新版本")
            .setView(ScrollView(activity).apply { addView(body) })
            .setPositiveButton("继续编辑") { _, _ -> }
            .setNeutralButton("采用电脑版") { _, _ ->
                editor.draft = value
                editor.message = ""
                render()
            }.show()
    }

    private fun dp(value: Int) = RabiMobileUi.dp(activity, value)
}
