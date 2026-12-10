package com.rabi.link

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.AtomicFile
import android.util.LruCache
import android.widget.ImageView
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors

/** Displays a cached frame immediately and updates it when the owning PC publishes a new version. */
internal object RabiPersonaAvatarCache {
    private data class Frame(val version: String, val bitmap: Bitmap)
    private data class EncodedFrame(val version: String, val bytes: ByteArray)
    private data class Request(val roleKey: String, val version: String)
    private class Binding(val roleKey: String)
    private fun interface Listener {
        operator fun invoke(frame: Frame?, state: RabiAvatarLoadRules.State)
    }

    private const val MAX_IMAGE_BYTES = 5 * 1024 * 1024
    private const val MAX_DISK_BYTES = 32L * 1024 * 1024
    private const val MAX_DISK_FRAMES = 128
    private const val RETRY_DELAY_MS = 30_000L
    private val main = Handler(Looper.getMainLooper())
    private val workers = Executors.newFixedThreadPool(3)
    private val frames = object : LruCache<String, Frame>(8 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Frame) = value.bitmap.byteCount
    }
    private val failures = LruCache<Request, Long>(128)
    private val pending = mutableMapOf<Request, MutableList<Listener>>()
    private val wanted = LruCache<String, String>(256)

    /** Called on the UI thread. Fetch reads the version from this role's authenticated PC. */
    fun load(
        context: Context,
        image: ImageView,
        source: String,
        roleId: String,
        version: String,
        fetch: () -> ByteArray,
        onState: (RabiAvatarLoadRules.State) -> Unit = {},
    ) {
        val roleKey = digest("$source\u0000$roleId")
        val cached = frames.get(roleKey)
        val previous = image.tag as? Binding
        if (previous != null && previous.roleKey != roleKey && cached == null) {
            image.setImageResource(R.drawable.ic_persona_avatar_placeholder)
        }
        val binding = Binding(roleKey)
        image.tag = binding
        loadFrame(context, roleKey, version, fetch, Listener { frame, state ->
            if (image.tag === binding) {
                if (frame != null) image.setImageBitmap(frame.bitmap)
                onState(state)
            }
        })
    }

    /** Supplies a cached bitmap to a renderer that is not an Android ImageView. */
    fun loadBitmap(
        context: Context,
        source: String,
        roleId: String,
        version: String,
        fetch: () -> ByteArray,
        onBitmap: (Bitmap) -> Unit,
    ) {
        val roleKey = digest("$source\u0000$roleId")
        loadFrame(context, roleKey, version, fetch, Listener { frame, _ ->
            if (frame != null) onBitmap(frame.bitmap)
        })
    }

    private fun loadFrame(context: Context, roleKey: String, version: String, fetch: () -> ByteArray, receive: Listener) {
        val request = Request(roleKey, version)
        val cached = frames.get(roleKey)
        wanted.put(roleKey, version)
        if (cached?.version == version) {
            receive(cached, RabiAvatarLoadRules.State.READY)
            return
        }
        cached?.let { receive(it, RabiAvatarLoadRules.State.STALE) }
        val retryCoolingDown = SystemClock.elapsedRealtime() < (failures.get(request) ?: 0L)
        if (retryCoolingDown && cached != null) {
            return
        }
        pending[request]?.let { it.add(receive); return }
        pending[request] = mutableListOf(receive)
        val directory = File(context.applicationContext.filesDir, "rabi-persona-avatar-cache")
        workers.execute {
            val file = AtomicFile(File(directory, "$roleKey.img"))
            val encoded = synchronized(fileWriteLock) { read(file) }
            val disk = encoded?.let { runCatching { Frame(it.version, decode(it.bytes)) }.getOrNull() }
            if (disk?.version == version) {
                main.post { complete(request, disk) }
                return@execute
            }
            if (retryCoolingDown) {
                main.post { complete(request, disk, retryCoolingDown = true) }
                return@execute
            }
            if (cached == null && disk != null) main.post {
                if (wanted.get(roleKey) == version) {
                    frames.put(roleKey, disk)
                    pending[request]?.forEach { it(disk, RabiAvatarLoadRules.State.STALE) }
                }
            }
            val fetched = runCatching {
                val bytes = fetch()
                val frame = Frame(version, decode(bytes))
                synchronized(fileWriteLock) {
                    if (wanted.get(roleKey) == version && directory.isDirectoryOrCreated()) {
                        runCatching {
                            write(file, version, bytes)
                            trimDiskCache(directory, file.baseFile)
                        }
                    }
                }
                frame
            }.getOrNull()
            main.post { complete(request, fetched) }
        }
    }

    private val fileWriteLock = Any()

    private fun complete(request: Request, frame: Frame?, retryCoolingDown: Boolean = false) {
        val listeners = pending.remove(request) ?: return
        if (wanted.get(request.roleKey) != request.version) return
        if (frame != null) {
            frames.put(request.roleKey, frame)
            val state = if (frame.version == request.version) RabiAvatarLoadRules.State.READY else RabiAvatarLoadRules.State.STALE
            listeners.forEach { it(frame, state) }
        } else {
            if (!retryCoolingDown) failures.put(request, SystemClock.elapsedRealtime() + RETRY_DELAY_MS)
            val state = RabiAvatarLoadRules.failureState(frames.get(request.roleKey) != null)
            listeners.forEach { it(null, state) }
        }
    }

    private fun read(file: AtomicFile): EncodedFrame? = runCatching {
        DataInputStream(file.openRead()).use { stream ->
            val version = stream.readUTF()
            val length = stream.readInt()
            require(length in 1..MAX_IMAGE_BYTES)
            EncodedFrame(version, ByteArray(length).also { stream.readFully(it) })
        }.also {
            file.baseFile.setLastModified(System.currentTimeMillis())
        }
    }.getOrNull()

    private fun trimDiskCache(directory: File, latest: File) {
        val files = directory.listFiles { file -> file.isFile && file.extension == "img" } ?: return
        var bytes = files.sumOf(File::length)
        var count = files.size
        if (bytes <= MAX_DISK_BYTES && count <= MAX_DISK_FRAMES) return
        for (file in files.sortedBy(File::lastModified)) {
            if (file == latest) continue
            val size = file.length()
            if (!file.delete()) continue
            bytes -= size
            count--
            if (bytes <= MAX_DISK_BYTES && count <= MAX_DISK_FRAMES) return
        }
    }

    private fun write(file: AtomicFile, version: String, bytes: ByteArray) {
        val stream = file.startWrite()
        try {
            val data = DataOutputStream(stream)
            data.writeUTF(version)
            data.writeInt(bytes.size)
            data.write(bytes)
            data.flush()
            file.finishWrite(stream)
        } catch (error: Exception) {
            file.failWrite(stream)
            throw error
        }
    }

    private fun File.isDirectoryOrCreated() = isDirectory || mkdirs()

    private fun decode(bytes: ByteArray): Bitmap {
        require(bytes.size in 1..MAX_IMAGE_BYTES)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val longestSide = maxOf(bounds.outWidth, bounds.outHeight)
        require(longestSide > 0)
        val options = BitmapFactory.Options().apply {
            inSampleSize = 1
            while (longestSide / inSampleSize > 384) inSampleSize *= 2
        }
        return requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options))
    }

    private fun digest(value: String): String = MessageDigest.getInstance("SHA-256")
        .digest(value.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
}
