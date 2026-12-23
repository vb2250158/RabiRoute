"""Display changes must refresh the picture, never take control again or replay gestures."""
import asyncio
import json
import unittest
from unittest.mock import AsyncMock, Mock, patch

from session import ControlEnded, DirectInput, DisplayChanged, InputFailure, Manager, Session
from test_viewer import InputChannel


PRIMARY = dict(displayId="main", primary=True)
SECOND = dict(displayId="second")
ACTIVE = dict(state="active", controlSessionId="ours", webLiveInput=True, requestId="start",
              source={"id": "viewer", "connectionId": "client"})
CONFIG = {"maxWidth": 1920, "fps": 144}


def picture(epoch):
    source = dict(kind="desktop", coordinateSpace="capture", coordinateVariant="image", width=1920, height=1080,
                  frameId=str(epoch), imageItemId="i", layoutRevision=str(epoch), scope="display", displayId="main")
    return dict(source=source, desktopVideoInputSource=dict(source, desktopCoordinateId=f"grant-{epoch}"),
                desktopLayoutEpoch=epoch, desktopVideoAnswer={"sdp": "a=x-rabi-desktop-fps:144"},
                width=1920, height=1080)


class RefreshTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.s = s = Session(CONFIG, Mock())
        s.manager = Mock(call=AsyncMock())
        s.control = ACTIVE["controlSessionId"]
        s.owner = s.ownership(ACTIVE)

    async def test_missing_or_changed_epoch_reoffers_on_original_lease_after_teardown(self):
        for changed in ({}, {"desktopVideoInputEpoch": 1}, {"desktopVideoInputEpoch": False}):
            s = Session(CONFIG, Mock())
            calls, peers = [], []

            async def rpc(action, **body):
                calls.append(action)
                if action == "control.begin":
                    return ACTIVE
                if action == "displays.list":
                    return {"displays": [PRIMARY, SECOND]}
                self.assertEqual(body["controlSessionId"], "ours")
                if action == "control.status":
                    if calls.count(action) == 1:
                        return dict(ACTIVE, desktopVideoInputEpoch=0)
                    if calls.count("screen.capture") == 1:
                        return dict(ACTIVE, **changed)
                    return dict(ACTIVE, desktopVideoInputEpoch=1)
                if action == "screen.capture":
                    self.assertEqual(body["displayId"], "main")
                    return picture(calls.count(action) - 1)
                self.assertEqual(action, "control.end")
                return dict(state="ended", controlSessionId="ours")

            def peer_factory(*args):
                if peers:
                    peers[-1].close.assert_awaited_once()
                peer = Mock(close=AsyncMock(), setRemoteDescription=AsyncMock(), connectionState="connected")
                peer.getTransceivers.return_value = []
                frames = asyncio.Queue()
                frames.put_nowait(len(peers))
                peer.addTransceiver.return_value.receiver.track.recv = frames.get
                peers.append(peer)
                return peer

            async def tick(seconds):
                await asyncio.sleep(0)
                self.assertEqual(s.source["desktopCoordinateId"], f"grant-{len(peers)-1}")
                if len(peers) == 2:
                    s.stopped.set()

            s.wait = tick
            with (patch("session.Manager", return_value=Mock(call=rpc, desktop_theme=lambda: ("light", {}))),
                  patch("session.RTCPeerConnection", side_effect=peer_factory),
                  patch("session.offer", AsyncMock(side_effect=lambda *args: {"sdp": ""}))):
                await asyncio.wait_for(s.run(), 2)
            self.assertEqual([c.args[0] for c in s.view.publish.call_args_list], [0, 1])
            self.assertEqual(calls.count("control.begin"), 1)
            self.assertEqual(calls.count("control.end"), 1)
            self.assertEqual(calls.count("displays.list"), 2)
            self.assertEqual(calls.count("screen.capture"), 2)
            s.view.refreshing.emit.assert_called_once()
            s.view.input_reset.emit.assert_called_once_with(1)

    async def test_never_refresh_ended_lease_or_changed_owner(self):
        for change in (dict(state="ended"), dict(state="absent"), dict(controlSessionId="other"),
                       dict(webLiveInput=False), dict(requestId="other"), dict(source={"id": "other"}),
                       dict(source={"id": "viewer", "connectionId": "other"}), dict(source={})):
            s = Session(CONFIG, Mock())
            s.owner, s.control = s.ownership(ACTIVE), "ours"
            s.manager = Mock(call=AsyncMock(return_value=dict(ACTIVE, **change)))
            s.held_keys.add("Alt")
            with self.assertRaises(RuntimeError):
                await s.refresh_displays()
            s.manager.call.assert_awaited_once_with("control.status", controlSessionId="ours")

    async def test_confirmed_end_blocks_queued_releases_and_offers_no_automatic_reconnect(self):
        s = self.s
        s.source = picture(0)["desktopVideoInputSource"]
        s.held_keys.add("Alt")
        s.enqueue(dict(type="keyUp", keys=["Alt"]))
        s.manager.call.return_value = dict(state="ended", controlSessionId="ours")
        with self.assertRaises(ControlEnded):
            await s.confirm(0)
        await s.transmit(await s.actions.get(), False)
        self.assertIsNone(s.source)
        self.assertIsNone(s.control)
        s.manager.call.assert_awaited_once_with("control.status", controlSessionId="ours")
        s.view.refreshing.emit.assert_not_called()

    async def test_read_timeout_rechecks_original_owner_before_a_new_capture(self):
        s = self.s
        s.manager.call.side_effect = [TimeoutError(), ACTIVE, dict(displays=[PRIMARY]), dict(state="ended")]
        await s.screenshots({}, 60)
        self.assertTrue(s.refresh_pending)
        await s.refresh_displays()
        self.assertFalse(s.refresh_pending)
        self.assertEqual([c.args[0] for c in s.manager.call.await_args_list],
                         ["screen.capture", "control.status", "displays.list"])
        s.manager.call.side_effect = [ConnectionResetError()]
        with self.assertRaises(DisplayChanged):
            await s.confirm(0)

    async def test_keep_selected_screen_and_virtual_or_use_primary_if_unplugged(self):
        s = self.s
        for current, displays, expected in (("second", [PRIMARY, SECOND], "second"),
                                            (None, [SECOND, PRIMARY], None),
                                            ("removed", [SECOND, PRIMARY], "main"),
                                            ("removed", [SECOND], "second")):
            s.selected, s.refresh_pending = current, True
            s.manager.call.side_effect = [ACTIVE, {"displays": displays}]
            await s.refresh_displays()
            self.assertFalse(s.refresh_pending)
            self.assertEqual(s.selected, expected)
            s.select("removed")
            self.assertEqual(s.selected, expected)

    async def test_coalesce_changes_during_drag_release_once_without_stale_coordinates(self):
        s = self.s
        s.displays, s.selected = [PRIMARY], "main"
        s.source = picture(0)["desktopVideoInputSource"]
        s.held_keys.add("Shift")
        s.held_buttons.add("left")
        s.enqueue(dict(type="release", button="left"))
        s.enqueue(dict(type="text", text="discard me"))
        s.request_refresh()
        s.request_refresh()
        s.view.refreshing.emit.assert_called_once()
        worker = asyncio.create_task(s.inputs())
        try:
            await asyncio.wait_for(s.retire_source(), 1)
            self.assertIsNone(s.source)
            s.manager.call.assert_not_awaited()
            s.manager.call.side_effect = [ACTIVE, dict(state="injected", requestId="reset", controlSessionId="ours",
                                                      releaseState="released", injectedEvents=0),
                                          {"displays": [PRIMARY]}]
            with patch("session.uid", return_value="reset"):
                await s.refresh_displays()
            self.assertEqual(s.manager.call.await_args_list[1].kwargs,
                             dict(controlSessionId="ours", requestId="reset", inputMode="shared",
                                  actions=[dict(type="wait", durationMs=1)]))
            self.assertFalse(s.held_keys or s.held_buttons)
            s.switch.clear()
            s.source = picture(1)["desktopVideoInputSource"]
            s.enqueue(dict(type="text", text="obsolete"), epoch=0)
            self.assertTrue(s.actions.empty())
            s.enqueue(dict(type="text", text="new"), epoch=1)
            s.manager.call.side_effect = [dict(state="injected")]
            await asyncio.wait_for(s.actions.join(), 1)
            self.assertEqual(s.manager.call.await_args.kwargs["actions"], [dict(type="text", text="new")])
        finally:
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)

    async def test_unconfirmed_release_does_not_open_new_input(self):
        s = self.s
        for change in (dict(state="failed"), dict(requestId="other"), dict(controlSessionId="other"),
                       dict(releaseState="held"), dict(injectedEvents=1)):
            s.refresh_pending = True
            s.held_keys.add("Alt")
            receipt = dict(state="injected", requestId="reset", controlSessionId="ours",
                           releaseState="released", injectedEvents=0)
            s.manager.call.side_effect = [ACTIVE, {**receipt, **change}]
            with patch("session.uid", return_value="reset"), self.assertRaises(InputFailure):
                await s.refresh_displays()
            self.assertTrue(s.refresh_pending)
            self.assertEqual(s.manager.call.await_args.args[0], "input.execute")

    async def test_data_channel_layout_rejection_cancels_inflight_tail_without_replaying(self):
        s = self.s
        channel = InputChannel()
        s.direct = DirectInput(Mock(createDataChannel=Mock(return_value=channel)))
        s.direct.ready, s.direct.move_window = True, 4
        s.source = s.motion_source = picture(0)["desktopVideoInputSource"]
        worker = asyncio.create_task(s.inputs())
        try:
            for n in (1, 2):
                s.enqueue(dict(type="move", x=n, y=n))
                await channel.wait_sent(n)
            s.enqueue(dict(type="press", button="left", x=2, y=2))
            for sent, extra in zip(channel.sent, (dict(reason="native-input-layout-changed"), {})):
                channel.events["message"](json.dumps(dict(type="result", requestId=sent["requestId"],
                                                          state="cancelled", **extra)))
            await asyncio.wait_for(s.actions.join(), 1)
            self.assertFalse(worker.done())
            self.assertTrue(s.refresh_pending)
            self.assertEqual(len(channel.sent), 2)
            s.manager.call.assert_not_called()
        finally:
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)

    def test_only_recognized_layout_receipts_in_the_right_session_are_recoverable(self):
        payload = dict(requestId="one", source=picture(0)["source"], actions=[dict(type="move", x=1, y=2)])
        rejected = dict(requestId="one", controlSessionId="ours", state="failed", releaseState="released",
                        errorCode="COMPUTER_DESKTOP_LAYOUT_CHANGED")
        for mismatch in (dict(requestId="different"), dict(controlSessionId=None), dict(state="yielded"),
                         dict(releaseState="uncertain"), dict(errorCode="OTHER")):
            self.assertFalse(self.s.recover_changed_display({**rejected, **mismatch}, payload, False))
        self.assertFalse(self.s.refresh_pending)
        self.assertTrue(self.s.recover_changed_display(rejected, payload, False))
        self.assertFalse(self.s.reset_held)

    def test_legacy_layout_receipt_requires_proof_of_no_injection_and_refreshes_display_list(self):
        s = self.s
        s.snapshot_inputs = {}
        payload = dict(requestId="one", source=picture(0)["source"])
        rejected = dict(requestId="one", controlSessionId="ours", state="failed", releaseState="released",
                        completedActions=0, injectedEvents=0,
                        reason="The source display layout changed; observe again.")
        self.assertFalse(s.recover_expired_snapshot(rejected, payload))
        for mismatch in (dict(requestId="other"), dict(controlSessionId="another"), dict(releaseState="held"),
                         dict(completedActions=1), dict(injectedEvents=None), dict(errorCode="OTHER")):
            self.assertFalse(s.recover_changed_display({**rejected, **mismatch}, payload, False))
        self.assertFalse(s.recover_changed_display(rejected, payload, True))
        self.assertFalse(s.refresh_pending)
        self.assertTrue(s.recover_changed_display(rejected, payload, False))
        self.assertTrue(s.refresh_pending)
        s.view.refreshing.emit.assert_called_once()

    async def test_channel_loss_discards_only_unmodified_position_and_unsent_tail(self):
        for held in ("none", "drag", "key", "timed"):
            s = Session(CONFIG, Mock())
            s.control = "ours"
            s.manager = Mock(call=AsyncMock())
            s.source = s.motion_source = picture(0)["desktopVideoInputSource"]
            channel = InputChannel()
            s.direct = DirectInput(Mock(createDataChannel=Mock(return_value=channel)))
            s.direct.ready, s.direct.move_window = True, 4
            worker = asyncio.create_task(s.inputs())
            try:
                if held == "drag":
                    s.held_buttons.add("left")
                if held == "key":
                    s.held_keys.add("Ctrl")
                opts = dict(durationMs=10) if held == "timed" else {}
                s.enqueue(dict(type="move", x=1, y=2, **opts))
                await channel.wait_sent(1)
                if held == "none":
                    s.enqueue(dict(type="move", x=2, y=2))
                    await channel.wait_sent(2)
                    s.enqueue(dict(type="press", button="left", x=2, y=2))
                channel.events["close"]()
                if held == "none":
                    await asyncio.wait_for(s.actions.join(), 1)
                    self.assertTrue(s.refresh_pending)
                    s.view.refreshing.emit.assert_called_once()
                    self.assertEqual(len(channel.sent), 2)
                else:
                    with self.assertRaises(InputFailure):
                        await asyncio.wait_for(worker, 1)
                    self.assertFalse(s.refresh_pending)
                s.manager.call.assert_not_called()
            finally:
                worker.cancel()
                await asyncio.gather(worker, return_exceptions=True)

    async def test_snapshot_layout_change_discards_first_mismatched_picture(self):
        s = self.s
        s.manager.call.side_effect = [dict(picture(0), data="first"), ACTIVE, dict(picture(1), data="wrong")]
        s.wait = AsyncMock()
        await s.screenshots({}, 60)
        self.assertTrue(s.refresh_pending)
        self.assertIsNone(s.source)
        s.view.publish.assert_called_once_with("first")

    async def test_successful_capture_cannot_revive_an_ended_session(self):
        s = self.s
        s.manager.call.side_effect = [dict(picture(0), data="jpeg"), dict(state="ended", controlSessionId="ours")]
        with self.assertRaises(ControlEnded):
            await s.screenshots({}, 15)
        s.view.publish.assert_not_called()
        self.assertTrue(s.input_revoked)

    async def test_periodic_permission_failure_blocks_queued_text_before_teardown(self):
        s = self.s
        clock = Mock()
        clock.monotonic.return_value = 10
        frame = dict(picture(0), data="jpeg")
        s.manager.call.side_effect = [frame, ACTIVE, frame, frame, RuntimeError("Permission revoked")]

        async def tick(_duration):
            clock.monotonic.return_value += .6
            s.enqueue(dict(type="text", text="old"))

        s.wait = tick
        with patch("session.time", clock), self.assertRaisesRegex(RuntimeError, "Permission revoked"):
            await asyncio.wait_for(s.screenshots({}, 15), 1)
        while not s.actions.empty():
            await s.transmit(await s.actions.get(), False)
        self.assertTrue(s.input_revoked)
        self.assertEqual(s.view.publish.call_count, 2)
        self.assertEqual([c.args[0] for c in s.manager.call.await_args_list],
                         ["screen.capture", "control.status", "screen.capture", "screen.capture", "control.status"])

    async def test_waiting_for_a_monitor_does_not_consume_video_retries(self):
        s = self.s
        s.manager.call.side_effect = [{"displays": [PRIMARY]}, ACTIVE, {"displays": []}, ACTIVE, {"displays": []},
                                      ACTIVE, {"displays": [SECOND]}]
        s.request_refresh()
        s.wait = AsyncMock()
        s.screenshots = AsyncMock(side_effect=AssertionError("unexpected fallback"))

        async def video(request, fps, direct, fast):
            self.assertEqual((request["displayId"], fps, direct, fast), ("second", 144, True, True))
            s.stopped.set()
            return "switch"

        s.video = video
        await asyncio.wait_for(s.stream(True), 1)
        self.assertEqual(s.wait.await_count, 2)

    async def test_flapping_layout_backs_off_then_uses_screenshots_temporarily(self):
        s = self.s
        s.wait = AsyncMock()
        s.manager.call.side_effect = lambda name, **body: ACTIVE if name == "control.status" else {"displays": [PRIMARY]}
        calls = []

        async def video(*args):
            calls.append("video")
            if len(calls) == 5:
                s.stopped.set()
            else:
                s.request_refresh()
            return "switch"

        async def screenshots(*args):
            calls.append("screenshots")

        s.video, s.screenshots = video, screenshots
        await asyncio.wait_for(s.stream(False), 1)
        self.assertEqual(calls, ["video"] * 3 + ["screenshots", "video"])
        self.assertEqual([c.args[0] for c in s.wait.await_args_list], [.25, .75])

    async def test_rapid_successful_changes_do_not_downgrade_a_working_stream(self):
        s = self.s
        s.wait = AsyncMock()
        s.manager.call.side_effect = lambda name, **kw: ACTIVE if name == "control.status" else {"displays": [PRIMARY]}

        async def video(*args):
            s.frames += 1
            if s.frames == 5:
                s.stopped.set()
            else:
                s.request_refresh()
            return "switch"

        s.video, s.screenshots = video, AsyncMock(side_effect=AssertionError("unexpected fallback"))
        await asyncio.wait_for(s.stream(True), 1)
        s.wait.assert_not_called()
        self.assertEqual(s.frames, 5)

    async def test_temporary_empty_list_never_captures_the_wrong_screen_and_stop_wins(self):
        s = self.s
        s.manager.call.side_effect = [{"displays": [PRIMARY]}, ACTIVE, {"displays": []}]
        s.request_refresh()
        s.video = AsyncMock()

        async def stop(_duration):
            s.stopped.set()

        s.wait = stop
        await asyncio.wait_for(s.stream(False), 1)
        self.assertTrue(s.refresh_pending)
        self.assertEqual(s.selected, "main")
        s.video.assert_not_called()

    def test_only_capture_can_translate_missing_display_to_refresh(self):
        with (patch.object(Manager, "discover", return_value=Mock(netloc="localhost")),
              patch("session.http.client.HTTPConnection") as http):
            manager = Manager({"instanceId": "pc"})
            response = http.return_value.getresponse.return_value
            response.status = 200
            message = "Capture displayId is absent from the current layout."
            response.read.return_value = json.dumps(dict(code=-1, message=message)).encode()
            with self.assertRaises(DisplayChanged):
                manager.send("screen.capture", {})
            with self.assertRaises(RuntimeError):
                manager.send("control.begin", {})
            response.read.return_value = json.dumps(dict(code=-1, message="Permission denied")).encode()
            with self.assertRaisesRegex(RuntimeError, "Permission denied"):
                manager.send("screen.capture", {})
