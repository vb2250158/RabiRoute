package com.rabi.link.recording

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CancellationException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit.SECONDS
import java.util.concurrent.atomic.AtomicBoolean

class RecordingReviewPanelLoadTest {
    @Test fun cancelledBeforeStartDoesNotOpenTheRepository() {
        val read = RecordingHistoryRead()
        read.cancel()
        assertThrows(CancellationException::class.java) { read.audio { fail("read after close") } }
    }

    @Test fun cancelStopsOnlyTheActiveAudioReadAndLeavesTheNextOperationUsable() {
        val worker = Executors.newSingleThreadExecutor()
        val read = RecordingHistoryRead()
        val started = CountDownLatch(1)
        val stop = CountDownLatch(1)
        val interrupted = AtomicBoolean(false)
        try {
            val first = worker.submit {
                assertThrows(CancellationException::class.java) {
                    read.audio {
                        started.countDown()
                        try {
                            stop.await(5, SECONDS)
                            fail("obsolete read completed")
                        } catch (_: InterruptedException) {
                            interrupted.set(true)
                            throw CancellationException()
                        }
                    }
                }
            }
            assertTrue(started.await(5, SECONDS))
            read.cancel()
            first.get(5, SECONDS)
            assertTrue(interrupted.get())
            val next = worker.submit<String> {
                assertFalse(Thread.currentThread().isInterrupted)
                RecordingHistoryRead().audio { "next page" }
            }
            assertEquals("next page", next.get(5, SECONDS))
        } finally {
            stop.countDown()
            worker.shutdown()
        }
    }

    @Test fun lateCancellationDoesNotInterruptTheNextStageOnTheSameWorker() {
        val worker = Executors.newSingleThreadExecutor()
        val read = RecordingHistoryRead()
        val stage = CountDownLatch(1)
        val release = CountDownLatch(1)
        try {
            val result = worker.submit {
                assertEquals("page", read.audio { "page" })
                stage.countDown()
                assertTrue(release.await(5, SECONDS))
                assertFalse(Thread.currentThread().isInterrupted)
                assertThrows(CancellationException::class.java) { read.checkActive() }
            }
            assertTrue(stage.await(5, SECONDS))
            read.cancel()
            release.countDown()
            result.get(5, SECONDS)
        } finally {
            release.countDown()
            worker.shutdown()
        }
    }

    @Test fun ordinaryReadErrorsRetainTheirCauseForRetry() {
        val failure = java.io.IOException("fixture")
        val error = assertThrows(java.io.IOException::class.java) {
            RecordingHistoryRead().audio { throw failure }
        }
        assertSame(failure, error)
    }

    @Test fun closedPanelNeitherEnqueuesNewResultsNorRendersOldOnes() {
        val queue = ArrayDeque<Runnable>()
        val delivered = mutableListOf<String>()
        val results = RecordingHistoryResults { queue.addLast(it) }
        results.post { delivered.add("first") }
        queue.removeFirst().run()
        results.post { delivered.add("in flight") }
        results.close()
        results.post { delivered.add("after close") }
        assertEquals(1, queue.size)
        queue.removeFirst().run()
        assertEquals(listOf("first"), delivered)
    }

    @Test fun outOfOrderEventStartsAtMediaZeroEvenWhenItsEarliestTimestampIsYesterday() {
        val midnight = 86_400_000L
        val spans = listOf(
            ReviewTimeline.Span(midnight + 300, 1000, 0),
            ReviewTimeline.Span(midnight - 50, 1000, 1000)
        )
        val anchor = midnight - 50
        val first = recordingEntryPlaybackStart(spans, anchor)
        assertEquals(midnight + 300, first)
        assertEquals(0L, ReviewTimeline.mediaAt(spans, first))
        assertEquals(1000L, ReviewTimeline.mediaAt(spans, anchor))
        assertEquals(midnight - 25, ReviewTimeline.timeFor(spans, 1025))
    }

    @Test fun normalEventStartsAtTheFirstPlayableSampleAndPreservesGaps() {
        val spans = listOf(
            ReviewTimeline.Span(900, 0),
            ReviewTimeline.Span(1000, 250),
            ReviewTimeline.Span(1600, 200, 250)
        )
        assertEquals(1000L, recordingEntryPlaybackStart(spans, 1000L))
        assertNull(ReviewTimeline.mediaAt(spans, 1300L))
        assertEquals(300L, ReviewTimeline.mediaAt(spans, 1650L))
    }

    @Test fun emptyOrUnplayableEventKeepsItsListTimestamp() {
        assertEquals(77L, recordingEntryPlaybackStart(emptyList(), 77L))
        assertEquals(88L, recordingEntryPlaybackStart(listOf(ReviewTimeline.Span(110, 0)), 88L))
    }
}
