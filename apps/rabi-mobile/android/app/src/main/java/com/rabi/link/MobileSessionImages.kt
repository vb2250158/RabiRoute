package com.rabi.link

import android.app.Dialog
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.view.Gravity
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import com.rabi.link.MobileThreadHistory.Image
import com.rabi.link.RabiMobileUi as Ui
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

/** Each recycled row owns only its current thumbnails and their in-flight requests. */
internal class MobileSessionImages(context: Context, private val load: suspend (String) -> ByteArray) : LinearLayout(context) {
    private val scope = MainScope()
    private var current = emptyList<Image>()
    private var dialog: Dialog? = null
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
        images.chunked(3).forEachIndexed { rowIndex, group ->
            val row = LinearLayout(context).apply { gravity = Gravity.CENTER_VERTICAL }
            group.forEachIndexed { index, item ->
                val tile = Tile(item, rowIndex * 3 + index + 1)
                val width = if (images.size == 1) dp(184) else 0
                row.addView(tile, LayoutParams(width, dp(if (images.size == 1) 116 else 82),
                    if (width == 0) 1f else 0f).apply { if (index > 0) marginStart = dp(5) })
                if (item.id != null) tile.fetch(item.id)
            }
            addView(row, LayoutParams(if (images.size == 1) -2 else -1, -2).apply { topMargin = dp(5) })
        }
    }

    private fun clear() {
        scope.coroutineContext.cancelChildren()
        dialog?.dismiss()
        dialog = null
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

    private inner class Tile(item: Image, index: Int) : FrameLayout(this@MobileSessionImages.context) {
        private val status = Ui.note(context, if (item.id == null) "图片不可用" else "加载中…").apply {
            gravity = Gravity.CENTER
            textSize = RabiLayoutTokens.CAPTION_TEXT
        }
        init {
            contentDescription = item.name.ifBlank { "图片 $index" }
            background = Ui.panel(context, Ui.surface, Ui.border, 9)
            clipToOutline = true
            addView(status, FrameLayout.LayoutParams(-1, -1))
        }
        fun fetch(id: String) {
            isClickable = false
            status.text = "加载中…"
            scope.launch {
                try {
                    val bitmap = downloads.withPermit {
                        withContext(Dispatchers.IO) { decode(load(id), 640) }
                    }
                    status.visibility = GONE
                    addView(ImageView(context).apply {
                        scaleType = ImageView.ScaleType.FIT_CENTER
                        setImageBitmap(bitmap)
                    }, FrameLayout.LayoutParams(-1, -1))
                    setOnClickListener { preview(id, bitmap) }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    status.text = "点按重试"
                    setOnClickListener { fetch(id) }
                }
            }
        }
    }

    private fun preview(id: String, thumbnail: Bitmap) {
        val popup = Dialog(context, android.R.style.Theme_Material_NoActionBar_Fullscreen)
        val image = ImageView(context).apply {
            scaleType = ImageView.ScaleType.FIT_CENTER
            contentDescription = "关闭图片预览"
            setImageBitmap(thumbnail)
            setOnClickListener { popup.dismiss() }
        }
        popup.setContentView(FrameLayout(context).apply {
            addView(image, FrameLayout.LayoutParams(-1, -1))
            addView(Ui.iconAction(context, R.drawable.ic_ui_close, "关闭", filled = true) { popup.dismiss() },
                FrameLayout.LayoutParams(dp(48), dp(48), Gravity.TOP or Gravity.END).apply { setMargins(dp(12),dp(12),dp(12),dp(12)) })
        })
        dialog = popup
        popup.show()
        val job = scope.launch {
            try {
                image.setImageBitmap(withContext(Dispatchers.IO) { decode(load(id), 3072) })
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) {
                android.widget.Toast.makeText(context, "原图加载失败，当前显示缩略图", android.widget.Toast.LENGTH_SHORT).show()
            }
        }
        popup.setOnDismissListener { job.cancel(); if (dialog === popup) dialog = null }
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
