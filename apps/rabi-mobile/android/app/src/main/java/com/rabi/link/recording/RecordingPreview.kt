package com.rabi.link.recording

import android.animation.ValueAnimator
import android.content.Context
import com.rabi.link.RabiMotion
import com.rabi.link.RabiMotionTokens
import android.graphics.Canvas
import android.graphics.Paint
import android.os.SystemClock
import android.view.View
import com.rabi.link.RabiMobileUi
import kotlin.math.sqrt

/** Replays level history only. The preview never leases the microphone, saves PCM or requests ASR. */
internal class RecordingPreview(context: Context, private val policy: AudioEventSplitter.Policy) : View(context) {
    private val pen = Paint(Paint.ANTI_ALIAS_FLAG)
    private val density = resources.displayMetrics.density
    private var start = policy.recordThreshold
    private var peak = policy.transcribeThreshold
    private var pauseMs = policy.silenceMs
    private var maxMs = policy.maxMs
    private val example = FloatArray(120) { i ->
        when (i) {
            in 12..26, in 31..43 -> .018f
            in 65..80, in 90..106 -> .052f
            else -> .003f
        } * (.82f + .18f * kotlin.math.sin(i * 1.7f))
    }
    private val tick = object : Runnable {
        override fun run() {
            if (!isAttachedToWindow) return
            invalidate()
            postDelayed(this, 250)
        }
    }

    private var transition: ValueAnimator? = null

    // Direct manipulation tracks the slider immediately. Only discrete preset changes glide.
    fun update(trigger: Int, transcription: Int, silence: Int, maximum: Int, animate: Boolean) {
        transition?.cancel()
        val nextStart = trigger / 1000.0
        val nextPeak = transcription / 1000.0
        pauseMs = silence
        maxMs = maximum
        if (!animate || !isAttachedToWindow || RabiMotion.reduced(context) || (start == nextStart && peak == nextPeak)) {
            start = nextStart
            peak = nextPeak
            invalidate()
            return
        }
        val previousStart = start
        val previousPeak = peak
        transition = ValueAnimator.ofFloat(0f,1f).apply {
            duration = RabiMotionTokens.DURATION_ENTER
            addUpdateListener {
                val progress = it.animatedFraction
                this@RecordingPreview.start = previousStart + (nextStart - previousStart) * progress
                peak = previousPeak + (nextPeak - previousPeak) * progress
                invalidate()
            }
            start()
        }
    }

    override fun onAttachedToWindow() { super.onAttachedToWindow(); tick.run() }
    override fun onDetachedFromWindow() { transition?.cancel(); removeCallbacks(tick); super.onDetachedFromWindow() }

    override fun onDraw(canvas: Canvas) {
        val now = SystemClock.elapsedRealtime()
        val live = AudioLevels.isFresh(now)
        val levels = if (live) AudioLevels.snapshot(now) else example
        val bottom = height - 26 * density
        val top = 28 * density
        val scale = maxOf(.065, peak * 1.15, levels.maxOrNull()!!.toDouble() * policy.inputGain)
        fun y(value: Double) = bottom - (bottom - top) * sqrt(value / scale).toFloat().coerceIn(0f, 1f)
        val step = width.toFloat() / levels.size
        var noise = maxOf(.0005, start / 3)
        var gate = start
        var duration = 0
        var quiet = 0
        var voiced = 0
        var highest = 0.0
        var segments = 0
        var pre = 0
        val accent = RabiMobileUi.secondary
        val muted = RabiMobileUi.muted
        val high = RabiMobileUi.primary
        for ((i, raw) in levels.withIndex()) {
            val level = (raw * policy.inputGain).coerceAtMost(1.0)
            if (duration == 0) {
                gate = if (policy.adaptiveThreshold) maxOf(start, noise * policy.adaptiveMultiplier + policy.adaptiveMargin) else start
                if (level < gate) {
                    noise = noise * .95 + level * .05
                    pre = minOf(pre + 100, (policy.preRollMs - 100).coerceAtLeast(0))
                } else {
                    duration = pre
                    pre = 0
                    highest = 0.0
                    voiced = 0
                    quiet = 0
                }
            }
            val active = duration > 0 || level >= gate
            if (active) {
                duration += 100
                highest = maxOf(highest, level)
                if (level >= gate) { voiced += 100; quiet = 0 } else quiet += 100
            }
            pen.color = if (!active) muted else if (level >= peak) accent else high
            if (!active) pen.alpha = 80
            canvas.drawRect(i * step, minOf(bottom - density, y(level)), (i + .72f) * step, bottom, pen)
            if (active && (duration >= maxMs || quiet >= pauseMs || i == levels.lastIndex)) {
                if (voiced >= policy.minUtteranceMs && highest >= peak) segments++
                duration = 0
            }
        }
        pen.strokeWidth = density
        pen.color = high
        canvas.drawLine(0f, y(start), width.toFloat(), y(start), pen)
        if (peak > start) {
            pen.color = accent
            canvas.drawLine(0f, y(peak), width.toFloat(), y(peak), pen)
        }
        pen.textSize = 12 * resources.displayMetrics.scaledDensity
        pen.color = high
        val title = if (live) "最近 12 秒 · 音量预览" else "示例音量"
        val result = "预计保留 " + segments + " 段"
        canvas.drawText(title, 0f, 17 * density, pen)
        pen.color = accent
        canvas.drawText(result, width - pen.measureText(result), 17 * density, pen)
        canvas.drawText(if (peak > start) "下方为启动线，上方为转写线" else "启动与转写使用同一参考线", 0f, height - 6 * density, pen)
        if (contentDescription != "$title，$result") contentDescription = "$title，$result"
    }
}
