package com.rabi.link

import android.app.AlertDialog
import android.content.Context
import android.view.View
import android.widget.LinearLayout
import android.widget.ScrollView
import com.rabi.link.RabiMobileUi as Ui
import com.rabi.link.MobileShortcutRun.Receipt

/** Selection and confirmation are local. Opening this dialog cannot issue a device command. */
internal class MobileShortcutDialog(private val page: MobilePersonaActivity, private val item: MobilePersonaCatalog.Entry) {
    private val prefs = page.getSharedPreferences("mobile_shortcut_receipts", Context.MODE_PRIVATE)
    private val key = MobileAgentDirectory.key(page.client.scope, page.client.workerId, page.client.workerGuid,
        page.roleId, item.id)
    private val run = MobileShortcutRun(page.roleId, item,
        request = { path, method, body, id -> page.client.request(path, method, body, id) },
        pending = { prefs.getString(key, null) },
        remember = { id ->
            if (!prefs.edit().putString(key, id).commit())
                throw MobilePageFailure("无法保存操作记录，请检查手机可用空间。")
        })

    fun pending() = prefs.contains(key)

    fun open() {
        if (pending()) {
            page.inspect({ run.check() }) { it?.let(::showResult) }
        } else page.inspect({ run.devices() }) { choices ->
            if (choices.isEmpty()) page.notice("没有在线的执行设备。", true)
            else mobilePageChoice(page, "执行设备", choices.map { it to it.name }, ::confirm)
        }
    }

    private fun confirm(device: MobileShortcutRun.Device) {
        val content = LinearLayout(page).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(page.dp(22), page.dp(8), page.dp(22), page.dp(8))
            addView(Ui.label(page, "执行设备"))
            addView(Ui.note(page, device.name))
            val condition = item.raw.optString("successCondition")
            if (condition.isNotBlank()) addView(Ui.note(page, condition))
        }
        val inputs = run.fields().associateWith { field ->
            content.addView(Ui.label(page, field.label))
            Ui.input(page, when (field.type) {
                "boolean" -> "true 或 false"
                "json" -> "JSON"
                "number" -> "数字"
                else -> field.label
            }).apply {
                importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
                setText(field.initial.orEmpty())
                content.addView(this)
            }
        }
        val problem = Ui.note(page, "").apply { setTextColor(Ui.error); visibility = View.GONE }
        content.addView(problem)
        val dialog = AlertDialog.Builder(page).setTitle("执行「${item.title}」？")
            .setView(ScrollView(page).apply { addView(content) })
            .setNegativeButton("取消", null).setPositiveButton("执行", null).show()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val parameters = try {
                run.parameters(inputs.mapValues { it.value.text.toString() })
            } catch (failure: MobilePageFailure) {
                problem.text = failure.message
                problem.visibility = View.VISIBLE
                return@setOnClickListener
            }
            dialog.dismiss()
            page.execute({ run.start(device, parameters) }, ::showResult)
        }
    }

    private fun showResult(result: Receipt) {
        val label = if (result.state == "succeeded" && !result.confirmed) "步骤已结束，完成条件待核对"
            else MobilePersonaCatalog.runState(result.state)
        val dialog = AlertDialog.Builder(page).setTitle(item.title).setMessage(label).setNegativeButton("关闭", null)
        if (!result.terminal) dialog.setPositiveButton("核对进度") { _, _ ->
            page.inspect({ run.check() }) { it?.let(::showResult) }
        }
        dialog.show()
    }
}
