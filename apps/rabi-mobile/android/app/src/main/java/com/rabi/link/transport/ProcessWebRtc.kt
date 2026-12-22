package com.rabi.link.transport

import android.content.Context
import livekit.org.webrtc.PeerConnectionFactory

/** WebRTC's native Android globals belong to the process. Each transport still owns its factory. */
private val processWebRtc = WebRtcInitializer<Context> { app ->
    PeerConnectionFactory.initialize(
        PeerConnectionFactory.InitializationOptions.builder(app).createInitializationOptions()
    )
}

internal fun newPeerFactory(context: Context): PeerConnectionFactory {
    processWebRtc.ensureInitialized(context.applicationContext)
    return PeerConnectionFactory.builder().createPeerConnectionFactory()
}

internal class WebRtcInitializer<T>(private val initialize: (T) -> Unit) {
    private var ready = false

    @Synchronized fun ensureInitialized(context: T) {
        if (ready) return
        initialize(context)
        ready = true
    }
}
