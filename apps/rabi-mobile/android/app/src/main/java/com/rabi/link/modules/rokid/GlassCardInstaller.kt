package com.rabi.link.modules.rokid

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.widget.Toast
import com.rabi.link.protocol.GlassWidgets
import com.rabi.link.protocol.WidgetBattery
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDateTime

/** All inputs, including assistant replies, reach the same native preview and consent step. */
internal object GlassCardInstaller {
    const val MAX_BYTES = GlassCardProgram.MAX_BYTES
    private val prompt = """
        请按我的需求制作 RabiLink 眼镜组件。回复一个标记为 rabi-glass 的 Markdown 围栏代码块，正文为标准 JSON，最多 8 KiB。示例
        {"format":"rabi-glass-v1","id":"day","version":1,"name":"今日进度","title":"{time} · {weekday}","text":"今天已过 {dayPercent}%","progress":"dayPercent","rules":[{"when":"hour >= 20","text":"晚上好"}]}
        id 用小写字母开头，限小写字母、数字、点、短横线，最长 48 字符。更新保留 id 并递增整数 version。name 最长 32 字符。title 必填，text 可省略。眼镜显示两行，精简时仅第一行，每行建议 8 个汉字内。
        手机本地变量用花括号。日期 date（MM-dd）、星期 weekday、时间 time（HH:mm）。数字有 hour、minute、weekdayNumber（周一为 1）、charging（手机充电为 1）、phoneBattery、glassBattery、dayPercent。可加 until 为每天的 HH:mm，以 minutesLeft 取剩余分钟，到点后为 0。progress 可选 phoneBattery、glassBattery、dayPercent 或空字符串。
        rules 可省略，最多 12 条，首条匹配覆盖 title、text 或 progress。when 是一个数字变量名、< <= == >= > 之一和 0 到 9999 的整数。无脚本、网络、附加字段或外部数据。超出范围时请说明。我的需求是
    """.trimIndent()

    fun copyPrompt(activity: Activity) {
        activity.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("眼镜组件", prompt))
        toast(activity, "已复制，粘贴到电脑 Agent 会话并写上需求")
    }

    private fun toast(c: Context, message: String) = Toast.makeText(c, message, Toast.LENGTH_LONG).show()

    private fun inputs(c: Context): GlassCardProgram.Inputs {
        val battery = WidgetBattery.read(c)
        val status = JSONObject(GlassWidgetLink.widgetStatus())
        return GlassCardProgram.Inputs(LocalDateTime.now(), battery.level, status.optInt("glassLevel",-1), battery.charging)
    }

    fun cards(c: Context): String {
        val inputs = inputs(c)
        val result = JSONArray()
        for ((id, card) in GlassCardStore.read(c).cards) {
            result.put(card.frame(id, inputs).put("name", card.name).put("version", card.version))
        }
        return result.toString()
    }

    private fun safely(activity: Activity, action: () -> Unit) {
        if (activity.isFinishing || activity.isDestroyed) return
        try {
            action()
        } catch (failure: Exception) {
            val reason = when (failure) {
                is IllegalArgumentException, is IllegalStateException -> failure.message
                is java.io.IOException -> "无法保存，请检查手机空间"
                else -> null
            }
            toast(activity, reason ?: "组件包格式有误，请检查 JSON 和版本")
        }
    }

    fun show(activity: Activity, raw: String, installed: (() -> Unit)? = null) = safely(activity) {
        val card = GlassCardProgram.parse(raw)
        val library = GlassCardStore.read(activity)
        val slot = library.slot(card)
        val old = slot?.let { library.cards[it] }
        library.install(card, old?.json) // Validate version and capacity before offering a write.
        val preview = card.frame(slot ?: "", inputs(activity))
        val lines = buildList {
            add(preview.getString("title"))
            preview.getString("text").takeIf { it.isNotEmpty() }?.let { add(it) }
            preview.getInt("progress").takeIf { it >= 0 }?.let { add("进度 $it%") }
            add("")
            add(card.key + "  " + (old?.let { "v" + it.version + " → " } ?: "") + "v" + card.version)
            if (old != null) add("将更新「" + old.name + "」，保留原来的布局。")
            else add("安装到手机组件库后，选择位置并保存到眼镜。")
            add("眼镜需 Rabi Glass 0.3.13 或更高版本。")
        }
        AlertDialog.Builder(activity).setTitle(card.name).setMessage(lines.joinToString("\n"))
            .setNegativeButton("取消", null)
            .setPositiveButton(if (old == null) "安装到组件库" else "更新组件") { _, _ ->
                safely(activity) {
                    GlassCardStore.change(activity) { it.install(card, old?.json) }
                    GlassWidgetLink.cardsChanged()
                    toast(activity, if (old == null) "已安装，在组件库点选即可添加" else "已更新手机组件库")
                    if (installed != null) installed() else activity.startActivity(Intent(activity, RokidGlassesActivity::class.java))
                }
            }.show()
    }

    fun remove(activity: Activity, id: String, removed: () -> Unit) = safely(activity) {
        val card = GlassCardStore.read(activity).cards[id] ?: error("找不到已安装的组件")
        AlertDialog.Builder(activity).setTitle("卸载「" + card.name + "」？")
            .setMessage("将从手机组件库移除。可通过原组件包重新安装。")
            .setNegativeButton("取消", null).setPositiveButton("卸载") { _, _ ->
                safely(activity) {
                    GlassCardStore.change(activity) { it.remove(id, card.json, GlassWidgets.layout(GlassWidgetLink.layout(activity))) }
                    removed()
                }
            }.show()
    }
}
