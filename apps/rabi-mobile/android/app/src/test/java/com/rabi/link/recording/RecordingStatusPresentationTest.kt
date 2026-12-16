package com.rabi.link.recording

import org.junit.Assert.*
import org.junit.Test

class RecordingStatusPresentationTest {
    @Test fun explicitPauseDoesNotClaimCompletionWhileOwnerIsStillSaving() {
        val saving = RecordingStatusPresentation.from(false,false,false,"正在停止并保存",saving=true)
        assertEquals("正在保存",saving.title)
        assertFalse(saving.recoverable)
        assertEquals("已暂停",RecordingStatusPresentation.from(false,false,false,"全天记录已暂停").title)
    }
    @Test fun currentOwnerSaveErrorRemainsVisibleAfterSwitchIsOff() {
        val failure = RecordingStatusPresentation.from(false,false,false,"全天记录已停止",saveError="写入失败")
        assertEquals("保存失败",failure.title)
        assertEquals("写入失败",failure.detail)
        assertTrue(failure.recoverable)
    }
    @Test fun savedSwitchWithoutCaptureEvidenceNeverShowsRecording() {
        val result = RecordingStatusPresentation.from(true,true,false,"")
        assertEquals("等待采集数据",result.title)
        assertTrue(result.recoverable)
        assertFalse(result.detail.isBlank())
    }
    @Test fun pausedCaptureDoesNotShowAnOldFailure() {
        assertEquals(RecordingStatusPresentation("已暂停","",false),
            RecordingStatusPresentation.from(false,false,false,"启动失败"))
    }
    @Test fun coldStartRecoveryDoesNotOfferRepeatedStartOrClaimLiveCapture() {
        val result = RecordingStatusPresentation.from(true,true,false,"上次已暂停",true)
        assertEquals("正在恢复记录",result.title)
        assertFalse(result.recoverable)
        assertFalse(result.detail.isBlank())
        assertEquals("正在记录",RecordingStatusPresentation.from(true,true,true,"正在收音",true).title)
    }
    @Test fun freshFramesShowRecordingButDoNotHideFailures() {
        assertEquals("正在记录",RecordingStatusPresentation.from(true,true,true,"录音中").title)
        val failure = RecordingStatusPresentation.from(true,true,true,"写入失败，请检查存储")
        assertEquals("采集失败",failure.title)
        assertEquals("写入失败，请检查存储",failure.detail)
    }
    @Test fun savingAndLowStorageHaveDifferentRecoveryActions() {
        assertFalse(RecordingStatusPresentation.from(true,true,false,"正在保存上一段").recoverable)
        val storage = RecordingStatusPresentation.from(true,true,false,"storage_low")
        assertTrue(storage.recoverable)
        assertTrue(storage.title.contains("空间不足"))
    }

    @Test fun audioExpiresAtFiveSecondsAndDoesNotCrossCaptureWindowsOrClockChanges() {
        fun signal(last: Long, start: Long = 10_000L, running: Boolean = true) =
            RecordingSignal.read(running, "audio", start, last, 20_000L, "mobile", true)
        val fresh = signal(15_001L)
        assertTrue(fresh.receiving)
        assertEquals(1L, fresh.remainingMs)
        assertEquals("正在收音",fresh.phoneSubtitle)
        assertEquals("手机麦克风",fresh.sourceName)
        for (old in listOf(signal(0L),signal(15_000L),signal(19_999L,20_000L),
                signal(20_001L),signal(20_000L,running=false))) {
            assertFalse(old.receiving)
            assertEquals(0L,old.remainingMs)
            assertFalse(old.phoneSubtitle.contains("正在收音"))
            assertFalse(old.glassesSubtitle(true).contains("正在收音"))
            assertEquals("",old.sourceName)
        }
        assertTrue(signal(20_000L,20_000L).receiving)
    }

    @Test fun onlyTheActualAudioDeviceCanClaimASignalAndSilentFramesRemainDistinct() {
        fun audio(source: String, sound: Boolean) =
            RecordingSignal.read(true,"audio",1,30,40,source,sound)
        assertEquals("正在收音",audio("phone",true).phoneSubtitle)
        assertEquals("收到静音",audio("mobile",false).phoneSubtitle)
        val glasses = audio("glasses",true)
        assertFalse(glasses.phoneSubtitle.contains("正在收音"))
        assertEquals("正在收音",glasses.glassesSubtitle(false))
        assertEquals("眼镜麦克风",glasses.sourceName)
        assertEquals("收到静音",audio("glasses",false).glassesSubtitle(true))
        val unknown = audio("auto",true)
        assertTrue(unknown.receiving)
        assertFalse(unknown.phoneSubtitle.contains("正在收音"))
        assertEquals("待连接",unknown.glassesSubtitle(false))
        assertEquals("",unknown.sourceName)
    }

    @Test fun otherModesNeverInheritThePreviousMicrophoneOrScheduleVideoExpiry() {
        fun signal(mode: String, last: Long, video: Boolean = false, running: Boolean = true) =
            RecordingSignal.read(running,mode,1,last,400_000L,"mobile",true,video)
        for(mode in listOf("health","location")) {
            assertEquals(1L,signal(mode,100_001L).remainingMs)
            assertFalse(signal(mode,100_000L).receiving)
            assertFalse(signal(mode,399_999L).phoneSubtitle.contains("正在收音"))
        }
        assertFalse(signal("video",399_999L).receiving)
        val live = signal("video",0L,video=true)
        assertTrue(live.receiving)
        assertEquals(0L,live.remainingMs)
        assertEquals("正在接收画面",live.glassesSubtitle(true))
        assertFalse(signal("video",0L,video=true,running=false).receiving)
    }

    @Test fun assistantUsesTheSameCaptureWindowWithItsInclusiveShorterLimit() {
        fun age(last: Long, start: Long = 15_000L) = RecordingSignal.freshFrameAge(start, last, 20_000L, 3500L)
        assertEquals(0L, age(20_000L))
        assertEquals(3500L, age(16_500L))
        assertNull(age(16_499L))
        assertNull(age(19_000L, 19_001L))
        assertNull(age(20_001L))
    }

    @Test fun staleFrameSummaryCannotContradictWaitingState() {
        for(summary in listOf("手机 · 正在接收声音","眼镜 · 收到静音数据，请检查麦克风占用")) {
            val status = RecordingStatusPresentation.from(true,true,false,summary)
            assertEquals("等待采集数据",status.title)
            assertFalse(status.detail.contains("正在接收声音"))
            assertFalse(status.detail.contains("收到静音数据"))
            assertTrue(status.detail.isNotBlank())
        }
    }
}
