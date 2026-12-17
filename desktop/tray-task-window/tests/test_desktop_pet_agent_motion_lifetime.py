"""Pet controller disposal must not depend on the next thread running cyclic GC."""
import gc
import os
import threading
import unittest
from unittest.mock import patch
import weakref

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import Qt
from PySide6.QtWidgets import QApplication

from rabiroute_tray.desktop_pet_companion import DesktopPetCompanion
from rabiroute_tray.desktop_pet_controller import DesktopPetController
from rabiroute_tray.desktop_pet_events import DesktopPetEventStream
from rabiroute_tray.desktop_pet_speech import DesktopPetSpeech


class AgentMotionLifetimeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self):
        for owner, name in ((DesktopPetEventStream, "start"), (DesktopPetEventStream, "stop"),
                            (DesktopPetSpeech, "reconnect"), (DesktopPetCompanion, "reconnect"),
                            (DesktopPetController, "_load_binding"), (DesktopPetController, "_load_dialogue")):
            mock = patch.object(owner, name, new=lambda *_: None)
            mock.start()
            self.addCleanup(mock.stop)
        if gc.isenabled():
            gc.disable()
            self.addCleanup(gc.enable)

    def test_no_pending_claim_disposes_on_owner_thread_before_gc(self):
        destroyed = []
        controller = DesktopPetController("http://127.0.0.1:1", "sample", lambda _: None)
        ref = weakref.ref(controller)
        for item in (controller, controller._agent_motion, controller.window, controller.window._bubble):
            item.destroyed.connect(lambda *_: destroyed.append(threading.get_ident()), Qt.DirectConnection)
        del item
        controller.close()
        del controller
        self.assertIsNone(ref())
        self.assertEqual(destroyed, [threading.get_ident()] * 4)

    def test_claim_arriving_after_close_reports_cancellation_once(self):
        queue = []
        reports = []

        def enqueue(operation, completed, **_):
            queue.append((operation, completed))

        with patch("rabiroute_tray.desktop_pet_agent_motion.start_qt_task", new=enqueue):
            controller = DesktopPetController("http://127.0.0.1:1", "sample", lambda _: None)
            ref = weakref.ref(controller)
            controller._agent_motion._post = reports.append
            controller._agent_motion.drain()
            controller.close()
            del controller
            self.assertIsNotNone(ref())
            queue.pop(0)[1](None, {"requestId": "late", "token": "test-claim"})
            self.assertIsNone(ref())
            queue.pop(0)[0]()
            self.assertEqual(queue, [])
            self.assertEqual([(r["requestId"], r["status"]) for r in reports], [("late", "cancelled")])
