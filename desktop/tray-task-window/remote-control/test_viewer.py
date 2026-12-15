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
from session import (DesktopBuffer, DirectInput, Session, auto_rate, bound_source, display_request,
                     negotiated_fps, offer)
from aiortc import RTCConfiguration, RTCPeerConnection
from aiortc.rtp import RtpPacket


class StreamTest(unittest.IsolatedAsyncioTestCase):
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
        class Channel:
            readyState = "open"
            def __init__(self):
                self.events, self.sent = {}, []
            def on(self, name):
                return lambda fn: self.events.update({name: fn})
            def send(self, msg):
                self.sent.append(msg)
        channel = Channel()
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


class WidgetTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication([])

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
        with tempfile.TemporaryDirectory() as directory, patch("viewer.ctypes.windll") as win:
            view = create_session_widget("remote-control", Viewer, Path(directory), {
                "instanceId": "fixture", "fps": 144,
                "exitShortcut": dict(code="Enter", ctrlKey=True, altKey=True, shiftKey=False, metaKey=False)
            })
            view.send = Mock()
            view.open_widget()
            QTest.qWait(300)
            self.assertEqual(view.mode, "window")
            self.assertGreater(view.width(), 400)
            self.assertTrue(view.pulse.currentTime() > 0)
            self.assertIsNotNone(view.sky.backdrop)
            self.assertFalse(view.sky.animation_region.isEmpty())
            view.session.source = {"width": 640, "height": 360}
            view.publish(av.VideoFrame(640, 360, "yuv420p"))
            QTest.qWait(80)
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
            QTest.qWait(100)
            self.assertTrue(view.isFullScreen())
            win.user32.ClipCursor.assert_not_called()
            view.maximize_window()
            view.set_mode("mini")
            QTest.qWait(250)
            self.assertLessEqual(view.width(), 396)
            self.assertTrue(view.surface.testAttribute(Qt.WA_TransparentForMouseEvents))
            view.hover_at(QPoint(50, 90))
            self.assertTrue(view.bar.isVisible())
            self.assertNotIn(view.full, view.actions)
            self.assertNotIn(view.monitor, view.actions)
            view.maximize_window()
            QTest.qWait(100)
            win.user32.ClipCursor.assert_not_called()
            key = Mock()
            key.nativeVirtualKey.return_value = 65
            key.isAutoRepeat.return_value = False
            key.type.return_value = QEvent.KeyPress
            view.key(key)
            QTest.mouseClick(view.surface, Qt.LeftButton)
            view.send.assert_not_called()
            view.set_mode("bubble")
            QTest.qWait(260)
            self.assertEqual(view.width(), 54)
            self.assertFalse(view.surface.isVisible())
            QTest.mouseClick(view, Qt.LeftButton)
            QTest.qWait(320)
            self.assertEqual(view.mode, "window")
            self.assertTrue(view.surface.isVisible())
            with patch.object(view, "isActiveWindow", return_value=True):
                view.fullscreen()
                QTest.qWait(200)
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
                QTest.qWait(250)
                self.assertFalse(view.locked)
                self.assertFalse(view.isVisible())
                win.user32.ClipCursor.assert_called_with(None)

    def test_large_desktop_keyframe(self):
        async def check():
            peer = RTCPeerConnection(RTCConfiguration(iceServers=[]))
            try:
                video = peer.addTransceiver("video", direction="recvonly")
                description = await offer(peer, 144)
                self.assertEqual(description["fps"], 60)
                self.assertEqual(negotiated_fps(description["sdp"], 144), 144)
                buffer = video.receiver._RTCRtpReceiver__jitter_buffer
                for i in range(176):
                    packet = RtpPacket(sequence_number=i, timestamp=1 if i < 175 else 2)
                    packet._data = b"x"
                    lost, frame = buffer.add(packet)
                    self.assertFalse(lost)
                self.assertEqual(len(frame.data), 175)
            finally:
                await peer.close()
        asyncio.run(check())

    def test_negotiated_rate(self):
        self.assertEqual(negotiated_fps("v=0\r\n", 240), 60)
        self.assertEqual(negotiated_fps("v=0\r\na=x-rabi-desktop-fps:144\r\n", 144), 144)
        self.assertEqual(negotiated_fps("v=0\r\na=x-rabi-desktop-fps:240\r\n", 30), 30)


if __name__ == "__main__":
    unittest.main()
