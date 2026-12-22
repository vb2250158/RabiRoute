package com.rabi.link.agent

import android.app.Activity
import android.app.AlertDialog
import android.os.SystemClock
import com.rabi.link.modules.rokid.PhoneGlasses
import com.rabi.link.phonecontrol.PhoneInputAccess
import com.rabi.link.phonecontrol.PhoneScreenAccess
import com.rabi.link.recording.RabiAudioRecordRepository
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** All tools use the signed-in app and its existing native permission checks. */
internal class PhoneAgentTools(
    private val activity: Activity,
    private val store: PhoneAgentStore,
    private val workspace: PhoneAgentWorkspace,
    private val mcp: PhoneAgentMcp,
    private val current: () -> Boolean,
    private val foreground: () -> Boolean
) {
    private val app = activity.applicationContext
    private val controls by lazy { PhoneInputAccess(app) }
    private val device = "mobile-agent"
    private val guard = Runnable { check(current() && foreground()) { "PHONE_AGENT_NOT_VISIBLE" } }

    private fun stop(message: String) = JSONObject().put("stop", message)
    private fun approve(title: String, detail: String): Boolean {
        guard.run()
        val decision = CountDownLatch(1)
        val allowed = AtomicBoolean(false)
        var dialog: AlertDialog? = null
        activity.runOnUiThread {
            if (!current() || !foreground() || activity.isDestroyed || activity.isFinishing) {
                decision.countDown()
                return@runOnUiThread
            }
            dialog = AlertDialog.Builder(activity).setTitle(title).setMessage(detail)
                .setNegativeButton("取消", null)
                .setPositiveButton("允许这一次") { _, _ -> allowed.set(true) }
                .setOnDismissListener { decision.countDown() }.show()
        }
        return try {
            decision.await(60, TimeUnit.SECONDS) && allowed.get() && foreground() && current()
        } finally {
            activity.runOnUiThread { dialog?.dismiss() }
        }
    }

    private fun onUi(operation: () -> JSONObject): JSONObject {
        val task = FutureTask { guard.run(); operation() }
        activity.runOnUiThread(task)
        return try { task.get(8, TimeUnit.SECONDS) }
        catch (failure: java.util.concurrent.ExecutionException) { throw failure.cause as? Exception ?: failure }
        finally { task.cancel(false) }
    }

    fun status(): JSONObject {
        val result = PhoneScreenAccess().execute("screen.status", JSONObject(), Runnable { check(current()) }, device)
        val metrics = activity.resources.displayMetrics
        return JSONObject().put("state", result.optString("state")).put("inputReady", result.optBoolean("inputReady"))
            .put("width", metrics.widthPixels).put("height", metrics.heightPixels)
    }

    private fun control(name: String, args: JSONObject, request: String): JSONObject {
        val permission = "在本机 Agent 的「控制手机」里开启屏幕共享和无障碍服务，再试一次。"
        val info = status()
        if (!info.optBoolean("inputReady") || info.optString("state") == "consent-required") return stop(permission)
        val input = JSONObject().put("requestId", "phone-agent-$request").put("observerLabel", "本机 Agent")
        val outcome = if (name == "phone.open") {
            val appName = args.getString("name").trim()
            require(appName.isNotBlank() && appName.length <= 100)
            val list = controls.execute("apps.list", JSONObject(), guard, device).optJSONArray("apps") ?: return stop(permission)
            val row = (0 until list.length()).map(list::getJSONObject)
                .singleOrNull { it.getString("name").equals(appName, true) } ?: return stop("没有找到唯一匹配的应用，请确认完整名称。")
            if (!approve("打开「" + row.getString("name") + "」？", "本机 Agent 将打开 " + row.getString("packageName") + "。"))
                return stop("未获得许可，没有打开应用。")
            controls.execute("apps.open", input.put("appId", row.getString("appId")), guard, device)
        } else {
            val type = args.getString("type")
            require(type in setOf("click", "swipe", "back"))
            val action = JSONObject().put("type", type)
            fun position(x: String, y: String): String {
                val a = args.getInt(x)
                val b = args.getInt(y)
                require(a in 0 until info.getInt("width") && b in 0 until info.getInt("height"))
                action.put(x, a).put(y, b)
                return "（$a，$b）"
            }
            val description = when (type) {
                "click" -> "点击" + position("x","y")
                "swipe" -> {
                    action.put("durationMs", 350)
                    "从" + position("x","y") + "滑到" + position("endX","endY")
                }
                else -> "返回上一页"
            }
            if (!approve("允许本机 Agent 操作手机？", "将在当前页面$description。请先确认屏幕内容。"))
                return stop("本次手机操作已取消。")
            SystemClock.sleep(300)
            // A fresh frame anchors exactly one gesture. Never send the PNG to a model.
            val source = PhoneScreenAccess().execute("screen.capture",
                JSONObject().put("maxWidth", 480).put("observerLabel", "本机 Agent"), guard, device).getJSONObject("source")
            if (type != "back" && (info.getInt("width") != source.getJSONObject("bounds").getInt("width") ||
                info.getInt("height") != source.getJSONObject("bounds").getInt("height"))) return stop("手机画面尺寸有变，请重新确认操作。")
            source.put("imageView", JSONObject().put("width", info.getInt("width")).put("height", info.getInt("height")))
            controls.execute("input.perform", input.put("source", source).put("actions", JSONArray().put(action)), guard, device)
        }
        return when (outcome.optString("state")) {
            "completed" -> JSONObject().put("state", "操作已执行，未读取后续屏幕内容")
            "consent-required","accessibility-required" -> stop(permission)
            else -> stop("手机操作尚未确认，请先检查当前画面。")
        }
    }

    private fun editGlasses(args: JSONObject): JSONObject {
        val labels = com.rabi.link.protocol.GlassWidgets.KEYS.zip(com.rabi.link.protocol.GlassWidgets.NAMES).toMap()
        val changes = args.optJSONArray("changes")
        val detail = if (changes != null) {
            require(changes.length() in 1..16)
            (0 until changes.length()).joinToString("\n") { index ->
                val row = changes.getJSONObject(index)
                val label = checkNotNull(labels[row.getString("id").substringBefore('-')])
                val edits = mutableListOf<String>()
                if (row.has("visible")) edits.add(if (row.getBoolean("visible")) "显示" else "隐藏")
                if (row.has("brief")) edits.add(if (row.getBoolean("brief")) "精简" else "详细")
                if (row.has("rotate")) edits.add(if (row.getBoolean("rotate")) "轮换" else "固定")
                for ((key, title) in mapOf("x" to "横坐标","y" to "纵坐标","rows" to "行数","scale" to "缩放百分比","size" to "字号","seconds" to "显示秒数"))
                    if (row.has(key)) edits.add(title + " " + row.getInt(key))
                label + " · " + edits.joinToString("，")
            }
        } else if (args.getBoolean("enabled")) "启用眼镜桌面组件" else "关闭眼镜桌面组件"
        if (!approve("更新眼镜组件？", detail)) return stop("未修改眼镜组件。")
        return onUi { PhoneGlasses.apply(app, args) }
    }

    fun call(name: String, args: JSONObject, request: String): JSONObject {
        if (!current()) return stop("已切换账号，本次任务结束。")
        return try {
            val task = store.profile(store.active())
            val directory = task.getString("workspace")
            when (name) {
                "workspace.list" -> JSONObject().put("files", workspace.documents(directory))
                "workspace.read" -> JSONObject().put("text", workspace.readDocument(directory, args.getString("name")).take(24_000))
                "workspace.write" -> {
                    val file = args.getString("name")
                    val text = args.getString("text")
                    val replace = runCatching { workspace.readDocument(directory, file) }.isSuccess
                    if (replace && !approve("覆盖工作区里的文件？", file + "\n\n" + text.take(240))) return stop("已保留原文件。")
                    workspace.writeDocument(directory, file, text, replace)
                    JSONObject().put("saved", file)
                }
                "mcp.list", "mcp.call" -> {
                    val service = task.getString("mcp")
                    if (service.isBlank()) return stop("请先在会话设置中选择 MCP 服务。")
                    if (name == "mcp.list") JSONObject().put("tools", mcp.probe(service))
                    else {
                        val tool = args.getString("name")
                        val parameters = args.getJSONObject("arguments")
                        val services = mcp.services()
                        val target = (0 until services.length()).map(services::getJSONObject)
                            .singleOrNull { it.getString("id") == service } ?: return stop("请重新选择 MCP 服务。")
                        if (!approve("调用 MCP 工具？", target.getString("name") + " · " + tool +
                                "\n" + target.getString("url") + "\n\n" + parameters.toString(2)))
                            return stop("已取消本次 MCP 调用。")
                        guard.run()
                        mcp.call(service, tool, parameters)
                    }
                }
                "transcripts.search" -> {
                    val before = args.optLong("before", System.currentTimeMillis() + 1)
                    val rows = RabiAudioRecordRepository.assistantHistory(app, args.optInt("limit", 12).coerceIn(1,40), before)
                    check(current())
                    for (i in 0 until rows.length()) {
                        val row = rows.getJSONObject(i)
                        row.put("text", row.getString("text").take(768))
                    }
                    JSONObject().put("transcripts", rows)
                }
                "phone.status" -> status()
                "phone.open", "phone.gesture" -> control(name, args, request)
                "glasses.state" -> PhoneGlasses.state(app)
                "glasses.edit" -> editGlasses(args)
                else -> stop("本机没有这个工具。")
            }
        } catch (error: Exception) {
            if (error is PhoneAgentMcpProblem) return stop(error.message.orEmpty())
            when (error.message) {
                "GLASS_LAYOUT_CHANGED" -> stop("眼镜布局刚刚变了，请核对后重试。")
                "GLASS_PERMISSION_REQUIRED" -> stop("请先在「眼镜小组件」里授权连接。")
                "PHONE_AGENT_NOT_VISIBLE" -> stop("请回到本机 Agent 页面确认操作。")
                "PHONE_AGENT_FILE_EXISTS" -> stop("工作区已有同名文件，没有覆盖。")
                else -> stop("操作未能确认，请检查权限和参数。")
            }
        }
    }
}
