package com.rabi.link.recording

/** A presentation of the recording owner's snapshot; an enabled preference is not capture evidence. */
internal data class RecordingStatusPresentation(val title: String, val detail: String, val recoverable: Boolean) {
    companion object {
        fun from(running: Boolean, autoResume: Boolean, receiving: Boolean, status: String, recovering: Boolean = false, saving: Boolean = false, saveError: String = ""): RecordingStatusPresentation {
            if(saving) return RecordingStatusPresentation("正在保存", "正在停止并保存当前记录。", false)
            if(saveError.isNotBlank()) return RecordingStatusPresentation("保存失败",saveError,true)
            if (!running && !autoResume) return RecordingStatusPresentation("已暂停", "", false)
            if (recovering && !receiving) return RecordingStatusPresentation("正在恢复记录", "正在读取本机历史，完成后开始采集。", false)
            if(!receiving && status.contains("权限")) return RecordingStatusPresentation("等待权限",status,true)
            if (status.contains("storage_low") || status.contains("空间不足"))
                return RecordingStatusPresentation("空间不足，采集已暂停", "请检查手机剩余空间；已有记录仍保留。", true)
            if (listOf("失败", "异常", "未启动", "未能启动", "中断").any(status::contains))
                return RecordingStatusPresentation("采集失败", status, true)
            if (listOf("正在停止", "正在保存").any(status::contains))
                return RecordingStatusPresentation("正在保存", status, false)
            if (running && receiving) return RecordingStatusPresentation("正在记录", "", false)
            val title = if (!running || status.contains("恢复")) "等待恢复采集" else "等待采集数据"
            val detail = status.takeUnless { it.contains("正在接收声音") || it.contains("收到静音数据") }.orEmpty()
            return RecordingStatusPresentation(title, detail.ifBlank { "尚未收到采集数据，请检查设备和权限。" }, true)
        }
    }
}

/** Frame evidence belongs to the current recording window. Video owns its own timeout. */
internal data class RecordingSignal private constructor(
    val receiving: Boolean,
    val remainingMs: Long,
    private val device: Device,
    private val sound: Boolean
) {
    private enum class Device(val label: String) {
        PHONE("手机麦克风"), GLASSES("眼镜麦克风"), CAMERA("眼镜相机"), HEALTH("健康设备"), LOCATION("手机定位"), UNKNOWN("")
    }
    val sourceName get() = device.label
    val audioState get() = if (sound) "正在收音" else "收到静音"
    val phoneSubtitle get() = if (device == Device.PHONE) audioState else "本机 · 自动参与录音"
    fun glassesSubtitle(authorized: Boolean) = when (device) {
        Device.GLASSES -> audioState
        Device.CAMERA -> "正在接收画面"
        else -> if (authorized) "已授权 · 点击连接" else "待连接"
    }
    val audioCaption get() = if (sourceName.isEmpty()) audioState else "$audioState · ${sourceName.removeSuffix("麦克风")}"

    companion object {
        private val idle = RecordingSignal(false, 0L, Device.UNKNOWN, false)
        private val camera = RecordingSignal(true, 0L, Device.CAMERA, false)

        fun freshFrameAge(windowStartedAt: Long, lastReceivedAt: Long, now: Long, maxAgeMs: Long): Long? {
            if (lastReceivedAt <= 0L || lastReceivedAt < windowStartedAt || lastReceivedAt > now) return null
            return (now - lastReceivedAt).takeIf { it <= maxAgeMs }
        }

        fun read(running: Boolean, mode: String, windowStartedAt: Long, lastReceivedAt: Long,
                 now: Long, audioSource: String?, hasSound: Boolean, videoReceiving: Boolean = false): RecordingSignal {
            if (!running) return idle
            if (mode == "video") return if (videoReceiving) camera else idle
            val freshness = if (mode == "health" || mode == "location") 300_000L else 5_000L
            val age = freshFrameAge(windowStartedAt, lastReceivedAt, now, freshness - 1) ?: return idle
            val remaining = freshness - age
            val source = when (mode) {
                "health" -> Device.HEALTH
                "location" -> Device.LOCATION
                "audio" -> when (audioSource) {
                    "mobile", "phone" -> Device.PHONE
                    "glasses" -> Device.GLASSES
                    else -> Device.UNKNOWN
                }
                else -> return idle
            }
            return RecordingSignal(true, remaining, source, hasSound)
        }
    }
}
