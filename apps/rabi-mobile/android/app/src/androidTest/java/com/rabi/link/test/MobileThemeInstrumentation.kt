package com.rabi.link.test

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.util.TypedValue
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.widget.SeekBar
import android.widget.TextView
import com.rabi.link.RabiAppearanceActivity
import com.rabi.link.RabiMobileTheme
import com.rabi.link.RabiMobileUi

/** No connection, capture or credentials are needed for appearance acceptance. */
class MobileThemeInstrumentation : Instrumentation() {
    override fun onCreate(arguments: Bundle) { super.onCreate(arguments); start() }

    override fun onStart() {
        val result = Bundle()
        val previous = RabiMobileTheme.preference(targetContext)
        val previousFontSize = RabiMobileTheme.chatFontSize(targetContext)
        var activity: Activity? = null
        var code = Activity.RESULT_OK
        try {
            RabiMobileTheme.saveChatFontSize(targetContext, 30)
            check(RabiMobileTheme.chatFontSize(targetContext) == 24)
            RabiMobileTheme.saveChatFontSize(targetContext, RabiMobileTheme.DEFAULT_CHAT_FONT_SIZE)
            for (id in listOf("light", "dark", "system")) {
                check(RabiMobileTheme.save(targetContext, id))
                check(RabiMobileTheme.preference(targetContext) == id)
                val expectedDark = id == "dark" || (id == "system" &&
                    targetContext.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES)
                check(RabiMobileTheme.isDark() == expectedDark)
                activity = startActivitySync(Intent(targetContext, RabiAppearanceActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                waitForIdleSync()
                runOnMainSync {
                    check(activity!!.window.statusBarColor == RabiMobileUi.background)
                    check(activity!!.window.navigationBarColor == RabiMobileUi.surface)
                    val button = RabiMobileUi.primary(activity!!, "test") {}
                    check(button.currentTextColor == RabiMobileUi.onAccent)
                    val input = RabiMobileUi.input(activity!!, "test")
                    check(input.currentTextColor == RabiMobileUi.text)
                    val slider = views(activity!!.window.decorView).filterIsInstance<SeekBar>().single()
                    check(slider.min == 14 && slider.max == 24)
                    check(slider.progress == if (id == "light") 17 else 18)
                    if (id == "light") {
                        check(slider.onKeyDown(KeyEvent.KEYCODE_DPAD_RIGHT, KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_RIGHT)))
                        check(slider.progress == 18)
                        check(slider.stateDescription == "18")
                        check(RabiMobileTheme.chatFontSize(targetContext) == 18)
                    }
                    val preview = views(activity!!.window.decorView).filterIsInstance<TextView>()
                        .single { it.text.startsWith("这是一条聊天消息。") }
                    val expectedSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 18f, activity!!.resources.displayMetrics)
                    check(kotlin.math.abs(preview.textSize - expectedSize) < 0.1f)
                    activity!!.finish()
                }
                waitForIdleSync()
                activity = null
            }
            result.putString("result", "PASS: light/dark/system theme and clamped chat font slider persistence across Activity recreation")
        } catch (error: Throwable) {
            result.putString("error", error.stackTraceToString())
            code = Activity.RESULT_CANCELED
        } finally {
            runOnMainSync { activity?.finish() }
            RabiMobileTheme.save(targetContext, previous)
            RabiMobileTheme.saveChatFontSize(targetContext, previousFontSize)
        }
        finish(code, result)
    }

    private fun views(view: View): Sequence<View> = sequence {
        yield(view)
        if (view is ViewGroup) for (index in 0 until view.childCount) yieldAll(views(view.getChildAt(index)))
    }
}
