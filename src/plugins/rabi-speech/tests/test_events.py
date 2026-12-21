from __future__ import annotations

import asyncio
from unittest.mock import patch

from rabispeech.events import SpeechEventHub


def test_speech_event_hub_delivers_events_without_status_polling() -> None:
    async def scenario() -> None:
        hub = SpeechEventHub(queue_size=4)
        stream = hub.stream()
        assert "retry:" in await anext(stream)
        assert "event: ready" in await anext(stream)
        hub.publish("microphone_level", {"level": 0.25})
        frame = await asyncio.wait_for(anext(stream), timeout=1)
        assert "event: microphone_level" in frame
        assert '"level":0.25' in frame
        await stream.aclose()

    asyncio.run(scenario())


def test_idle_heartbeats_keep_the_same_subscription_alive() -> None:
    async def scenario() -> None:
        hub = SpeechEventHub()
        stream = hub.stream()
        wait_for = asyncio.wait_for

        async def brief_wait(awaitable, timeout):
            assert timeout > 0
            return await wait_for(awaitable, timeout=0.01)

        try:
            assert "retry:" in await anext(stream)
            assert "event: ready" in await anext(stream)
            with patch.object(asyncio, "wait_for", brief_wait):
                for _ in range(2):
                    assert await anext(stream) == ": keepalive\n\n"
                    assert hub.subscriber_count == 1
            hub.publish("playback_changed", {"state": "idle"})
            assert "event: playback_changed" in await wait_for(anext(stream), timeout=1)
        finally:
            await stream.aclose()
        assert hub.subscriber_count == 0

    asyncio.run(scenario())
