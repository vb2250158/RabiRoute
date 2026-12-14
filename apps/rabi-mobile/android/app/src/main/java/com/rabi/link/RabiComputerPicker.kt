package com.rabi.link

import android.app.Activity
import android.app.AlertDialog
import android.view.Gravity
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.Toast
import com.rabi.link.recording.TargetWorkerIdentity
import com.rabiroute.sdk.RabiRouteSdk

/** Both connection settings and recording devices select through the same verified transport. */
internal object RabiComputerPicker {
    // The modal dialog used to block a second tap; an inline indicator does not, so one request is tracked at a time.
    private var pending: android.view.View? = null

    private fun indicator(activity: Activity, host: ViewGroup, description: String): android.view.View? {
        if (pending?.parent === host) return null
        val view = RabiMotion.inlineProgress(activity).apply { contentDescription = description }
        host.addView(view, FrameLayout.LayoutParams(
            RabiMobileUi.dp(activity, 32), RabiMobileUi.dp(activity, 32), Gravity.CENTER))
        pending = view
        return view
    }

    private fun release(host: ViewGroup, view: android.view.View?) {
        if (view == null) return
        host.removeView(view)
        if (pending === view) pending = null
    }

    fun show(activity: Activity, onSelected: () -> Unit) {
        val relay = RabiLinkRelaySettings.load(activity)
        if (!relay.configured) return
        val host = activity.findViewById<ViewGroup>(android.R.id.content)
        // Inline progress keeps the page readable instead of hiding it behind a modal.
        val progress = indicator(activity, host, "正在读取电脑") ?: return
        Thread {
            val result = runCatching { RabiRouteSdk().getMobileState(relay.baseUrl, relay.token) }
            activity.runOnUiThread {
                release(host, progress)
                if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
                result.onSuccess { state ->
                    if (state.workers.isEmpty()) {
                        AlertDialog.Builder(activity).setTitle("没有可用电脑")
                            .setMessage("请在电脑启动 Rabi 并连接到当前 RabiLink 服务，再重新选择。")
                            .setPositiveButton("完成", null).show()
                    } else AlertDialog.Builder(activity).setTitle("选择电脑")
                        .setItems(state.workers.map {
                            "${it.name} · ${if (it.online) "在线" else "离线"}${if (it.id == state.selectedWorker?.id) " · 当前" else ""}"
                        }.toTypedArray()) { _, index ->
                            val pc = state.workers[index]
                            val switching = indicator(activity, host, "正在切换电脑") ?: return@setItems
                            Thread {
                                val selected = runCatching {
                                    val current = RabiLinkRelaySettings.load(activity)
                                    check(current.baseUrl == relay.baseUrl && current.token == relay.token) { "连接已变化，请重新选择" }
                                    val confirmed = RabiRouteSdk().selectMobileRabiPc(relay.baseUrl, relay.token, pc.id)
                                    check(confirmed.selectedWorker?.id == pc.id) { "电脑选择未获确认" }
                                    TargetWorkerIdentity.save(activity, relay.baseUrl, relay.token, pc.id)
                                    RabiLinkRelaySettings.rememberComputer(activity, pc.name, pc.id, relay.baseUrl, relay.token)
                                }
                                activity.runOnUiThread selectedUi@ {
                                    release(host, switching)
                                    if (activity.isFinishing || activity.isDestroyed) return@selectedUi
                                    selected.onSuccess {
                                        RabiConversationService.start(activity)
                                        onSelected()
                                        RabiMotion.haptic(activity, RabiMotion.Haptic.MEDIUM)
                                        Toast.makeText(activity, "已切换到 ${pc.name}", Toast.LENGTH_SHORT).show()
                                    }.onFailure {
                                        RabiMotion.haptic(activity, RabiMotion.Haptic.ERROR)
                                        showFailure(activity)
                                    }
                                }
                            }.start()
                        }.setNegativeButton("取消", null).show()
                }.onFailure { showFailure(activity) }
            }
        }.start()
    }

    private fun showFailure(activity: Activity) {
        AlertDialog.Builder(activity).setTitle("电脑连接未确认")
            .setMessage("请检查网络和电脑上的 Rabi 服务，重新打开电脑列表核对当前选择。")
            .setPositiveButton("完成", null).show()
    }
}
