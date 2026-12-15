package com.rabi.link.assistant

import com.rabiroute.sdk.RabiHttpException
import java.net.SocketTimeoutException
import org.junit.Assert.assertEquals
import org.junit.Test

class AssistantConnectionTest {
    @Test fun readTimeoutIsSeparateFromOfflineAndDenied() {
        val offline = IllegalStateException("MOBILE_COMPUTER_UNAVAILABLE")
        assertEquals("MOBILE_COMPUTER_UNAVAILABLE", ResidentAssistant.connectionFailure(offline))
        for (failure in listOf(SocketTimeoutException(), RabiHttpException(504, "timeout"),
            IllegalStateException("MOBILE_ASSISTANT_HTTP_408"))) {
            assertEquals("MOBILE_ASSISTANT_TIMEOUT", ResidentAssistant.connectionFailure(failure))
        }
        for (failure in listOf(RabiHttpException(401, "unauthorized"),
            IllegalStateException("MOBILE_ASSISTANT_HTTP_403"))) {
            assertEquals("MOBILE_COMPUTER_AUTHORIZATION_CHANGED", ResidentAssistant.connectionFailure(failure))
        }
        assertEquals("MOBILE_COMPUTER_REQUEST_FAILED",
            ResidentAssistant.connectionFailure(IllegalArgumentException("unexpected response")))
    }
}
