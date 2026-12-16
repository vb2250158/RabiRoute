package com.rabi.link

import com.rabi.link.recording.RecordingSignal
import com.rabi.link.recording.RecordingStatusPresentation

/** The switch, a fresh microphone frame and an ASR receipt are independent signals. */
internal data class HomeVoiceStatus(
    val label: String,
    val tone: String,
    val frameExpiresAt: Long = 0L,
) {
    val enabled get() = tone != "off"

    companion object {
        // Match MobileAssistantActivity.backgroundTranscriptionPhase, including its inclusive boundary.
        private const val FRAME_MAX_AGE_MS = 3_500L

        fun from(
            globalEnabled: Boolean?,
            localEnabled: Boolean,
            running: Boolean,
            callActive: Boolean,
            recovering: Boolean,
            captureStatus: String,
            windowStartedAt: Long,
            lastReceivedAt: Long,
            now: Long,
            recognition: () -> String,
        ): HomeVoiceStatus {
            if (!(globalEnabled ?: localEnabled)) return HomeVoiceStatus("语音助手已关闭", "off")
            if (callActive) return HomeVoiceStatus("通话中 · 转写暂停", "waiting")
            if (!localEnabled) return HomeVoiceStatus("已开启，本机未收音", "waiting")

            val age = if (running) RecordingSignal.freshFrameAge(windowStartedAt, lastReceivedAt, now, FRAME_MAX_AGE_MS) else null
            if (age == null) {
                val capture = RecordingStatusPresentation.from(running, localEnabled, false, captureStatus, recovering)
                return when (capture.title) {
                    "等待采集数据" -> HomeVoiceStatus("等待收音", "waiting")
                    "等待恢复采集" -> HomeVoiceStatus(capture.title, "waiting")
                    else -> HomeVoiceStatus(capture.title, if (capture.recoverable) "attention" else "waiting")
                }
            }

            val expires = lastReceivedAt + FRAME_MAX_AGE_MS + 1
            // RabiEventAsrUploader publishes active only after saving the recognition receipt.
            return when (recognition()) {
                "active" -> HomeVoiceStatus("常驻转写中", "live", expires)
                "processing" -> HomeVoiceStatus("等待转写结果", "waiting", expires)
                "ready" -> HomeVoiceStatus("转写已就绪", "waiting", expires)
                "starting" -> HomeVoiceStatus("正在连接识别服务", "waiting", expires)
                "timeout" -> HomeVoiceStatus("正在收音 · 识别超时", "attention", expires)
                "retryTimeout" -> HomeVoiceStatus("正在收音 · 超时重试", "attention", expires)
                "offline" -> HomeVoiceStatus("正在收音 · 电脑离线", "attention", expires)
                "network" -> HomeVoiceStatus("正在收音 · 网络断开", "attention", expires)
                "reconnecting", "noOnline" -> HomeVoiceStatus("正在收音 · 等待重连", "attention", expires)
                "unconfigured", "missing", "phoneMissing", "noProviders" -> HomeVoiceStatus("正在收音 · 待配置", "attention", expires)
                "denied", "phoneDenied", "directoryDenied" -> HomeVoiceStatus("正在收音 · 待授权", "attention", expires)
                else -> HomeVoiceStatus("正在收音 · 识别异常", "attention", expires)
            }
        }
    }
}
