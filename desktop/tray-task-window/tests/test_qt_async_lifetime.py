"""Qt can tear down the UI receiver before the last background call returns."""
from __future__ import annotations

import os
import threading
import unittest
from unittest.mock import Mock

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from PySide6.QtCore import QCoreApplication, QEvent
from PySide6.QtWidgets import QApplication
from shiboken6 import isValid

from rabiroute_tray.qt_async import _ACTIVE_QT_TASKS, start_qt_task


class QtAsyncLifetimeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    @staticmethod
    def delete_receiver(task):
        signals = task.signals
        signals.deleteLater()
        QCoreApplication.sendPostedEvents(signals, QEvent.Type.DeferredDelete)

    def test_late_result_after_receiver_deletion_releases_ownership(self):
        operation = Mock(return_value="saved")
        callback = Mock()
        pool = Mock()
        task = start_qt_task(operation, callback, pool=pool)
        self.addCleanup(_ACTIVE_QT_TASKS.discard, task)
        pool.start.assert_called_once_with(task)
        started = threading.Event()
        finish = threading.Event()
        errors = []

        def read():
            started.set()
            finish.wait()
            return operation()

        task.operation = read

        def worker():
            try:
                task.run()
            except Exception as error:
                errors.append(error)

        thread = threading.Thread(target=worker)
        thread.start()
        try:
            started.wait()
            self.delete_receiver(task)
            self.assertFalse(isValid(task.signals))
        finally:
            finish.set()
            thread.join()
        self.assertEqual(errors, [])
        operation.assert_called_once_with()
        callback.assert_not_called()
        self.assertNotIn(task, _ACTIVE_QT_TASKS)
        self.assertIsNone(task.signals._completed_callback)

    def test_receiver_deleted_while_result_is_queued(self):
        callback = Mock()
        task = start_qt_task(lambda: 12, callback, pool=Mock())
        self.addCleanup(_ACTIVE_QT_TASKS.discard, task)
        task.run()
        callback.assert_not_called()
        self.delete_receiver(task)
        self.app.processEvents()
        callback.assert_not_called()
        self.assertNotIn(task, _ACTIVE_QT_TASKS)
        self.assertIsNone(task.signals._completed_callback)

    def test_normal_and_translated_error_results_dispatch_once_on_the_ui_thread(self):
        ui = threading.get_ident()
        for fail in (False, True):
            with self.subTest(fail=fail):
                seen = []

                def operation():
                    if fail:
                        raise ValueError("unavailable")
                    return 12

                def completed(owner, result):
                    seen.append((owner, result, threading.get_ident()))

                task = start_qt_task(operation, completed, on_error=str, pool=Mock())
                self.addCleanup(_ACTIVE_QT_TASKS.discard, task)
                thread = threading.Thread(target=task.run)
                thread.start()
                thread.join()
                self.assertEqual(seen, [])
                self.assertIn(task, _ACTIVE_QT_TASKS)
                self.app.processEvents()
                self.assertEqual(seen, [(task, "unavailable" if fail else 12, ui)])
                self.assertNotIn(task, _ACTIVE_QT_TASKS)
                self.assertIsNone(task.signals._completed_callback)
                QCoreApplication.sendPostedEvents(None, QEvent.Type.DeferredDelete)
                self.assertFalse(isValid(task.signals))
