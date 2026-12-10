package com.rabi.link.test

import android.app.Activity
import android.app.Instrumentation
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.BitmapDrawable
import android.os.Build
import android.os.Bundle
import android.widget.ImageView
import com.rabi.link.RabiAvatarLoadRules
import com.rabi.link.RabiChatStore
import com.rabi.link.RabiPersonaAvatarCache
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.RandomAccessFile
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class MobileAvatarCacheInstrumentation : Instrumentation() {
    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        start()
    }

    override fun onStart() {
        val report = Bundle()
        try {
            check(targetContext.packageName.endsWith(".assistantacceptance"))
            val scope = UUID.randomUUID().toString()
            val calls = AtomicInteger()
            val served = CountDownLatch(2)
            val release = CountDownLatch(1)
            val bitmap = Bitmap.createBitmap(32, 32, Bitmap.Config.ARGB_8888)
            bitmap.eraseColor(Color.BLUE)
            val bytes = ByteArrayOutputStream().also { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }.toByteArray()
            bitmap.recycle()
            val fetch = {
                calls.incrementAndGet()
                check(release.await(5, TimeUnit.SECONDS))
                bytes
            }
            lateinit var first: ImageView
            runOnMainSync {
                first = ImageView(targetContext)
                for (image in listOf(first, ImageView(targetContext))) {
                    RabiPersonaAvatarCache.load(targetContext, image, scope, "role", "v1", fetch) { state ->
                        if (state == RabiAvatarLoadRules.State.READY) served.countDown()
                    }
                }
            }
            release.countDown()
            check(served.await(10, TimeUnit.SECONDS) && calls.get() == 1)
            val failed = CountDownLatch(1)
            runOnMainSync {
                val redrawn = ImageView(targetContext)
                RabiPersonaAvatarCache.load(targetContext, redrawn, scope, "role", "v1", fetch)
                check((redrawn.drawable as BitmapDrawable).bitmap.getPixel(0, 0) == Color.BLUE)
                val previous = (first.drawable as BitmapDrawable).bitmap
                RabiPersonaAvatarCache.load(targetContext, first, scope, "role", "v2", {
                    calls.incrementAndGet()
                    error("Offline fixture")
                }) { state ->
                    if (state == RabiAvatarLoadRules.State.STALE && calls.get() == 2) failed.countDown()
                }
                check((first.drawable as BitmapDrawable).bitmap === previous)
            }
            check(failed.await(10, TimeUnit.SECONDS))
            runOnMainSync {
                check((first.drawable as BitmapDrawable).bitmap.getPixel(0, 0) == Color.BLUE)
                RabiPersonaAvatarCache.load(targetContext, first, scope, "role", "v2", fetch)
            }
            check(calls.get() == 2)
            report.putString("result", "PASS: requests coalesced, redraw reused the bitmap, and failed update kept the previous avatar")
            verifyDiskFallback(scope, calls, fetch)
            report.putString("diskFallback", "PASS: cooldown reused the disk avatar after memory eviction")
            verifyDiskBudget(scope, bytes)
            report.putString("diskBudget", "PASS: disk eviction respected size and count limits")
            verifyChatStoreEvents()
            report.putString("chatEvents", "PASS: message and list mutations notify; duplicate writes and drafts stay quiet")
            finish(Activity.RESULT_OK, report)
        } catch (error: Throwable) {
            report.putString("error", error.message ?: error.javaClass.simpleName)
            finish(Activity.RESULT_CANCELED, report)
        }
    }

    private fun verifyDiskFallback(scope: String, calls: AtomicInteger, fetch: () -> ByteArray) {
        val bitmap = Bitmap.createBitmap(384, 384, Bitmap.Config.ARGB_8888)
        val encoded = ByteArrayOutputStream()
        check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, encoded))
        bitmap.recycle()
        val bytes = encoded.toByteArray()
        val filled = CountDownLatch(16)
        runOnMainSync {
            repeat(16) { index ->
                RabiPersonaAvatarCache.load(targetContext, ImageView(targetContext), scope, "fill-$index", "v1", { bytes }) {
                    if (it == RabiAvatarLoadRules.State.READY) filled.countDown()
                }
            }
        }
        check(filled.await(10, TimeUnit.SECONDS)) { "Avatar memory cache fixtures did not load" }

        val restored = CountDownLatch(1)
        runOnMainSync {
            val image = ImageView(targetContext)
            RabiPersonaAvatarCache.load(targetContext, image, scope, "role", "v2", fetch) {
                if (it == RabiAvatarLoadRules.State.STALE &&
                    (image.drawable as? BitmapDrawable)?.bitmap?.getPixel(0, 0) == Color.BLUE) {
                    restored.countDown()
                }
            }
            check(image.drawable == null) { "Expected the previous avatar to be evicted from memory" }
        }
        check(restored.await(10, TimeUnit.SECONDS) && calls.get() == 2) { "Cooldown did not restore the previous avatar from disk" }
    }

    private fun verifyDiskBudget(scope: String, bytes: ByteArray) {
        val directory = File(targetContext.filesDir, "rabi-persona-avatar-cache")
        repeat(130) { index ->
            val file = File(directory, "fixture-$index.img")
            RandomAccessFile(file, "rw").use { it.setLength(if (index == 0) 32L * 1024 * 1024 else 1L) }
            check(file.setLastModified(1_000L * (index + 1)))
        }
        val unrelated = File(directory, "unrelated.txt").apply { writeText("fixture") }
        val loaded = CountDownLatch(1)
        runOnMainSync {
            RabiPersonaAvatarCache.load(targetContext, ImageView(targetContext), scope, "latest", "v1", { bytes }) {
                if (it == RabiAvatarLoadRules.State.READY) loaded.countDown()
            }
        }
        check(loaded.await(10, TimeUnit.SECONDS))
        val files = directory.listFiles { file -> file.extension == "img" }.orEmpty()
        check(files.size == 128 && files.sumOf(File::length) <= 32L * 1024 * 1024)
        check(!File(directory, "fixture-0.img").exists() && unrelated.readText() == "fixture")
    }

    private fun verifyChatStoreEvents() {
        val route = UUID.randomUUID().toString()
        val message = UUID.randomUUID().toString()
        val events = mutableListOf<Boolean>()
        val received = CountDownLatch(3)
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                if (intent.getStringExtra(RabiChatStore.EXTRA_CONVERSATION_ID) == route) {
                    events.add(intent.getBooleanExtra(RabiChatStore.EXTRA_LIST_STATE_ONLY, false))
                    received.countDown()
                }
            }
        }
        val filter = IntentFilter(RabiChatStore.ACTION_CHANGED)
        if (Build.VERSION.SDK_INT >= 33) targetContext.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        else {
            @Suppress("DEPRECATION")
            targetContext.registerReceiver(receiver, filter)
        }
        try {
            val store = RabiChatStore(targetContext)
            store.append(message, "user", "text", "fixture", "", "text/plain", route)
            store.append(message, "user", "text", "fixture", "", "text/plain", route)
            store.saveDraft(route, "fixture draft")
            store.updateDelivery(message, "sending", "")
            store.updateDelivery(message, "sending", "")
            store.markUnread(route)
            store.markUnread(route)
            check(received.await(10, TimeUnit.SECONDS))
            waitForIdleSync()
            runOnMainSync { check(events == listOf(false, false, true)) }
        } finally {
            targetContext.unregisterReceiver(receiver)
        }
    }
}
