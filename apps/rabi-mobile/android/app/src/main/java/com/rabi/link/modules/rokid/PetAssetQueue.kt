package com.rabi.link.modules.rokid

import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** One file writer and one frame stream. Each pet can have one refresh and one pending
 * action, plus one editor preview across the layout. Running work checks its own generation. */
internal class PetAssetQueue(maxPets: Int) {
    private class Job(val owner: Any, val work: () -> Unit) : Runnable {
        override fun run() = work()
    }
    private val io = ThreadPoolExecutor(1, 1, 20, TimeUnit.SECONDS, ArrayBlockingQueue(2 * maxPets + 1),
        java.util.concurrent.ThreadFactory { task ->
            Thread(task, "glass-pet-assets").apply { priority = Thread.MIN_PRIORITY }
        }).apply { allowCoreThreadTimeOut(true) }

    fun cancel(owner: Any) {
        io.queue.removeIf { it is Job && it.owner === owner }
    }

    fun submit(owner: Any, work: () -> Unit): Boolean {
        cancel(owner)
        return try {
            io.execute(Job(owner, work))
            true
        } catch (_: RejectedExecutionException) {
            false
        }
    }
}
