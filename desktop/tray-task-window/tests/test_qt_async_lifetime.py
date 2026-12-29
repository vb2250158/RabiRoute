"""Qt can tear down the UI receiver before the last background call returns."""
from __future__ import annotations

import os
import sys
import threading
import unittest
from unittest.mock import Mock, patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from PySide6.QtCore import QCoreApplication, QEvent, QThreadPool
from PySide6.QtWidgets import QApplication
from shiboken6 import isValid

from rabiroute_tray import qt_async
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

    def test_worker_never_touches_the_disposable_receiver(self):
        ui = threading.get_ident()
        accesses = []

        class AuditedTask(qt_async.QtAsyncTask):
            def __getattribute__(self, name):
                if name == "signals" and threading.get_ident() != ui:
                    accesses.append(name)
                return super().__getattribute__(name)

        callback = Mock()
        with patch.object(qt_async, "QtAsyncTask", AuditedTask):
            task = start_qt_task(lambda: 23, callback, pool=Mock())
        worker = threading.Thread(target=task.run)
        worker.start()
        worker.join()
        callback.assert_not_called()
        self.app.processEvents()
        callback.assert_called_once_with(task, 23)
        self.assertEqual(accesses, [])

    def test_many_pool_results_stay_queued_and_release_once(self):
        pool = QThreadPool()
        pool.setMaxThreadCount(2)
        ui = threading.get_ident()
        seen = []

        def completed(owner, result):
            seen.append((owner, result, threading.get_ident()))

        tasks = [start_qt_task(lambda n=n: n, completed, pool=pool) for n in range(96)]
        self.assertTrue(pool.waitForDone(15_000))
        self.assertEqual(seen, [])
        self.app.processEvents()
        self.assertCountEqual(seen, [(task, n, ui) for n, task in enumerate(tasks)])
        QCoreApplication.sendPostedEvents(None, QEvent.Type.DeferredDelete)
        self.assertTrue(_ACTIVE_QT_TASKS.isdisjoint(tasks))
        self.assertFalse(any(isValid(task.signals) for task in tasks))

    def test_callback_error_releases_task_and_does_not_block_next_result(self):
        failed = Mock(side_effect=ValueError("callback"))
        next_result = Mock()
        bad = start_qt_task(lambda: 1, failed, pool=Mock())
        good = start_qt_task(lambda: 2, next_result, pool=Mock())
        bad.run()
        good.run()
        with patch.object(sys, "excepthook") as report:
            self.app.processEvents()
        report.assert_called_once()
        self.assertIsInstance(report.call_args.args[1], ValueError)
        failed.assert_called_once_with(bad, 1)
        next_result.assert_called_once_with(good, 2)
        self.assertTrue(_ACTIVE_QT_TASKS.isdisjoint((bad, good)))

    def test_exit_discards_pending_and_late_results_without_waiting_for_workers(self):
        queue = qt_async._ResultQueue()
        callback = Mock()
        release = threading.Event()
        with patch.object(qt_async, "_result_queue", return_value=queue):
            pending = start_qt_task(lambda: 1, callback, pool=Mock())
            late = start_qt_task(release.wait, callback, pool=Mock())
        pending.run()
        worker = threading.Thread(target=late.run)
        worker.start()
        try:
            queue.close()
            self.assertNotIn(pending, _ACTIVE_QT_TASKS)
            self.assertIn(late, _ACTIVE_QT_TASKS)
            self.assertIsNone(late.signals._completed_callback)
        finally:
            release.set()
            worker.join()
        self.app.processEvents()
        callback.assert_not_called()
        self.assertNotIn(late, _ACTIVE_QT_TASKS)

    def test_shutdown_work_still_finishes_without_a_late_ui_callback(self):
        queue = qt_async._ResultQueue()
        self.assertEqual(queue.thread(), self.app.thread())
        queue.close()
        pool = QThreadPool()
        persisted = threading.Event()
        callback = Mock()
        with patch.object(qt_async, "_result_queue", return_value=queue):
            task = start_qt_task(persisted.set, callback, pool=pool)
        self.assertTrue(pool.waitForDone(15_000))
        self.assertTrue(persisted.is_set())
        self.app.processEvents()
        callback.assert_not_called()
        self.assertNotIn(task, _ACTIVE_QT_TASKS)
        self.assertIsNone(task.signals._completed_callback)

    def test_exit_keeps_a_queued_runnable_alive_until_the_pool_finishes(self):
        queue = qt_async._ResultQueue()
        pool = QThreadPool()
        pool.setMaxThreadCount(1)
        release = threading.Event()
        done = threading.Event()
        callback = Mock()
        try:
            with patch.object(qt_async, "_result_queue", return_value=queue):
                first = start_qt_task(release.wait, callback, pool=pool)
                second = start_qt_task(done.set, callback, pool=pool)
            queue.close()
            self.assertIn(second, _ACTIVE_QT_TASKS)
            self.assertIsNone(second.signals._completed_callback)
        finally:
            release.set()
            self.assertTrue(pool.waitForDone(15_000))
        self.assertTrue(done.is_set())
        self.assertTrue(_ACTIVE_QT_TASKS.isdisjoint((first, second)))
        self.app.processEvents()
        callback.assert_not_called()

    def test_error_translator_exception_releases_without_a_false_completion(self):
        callback = Mock()
        task = start_qt_task(Mock(side_effect=OSError()), callback, pool=Mock(),
                             on_error=Mock(side_effect=ValueError("translator")))
        with self.assertRaisesRegex(ValueError, "translator"):
            task.run()
        self.app.processEvents()
        self.assertNotIn(task, _ACTIVE_QT_TASKS)
        callback.assert_not_called()

    def test_submission_failure_does_not_leave_a_live_receiver(self):
        before = set(_ACTIVE_QT_TASKS)
        pool = Mock()
        pool.start.side_effect = RuntimeError("pool unavailable")
        with self.assertRaisesRegex(RuntimeError, "pool unavailable"):
            start_qt_task(lambda: 1, Mock(), pool=pool)
        self.assertEqual(_ACTIVE_QT_TASKS, before)
        self.assertIsNone(pool.start.call_args.args[0].signals._completed_callback)

    def test_ui_can_retire_the_receiver_before_the_worker_returns(self):
        posted = threading.Event()
        resume = threading.Event()
        queue = qt_async._result_queue()
        post = queue.post

        def pause_after_post(owner, result):
            post(owner, result)
            posted.set()
            resume.wait()

        callback = Mock()
        task = start_qt_task(lambda: 53, callback, pool=Mock())
        with patch.object(queue, "post", pause_after_post):
            worker = threading.Thread(target=task.run)
            worker.start()
            try:
                self.assertTrue(posted.wait(10))
                self.app.processEvents()
                QCoreApplication.sendPostedEvents(None, QEvent.Type.DeferredDelete)
                callback.assert_called_once_with(task, 53)
                self.assertFalse(isValid(task.signals))
                self.assertTrue(isValid(queue))
                self.assertTrue(worker.is_alive())
            finally:
                resume.set()
                worker.join()
