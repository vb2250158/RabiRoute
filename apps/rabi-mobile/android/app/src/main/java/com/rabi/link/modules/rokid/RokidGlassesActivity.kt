package com.rabi.link.modules.rokid

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import com.rabi.link.R
import com.rabi.link.RabiConversationService
import com.rabi.link.RabiMobileUi
import com.rokid.cxr.link.utils.GlassInfo

class RokidGlassesActivity : Activity() {
    private enum class Stage { CONNECTING, CHECKING, NEEDS_INSTALL, INSTALLING, OPENING, OPEN, IDLE }

    private val main = Handler(Looper.getMainLooper())
    private val authorization = RokidAuthorizationFlow()
    private var controller: RokidCxrController? = null
    private val sessionOwner = Any()
    private var activityStarted = false
    private var connectionAttempt = 0
    private var stage = Stage.IDLE
    private lateinit var status: TextView
    private lateinit var action: Button
    private val timeout = Runnable { retry("眼镜未确认操作结果。请检查眼镜连接后重试。") }
    private val preferences by lazy { getSharedPreferences("rokid_probe", MODE_PRIVATE) }
    private val token get() = preferences.getString("rokid_token", "").orEmpty()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        status = RabiMobileUi.note(this, "").apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        action = RabiMobileUi.compactAction(this, "连接眼镜", ::requestConnection)
        val header = LinearLayout(this).apply {
            gravity = android.view.Gravity.CENTER_VERTICAL
            addView(RabiMobileUi.iconAction(this@RokidGlassesActivity, R.drawable.ic_ui_back, "返回") {
                finish()
            }, LinearLayout.LayoutParams(dp(48), dp(48)))
            addView(RabiMobileUi.title(this@RokidGlassesActivity, "眼镜", 22f))
        }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(4), dp(12), dp(12))
            setBackgroundColor(RabiMobileUi.background)
            addView(header)
            addView(RabiMobileUi.card(this@RokidGlassesActivity).apply {
                addView(status)
                addView(action)
            })
        })
        show(Stage.IDLE, "在乐奇 App 配对眼镜后，连接 Rabi。", "连接眼镜", ::requestConnection)
    }

    override fun onStart() {
        super.onStart()
        activityStarted = true
        if (hasBluetoothPermission() && token.isNotBlank()) connect()
    }

    override fun onStop() {
        activityStarted = false
        if (controller != null) {
            closeConnection()
            show(Stage.IDLE, "连接后可打开眼镜界面。", "连接眼镜", ::requestConnection)
        }
        super.onStop()
    }

    private fun dp(value: Int) = RabiMobileUi.dp(this, value)

    private fun hasBluetoothPermission() =
        checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED

    private fun requestConnection() {
        if (!hasBluetoothPermission()) {
            requestPermissions(arrayOf(Manifest.permission.BLUETOOTH_CONNECT), BLUETOOTH_REQUEST)
            return
        }
        if (token.isNotBlank()) {
            connect()
            return
        }
        runCatching {
            val request = authorization.request(this, ROKID_REQUEST)
            when {
                request.resultCode == RESULT_OK -> acceptAuthorization(request.resultCode, request.intent)
                request.intent != null -> startActivityForResult(request.intent, ROKID_REQUEST)
                else -> retry("请在手机上安装并打开乐奇 App，再授权连接。")
            }
        }.onFailure { retry("无法打开乐奇授权，请打开乐奇 App 后重试。") }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != BLUETOOTH_REQUEST) return
        if (hasBluetoothPermission()) requestConnection()
        else show(Stage.IDLE, "请允许附近设备权限，才能连接眼镜。", "连接眼镜", ::requestConnection)
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == ROKID_REQUEST) acceptAuthorization(resultCode, data)
    }

    private fun acceptAuthorization(resultCode: Int, data: Intent?) {
        val granted = authorization.tokenFrom(authorization.parseResult(resultCode, data))
        if (granted.isBlank()) {
            show(Stage.IDLE, "请在乐奇 App 完成授权。", "重新授权", ::requestConnection)
            return
        }
        preferences.edit().putString("rokid_token", granted).apply()
        connect()
    }

    private fun connect() {
        if (!activityStarted || isFinishing || stage != Stage.IDLE || controller != null) return
        val attempt = ++connectionAttempt
        waitFor(Stage.CONNECTING, "正在连接眼镜…")
        val listener = object : RokidCxrController.Listener {
            private fun current(block: () -> Unit) {
                main.post { if (connectionAttempt == attempt && !isFinishing) block() }
            }

            override fun onCxrConnectionChanged(connected: Boolean) = current(::updateConnection)
            override fun onGlassBtConnectionChanged(connected: Boolean) = current(::updateConnection)
            override fun onGlassAppInstallationChecked(installed: Boolean) = current {
                if (stage != Stage.CHECKING) return@current
                if (installed) {
                    waitFor(Stage.OPENING, "正在打开眼镜界面…")
                    perform("无法打开眼镜界面。") { controller?.startGlassAsrApp() }
                } else {
                    show(Stage.NEEDS_INSTALL, "首次使用需要在眼镜上确认安装。", "安装眼镜端", ::install)
                }
            }
            override fun onGlassAppInstallationFinished(success: Boolean) = current {
                if (stage != Stage.INSTALLING) return@current
                if (success) checkInstallation()
                else retry("安装未完成。请确认眼镜上的提示后重试。")
            }
            override fun onGlassAppOpened(success: Boolean) = current {
                if (stage != Stage.OPENING) return@current
                if (success) show(Stage.OPEN, "眼镜界面已打开")
                else retry("眼镜未能打开 Rabi，请重试。")
            }
            override fun onGlassAppResult(result: String, summary: String, error: String) {
                Log.d(TAG, summary)
            }
            override fun onLog(line: String) {}
            override fun onGlassDeviceInfo(info: GlassInfo?) {}
            override fun onPhoto(data: ByteArray?) {}
            override fun onNativeVoiceProtocol(payload: String?, channel: String?, clientId: String?) {}
            override fun onAudioPcm(data: ByteArray?, offset: Int, length: Int) {}
        }
        perform("无法连接眼镜。请检查乐奇 App、配对和授权。") {
            if (!RabiConversationService.acquireGlassesAppSession(sessionOwner)) {
                retry("另一个眼镜页面正在连接，请返回后重试。")
                return
            }
            val link = RokidCxrController(this, listener)
            controller = link
            if (!link.connectGlassAppSession(token)) retry("无法连接眼镜。请检查乐奇 App、配对和授权。")
        }
    }

    private fun updateConnection() {
        when {
            controller?.isLinkReady() == true -> if (stage == Stage.CONNECTING) checkInstallation()
            stage != Stage.CONNECTING && stage != Stage.IDLE -> waitFor(Stage.CONNECTING, "眼镜已断开，正在等待重连…")
        }
    }

    private fun checkInstallation() {
        waitFor(Stage.CHECKING, "正在检查眼镜端…")
        perform("无法读取眼镜端安装状态。") { controller?.queryGlassAsrApp() }
    }

    private fun install() {
        val link = controller ?: return
        val attempt = connectionAttempt
        waitFor(Stage.INSTALLING, "请在眼镜上确认安装。", 120_000)
        Thread({
            val apk = runCatching { RokidCxrController.copyBundledGlassApp(applicationContext) }
            main.post {
                if (connectionAttempt == attempt && stage == Stage.INSTALLING && !isFinishing) {
                    perform("无法提交眼镜端安装。") { link.installGlassAsrApp(apk.getOrThrow().absolutePath) }
                }
            }
        }, "rabi-glasses-install").start()
    }

    private inline fun perform(message: String, operation: () -> Unit) {
        try {
            operation()
        } catch (error: Exception) {
            Log.w(TAG, error.javaClass.simpleName)
            retry(message)
        }
    }

    private fun waitFor(next: Stage, message: String, timeoutMs: Long = 20_000) {
        show(next, message)
        main.postDelayed(timeout, timeoutMs)
    }

    private fun retry(message: String) {
        closeConnection()
        show(Stage.IDLE, message, "重试", ::requestConnection)
    }

    private fun closeConnection() {
        connectionAttempt++
        val link = controller
        controller = null
        try {
            link?.disconnect()
        } catch (error: RuntimeException) {
            Log.w(TAG, "Disconnect failed", error)
        } finally {
            RabiConversationService.releaseGlassesAppSession(sessionOwner)
        }
    }

    private fun show(next: Stage, message: String, button: String? = null, click: (() -> Unit)? = null) {
        main.removeCallbacks(timeout)
        stage = next
        status.text = message
        action.visibility = if (button == null) View.GONE else View.VISIBLE
        action.text = button.orEmpty()
        action.setOnClickListener { click?.invoke() }
    }

    override fun onDestroy() {
        activityStarted = false
        main.removeCallbacksAndMessages(null)
        closeConnection()
        super.onDestroy()
    }

    private companion object {
        const val TAG = "RokidGlassesActivity"
        const val ROKID_REQUEST = 1
        const val BLUETOOTH_REQUEST = 2
    }
}
