from __future__ import annotations

import sys
from collections.abc import Callable
from functools import cache
from threading import Lock
from time import monotonic
from typing import Any
from weakref import ref

from PySide6.QtCore import QCoreApplication, QEvent, QObject, QRunnable, QThreadPool, Slot
from shiboken6 import isValid

from .timeout_settings import get_timeout_ms


_ACTIVE_QT_TASKS: set[QtAsyncTask] = set()
_NO_RESULT = object()


class _TaskResult(QEvent):
    TYPE = QEvent.Type(QEvent.registerEventType())

    def __init__(self, task: QtAsyncTask, result: Any) -> None:
        super().__init__(self.TYPE)
        self.task = task
        self.result = result


class _ResultQueue(QObject):
    """One parentless UI target outlives the workers, including late returns at exit."""

    def __init__(self) -> None:
        super().__init__()
        self._lock = Lock()
        self.closed = False
        app = QCoreApplication.instance()
        if app is not None:
            app.aboutToQuit.connect(self.close)
            app.destroyed.connect(self.close)

    def post(self, task: QtAsyncTask, result: Any) -> None:
        # Do not emit from the disposable receiver. The UI can retire it before
        # the publishing worker has returned from the native signal call.
        with self._lock:
            task._worker_done = True
            if task._receiver_done:
                _ACTIVE_QT_TASKS.discard(task)
            elif not self.closed:
                QCoreApplication.postEvent(self, _TaskResult(task, result))

    def retire(self, task: QtAsyncTask) -> None:
        # autoDelete is off. Even an unstarted runnable still belongs to the
        # pool when its UI receiver is destroyed during shutdown.
        with self._lock:
            task._receiver_done = True
            if task._worker_done:
                _ACTIVE_QT_TASKS.discard(task)

    def customEvent(self, event: QEvent) -> None:
        if not isinstance(event, _TaskResult):
            return super().customEvent(event)
        receiver = event.task.signals
        if not self.closed and isValid(receiver):
            try:
                if event.result is _NO_RESULT:
                    receiver.dispose()
                else:
                    receiver._dispatch(event.result)
            except Exception:
                # Preserve the Qt slot exception hook without aborting the next delivery.
                sys.excepthook(*sys.exc_info())

    @Slot()
    def close(self) -> None:
        with self._lock:
            if self.closed:
                return
            self.closed = True
        QCoreApplication.removePostedEvents(self, _TaskResult.TYPE)
        for task in tuple(_ACTIVE_QT_TASKS):
            if task._queue is self:
                task.signals.dispose()


@cache
def _result_queue() -> _ResultQueue:
    return _ResultQueue()


class _TaskReceiver(QObject):
    def __init__(self) -> None:
        super().__init__()
        self._task: QtAsyncTask | None = None
        self._completed_callback: Callable[[QtAsyncTask, Any], None] | None = None

    def bind(self, task: "QtAsyncTask", completed_callback: Callable[["QtAsyncTask", Any], None]) -> None:
        self._task = task
        self._completed_callback = completed_callback
        # A queued result can outlive its receiver when the application closes.
        receiver = ref(self)

        def destroyed() -> None:
            signals = receiver()
            if signals is not None:
                signals._release()

        self.destroyed.connect(destroyed)

    def _release(self) -> None:
        if self._task is not None:
            self._task._queue.retire(self._task)
        self._task = None
        self._completed_callback = None

    def _dispatch(self, result: Any) -> None:
        task = self._task
        completed_callback = self._completed_callback
        if task is None or completed_callback is None:
            return
        try:
            completed_callback(task, result)
        finally:
            self.dispose()

    def dispose(self) -> None:
        self._release()
        if isValid(self):
            self.deleteLater()


class QtAsyncTask(QRunnable):
    """Runs one backend callable and publishes its result on the Qt UI thread."""

    def __init__(
        self,
        operation: Callable[[], Any],
        on_error: Callable[[Exception], Any] | None = None,
    ) -> None:
        super().__init__()
        self.setAutoDelete(False)
        self.operation = operation
        self.on_error = on_error
        self._queue = _result_queue()
        self._worker_done = False
        self._receiver_done = False
        # Keep the existing task.signals lifetime handle for UI callers.
        self.signals = _TaskReceiver()

    @Slot()
    def run(self) -> None:
        result = _NO_RESULT
        try:
            try:
                result = self.operation()
            except Exception as error:
                result = self.on_error(error) if self.on_error is not None else error
        finally:
            self._queue.post(self, result)


def start_qt_task(
    operation: Callable[[], Any],
    completed_callback: Callable[[QtAsyncTask, Any], None],
    *,
    on_error: Callable[[Exception], Any] | None = None,
    started_callback: Callable[[QtAsyncTask], None] | None = None,
    pool: QThreadPool | None = None,
) -> QtAsyncTask:
    task = QtAsyncTask(operation, on_error)
    task.signals.bind(task, completed_callback)
    _ACTIVE_QT_TASKS.add(task)
    try:
        if started_callback is not None:
            started_callback(task)
        if task._queue.closed:
            task.signals.dispose()
        (pool if pool is not None else QThreadPool.globalInstance()).start(task)
    except BaseException:
        task.signals.dispose()
        _ACTIVE_QT_TASKS.discard(task)
        raise
    return task


def wait_for_qt_tasks(timeout_ms: int = 5_000, *, extra_pool: QThreadPool | None = None) -> bool:
    remaining = get_timeout_ms("desktop.qt.stop", timeout_ms)
    if extra_pool is not None:
        started = monotonic()
        if not extra_pool.waitForDone(remaining):
            return False
        remaining = max(0, remaining - int((monotonic() - started) * 1000))
    return QThreadPool.globalInstance().waitForDone(remaining)
