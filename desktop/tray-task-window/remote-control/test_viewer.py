"""Run with the installed viewer interpreter. No real controls or cursor confinement."""
import os
import asyncio
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

os.environ["QT_QPA_PLATFORM"] = "offscreen"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import av
from PySide6.QtTest import QTest
from PySide6.QtCore import QEvent, QPoint, Qt
from PySide6.QtWidgets import QApplication
from viewer import Viewer, create_session_widget
from session import negotiated_fps, offer
from aiortc import RTCConfiguration, RTCPeerConnection
from aiortc.rtp import RtpPacket


class WidgetTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication([])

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
            view.session.source = {"width": 640, "height": 360}
            view.publish(av.VideoFrame(640, 360, "yuv420p"))
            QTest.qWait(80)
            self.assertTrue(view.surface.isVisible())
            self.assertFalse(view.bar.isVisible())
            view.hover_at(QPoint(150, 3))
            self.assertTrue(view.bar.isVisible())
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
