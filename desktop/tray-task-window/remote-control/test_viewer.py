"""Run with the installed viewer interpreter. No real controls or cursor confinement."""
import os
import hashlib
import json
import asyncio
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

os.environ["QT_QPA_PLATFORM"] = "offscreen"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import av
from PySide6.QtTest import QTest
from PySide6.QtGui import QImage
from PySide6.QtCore import QEvent, QPoint, Qt, QVariantAnimation
from PySide6.QtWidgets import QApplication
from viewer import Viewer, create_session_widget
from session import (DesktopBuffer, DirectInput, InputFailure, MacPermissionError, Manager, Session, auto_rate, bound_source, display_request,
                     negotiated_fps, offer)
from aiortc import RTCConfiguration, RTCPeerConnection
from aiortc.rtp import RtpPacket


class DiscoveryTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, LOCALAPPDATA=str(self.root)))
        self.home = self.root / "Programs/RabiRoute"
        self.home.mkdir(parents=True)
        self.cache = self.home / "manager-endpoint.json"
        self.config = dict(port=19445, instanceId="test")
        self.status = dict(ok=True, managerBaseUrl="http://127.0.0.1:19445",
                           applicationGenerationId="gen", managerInstanceId="manager")
        self.host = self.enterContext(patch("session.subprocess.run"))
        self.host.return_value.stdout = json.dumps(self.status).encode()
        self.http = self.enterContext(patch("session.http.client.HTTPConnection"))
        reply = self.http.return_value.getresponse.return_value
        reply.status = 200
        reply.read.return_value = json.dumps(dict(self.status, health=dict(live=True, state="degraded"))).encode()

    def test_begin_preserves_mac_refusal_codes_and_legacy_helper_messages(self):
        with patch.object(Manager, "discover", return_value=Mock(netloc="localhost", hostname="localhost", port=1)), \
                patch("session.http.client.HTTPConnection") as http:
            service = Manager(self.config)
            response = http.return_value.getresponse.return_value
            response.status = 200
            for code, section in MacPermissionError.sections.items():
                for data in (dict(errorCode=code, message="Permission required"),
                             dict(message=f"请在 Mac 系统设置 → 隐私与安全性 → {section}中允许 「RabiRoute 远程控制」，然后重新连接。")):
                    response.read.return_value = json.dumps(dict(code=-1, **data)).encode()
                    with self.assertRaises(MacPermissionError) as denied:
                        service.send("control.begin", {})
                    self.assertEqual(denied.exception.section, section)
                    self.assertFalse(denied.exception.can_retry)
                    with self.assertRaises(RuntimeError) as other:
                        service.send("input.execute", {})
                    self.assertNotIsInstance(other.exception, MacPermissionError)
            message = "无法连接。" * 40 + "请检查设备状态。"
            response.read.return_value = json.dumps(dict(code=-1, message=message)).encode()
            with self.assertRaises(RuntimeError) as other:
                service.send("control.begin", {})
            self.assertEqual(str(other.exception), message)

    def test_verified_cache_skips_process(self):
        self.cache.write_text(json.dumps(self.status), encoding="utf-8-sig")
        self.assertEqual(Manager(self.config).base.port, 19445)
        self.host.assert_not_called()
        self.http.return_value.request.assert_called_once_with("GET", "/meta")

    def test_missing_starting_malformed_or_stale_cache_uses_live_host_once(self):
        for raw in (None, b'{"state":"starting","managerBaseUrl":null}', b'{',
                    json.dumps(dict(self.status, applicationGenerationId="old")).encode()):
            with self.subTest(raw=raw):
                self.host.reset_mock()
                if raw is not None:
                    self.cache.write_bytes(raw)
                self.assertEqual(Manager(self.config).base.port, 19445)
                self.host.assert_called_once()
                self.assertEqual(self.host.call_args.args[0], [
                    str(self.home / "RabiRouteHost.exe"), "--command", "status", "--json"])
                self.assertEqual(self.cache.read_bytes() if self.cache.exists() else None, raw)

    def test_denied_or_mismatched_host_never_acquires_control(self):
        for changes in (dict(ok=False), dict(managerBaseUrl="http://example.invalid:19445"),
                        dict(managerBaseUrl="http://127.0.0.1:19446"), dict(managerInstanceId="other"),
                        dict(applicationGenerationId="old")):
            with self.subTest(changes=changes):
                self.host.return_value.stdout = json.dumps(dict(self.status, **changes)).encode()
                self.http.reset_mock()
                with self.assertRaises(RuntimeError):
                    Manager(self.config)
                if "ok" in changes or "managerBaseUrl" in changes:
                    self.http.assert_not_called()
                else:
                    self.http.return_value.request.assert_called_once_with("GET", "/meta")


class InputChannel:
    readyState = "open"

    def __init__(self):
        self.events, self.sent = {}, []

    def on(self, name):
        return lambda fn: self.events.update({name: fn})

    def send(self, msg):
        self.sent.append(json.loads(msg))

    def reply(self, index, state="injected"):
        self.events["message"](json.dumps({"type": "result", "requestId": self.sent[index]["requestId"],
                                            "state": state}))

    async def wait_sent(self, count):
        async with asyncio.timeout(2):
            while len(self.sent) < count:
                await asyncio.sleep(0)


class StreamTest(unittest.IsolatedAsyncioTestCase):
    def test_auto_rate_accepts_one_hz_short_of_a_supported_mode(self):
        for previous, target in ((15, 24), (24, 30), (30, 60), (60, 90), (90, 120),
                                 (120, 144), (144, 165), (165, 240)):
            with self.subTest(target=target):
                self.assertEqual(auto_rate(target - 1.01), previous)
                self.assertEqual(auto_rate(target - 1), target)
                self.assertEqual(auto_rate(target - .75), target)
        self.assertEqual([auto_rate(rate) for rate in (0, 50, 75, 100, 180, 480)],
                         [60, 30, 60, 90, 165, 240])

    def test_auto_profile(self):
        self.assertEqual([auto_rate(r) for r in (59.94, 90, 119.9, 143.97, 165, 240, 360)],
                         [60, 90, 120, 144, 165, 240, 240])
        displays = [{"displayId": "left"}, {"displayId": "right", "primary": True}]
        self.assertEqual(display_request(displays, "right"), {"scope": "display", "displayId": "right"})
        self.assertEqual(display_request(displays, None), {"scope": "virtual"})
        with self.assertRaises(RuntimeError):
            display_request(displays, "removed")

    def test_bound_coordinates(self):
        src = dict(kind="desktop", coordinateSpace="capture", coordinateVariant="image", width=1920, height=1080,
                   frameId="a", imageItemId="image", layoutRevision="1", displayId="display", scope="display")
        bound = dict(src, desktopCoordinateId="grant")
        image = dict(source=src, width=1920, height=1080, desktopVideoInputSource=bound, desktopLayoutEpoch=1)
        self.assertIs(bound_source(image), bound)
        for key in ("layoutRevision", "scope", "displayId", "frameId", "coordinateSpace", "imageItemId", "width"):
            self.assertIsNone(bound_source(dict(image, desktopVideoInputSource=dict(bound, **{key: "different"}))))
        self.assertIsNone(bound_source(dict(image, desktopLayoutEpoch=-1)))

    def test_marker_without_next_frame_and_reordered_sequence_wrap(self):
        buf = DesktopBuffer()
        def push(sequence, marker, data, stamp=123):
            packet = RtpPacket(sequence_number=sequence, timestamp=stamp, marker=marker)
            packet._data = data
            return buf.add(packet)[1]
        self.assertIsNone(push(65534, 0, b"a"))
        self.assertIsNone(push(0, 1, b"c"))
        self.assertEqual(push(65535, 0, b"b").data, b"abc")
        self.assertEqual(push(1, 1, b"next", 456).data, b"next")

    def test_retransmission_deadline_and_keyframe_recovery(self):
        buf = DesktopBuffer()
        def push(when, seq, data=b"p", marker=0):
            packet = RtpPacket(sequence_number=seq, timestamp=123, marker=marker)
            packet._data = data
            with patch("session.time") as clock:
                clock.monotonic.return_value = when
                return buf.add(packet)
        push(0, 50)
        push(.005, 52)
        push(.012, 51)
        self.assertEqual(push(.085, 53, marker=1)[1].data, b"pppp")
        self.assertEqual(push(.100, 55), (False, None))
        self.assertEqual(push(.162, 56), (True, None))
        self.assertEqual(push(.170, 54, marker=1), (False, None))
        self.assertEqual(push(.515, 57), (True, None))
        sps = b"\0\0\0\1\x67"
        push(.520, 58, sps)
        self.assertEqual(push(.522, 59, b"\x65", 1)[1].data, sps + b"\x65")
        self.assertEqual(push(.525, 57), (False, None))

    async def test_input_ack_and_no_duplicate_on_lost_receipt(self):
        channel = InputChannel()
        session = Session({}, Mock())
        session.direct = DirectInput(Mock(createDataChannel=Mock(return_value=channel)))
        session.manager = Mock(call=AsyncMock(return_value={"state": "injected"}))
        session.source = {"width": 1920, "height": 1080}
        session.enqueue({"type": "move", "x": 1})
        session.enqueue({"type": "move", "x": 2})
        self.assertEqual(session.actions.qsize(), 1)
        worker = asyncio.create_task(session.inputs())
        await asyncio.wait_for(session.actions.join(), 1)
        self.assertEqual(session.manager.call.await_args.kwargs["actions"][0]["x"], 2)
        channel.events["open"]()
        channel.events["message"]('{"type":"ready"}')
        session.enqueue({"type": "press", "button": "left"})
        await asyncio.sleep(0)
        self.assertEqual(len(channel.sent), 2)
        channel.events["close"]()
        with self.assertRaisesRegex(RuntimeError, "输入回执中断"):
            await worker
        session.manager.call.assert_awaited_once()

    def input_session(self, *, window=4, bound=True):
        channel = InputChannel()
        session = Session({}, Mock())
        session.direct = DirectInput(Mock(createDataChannel=Mock(return_value=channel)))
        session.source = {"width": 1920, "height": 1080, "desktopCoordinateId": "video"}
        if bound:
            session.motion_source = session.source
        session.manager = Mock(call=AsyncMock(side_effect=AssertionError("unexpected HTTP retry")))
        channel.events["open"]()
        self.assertEqual(channel.sent.pop(), {"type": "probe", "moveWindow": 4})
        channel.events["message"](json.dumps({"type": "ready", "moveWindow": window}))
        return session, channel, asyncio.create_task(session.inputs())

    async def test_newest_move_with_bounded_receipts_and_gesture_barriers(self):
        session, channel, worker = self.input_session()
        for index in range(4):
            session.enqueue({"type": "move", "x": index, "y": 42})
            await channel.wait_sent(index + 1)
        for index in range(4, 80):
            session.enqueue({"type": "move", "x": index, "y": 42})
            await asyncio.sleep(0)
        self.assertEqual(len(channel.sent), 4)
        self.assertEqual(len(session.direct.pending), 4)
        # A replaced intermediate point can complete before the oldest move.
        channel.reply(2, "superseded")
        await channel.wait_sent(5)
        self.assertEqual(channel.sent[4]["actions"][0]["x"], 79)
        session.enqueue({"type": "press", "button": "left", "x": 79, "y": 42})
        session.enqueue({"type": "move", "x": 90, "y": 50})
        session.enqueue({"type": "release", "button": "left"})
        session.enqueue({"type": "keyDown", "keys": ["A"]})
        for index in (1, 3, 4):
            channel.reply(index)
        await asyncio.sleep(.01)
        self.assertEqual(len(channel.sent), 5)
        channel.reply(0)
        for index, kind in enumerate(("press", "move", "release", "keyDown"), 5):
            await channel.wait_sent(index + 1)
            self.assertEqual(len(channel.sent), index + 1)
            self.assertEqual(channel.sent[index]["actions"][0]["type"], kind)
            channel.reply(index)
        await asyncio.wait_for(session.actions.join(), 1)
        self.assertFalse(session.direct.pending)
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)

    async def test_legacy_and_unbound_moves_stay_serial(self):
        for window, bound in ((None, True), (4, False), (10, True)):
            session, channel, worker = self.input_session(window=window, bound=bound)
            session.enqueue({"type": "move", "x": 10, "y": 20})
            await channel.wait_sent(1)
            session.enqueue({"type": "move", "x": 20, "y": 20})
            await asyncio.sleep(.01)
            self.assertEqual(len(channel.sent), 1)
            channel.reply(0)
            await channel.wait_sent(2)
            channel.reply(1)
            await asyncio.wait_for(session.actions.join(), 1)
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)

    async def test_scroll_backlog_preserves_distance_and_click_order(self):
        session, channel, worker = self.input_session()
        wheel = dict(type="scroll", x=12, y=22, deltaX=0, deltaY=.125)
        try:
            with patch("session.time") as clock:
                clock.monotonic.return_value = 100
                session.enqueue(dict(wheel))
                await channel.wait_sent(1)
                for _ in range(240):
                    session.enqueue(dict(wheel))
                session.enqueue(dict(type="press", button="left", x=12, y=22))
                self.assertFalse(session.stopped.is_set())
                self.assertEqual(session.actions.qsize(), 2)
                clock.monotonic.return_value = 100.05
                channel.reply(0)
                await channel.wait_sent(2)
                self.assertEqual(channel.sent[0]["actions"], [wheel])
                self.assertEqual(channel.sent[1]["actions"], [dict(wheel, deltaY=30)])
                clock.monotonic.return_value = 100.1
                channel.reply(1)
                await channel.wait_sent(3)
                self.assertEqual(channel.sent[2]["actions"][0]["type"], "press")
                clock.monotonic.return_value = 100.15
                channel.reply(2)
                await asyncio.wait_for(session.actions.join(), 1)
                self.assertEqual((session.queue_ms, session.input_ms), (100, 50))
        finally:
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)

    async def test_scroll_merge_respects_direction_source_position_and_modifiers(self):
        session = Session({}, Mock())
        session.source = {"width": 800, "height": 600}
        wheel = dict(type="scroll", x=12, y=22, deltaX=1, deltaY=0)
        session.enqueue(dict(wheel))
        session.enqueue(dict(wheel))
        session.enqueue(dict(wheel, deltaX=-1))
        session.enqueue(dict(wheel, deltaX=0, deltaY=-1))
        session.enqueue(dict(wheel, x=13))
        session.enqueue(dict(wheel))
        session.enqueue(dict(type="keyDown", keys=["Ctrl"]))
        session.enqueue(dict(wheel))
        session.source = dict(session.source)
        session.enqueue(dict(wheel))
        expected = [dict(wheel, deltaX=2), dict(wheel, deltaX=-1), dict(wheel, deltaX=0, deltaY=-1),
                    dict(wheel, x=13), wheel, dict(type="keyDown", keys=["Ctrl"]), wheel, wheel]
        self.assertEqual([session.actions.get_nowait()[0] for _ in range(session.actions.qsize())], expected)

    async def test_stall_discards_unsent_gestures_even_if_picture_recovers_during_retirement(self):
        session, channel, worker = self.input_session()
        session.manager.call = AsyncMock(return_value={"state": "injected"})
        session.last_frame = 100
        retire = None
        try:
            with patch("session.time") as clock:
                clock.monotonic.return_value = 100.01
                session.enqueue(dict(type="keyDown", keys=["Ctrl"]))
                await channel.wait_sent(1)
                channel.reply(0)
                session.enqueue(dict(type="scroll", x=4, y=8, deltaY=1))
                await channel.wait_sent(2)
                session.enqueue(dict(type="press", x=4, y=8, button="left"))
                session.enqueue(dict(type="release", button="left"))
                session.enqueue(dict(type="keyDown", keys=["A"]))
                session.enqueue(dict(type="move", x=90, y=20))
                clock.monotonic.return_value = 102.1
                retire = asyncio.create_task(session.retire_source())
                await asyncio.sleep(0)
                session.view.input_reset.emit.assert_called_once_with(1)
                session.last_frame = 102.1
                channel.reply(1)
                await asyncio.sleep(.01)
                self.assertEqual(len(channel.sent), 2)
                await asyncio.wait_for(retire, 1)
                session.manager.call.assert_awaited_once()
                self.assertEqual(session.manager.call.await_args.kwargs["actions"], [dict(type="keyUp", keys=["Ctrl"])])
                self.assertFalse(session.held_keys or session.held_buttons or session.input_stalled())
        finally:
            worker.cancel()
            if retire:
                retire.cancel()
                await asyncio.gather(retire, return_exceptions=True)
            await asyncio.gather(worker, return_exceptions=True)

    async def test_recovery_before_next_video_poll_cannot_revive_an_old_click(self):
        session, channel, worker = self.input_session()
        session.last_frame = 100
        frames = asyncio.Queue()
        track = Mock()
        track.recv = frames.get
        receiver = asyncio.create_task(session.receive(track, [session.source]))
        try:
            with patch("session.time") as clock:
                clock.monotonic.return_value = 100.01
                session.enqueue(dict(type="scroll", x=4, y=8, deltaY=1))
                await channel.wait_sent(1)
                session.enqueue(dict(type="press", x=4, y=8, button="left"))
                session.enqueue(dict(type="release", button="left"))
                session.enqueue(dict(type="scroll", x=4, y=8, deltaY=1))
                clock.monotonic.return_value = 102.1
                frames.put_nowait(object())
                await asyncio.sleep(0)
                session.view.publish.assert_called_once()
                session.enqueue(dict(type="scroll", x=4, y=8, deltaY=2))
                channel.reply(0)
                await channel.wait_sent(2)
                self.assertEqual(channel.sent[1]["actions"], [dict(type="scroll", x=4, y=8, deltaY=2)])
                channel.reply(1)
                await asyncio.wait_for(session.actions.join(), 1)
                session.manager.call.assert_not_awaited()
        finally:
            worker.cancel()
            receiver.cancel()
            await asyncio.gather(receiver, worker, return_exceptions=True)

    async def test_stalled_video_finishes_gesture_once_on_its_original_source(self):
        session, channel, worker = self.input_session()
        session.control = "one-lease"
        original = session.source
        session.last_frame = 100
        session.manager.call = AsyncMock(return_value={"state": "injected"})
        try:
            with patch("session.time", Mock(monotonic=Mock(return_value=101))):
                session.enqueue({"type": "press", "button": "left"})
                session.enqueue({"type": "keyDown", "keys": ["A"]})
                for index in range(2):
                    await channel.wait_sent(index + 1)
                    channel.reply(index)
                await asyncio.wait_for(session.actions.join(), 1)
            with patch("session.time", Mock(monotonic=Mock(return_value=103))):
                session.enqueue({"type": "wait", "durationMs": 0})
                session.enqueue({"type": "move", "x": 5, "y": 6})
                self.assertTrue(session.actions.empty())
                await asyncio.wait_for(session.retire_source(), 1)
                await session.retire_source()
            self.assertEqual(len(channel.sent), 2)
            key, button = session.manager.call.await_args_list
            self.assertEqual(key.kwargs["actions"], [{"type": "keyUp", "keys": ["A"]}])
            self.assertEqual(button.kwargs["actions"], [{"type": "release", "button": "left"}])
            self.assertIs(button.kwargs["source"], original)
            self.assertEqual(key.kwargs["controlSessionId"], session.control)
            self.assertEqual(button.kwargs["controlSessionId"], session.control)
            session.view.input_reset.emit.assert_called_once_with(1)
            self.assertIsNone(session.source)
            self.assertFalse(session.held_keys or session.held_buttons)
        finally:
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)

    async def test_short_stall_rejects_new_presses_until_the_next_picture(self):
        session, channel, worker = self.input_session()
        source = session.source
        frames = asyncio.Queue()
        track = Mock()
        track.recv = frames.get
        receiver = asyncio.create_task(session.receive(track, [source]))
        try:
            session.last_frame = 100
            with patch("session.time", Mock(monotonic=Mock(return_value=102))):
                self.assertTrue(session.input_stalled())
                for action in ({"type": "press", "button": "left"}, {"type": "release", "button": "left"},
                               {"type": "keyDown", "keys": ["A"]}, {"type": "keyUp", "keys": ["A"]}):
                    session.enqueue(action)
                self.assertTrue(session.actions.empty())
                await session.retire_source()
                frames.put_nowait(object())
                await asyncio.sleep(0)
                self.assertFalse(session.input_stalled())
                self.assertIs(session.source, source)
                session.enqueue({"type": "move", "x": 14, "y": 15}, 0)
                session.enqueue({"type": "move", "x": 21, "y": 30}, 1)
                await channel.wait_sent(1)
                self.assertEqual(channel.sent[0]["actions"][0]["x"], 21)
                channel.reply(0)
                await asyncio.wait_for(session.actions.join(), 1)
        finally:
            worker.cancel()
            receiver.cancel()
            await asyncio.gather(worker, receiver, return_exceptions=True)

    async def test_stalled_release_waits_for_previously_accepted_move(self):
        session, channel, worker = self.input_session()
        session.manager.call = AsyncMock(return_value={"state": "injected"})
        try:
            session.enqueue({"type": "press", "button": "left"})
            await channel.wait_sent(1)
            channel.reply(0)
            session.enqueue({"type": "move", "x": 21, "y": 33})
            await channel.wait_sent(2)
            session.last_frame = 100
            with patch("session.time", Mock(monotonic=Mock(return_value=103))):
                session.enqueue({"type": "release", "button": "left"})
                await asyncio.sleep(.01)
                session.manager.call.assert_not_awaited()
                channel.reply(1)
                await asyncio.wait_for(session.actions.join(), 1)
            session.manager.call.assert_awaited_once()
            self.assertEqual(len(channel.sent), 2)
            self.assertEqual(session.manager.call.await_args.kwargs["actions"][0]["type"], "release")
        finally:
            worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)

    async def test_reconnect_finishes_held_gesture_only_on_original_screen(self):
        session, channel, worker = self.input_session()
        previous = session.source
        session.enqueue({"type": "keyDown", "keys": ["A"]})
        session.enqueue({"type": "press", "button": "left", "x": 5, "y": 6})
        session.enqueue({"type": "keyDown", "keys": ["B"]})
        session.enqueue({"type": "keyUp", "keys": ["B"]})
        retire = asyncio.create_task(session.retire_source())
        await asyncio.sleep(0)
        self.assertIsNone(session.source)
        session.view.input_reset.emit.assert_called_once_with(1)
        for index, kind in enumerate(("keyDown", "press", "keyDown", "keyUp", "keyUp", "release")):
            await channel.wait_sent(index + 1)
            message = channel.sent[index]
            self.assertEqual(message["actions"][0]["type"], kind)
            if index == 4:
                self.assertEqual(message["actions"][0]["keys"], ["A"])
            if index == 5:
                self.assertEqual(message["source"], previous)
            self.assertFalse(retire.done())
            channel.reply(index)
        await asyncio.wait_for(retire, 1)
        session.source = dict(previous, desktopCoordinateId="next")
        session.enqueue({"type": "release", "button": "left"}, 0)
        session.enqueue({"type": "wait", "durationMs": 0}, 0)
        await session.retire_source()
        self.assertEqual(len(channel.sent), 6)
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)

    async def test_timed_move_and_new_source_do_not_overwrite_queued_position(self):
        session = Session({}, Mock())
        session.source = {"width": 800, "height": 600}
        session.enqueue(dict(type="move", x=1, y=4))
        session.source = dict(session.source)
        session.enqueue(dict(type="move", x=2, y=4))
        session.enqueue(dict(type="move", x=3, y=4, durationMs=500))
        session.enqueue(dict(type="move", x=4, y=4))
        self.assertEqual([session.actions.get_nowait()[0]["x"] for _ in range(4)], [1, 2, 3, 4])

    async def test_last_inflight_failure_stops_input_without_another_event(self):
        for close in (True, False):
            session, channel, worker = self.input_session()
            for x in range(3):
                session.enqueue({"type": "move", "x": x, "y": 1})
                await channel.wait_sent(x + 1)
            if close:
                channel.events["close"]()
            else:
                channel.reply(2, "failed")
            with self.assertRaises(RuntimeError):
                await asyncio.wait_for(worker, 1)
            self.assertFalse(session.direct.pending)
            session.manager.call.assert_not_awaited()

    async def test_release_after_a_dropped_press_is_not_forwarded_on_recovery(self):
        for dropped_at_enqueue in (True, False):
            session, channel, worker = self.input_session()
            try:
                with patch("session.time") as clock:
                    session.last_frame = 10
                    clock.monotonic.return_value = 12.1 if dropped_at_enqueue else 10.1
                    session.enqueue(dict(type="press", button="left", x=4, y=8))
                    session.enqueue(dict(type="keyDown", keys=["A"]))
                    clock.monotonic.return_value = session.last_frame = session.recovered_at = 12.2
                    session.enqueue(dict(type="release", button="left"))
                    session.enqueue(dict(type="keyUp", keys=["A"]))
                    session.enqueue(dict(type="scroll", x=4, y=8, deltaY=1))
                    await channel.wait_sent(1)
                    self.assertEqual(channel.sent[0]["actions"][0]["type"], "scroll")
                    channel.reply(0)
                    await asyncio.wait_for(session.actions.join(), 1)
                    self.assertEqual(len(channel.sent), 1)
            finally:
                worker.cancel()
                await asyncio.gather(worker, return_exceptions=True)

    @staticmethod
    def frame(number):
        return dict(kind="desktop", frameId=f"frame-{number}", imageItemId=f"image-{number}",
                    instanceId="pc", layoutRevision="layout", width=1920, height=1080)

    @staticmethod
    def expired(request, **overrides):
        result = dict(requestId=request["requestId"], controlSessionId="lease", state="failed",
                      reason="The referenced original source frame is no longer cached; observe the target again.",
                      completedActions=0, injectedEvents=0, releaseState="released")
        return {**result, **overrides}

    async def test_expired_screenshot_drops_old_gesture_then_accepts_new_input(self):
        session = Session({}, Mock())
        session.control = "lease"
        requests, pictures = [], []
        pressed, respond, next_frame = asyncio.Event(), asyncio.Event(), asyncio.Event()

        async def call(action, **body):
            self.assertEqual(body["controlSessionId"], "lease")
            if action == "control.status":
                return dict(state="active", controlSessionId="lease")
            if action == "screen.capture":
                number = len(pictures) + 1
                pictures.append(number)
                if number > 1:
                    await next_frame.wait()
                return dict(data="jpeg", source=self.frame(number))
            self.assertEqual(action, "input.execute")
            requests.append(body)
            if len(requests) == 1:
                pressed.set()
                await respond.wait()
                return self.expired(body)
            return {"state": "injected"}

        session.manager = Mock(call=call)
        worker = asyncio.create_task(session.inputs())
        stream = asyncio.create_task(session.screenshots(dict(controlSessionId="lease"), 15))
        try:
            # The failed press, its queued tail and new input can share a
            # timestamp on Windows. Only the new gesture may run.
            clock = patch("session.time", Mock(monotonic=lambda: 100))
            clock.start()
            self.addCleanup(clock.stop)
            async with asyncio.timeout(2):
                while session.source is None:
                    await asyncio.sleep(.005)
                session.enqueue(dict(type="press", button="left", x=7, y=2))
                await pressed.wait()
                session.enqueue(dict(type="move", x=18, y=4))
                session.enqueue(dict(type="release", button="left"))
                session.enqueue(dict(type="keyDown", keys=["A"]))
                while len(pictures) < 2:
                    await asyncio.sleep(.005)
                respond.set()
                await asyncio.wait({worker}, timeout=.02)
                self.assertFalse(worker.done(), worker.exception() if worker.done() else "")
                await session.actions.join()
                self.assertIsNone(session.source)
                session.view.input_reset.emit.assert_called_once_with(1)
                session.view.input_hint.emit.assert_called_once()
                self.assertFalse(session.held_buttons or session.held_keys)
                next_frame.set()
                while session.source is None:
                    await asyncio.sleep(.005)
                self.assertNotIn(session.source["frameId"], ("frame-1", "frame-2"))
                session.enqueue(dict(type="scroll", x=5, y=4, deltaY=1), 0)
                session.enqueue(dict(type="press", button="left", x=21, y=10), 1)
                session.enqueue(dict(type="release", button="left"), 1)
                await session.actions.join()
                self.assertEqual([r["actions"][0]["type"] for r in requests], ["press", "press", "release"])
                self.assertEqual(requests[1]["actions"][0]["x"], 21)
                self.assertEqual(len({r["requestId"] for r in requests}), 3)
                self.assertFalse(session.switch.is_set() or session.stopped.is_set())
        finally:
            session.stopped.set()
            worker.cancel()
            stream.cancel()
            await asyncio.gather(worker, stream, return_exceptions=True)

    async def test_screenshot_cache_does_not_run_away_while_input_is_pending(self):
        session = Session({}, Mock())
        session.control = "lease"
        calls, gate = [], asyncio.Event()

        async def call(action, **body):
            if action == "control.status":
                return dict(state="active", controlSessionId="lease")
            if action == "screen.capture":
                calls.append(action)
                return dict(data="jpeg", source=self.frame(len(calls)))
            await gate.wait()
            return {"state": "injected"}

        session.manager = Mock(call=call)
        worker = asyncio.create_task(session.inputs())
        stream = asyncio.create_task(session.screenshots(dict(controlSessionId="lease"), 15))
        try:
            async with asyncio.timeout(2):
                while session.source is None:
                    await asyncio.sleep(.005)
                session.enqueue(dict(type="move", x=12, y=3))
                session.enqueue(dict(type="press", x=12, y=3, button="left"))
                session.enqueue(dict(type="release", button="left"))
                while len(calls) < 2:
                    await asyncio.sleep(.005)
                await asyncio.sleep(.12)
                self.assertEqual(len(calls), 2)
                while len(calls) < 3:
                    await asyncio.sleep(.005)
                gate.set()
                await session.actions.join()
                while len(calls) < 4:
                    await asyncio.sleep(.005)
                self.assertFalse(worker.done())
        finally:
            session.stopped.set()
            worker.cancel()
            stream.cancel()
            await asyncio.gather(worker, stream, return_exceptions=True)

    async def test_expiry_requires_original_request_lease_and_proof_of_no_input(self):
        for mismatch in (dict(controlSessionId="other"), dict(requestId="other"), dict(state="uncertain"),
                         dict(releaseState="held"), dict(releaseState=None), dict(injectedEvents=1),
                         dict(completedActions=1), dict(reason="Unknown source error")):
            session = Session({}, Mock())
            session.control, session.source = "lease", self.frame(1)
            session.snapshot_inputs = {}
            session.manager = Mock(call=AsyncMock(side_effect=lambda action, **body: self.expired(body, **mismatch)))
            session.enqueue(dict(type="press", x=7, y=8, button="left"))
            with self.assertRaises(InputFailure):
                await asyncio.wait_for(session.inputs(), 1)
            session.manager.call.assert_awaited_once()
            session.view.input_reset.emit.assert_not_called()

    async def test_unknown_input_never_replays_and_retry_requires_confirmed_end(self):
        for cleanup, retry in (([dict(state="ended", controlSessionId="lease")], True),
                               ([TimeoutError(), dict(state="absent")], True),
                               ([TimeoutError(), dict(state="uncertain")], False),
                               ([dict(state="ended", controlSessionId="other"), dict(state="uncertain")], False)):
            session = Session({}, Mock())
            manager = Mock(desktop_theme=Mock(return_value=("system", None)),
                           call=AsyncMock(side_effect=[dict(state="active", webLiveInput=True, controlSessionId="lease"),
                                                      dict(state="uncertain"), *cleanup]))

            async def stream(_):
                session.source = self.frame(1)
                session.enqueue(dict(type="press", x=2, y=7, button="left"))
                session.enqueue(dict(type="release", button="left"))
                await asyncio.Future()

            session.stream = stream
            with patch("session.Manager", return_value=manager), self.assertRaises(RuntimeError) as caught:
                await asyncio.wait_for(session.run(), 2)
            self.assertEqual(getattr(caught.exception, "can_retry", False), retry)
            self.assertTrue(session.stopped.is_set())
            self.assertIsNone(session.source)
            calls = manager.call.await_args_list
            self.assertEqual([c.args[0] for c in calls],
                             ["control.begin", "input.execute", "control.end", "control.status"][:2+len(cleanup)])
            self.assertEqual(calls[1].kwargs["actions"][0]["type"], "press")
            self.assertTrue(all(c.kwargs.get("controlSessionId") == "lease" for c in calls[1:]))

    async def test_http_input_receipt_loss_never_retries_an_action(self):
        for failure in (TimeoutError(), ConnectionResetError(), ValueError(), None):
            session = Session({}, Mock())
            session.control, session.source = "lease", self.frame(1)
            session.manager = Mock(call=AsyncMock(side_effect=[failure]))
            session.enqueue(dict(type="press", x=7, y=8, button="left"))
            with self.assertRaises(InputFailure):
                await asyncio.wait_for(session.inputs(), 1)
            session.manager.call.assert_awaited_once()

    async def test_mac_retry_requires_a_confirmed_empty_lease(self):
        for status, retry in (({"state": "absent"}, True), ({"state": "ended"}, True),
                              ({"state": "active", "controlSessionId": "another"}, False),
                              (None, False), (TimeoutError(), False)):
            with self.subTest(status=status):
                session = Session({}, Mock())
                denial = MacPermissionError("辅助功能")
                manager = Mock(desktop_theme=Mock(return_value=("system", None)),
                               call=AsyncMock(side_effect=[denial, status]))
                with patch("session.Manager", return_value=manager), self.assertRaises(MacPermissionError) as caught:
                    await session.run()
                self.assertIs(caught.exception, denial)
                self.assertEqual(denial.can_retry, retry)
                self.assertTrue(session.stopped.is_set())
                self.assertIsNone(session.control)
                self.assertEqual([a.args[0] for a in manager.call.await_args_list], ["control.begin", "control.status"])

    async def test_mac_denial_with_an_owned_lease_still_cleans_up_once(self):
        session = Session({}, Mock())
        denial = MacPermissionError("屏幕与系统录音")
        requests = []

        async def send(action, **body):
            requests.append((action, body))
            if action == "control.begin":
                raise denial
            if action == "control.status":
                return dict(state="active", requestId=requests[0][1]["requestId"], controlSessionId="original")
            return dict(state="ended")

        manager = Mock(desktop_theme=Mock(return_value=("system", None)), call=send)
        with patch("session.Manager", return_value=manager), self.assertRaises(MacPermissionError):
            await session.run()
        self.assertFalse(denial.can_retry)
        self.assertEqual(len(requests), 3)
        self.assertEqual(requests[-1], ("control.end", {"controlSessionId": "original"}))

    async def test_close_releases_control_before_slow_video_cleanup(self):
        session = Session({}, Mock())
        closing, released, drained = asyncio.Event(), asyncio.Event(), asyncio.Event()
        manager = Mock(desktop_theme=Mock(return_value=("system", None)))

        async def call(action, **request):
            if action == "control.begin":
                return dict(state="active", controlSessionId="ours", webLiveInput=True)
            self.assertEqual((action, request), ("control.end", dict(controlSessionId="ours")))
            released.set()
            return dict(state="ended")

        async def stream(_direct):
            session.stopped.set()
            try:
                await asyncio.Future()
            finally:
                closing.set()
                await drained.wait()

        manager.call = AsyncMock(side_effect=call)
        session.stream = stream
        with patch("session.Manager", return_value=manager):
            worker = asyncio.create_task(session.run())
            try:
                await asyncio.wait_for(closing.wait(), 2)
                await asyncio.wait_for(released.wait(), 1)
                self.assertFalse(worker.done())
            finally:
                drained.set()
                await asyncio.wait_for(worker, 2)
        self.assertEqual(manager.call.await_count, 2)

    async def test_lost_close_receipt_only_retries_the_original_session(self):
        session = Session({}, Mock())
        session.control = "ours"
        for state, calls in ((dict(state="absent"), 2),
                             (dict(state="active", controlSessionId="ours"), 3),
                             (dict(state="active", controlSessionId="another"), 2)):
            session.manager = Mock(call=AsyncMock(side_effect=[TimeoutError(), state, dict(state="ended")]))
            if state.get("controlSessionId") == "another":
                with self.assertRaisesRegex(RuntimeError, "退出状态待确认"):
                    await session.end_control()
            else:
                await session.end_control()
            self.assertEqual(session.manager.call.await_count, calls)
            self.assertEqual([c.args[0] for c in session.manager.call.await_args_list],
                             ["control.end", "control.status", "control.end"][:calls])
            for invocation in session.manager.call.await_args_list:
                self.assertEqual(invocation.kwargs, dict(controlSessionId="ours"))

    async def poll_video(self, ticks, *, fast=True, grant=True, active=True):
        session = Session({}, Mock())
        session.control = "existing"
        session.frames = 17  # A previous screen may have received frames.
        image = dict(source=dict(layoutRevision="A"), desktopLayoutEpoch=3,
                     desktopVideoAnswer={"sdp": "a=x-rabi-desktop-fps:144"})
        status = dict(state="active", controlSessionId=session.control, desktopVideoInputEpoch=3)
        responses = [status] * len(ticks) if active else [dict(state="ended")]
        session.manager = Mock(call=AsyncMock(side_effect=[image, status, *responses]))
        peer = Mock(close=AsyncMock(), setRemoteDescription=AsyncMock())
        peer.getTransceivers.return_value = []
        frames = asyncio.Queue()
        buffer = DesktopBuffer()
        peer.addTransceiver.return_value.receiver.track.recv = frames.get
        now = 100
        checks = iter(ticks)

        async def wait(seconds):
            nonlocal now
            self.assertEqual(seconds, 1)
            now, state = next(checks)
            peer.connectionState = "connected"
            if state == "frame":
                frames.put_nowait(object())
            elif state in ("picture", "fragment"):
                packet = RtpPacket(sequence_number=0, timestamp=1, marker=int(state == "picture"))
                packet._data = b"x"
                buffer.add(packet)
            elif state == "switch":
                session.switch.set()
            elif state == "stop":
                session.stopped.set()
            elif state != "done":
                peer.connectionState = state
            await asyncio.sleep(0)

        session.wait = wait
        if ticks[0][1] == "done":
            session.receive = AsyncMock()
        with (patch("session.RTCPeerConnection", return_value=peer),
              patch("session.offer", AsyncMock(return_value={"sdp": ""})),
              patch("session.DesktopBuffer", return_value=buffer),
              patch("session.time", Mock(monotonic=lambda: now)),
              patch("session.bound_source", return_value=image["source"] if grant else None)):
            result = await session.video({}, 144, False, fast)
        peer.close.assert_awaited_once()
        calls = session.manager.call.await_args_list
        self.assertEqual(calls[0].args, ("screen.capture",))
        for call in calls[1:]:
            self.assertEqual(call.args, ("control.status",))
            self.assertEqual(call.kwargs, {"controlSessionId": session.control})
        return result, session.frames - 17, len(calls) - 1

    async def test_delayed_first_poll_gives_connected_decoder_one_turn(self):
        self.assertEqual(await self.poll_video([(106, "connected"), (107, "frame"), (108, "switch")]),
                         ("switch", 1, 3))
        self.assertEqual(await self.poll_video([(106, "connected"), (107, "connected")]),
                         ("retry", 0, 3))
        with self.assertRaisesRegex(RuntimeError, "远端控制"):
            await self.poll_video([(106, "connected")], active=False)

    async def test_picture_waiting_in_decoder_uses_the_same_single_turn(self):
        self.assertEqual(await self.poll_video([(101, "connected"), (106, "picture"),
                                                (107, "frame"), (108, "switch")]), ("switch", 1, 4))
        self.assertEqual(await self.poll_video([(101, "connected"), (106, "picture"),
                                                (107, "connected")]), ("retry", 0, 4))
        self.assertEqual(await self.poll_video([(106, "connected"), (107, "picture")]), ("retry", 0, 3))
        self.assertEqual(await self.poll_video([(101, "connected"), (106, "fragment")]), ("retry", 0, 3))

    async def test_first_poll_grace_never_extends_other_video_deadlines(self):
        for state in ("connecting", "disconnected", "failed", "closed", "done"):
            with self.subTest(state=state):
                self.assertEqual(await self.poll_video([(106, state)]), ("retry", 0, 2))
        for state in ("switch", "stop"):
            self.assertEqual(await self.poll_video([(106, state)]), ("switch", 0, 1))
        self.assertEqual(await self.poll_video([(101, "connected"), (106, "connected")]),
                         ("retry", 0, 3))
        self.assertEqual(await self.poll_video([(101, "frame"), (107, "connected")]),
                         ("lost", 1, 3))
        self.assertEqual(await self.poll_video([(109, "connected")], fast=False), ("retry", 0, 2))
        self.assertEqual(await self.poll_video([(106, "connected")], grant=False), ("retry", 0, 2))
        for granted in (True, False):
            with self.assertRaisesRegex(RuntimeError, "远端控制"):
                await self.poll_video([(106, "closed")], grant=granted, active=False)

    async def test_stream_prefers_primary_and_retries_without_second_control_session(self):
        s = Session({"fps": 144, "maxWidth": 1920}, Mock())
        s.manager = Mock(call=AsyncMock(return_value={"displays": [
            {"displayId": "left"}, {"displayId": "right", "primary": True}]}))
        s.control = "same-session"
        s.video = AsyncMock(side_effect=["retry", "lost"])
        async def snapshots(request, _fps):
            self.assertEqual(request["controlSessionId"], s.control)
            s.stopped.set()
        s.screenshots = snapshots
        await s.stream(True)
        first, retry = s.video.await_args_list
        self.assertEqual(first.args[0]["displayId"], "right")
        self.assertEqual(first.args[1:], (144, True, True))
        self.assertEqual(retry.args[1:], (60, False, False))

    async def test_video_interruption_retries_once_with_original_input_and_rate(self):
        for direct, fps in ((True, 144), (True, 60), (False, 165)):
            with self.subTest(direct=direct, fps=fps):
                s = Session({"fps": fps, "maxWidth": 1920}, Mock())
                s.manager = Mock(call=AsyncMock(return_value={}))
                s.control = "same-session"
                calls = []

                async def video(request, rate, channel, fast):
                    self.assertEqual(request["controlSessionId"], s.control)
                    calls.append((rate, channel, fast))
                    self.assertLessEqual(len(calls), 3)
                    s.frames += 1
                    return "lost"

                async def screenshots(request, target):
                    self.assertEqual(request["controlSessionId"], s.control)
                    self.assertEqual(target, fps)
                    s.stopped.set()

                s.video, s.screenshots = video, screenshots
                await s.stream(direct)
                self.assertEqual(calls, [(fps, direct, True), (fps, direct, True), (60, False, False)])

    async def test_recovery_requires_a_frame_and_a_fast_path_to_preserve(self):
        for direct, fps, frames in ((True, 144, 0), (False, 60, 10)):
            with self.subTest(direct=direct, fps=fps, frames=frames):
                s = Session({"fps": fps, "maxWidth": 1920}, Mock())
                s.manager = Mock(call=AsyncMock(return_value={}))
                calls = []

                async def video(_request, rate, channel, fast):
                    calls.append((rate, channel, fast))
                    s.frames += frames
                    if len(calls) == 1:
                        return "lost"
                    s.stopped.set()
                    return "switch"

                s.video = video
                await s.stream(direct)
                self.assertEqual(calls, [(fps, direct, True), (60, False, False)])

    async def test_switch_or_stop_during_cleanup_cancels_recovery_of_the_old_display(self):
        for changing in (True, False):
            with self.subTest(changing=changing):
                s = Session({"fps": 144, "maxWidth": 1920}, Mock())
                s.manager = Mock(call=AsyncMock(return_value={"displays": [
                    {"displayId": "old", "primary": True}, {"displayId": "new"}]}))
                calls = []

                async def video(request, rate, channel, fast):
                    calls.append((request["displayId"], rate, channel, fast))
                    if len(calls) > 1:
                        s.stopped.set()
                        return "switch"
                    s.frames += 1
                    if changing:
                        s.selected = "new"
                        s.switch.set()
                    else:
                        s.stopped.set()
                    return "lost"

                s.video = video
                await s.stream(True)
                expected = [("old", 144, True, True)]
                if changing:
                    expected.append(("new", 144, True, True))
                self.assertEqual(calls, expected)


class WidgetTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def test_monitor_report_only_adjusts_automatic_frame_rate(self):
        for automatic, expected in ((True, 240), (False, 90)):
            with self.subTest(automatic=automatic), tempfile.TemporaryDirectory() as directory:
                config = dict(instanceId="demo", fps=90, autoFps=automatic, maxWidth=1280,
                              exitShortcut=dict(code="Enter", ctrlKey=True, altKey=True, shiftKey=False, metaKey=False))
                with patch("starlight.motion_enabled", return_value=False):
                    view = Viewer(config)
                with patch.object(view, "placement_screen") as monitor:
                    monitor.return_value.refreshRate.return_value = 239
                    view.configure_position(Path(directory), "remote-control")
                self.assertEqual((view.session.config["fps"], view.session.config["maxWidth"]), (expected, 1280))
                view.deleteLater()

    def test_reopen_automatic_rate_uses_saved_monitor_and_clears_old_gesture(self):
        with tempfile.TemporaryDirectory() as directory:
            monitor = Mock()
            monitor.refreshRate.return_value = 143.97
            monitor.size.return_value.width.return_value = 1920
            monitor.devicePixelRatio.return_value = 1.5
            config = dict(instanceId="demo", fps=60, maxWidth=1920, autoFps=True, autoWidth=True,
                          exitShortcut=dict(code="Enter", ctrlKey=True, altKey=True, shiftKey=False, metaKey=False))
            with patch("starlight.motion_enabled", return_value=False):
                view = Viewer(config)
            with patch.object(view, "placement_screen", return_value=monitor):
                view.configure_position(Path(directory), "remote-control")
            view.open_widget()
            self.assertEqual((view.session.config["fps"], view.session.config["maxWidth"]), (144, 2880))
            view.pending_alt = True
            view.buttons.add("left")
            view.keys.add("A")
            view.session.input_epoch = 1
            view.session.source = {"width": 640, "height": 480}
            self.assertIsNone(view.input_source())
            view.session.view.input_reset.emit(1)
            view.send = Mock()
            view.hold()
            view.release()
            view.send.assert_not_called()
            self.assertFalse(view.pending_alt)
            self.assertIsNone(view.input_source())
            view.publish(av.VideoFrame(640, 480, "yuv420p"))
            QApplication.processEvents()
            view.surface.grab()
            self.assertIs(view.input_source(), view.session.source)
            view.session.switch.set()
            self.assertIsNone(view.input_source())
            view.close()

    def test_workshop_startup_design(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            assets = folder / "startup-theme-assets"
            assets.mkdir()
            image = QImage(256, 256, QImage.Format_ARGB32)
            image.fill(0xffff9911)
            source = folder / "logo.ico"
            self.assertTrue(image.save(str(source), "ICO"))
            icon = assets / (hashlib.sha256(source.read_bytes()).hexdigest() + ".ico")
            source.rename(icon)
            for effect, custom in [("aurora", True), ("breathe", True), ("none", True), ("invalid", False)]:
                path = icon if custom else folder / icon.name
                if not custom:
                    path.write_bytes(icon.read_bytes())
                (folder / "startup-theme.json").write_text(json.dumps({
                    "schemaVersion": 1, "motion": effect, "logoPath": str(path)
                }), encoding="utf-8")
                view = create_session_widget("remote-control", Viewer, folder, {
                    "instanceId": "workshop", "fps": 60, "name": "Test PC",
                    "exitShortcut": dict(code="Enter", ctrlKey=True, altKey=True, shiftKey=False, metaKey=False)
                })
                view.sky.load_design(folder)
                self.assertEqual(view.sky.custom, custom)
                self.assertEqual(view.sky.effect, effect if custom else "orbit")
                if custom:
                    self.assertEqual(view.sky.logo.pixelColor(1, 1).name(), "#ff9911")
                view.open_widget()
                if effect == "none":
                    self.assertEqual(view.pulse.state(), QVariantAnimation.Stopped)
                    self.assertEqual(view.windowOpacity(), 1.)
                    self.assertEqual(view.fade.state(), QVariantAnimation.Stopped)
                self.assertFalse(view.grab().isNull())
                view.close()
                QTest.qWait(30)

    def test_reduced_motion_and_failure(self):
        with tempfile.TemporaryDirectory() as directory, patch("starlight.motion_enabled", return_value=False):
            view = create_session_widget("remote-control", Viewer, Path(directory), {
                "instanceId": "still", "fps": 60, "name": "Test PC",
                "exitShortcut": dict(code="Enter", ctrlKey=True, altKey=True, shiftKey=False, metaKey=False)
            })
            view.open_widget()
            self.assertEqual(view.windowOpacity(), 1.)
            self.assertEqual(view.pulse.state(), QVariantAnimation.Stopped)
            initial = view.grab().toImage()
            view.pulse.setCurrentTime(1500)
            self.assertEqual(initial, view.grab().toImage())
            view.failure("连接中断，请重新连接")
            self.assertNotEqual(initial, view.grab().toImage())
            self.assertTrue(view.failed)
            view.close()
            QTest.qWait(40)
            self.assertFalse(view.isVisible())

    def test_modes_and_shortcuts(self):
        from time import monotonic

        def wait_for(ready):
            # A slow first paint may consume a fixed wait before Qt ticks any animation.
            deadline = monotonic() + 5
            while not ready() and monotonic() < deadline:
                QTest.qWait(10)
            self.assertTrue(ready(), "The viewer did not reach the expected state")

        with tempfile.TemporaryDirectory() as directory, patch("viewer.ctypes.windll") as win:
            view = create_session_widget("remote-control", Viewer, Path(directory), {
                "instanceId": "fixture", "fps": 144,
                "exitShortcut": dict(code="Enter", ctrlKey=True, altKey=True, shiftKey=False, metaKey=False)
            })
            view.send = Mock()
            view.open_widget()
            wait_for(lambda: view.pulse.currentTime() > 0 and view.sky.backdrop is not None)
            self.assertEqual(view.mode, "window")
            self.assertGreater(view.width(), 400)
            self.assertTrue(view.pulse.currentTime() > 0)
            self.assertIsNotNone(view.sky.backdrop)
            self.assertFalse(view.sky.animation_region.isEmpty())
            view.session.source = {"width": 640, "height": 360}
            view.publish(av.VideoFrame(640, 360, "yuv420p"))
            wait_for(view.surface.isVisible)
            self.assertTrue(view.surface.isVisible())
            self.assertIsNone(view.sky.backdrop)
            self.assertFalse(view.sky.sparks)
            self.assertEqual(view.pulse.state(), QVariantAnimation.Stopped)
            self.assertFalse(view.bar.isVisible())
            view.hover_at(QPoint(150, 3))
            self.assertTrue(view.bar.isVisible())
            self.assertNotIn(view.monitor, view.actions)
            view.set_monitors([{"displayId": "left"}, {"displayId": "main"}], "main")
            self.assertIn(view.monitor, view.actions)
            self.assertTrue(all(b.toolTip() and b.accessibleName() for b in view.actions))
            view.hover_at(QPoint(150, 70))
            self.assertFalse(view.bar.isVisible())
            view.maximize_window()
            wait_for(view.isFullScreen)
            self.assertTrue(view.isFullScreen())
            win.user32.ClipCursor.assert_not_called()
            view.maximize_window()
            view.set_mode("mini")
            wait_for(lambda: view.motion.state() == QVariantAnimation.Stopped and view.surface.isVisible())
            self.assertLessEqual(view.width(), 396)
            self.assertTrue(view.surface.testAttribute(Qt.WA_TransparentForMouseEvents))
            view.hover_at(QPoint(50, 90))
            self.assertTrue(view.bar.isVisible())
            self.assertNotIn(view.full, view.actions)
            self.assertNotIn(view.monitor, view.actions)
            view.maximize_window()
            wait_for(view.isFullScreen)
            win.user32.ClipCursor.assert_not_called()
            key = Mock()
            key.nativeVirtualKey.return_value = 65
            key.isAutoRepeat.return_value = False
            key.type.return_value = QEvent.KeyPress
            view.key(key)
            QTest.mouseClick(view.surface, Qt.LeftButton)
            view.send.assert_not_called()
            view.set_mode("bubble")
            wait_for(lambda: view.motion.state() == QVariantAnimation.Stopped)
            self.assertEqual(view.width(), 54)
            self.assertFalse(view.surface.isVisible())
            QTest.mouseClick(view, Qt.LeftButton)
            wait_for(lambda: view.motion.state() == QVariantAnimation.Stopped and view.surface.isVisible())
            self.assertEqual(view.mode, "window")
            self.assertTrue(view.surface.isVisible())
            with patch.object(view, "isActiveWindow", return_value=True):
                view.fullscreen()
                wait_for(lambda: view.locked)
                self.assertTrue(view.locked)
                self.assertFalse(view.bar.isVisible())
                self.assertFalse(view.close())
                self.assertIn("Ctrl+Alt+Enter", view.hint.text)
                view.hint.hide()
                key.nativeVirtualKey.return_value = 27
                view.key(key)
                view.key(key)
                self.assertTrue(view.hint.isVisible())
                key.nativeVirtualKey.return_value = 13
                key.modifiers.return_value = Qt.ControlModifier | Qt.AltModifier
                view.key(key)
                wait_for(lambda: not view.isVisible())
                self.assertFalse(view.locked)
                self.assertFalse(view.isVisible())
                win.user32.ClipCursor.assert_called_with(None)

    def test_large_desktop_keyframe(self):
        async def check():
            peer = RTCPeerConnection(RTCConfiguration(iceServers=[]))
            try:
                video = peer.addTransceiver("video", direction="recvonly")
                buffer = DesktopBuffer()
                description = await offer(peer, 144, buffer)
                self.assertEqual(description["fps"], 60)
                self.assertEqual(description["sdp"].splitlines().count("a=x-rabi-local-cursor:1"), 1)
                self.assertEqual(negotiated_fps(description["sdp"], 144), 144)
                self.assertIs(buffer, video.receiver._RTCRtpReceiver__jitter_buffer)
                self.assertFalse(buffer.has_picture)
                for i in range(176):
                    packet = RtpPacket(sequence_number=i, timestamp=1 if i < 175 else 2)
                    packet._data = b"x"
                    lost, frame = buffer.add(packet)
                    self.assertFalse(lost)
                self.assertEqual(len(frame.data), 175)
                self.assertTrue(buffer.has_picture)
            finally:
                await peer.close()
        asyncio.run(check())

    def test_negotiated_rate(self):
        self.assertEqual(negotiated_fps("v=0\r\n", 240), 60)
        self.assertEqual(negotiated_fps("v=0\r\na=x-rabi-desktop-fps:144\r\n", 144), 144)
        self.assertEqual(negotiated_fps("v=0\r\na=x-rabi-desktop-fps:240\r\n", 30), 30)


if __name__ == "__main__":
    unittest.main()
