package com.rabi.link

import android.animation.AnimatorSet
import android.animation.ObjectAnimator
import android.animation.StateListAnimator
import android.app.Activity
import android.content.Context
import android.os.Build
import android.provider.Settings
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.animation.PathInterpolator
import android.widget.ProgressBar

/**
 * Shared motion for the native shell. Values come from shared/motion/motion.json through
 * RabiMotionTokens; nothing here hardcodes a duration, an easing or a distance.
 *
 * Screens leave synchronously and enter with a transition. An outgoing view that keeps animating
 * would still receive touches and would break the retained-WebView ownership model, so the native
 * shell animates entry only; the exit tier is used by the bundled web surfaces.
 */
internal object RabiMotion {
    enum class Haptic { LIGHT, MEDIUM, ERROR }

    private val easeEnter = PathInterpolator(RabiMotionTokens.EASE_ENTER[0], RabiMotionTokens.EASE_ENTER[1],
        RabiMotionTokens.EASE_ENTER[2], RabiMotionTokens.EASE_ENTER[3])

    /** Mirrors the web surfaces: a system-wide animation scale of zero disables movement and scale. */
    fun reduced(context: Context): Boolean = Settings.Global.getFloat(context.contentResolver,
        Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f

    /** A press-and-release scale that is cancelled and reversed by the next state change. */
    fun press(view: View): StateListAnimator = StateListAnimator().apply {
        addState(intArrayOf(android.R.attr.state_pressed), scale(view, RabiMotionTokens.SCALE_PRESS, RabiMotionTokens.DURATION_PRESS))
        addState(intArrayOf(), scale(view, 1f, RabiMotionTokens.DURATION_EXIT))
    }

    private fun scale(view: View, value: Float, duration: Long) = AnimatorSet().apply {
        playTogether(
            ObjectAnimator.ofFloat(view, View.SCALE_X, value),
            ObjectAnimator.ofFloat(view, View.SCALE_Y, value),
        )
        this.duration = duration
        interpolator = easeEnter
    }

    /** Keep the first frame readable. The previous screen has already been detached. */
    fun enter(view: View, context: Context, distance: Float = RabiMotionTokens.DISTANCE_PAGE): Boolean {
        view.animate().cancel()
        view.alpha = 1f
        if (reduced(context)) {
            view.translationY = 0f
            return false
        }
        view.translationY = distance
        view.animate().translationY(0f)
            .setDuration(RabiMotionTokens.DURATION_PAGE).setInterpolator(easeEnter).start()
        return true
    }

    /** Reveals a section that was just set visible, without changing its measured size. */
    fun expand(view: View, context: Context) {
        if (reduced(context)) {
            view.alpha = 1f
            view.translationY = 0f
            return
        }
        view.alpha = 0f
        view.translationY = RabiMotionTokens.DISTANCE_ENTER
        view.animate().cancel()
        view.animate().alpha(1f).translationY(0f)
            .setDuration(RabiMotionTokens.DURATION_ENTER).setInterpolator(easeEnter).start()
    }

    /** Confirmation-class haptics only. Respects the view's own haptics setting. */
    fun haptic(view: View, kind: Haptic) {
        if (!view.isHapticFeedbackEnabled) return
        val constant = when (kind) {
            Haptic.LIGHT -> if (Build.VERSION.SDK_INT >= 34) HapticFeedbackConstants.SEGMENT_FREQUENT_TICK
                else HapticFeedbackConstants.CLOCK_TICK
            Haptic.MEDIUM -> if (Build.VERSION.SDK_INT >= 34) HapticFeedbackConstants.CONFIRM
                else HapticFeedbackConstants.CONTEXT_CLICK
            Haptic.ERROR -> if (Build.VERSION.SDK_INT >= 34) HapticFeedbackConstants.REJECT
                else HapticFeedbackConstants.LONG_PRESS
        }
        view.performHapticFeedback(constant)
    }

    fun haptic(activity: Activity, kind: Haptic) = haptic(activity.window.decorView, kind)

    /** A non-blocking inline progress indicator; replaces a modal "please wait" dialog. */
    fun inlineProgress(context: Context): ProgressBar = ProgressBar(context).apply {
        isIndeterminate = true
        indeterminateTintList = android.content.res.ColorStateList.valueOf(RabiMobileUi.secondary)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
}
