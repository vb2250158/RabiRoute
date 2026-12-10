package com.rabi.link

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import java.io.ByteArrayOutputStream
import java.security.MessageDigest

internal object RabiPersonaAvatarUpload {
    // Matches the Manager persona avatar binary request contract.
    private const val MAX_BYTES = 5 * 1024 * 1024
    private val contentTypes = setOf("image/png", "image/jpeg", "image/webp", "image/gif")
    class Rejected(message: String) : IllegalStateException(message)

    fun read(context: Context, uri: Uri): Pair<String, ByteArray> {
        require(uri.scheme == ContentResolver.SCHEME_CONTENT && DocumentsContract.isDocumentUri(context, uri)) {
            "请选择系统文件选择器中的图片。"
        }
        val resolver = context.contentResolver
        val contentType = resolver.getType(uri)?.lowercase()
        require(contentType in contentTypes) { "请选择 PNG、JPEG、WebP 或 GIF 图片。" }
        val raw = resolver.openInputStream(uri)?.use { stream ->
            val output = ByteArrayOutputStream()
            val buffer = ByteArray(16 * 1024)
            while (true) {
                val count = stream.read(buffer)
                if (count < 0) break
                require(output.size() + count <= MAX_BYTES) { "请选择 5 MB 以内的图片。" }
                output.write(buffer, 0, count)
            }
            output.toByteArray()
        }
        require(raw != null && raw.isNotEmpty()) { "无法读取这张图片，请换一张。" }
        return requireNotNull(contentType) to raw
    }

    fun version(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).take(6).joinToString("") { "%02x".format(it) }
}
