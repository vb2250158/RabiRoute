package com.rabi.link

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Bitmap
import android.graphics.ColorSpace
import android.graphics.ImageDecoder
import android.net.Uri
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.core.widget.doAfterTextChanged
import kotlin.math.min

internal class RabiMobileAccountDialog(
    activity: Activity,
    chooseImage: () -> Unit,
    save: (String?, Bitmap?) -> Unit,
    logout: () -> Unit,
    dismissed: () -> Unit,
) {
    private var current: MobileAccountSnapshot? = null
    private var draftAvatar: Bitmap? = null
    private var saving = false
    private var choosing = false
    private val accountName = RabiMobileUi.note(activity, "正在读取账号…")
    private val portrait = RabiConversationListUi(activity).avatar("更换头像", 72).apply {
        setOnClickListener { chooseImage() }
    }
    private val selectImage = RabiMobileUi.secondary(activity, "更换头像", chooseImage)
    private val nickname = RabiMobileUi.input(activity, "留空时显示登录账号").apply {
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        setSingleLine()
        setAutofillHints(View.AUTOFILL_HINT_NAME)
    }
    private val message = RabiMobileUi.note(activity, "").apply {
        setTextColor(RabiMobileUi.error)
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        visibility = View.GONE
    }
    private val saveButton = RabiMobileUi.primary(activity, "保存") { save(changedNickname(), draftAvatar) }
    private val closeButton = RabiMobileUi.secondary(activity, "关闭") { dismiss() }
    private val logoutButton = RabiMobileUi.secondary(activity, "退出登录", logout).apply {
        setTextColor(RabiMobileUi.error)
    }
    private val dialog: AlertDialog

    init {
        fun dp(value: Int) = RabiMobileUi.dp(activity, value)
        val form = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            isFocusableInTouchMode = true
            setPadding(dp(24), dp(10), dp(24), dp(16))
            addView(RabiMobileUi.label(activity, "登录账号"))
            addView(accountName)
            addView(LinearLayout(activity).apply {
                gravity = Gravity.CENTER_VERTICAL
                addView(portrait, LinearLayout.LayoutParams(dp(72), dp(72)).apply { marginEnd = dp(14) })
                addView(selectImage)
            }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(16); bottomMargin = dp(16) })
            addView(RabiMobileUi.label(activity, "昵称"))
            addView(nickname)
            addView(message)
            addView(LinearLayout(activity).apply {
                gravity = Gravity.END
                addView(closeButton)
                addView(saveButton, LinearLayout.LayoutParams(-2, -2).apply { marginStart = dp(8) })
            }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(12) })
            addView(View(activity).apply { setBackgroundColor(RabiMobileUi.border) },
                LinearLayout.LayoutParams(-1, dp(1)).apply { topMargin = dp(14); bottomMargin = dp(8) })
            addView(logoutButton, LinearLayout.LayoutParams(-1, -2))
        }
        dialog = AlertDialog.Builder(activity).setTitle("个人资料")
            .setView(ScrollView(activity).apply { addView(form) }).create()
        dialog.setOnDismissListener { dismissed() }
        nickname.doAfterTextChanged { refreshControls() }
        refreshControls()
    }

    fun show() {
        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN or
            WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        dialog.show()
    }

    fun dismiss() = dialog.dismiss()

    fun update(snapshot: MobileAccountSnapshot) {
        val previous = current
        val editedNickname = changedNickname()
        current = snapshot
        accountName.text = snapshot.profile.username
        if (previous == null || (editedNickname == null && !saving)) nickname.setText(snapshot.profile.nickname)
        updatePortrait()
        refreshControls()
    }

    fun showReadError() {
        if (current == null) {
            accountName.text = "暂时无法读取账号"
            showMessage("请检查网络后重新打开个人资料。")
        }
    }

    fun setChoosing(value: Boolean, avatar: Bitmap? = null, error: String = "") {
        choosing = value
        if (avatar != null) draftAvatar = avatar
        showMessage(error)
        updatePortrait()
        refreshControls()
    }

    fun setSaving(value: Boolean, error: String = "") {
        saving = value
        showMessage(error)
        refreshControls()
    }

    private fun changedNickname(): String? =
        current?.profile?.nickname?.let { original -> nickname.text.toString().takeUnless { it == original } }

    private fun updatePortrait() {
        val bitmap = draftAvatar ?: current?.avatar
        if (bitmap != null) portrait.setImageBitmap(bitmap)
        else portrait.setImageResource(R.drawable.ic_persona_avatar_placeholder)
    }

    private fun showMessage(text: String) {
        message.text = text
        message.visibility = if (text.isEmpty()) View.GONE else View.VISIBLE
    }

    private fun refreshControls() {
        val editable = current != null && !saving
        portrait.isEnabled = editable && !choosing
        selectImage.isEnabled = portrait.isEnabled
        selectImage.text = if (choosing) "正在读取图片…" else "更换头像"
        nickname.isEnabled = editable
        saveButton.isEnabled = editable && !choosing && (draftAvatar != null || changedNickname() != null)
        saveButton.alpha = if (saveButton.isEnabled || saving) 1f else 0.5f
        saveButton.text = if (saving) "正在保存…" else "保存"
        closeButton.isEnabled = !saving
        logoutButton.isEnabled = !saving
        dialog.setCancelable(!saving)
        dialog.setCanceledOnTouchOutside(!saving)
    }

    companion object {
        fun readAvatar(activity: Activity, uri: Uri): Bitmap {
            val source = ImageDecoder.createSource(activity.contentResolver, uri)
            val decoded = ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                val size = info.size
                val edge = min(size.width, size.height)
                val sample = maxOf(1, edge / 160, maxOf(size.width, size.height) / 2048)
                val width = (size.width.toLong() + sample - 1).div(sample).toInt()
                val height = (size.height.toLong() + sample - 1).div(sample).toInt()
                val cropEdge = min(width, height)
                val left = (width - cropEdge) / 2
                val top = (height - cropEdge) / 2
                decoder.setTargetSize(width, height)
                decoder.setCrop(android.graphics.Rect(left, top, left + cropEdge, top + cropEdge))
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB))
            }
            return Bitmap.createScaledBitmap(decoded, 160, 160, true).also {
                if (it !== decoded) decoded.recycle()
            }
        }
    }
}
