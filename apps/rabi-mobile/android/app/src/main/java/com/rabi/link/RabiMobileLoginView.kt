package com.rabi.link

import android.app.Activity
import android.content.res.ColorStateList
import android.graphics.drawable.RippleDrawable
import android.text.InputType
import android.text.method.PasswordTransformationMethod
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.core.widget.doAfterTextChanged

internal class RabiMobileLoginView(
    private val activity: Activity,
    server: String,
    signIn: (String, String, String) -> Unit,
    restore: () -> Unit,
) : ScrollView(activity) {
    private val defaultServer = "https://rabiroute.cottongame.com"
    private val serverInput = RabiMobileUi.input(activity, "HTTPS 服务器地址").apply {
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        imeOptions = EditorInfo.IME_ACTION_DONE
        // Only prefill the form. Never attach an orphaned credential to a new server.
        setText(server.ifBlank { defaultServer })
    }
    private val username = RabiMobileUi.input(activity, "账号").apply {
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_NORMAL
        imeOptions = EditorInfo.IME_ACTION_NEXT
        setAutofillHints(View.AUTOFILL_HINT_USERNAME)
    }
    private val password = RabiMobileUi.input(activity, "密码").apply {
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        imeOptions = EditorInfo.IME_ACTION_DONE
        setAutofillHints(View.AUTOFILL_HINT_PASSWORD)
    }
    private val showPassword = RabiMobileUi.iconAction(activity, R.drawable.ic_ui_eye, "显示密码") {
        setPasswordVisible(password.transformationMethod != null)
    }.apply { imageTintList = ColorStateList.valueOf(RabiMobileUi.muted) }
    private val feedback = RabiMobileUi.note(activity, "").apply {
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
    }
    private val submit = RabiMobileUi.primary(activity, "登录") {
        val address = serverAddress()
        if (address.isBlank()) expandServerSettings(true)
        signIn(address, username.text.toString().trim(), password.text.toString())
    }.apply {
        background = RippleDrawable(ColorStateList.valueOf(RabiMobileUi.accentBorder),
            RabiMobileUi.panel(activity, RabiMobileUi.secondary, RabiMobileUi.secondary, 16), null)
    }
    private val retry = RabiMobileUi.secondary(activity, "重试旧连接") { restore() }
    private val settings = RabiMobileUi.compactAction(activity, "服务器设置") {
        expandServerSettings(!serverPanel.isShown)
    }.apply {
        textSize = 14f
        setTextColor(RabiMobileUi.muted)
        compoundDrawablePadding = dp(5)
    }
    private val reset = RabiMobileUi.compactAction(activity, "恢复默认") {
        serverInput.setText(defaultServer)
        serverInput.setSelection(defaultServer.length)
    }.apply {
        textSize = 14f
        setTextColor(RabiMobileUi.secondary)
    }
    private val serverPanel: LinearLayout = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        addView(LinearLayout(activity).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(RabiMobileUi.label(activity, "RabiLink 服务器"), LinearLayout.LayoutParams(0, -2, 1f))
            addView(reset)
        }, row())
        addView(serverInput, row())
    }

    private fun dp(value: Int) = RabiMobileUi.dp(activity, value)
    private fun row(top: Int = 0) = LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(top) }
    private fun serverAddress() = serverInput.text.toString().trim().trimEnd('/')

    private fun expandServerSettings(expand: Boolean) {
        serverPanel.visibility = if (expand) VISIBLE else GONE
        settings.text = if (expand || serverAddress() == defaultServer) "服务器设置" else "自定义服务器"
        settings.stateDescription = if (expand) "已展开" else "已收起"
        val arrow = activity.getDrawable(if (expand) R.drawable.ic_ui_chevron_up else R.drawable.ic_ui_chevron_down)?.mutate()
        arrow?.setTint(RabiMobileUi.muted)
        settings.setCompoundDrawablesRelativeWithIntrinsicBounds(null, null, arrow, null)
        if (expand) serverPanel.post { fullScroll(FOCUS_DOWN) }
    }

    private fun setPasswordVisible(visible: Boolean) {
        val cursor = password.selectionStart.coerceAtLeast(0)
        password.transformationMethod = if (visible) null else PasswordTransformationMethod.getInstance()
        password.setSelection(cursor)
        showPassword.setImageResource(if (visible) R.drawable.ic_ui_eye_off else R.drawable.ic_ui_eye)
        showPassword.contentDescription = if (visible) "隐藏密码" else "显示密码"
        showPassword.tooltipText = showPassword.contentDescription
    }

    private fun credentialRow(field: EditText, icon: Int) = LinearLayout(activity).apply {
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = dp(58)
        setPadding(dp(18), 0, dp(6), 0)
        addView(RabiMobileUi.icon(activity, icon, RabiMobileUi.muted), LinearLayout.LayoutParams(dp(21), dp(21)))
        field.background = null
        field.setPadding(dp(12), dp(8), dp(8), dp(8))
        field.minimumHeight = dp(58)
        addView(field, LinearLayout.LayoutParams(0, -2, 1f))
        if (field === password) addView(showPassword)
    }

    init {
        setBackgroundColor(RabiMobileUi.background)
        isVerticalScrollBarEnabled = false
        addView(LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            isFocusableInTouchMode = true
            addView(ImageView(activity).apply { setImageResource(R.drawable.rabiroute_icon) },
                LinearLayout.LayoutParams(dp(76), dp(76)))
            addView(RabiMobileUi.title(activity, "RabiLink", 30f).apply { gravity = Gravity.CENTER }, row(12))
            addView(RabiMobileUi.note(activity, "让 Agent 连接我们的一切。").apply {
                gravity = Gravity.CENTER
                textSize = 15f
                setPadding(0, 0, 0, 0)
            }, row(5))
            addView(LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL
                background = RabiMobileUi.panel(activity, RabiMobileUi.surface, RabiMobileUi.border, 18)
                addView(credentialRow(username, R.drawable.ic_ui_account), row())
                addView(RabiMobileUi.insetDivider(activity, 18), LinearLayout.LayoutParams(-1, 1))
                addView(credentialRow(password, R.drawable.ic_ui_lock), row())
            }, row(36))
            addView(submit, row(16))
            addView(feedback.apply { gravity = Gravity.CENTER }, row(6))
            addView(retry, row(8))
            addView(settings, LinearLayout.LayoutParams(-2, -2).apply { topMargin = dp(6) })
            addView(serverPanel, row())
            requestFocus()
        })
        password.setOnEditorActionListener { _, action, _ ->
            action == EditorInfo.IME_ACTION_DONE && submit.isEnabled && submit.performClick()
        }
        serverInput.doAfterTextChanged {
            if (password.text.isNotEmpty()) clearPassword()
        }
        expandServerSettings(false)
        update("", busy = false, allowRetry = false)
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val side = maxOf(dp(28), (MeasureSpec.getSize(widthMeasureSpec) - dp(420)) / 2)
        val top = (MeasureSpec.getSize(heightMeasureSpec) * 0.14f).toInt().coerceIn(dp(24), dp(156))
        getChildAt(0).setPadding(side, top, side, dp(28))
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }

    fun update(message: String, busy: Boolean, allowRetry: Boolean) {
        feedback.text = message
        feedback.visibility = if (message.isBlank()) View.GONE else View.VISIBLE
        for (view in listOf(serverInput, settings, reset, username, password, showPassword, submit, retry)) view.isEnabled = !busy
        retry.visibility = if (allowRetry && !busy) View.VISIBLE else View.GONE
    }

    fun clearPassword() {
        password.text.clear()
        setPasswordVisible(false)
    }
}
