package com.rabi.link

import android.app.Dialog
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import com.rabi.link.MobileThreadHistory.Image
import com.rabi.link.RabiMobileUi as Ui
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlin.math.abs
import kotlin.math.roundToInt

/** Each recycled row owns only its current thumbnails and their in-flight requests. */
internal class MobileSessionImages(context: Context, private val load: suspend (String) -> ByteArray) : LinearLayout(context) {
    private val scope = MainScope()
    private var current = emptyList<Image>()
    private var dialog: Dialog? = null
    private val tiles = mutableListOf<Tile>()
    private fun dp(n: Int) = Ui.dp(context, n)

    init {
        orientation = VERTICAL
        visibility = GONE
    }

    fun bind(images: List<Image>) {
        if (current == images) return
        clear()
        current = images
        visibility = if (current.isEmpty()) GONE else VISIBLE
        images.chunked(if (images.size == 4) 2 else 3).forEach { group ->
            val row = Strip()
            group.forEachIndexed { index, item ->
                val tile = Tile(item, tiles.size)
                tiles.add(tile)
                row.addView(tile, LayoutParams(0, -1, 1f).apply { if (index > 0) marginStart = dp(6) })
                if (item.id != null) tile.fetch(item.id)
            }
            addView(row, LayoutParams(-2, -2).apply { topMargin = dp(6) })
        }
    }

    // A common height and proportional widths keep screenshots legible without letterboxing.
    private inner class Strip : LinearLayout(this@MobileSessionImages.context) {
        override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
            val single = current.size == 1
            val limit = dp(if (single) 224 else 500)
            val available = if (MeasureSpec.getMode(widthMeasureSpec) == MeasureSpec.UNSPECIFIED) limit
                else minOf(MeasureSpec.getSize(widthMeasureSpec), limit)
            val gaps = dp(6) * (childCount - 1)
            var total = 0f
            for (i in 0 until childCount) {
                val tile = getChildAt(i) as Tile
                val ratio = if (single) tile.ratio.coerceIn(0.25f, 4f) else tile.ratio.coerceIn(0.72f, 2.4f)
                (tile.layoutParams as LayoutParams).weight = ratio
                total += ratio
            }
            val height = ((available - gaps) / total).coerceIn(1f, dp(if (single) 280 else 144).toFloat())
            val width = minOf(available, (height * total).roundToInt() + gaps)
            super.onMeasure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
                MeasureSpec.makeMeasureSpec(height.roundToInt(), MeasureSpec.EXACTLY))
        }
    }

    private fun clear() {
        scope.coroutineContext.cancelChildren()
        dialog?.dismiss()
        dialog = null
        tiles.clear()
        removeAllViews()
    }
    override fun onDetachedFromWindow() {
        clear()
        super.onDetachedFromWindow()
    }
    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (childCount == 0 && current.isNotEmpty()) {
            val saved = current
            current = emptyList()
            bind(saved)
        }
    }

    private inner class Tile(val item: Image, index: Int) : FrameLayout(this@MobileSessionImages.context) {
        var thumbnail: Bitmap? = null
            private set
        val ratio get() = thumbnail?.let { it.width.toFloat() / it.height } ?: (5f / 3f)
        private val shape = Path()
        private val outline = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Ui.border
            alpha = 112
            style = Paint.Style.STROKE
            strokeWidth = dp(1).toFloat()
        }
        private val status = Ui.note(context, if (item.id == null) "图片不可用" else "加载中…").apply {
            gravity = Gravity.CENTER
            textSize = RabiLayoutTokens.CAPTION_TEXT
        }
        init {
            contentDescription = item.name.ifBlank { "图片 ${index + 1}" }
            setWillNotDraw(false)
            setBackgroundColor(Ui.inputSurface)
            addView(status, FrameLayout.LayoutParams(-1, -1))
        }
        override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
            super.onSizeChanged(w, h, oldw, oldh)
            val radius = dp(10).toFloat()
            shape.rewind()
            shape.addRoundRect(0f, 0f, w.toFloat(), h.toFloat(), radius, radius, Path.Direction.CW)
        }
        // Clip the pixels and the hairline together, including software rendering.
        override fun draw(canvas: Canvas) {
            val saved = canvas.save()
            canvas.clipPath(shape)
            super.draw(canvas)
            canvas.drawPath(shape, outline)
            canvas.restoreToCount(saved)
        }
        fun fetch(id: String) {
            isClickable = false
            status.text = "加载中…"
            scope.launch {
                try {
                    val bitmap = downloads.withPermit {
                        withContext(Dispatchers.IO) { decode(load(id), if (current.size == 1) 1024 else 640) }
                    }
                    thumbnail = bitmap
                    background = null
                    status.visibility = GONE
                    addView(ImageView(context).apply {
                        scaleType = ImageView.ScaleType.CENTER_CROP
                        setImageBitmap(bitmap)
                    }, FrameLayout.LayoutParams(-1, -1))
                    setOnClickListener { preview(this@Tile) }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    status.text = "点按重试"
                    setOnClickListener { fetch(id) }
                }
            }
        }
    }

    private fun preview(selected: Tile) {
        val popup = Dialog(context, android.R.style.Theme_Material_NoActionBar_Fullscreen)
        val gallery = tiles.filter { it.thumbnail != null }
        var position = gallery.indexOf(selected)
        if (position < 0) return
        val counter = Ui.note(context, "").apply {
            gravity = Gravity.CENTER
            setTextColor(android.graphics.Color.WHITE)
            visibility = if (gallery.size > 1) VISIBLE else GONE
        }
        val image = ImageView(context).apply {
            scaleType = ImageView.ScaleType.FIT_CENTER
            setOnClickListener { popup.dismiss() }
        }
        var job: Job? = null
        fun display(index: Int) {
            if (index !in gallery.indices) return
            job?.cancel()
            position = index
            val tile = gallery[index]
            val id = tile.item.id ?: return
            counter.text = "${position + 1} / ${gallery.size}"
            image.contentDescription = "${tile.contentDescription}，点按关闭"
            image.setImageBitmap(tile.thumbnail)
            job = scope.launch {
                try {
                    image.setImageBitmap(withContext(Dispatchers.IO) { decode(load(id), 3072) })
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (_: Exception) {
                    android.widget.Toast.makeText(context, "原图加载失败，当前显示缩略图", android.widget.Toast.LENGTH_SHORT).show()
                }
            }
        }
        if (gallery.size > 1) {
            val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
                override fun onDown(e: MotionEvent) = true
                override fun onSingleTapUp(e: MotionEvent) = image.performClick()
                override fun onFling(e1: MotionEvent?, e2: MotionEvent, velocityX: Float, velocityY: Float): Boolean {
                    if (e1 == null || abs(velocityX) <= abs(velocityY) || abs(e2.x - e1.x) < dp(36)) return false
                    display(position + if (velocityX < 0) 1 else -1)
                    return true
                }
            })
            image.setOnTouchListener { _, event -> gestures.onTouchEvent(event) }
        }
        popup.setContentView(FrameLayout(context).apply {
            addView(image, FrameLayout.LayoutParams(-1, -1))
            addView(counter, FrameLayout.LayoutParams(-2, dp(48), Gravity.TOP or Gravity.CENTER_HORIZONTAL)
                .apply { topMargin = dp(12) })
            addView(Ui.iconAction(context, R.drawable.ic_ui_close, "关闭", filled = true) { popup.dismiss() },
                FrameLayout.LayoutParams(dp(48), dp(48), Gravity.TOP or Gravity.END).apply { setMargins(dp(12),dp(12),dp(12),dp(12)) })
        })
        dialog = popup
        popup.show()
        display(position)
        popup.setOnDismissListener { job?.cancel(); if (dialog === popup) dialog = null }
    }

    private companion object {
        val downloads = Semaphore(3)
        fun decode(bytes: ByteArray, maxSide: Int): Bitmap {
            val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
            require(options.outWidth > 0 && options.outHeight > 0)
            options.inJustDecodeBounds = false
            options.inSampleSize = 1
            while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > maxSide) options.inSampleSize *= 2
            return requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options))
        }
    }
}
