from __future__ import annotations

from pathlib import Path
from typing import Any
from PySide6.QtCore import QSize, Qt, QUrl, Signal
from PySide6.QtGui import QDesktopServices, QImageReader, QPixmap, QTextCursor
from PySide6.QtWidgets import (
    QDialog, QFrame, QGridLayout, QHBoxLayout, QLabel, QPlainTextEdit, QPushButton,
    QScrollArea, QStyle, QToolButton, QVBoxLayout, QWidget,
)
from .desktop_adapter import project_app_icon
from .manager_client import ManagerClient
from .qt_async import start_qt_task
from .system_selection import SelectionDeliveryTarget
from .screenshot_target_picker import ScreenshotTargetPicker
from .screenshot_voice import ScreenshotVoiceInput


def default_project_root() -> Path:
    """The checkout root that owns `assets/`, used when no project root was passed in."""
    return Path(__file__).resolve().parents[3]


class ScreenshotComposer(QDialog):
    send_requested = Signal(str, str)
    capture_requested = Signal()

    def __init__(self, image_path: Path, targets: list[SelectionDeliveryTarget], parent: QWidget | None = None,
                 *, manager: ManagerClient | None = None, app_icon=None) -> None:
        super().__init__(parent)
        self.setWindowTitle("发送截图")
        self.setWindowFlag(Qt.WindowType.WindowStaysOnTopHint, True)
        self.setModal(False)
        icon = app_icon if app_icon is not None else project_app_icon(default_project_root())
        if icon is not None and not icon.isNull():
            self.setWindowIcon(icon)
        self._attachments: dict[Path, QWidget] = {}
        self._manager = manager
        self._closed = False
        self._sending = False
        self._delivery_uncertain = False
        self._reconcile_callback = None
        self._preferences_task = None
        self._pending_preferences: dict[str, Any] = {}
        self._preferences_loaded = manager is None
        self._voice_revision = 0
        self._voice = ScreenshotVoiceInput(manager, self) if manager else None
        surface = QFrame(self, objectName="screenshotInput")
        surface.setStyleSheet("""
            QFrame#screenshotInput { background: palette(base); border-radius: 14px; }
            QPlainTextEdit, QScrollArea, QWidget#screenshotAttachments, QWidget#screenshotAttachmentViewport {
                background: transparent; border: none;
            }
            QToolButton#composerAction {
                background: transparent; color: palette(text);
                border: 1px solid transparent; border-radius: 6px; padding: 0 5px;
            }
            QToolButton#composerAction:hover, QToolButton#composerAction:focus {
                background: palette(alternate-base); border-color: palette(mid);
            }
            QToolButton#composerAction:checked {
                background: palette(highlight); color: palette(highlighted-text);
            }
            QToolButton#composerAction:disabled { color: palette(mid); }
            QToolButton#sendScreenshot {
                background: palette(highlight); color: palette(highlighted-text);
                border: 1px solid transparent; border-radius: 16px; font-size: 19px;
            }
            QToolButton#sendScreenshot:hover, QToolButton#sendScreenshot:focus {
                border-color: palette(text);
            }
            QToolButton#sendScreenshot:disabled {
                background: palette(alternate-base); color: palette(mid);
            }
        """)
        input_layout = QVBoxLayout(surface)
        input_layout.setContentsMargins(12, 12, 12, 10)
        input_layout.setSpacing(6)
        self._attachment_strip = QScrollArea()
        self._attachment_strip.viewport().setObjectName("screenshotAttachmentViewport")
        self._attachment_strip.setAccessibleName("截图附件")
        self._attachment_strip.setWidgetResizable(True)
        self._attachment_strip.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self._attachment_strip.setFixedHeight(108)
        attachment_row = QWidget(objectName="screenshotAttachments")
        self._attachment_layout = QHBoxLayout(attachment_row)
        self._attachment_layout.setContentsMargins(0, 0, 0, 0)
        self._attachment_layout.setSpacing(8)
        self._attachment_layout.addStretch()
        self._attachment_strip.setWidget(attachment_row)
        input_layout.addWidget(self._attachment_strip)

        self._target = ScreenshotTargetPicker(self, targets, manager)
        self._target.setMinimumWidth(138)
        self._target.setMaximumWidth(276)
        self._target.setMinimumHeight(30)
        self._text = QPlainTextEdit()
        self._text.setAccessibleName("消息")
        self._text.setPlaceholderText("输入消息…")
        self._text.setMinimumHeight(64)
        input_layout.addWidget(self._text, 1)

        self._capture = QToolButton(text="＋", objectName="composerAction")
        self._capture.setAccessibleName("追加截图")
        self._capture.setToolTip("追加截图")
        self._capture.setFixedSize(32, 32)
        self._capture.clicked.connect(self.capture_requested)
        self._voice_toggle = QToolButton(text="语音输入", checkable=True, objectName="composerAction")
        self._voice_toggle.setEnabled(False)
        self._voice_status = QLabel()
        self._speech_settings = QToolButton(text="语音设置", objectName="composerAction")
        self._speech_settings.setEnabled(manager is not None)
        self._cancel = QToolButton(text="取消", objectName="composerAction")
        self._cancel.clicked.connect(self.reject)
        self._send_button = QToolButton(text="↑", objectName="sendScreenshot")
        self._send_button.setFixedSize(32, 32)
        self._send_button.setAccessibleName("发送")
        self._send_button.setToolTip("发送")
        self._send_button.clicked.connect(self._send)
        tools = QHBoxLayout()
        tools.setSpacing(6)
        tools.addWidget(self._target, 2)
        tools.addWidget(self._capture)
        tools.addStretch(1)
        for button in (self._voice_toggle, self._speech_settings, self._cancel, self._send_button):
            button.setMinimumHeight(30)
            tools.addWidget(button)
        input_layout.addLayout(tools)

        self._error = QLabel()
        self._error.setWordWrap(True)
        self._error.hide()
        self._reconcile = QPushButton("核对原投递")
        self._reconcile.hide()
        layout = QVBoxLayout(self)
        layout.addWidget(surface, 1)
        layout.addWidget(self._voice_status)
        self._voice_status.hide()
        self._voice_status.setWordWrap(True)
        layout.addWidget(self._error)
        layout.addWidget(self._reconcile)
        self.resize(680, 280)
        self.append_attachment(image_path)
        self._text.setFocus()
        self._text.textChanged.connect(self._update_send_button)
        self._target.selection_changed.connect(self._target_selected)
        self._voice_toggle.toggled.connect(self._toggle_voice)
        self._speech_settings.clicked.connect(self._open_speech_settings)
        self.finished.connect(self._finish)
        if self._voice:
            self._voice.text_ready.connect(self._append_transcript)
            self._voice.failed.connect(self._voice_failed)
            self._voice.state_changed.connect(self._voice_state_changed)
        if manager:
            start_qt_task(lambda: (manager.screenshot_preferences(), manager.screenshot_agents()), self._loaded)

    @property
    def image_paths(self) -> tuple[Path, ...]:
        return tuple(self._attachments)

    @property
    def can_add_attachment(self) -> bool:
        return not (self._closed or self._sending or self._delivery_uncertain)

    def append_attachment(self, path: Path) -> None:
        if not self.can_add_attachment or path in self._attachments:
            return
        tile = QWidget()
        tile.setFixedSize(92, 92)
        grid = QGridLayout(tile)
        grid.setContentsMargins(0, 0, 0, 0)
        preview = QLabel("截图")
        preview.setAlignment(Qt.AlignmentFlag.AlignCenter)
        preview.setAccessibleName("截图附件")
        preview.setStyleSheet("background: palette(alternate-base); border-radius: 8px;")
        reader = QImageReader(str(path))
        reader.setScaledSize(reader.size().scaled(QSize(92, 92), Qt.AspectRatioMode.KeepAspectRatio))
        image = reader.read()
        if not image.isNull():
            preview.setPixmap(QPixmap.fromImage(image))
        remove = QToolButton()
        remove.setIcon(self.style().standardIcon(QStyle.StandardPixmap.SP_TitleBarCloseButton))
        remove.setFixedSize(24, 24)
        remove.setAccessibleName("移除截图")
        remove.setToolTip("移除截图")
        remove.clicked.connect(lambda: self._remove_attachment(path))
        grid.addWidget(preview, 0, 0)
        grid.addWidget(remove, 0, 0, Qt.AlignmentFlag.AlignTop | Qt.AlignmentFlag.AlignRight)
        self._attachments[path] = tile
        self._attachment_layout.insertWidget(self._attachment_layout.count() - 1, tile)
        self._attachment_strip.show()
        self._attachment_strip.ensureWidgetVisible(tile, 0, 0)
        self._update_send_button()

    def _remove_attachment(self, path: Path) -> None:
        tile = self._attachments.pop(path)
        self._attachment_layout.removeWidget(tile)
        tile.hide()
        tile.deleteLater()
        self._attachment_strip.setVisible(bool(self._attachments))
        self._update_send_button()

    def _update_send_button(self) -> None:
        self._send_button.setEnabled(
            self.can_add_attachment and bool(self._attachments or self._text.toPlainText().strip())
        )

    def _set_voice_status(self, message: str) -> None:
        self._voice_status.setText(message)
        self._voice_status.setVisible(bool(message))

    @property
    def delivery_selection(self) -> dict[str, str] | None:
        return self._target.selection

    def _loaded(self, _task, result) -> None:
        if self._closed:
            return
        if isinstance(result, Exception):
            self.set_error(f"投递列表或偏好读取失败：{result}")
            return
        preferences, agents = result
        self._preferences_loaded = True
        self._voice_toggle.setEnabled(True)
        if not self._target.load_agents(agents, preferences.get("lastTarget")):
            self.set_error("上次投递目标已不可用，请重新选择。")
        if preferences.get("voiceInputEnabled") is True:
            self._voice_toggle.setChecked(True)

    def _target_selected(self) -> None:
        if not self._delivery_uncertain:
            self.set_error("")
        self._remember_target()

    def _remember_target(self, *_args) -> None:
        selection = self.delivery_selection
        if selection:
            self._save_preferences({"lastTarget": selection})

    def _save_preferences(self, patch: dict[str, Any]) -> None:
        if not self._manager or not self._preferences_loaded:
            return
        self._pending_preferences.update(patch)
        if self._preferences_task is not None:
            return
        saved = dict(self._pending_preferences)
        self._pending_preferences.clear()

        def completed(task, result):
            if self._preferences_task is task:
                self._preferences_task = None
            if isinstance(result, Exception):
                # An uncertain write is inspected, never replayed automatically.
                self.set_error(f"偏好保存未确认：{result}")
                self._pending_preferences.clear()
            elif self._pending_preferences:
                self._save_preferences({})
        self._preferences_task = start_qt_task(lambda: self._manager.save_screenshot_preferences(saved), completed)

    def _toggle_voice(self, enabled: bool) -> None:
        self._voice_revision += 1
        revision = self._voice_revision
        if not enabled:
            if self._voice:
                self._voice.stop()
            self._set_voice_status("")
            self._save_preferences({"voiceInputEnabled": False})
            return
        if not self._manager or not self._voice:
            return
        self._voice_toggle.setEnabled(False)
        self._set_voice_status("检查语音服务…")

        def checked(_task, result):
            if self._closed or revision != self._voice_revision:
                return
            self._voice_toggle.setEnabled(not self._sending)
            if isinstance(result, Exception):
                self._voice_failed(str(result))
                self._open_speech_settings()
                return
            try:
                self._voice.start(result)
                self._save_preferences({"voiceInputEnabled": True})
            except Exception as error:
                self._voice_failed(str(error))
        start_qt_task(self._manager.screenshot_voice_settings, checked)

    def _voice_state_changed(self, revision: int, text: str) -> None:
        if self._voice and self._voice.is_current(revision) and not self._closed and self._voice_toggle.isChecked() and not self._sending:
            self._set_voice_status(text)

    def _voice_failed(self, message: str) -> None:
        if self._closed:
            return
        self._voice_toggle.setChecked(False)
        self._set_voice_status("语音不可用")
        self.set_error(message)

    def _append_transcript(self, revision: int, text: str) -> None:
        if not self._voice or not self._voice.is_current(revision) or self._closed or self._sending or not self._voice_toggle.isChecked():
            return
        cursor = self._text.textCursor()
        cursor.movePosition(QTextCursor.MoveOperation.End)
        cursor.insertText(("\n" if self._text.toPlainText() else "") + text)
        self._text.setTextCursor(cursor)

    def _open_speech_settings(self) -> None:
        if self._manager:
            QDesktopServices.openUrl(QUrl(f"{self._manager.manager_url}/#/speech"))

    def set_error(self, message: str) -> None:
        self._error.setText(message)
        self._error.setVisible(bool(message))

    def set_sending(self, sending: bool) -> None:
        self._sending = sending
        for widget in (self._target, self._text, self._cancel):
            widget.setEnabled(not sending)
        self._voice_toggle.setEnabled(not sending and self._manager is not None and self._preferences_loaded)
        self._capture.setEnabled(self.can_add_attachment)
        self._attachment_strip.setEnabled(self.can_add_attachment)
        self._update_send_button()
        if sending and self._voice:
            self._voice_revision += 1
            self._voice.stop()
            if self._voice_toggle.isChecked():
                self._set_voice_status("语音已暂停，重新开关可继续")

    def set_delivery_uncertain(self, reconcile) -> None:
        self._delivery_uncertain = True
        self.set_sending(False)
        self._reconcile.show()
        if self._reconcile_callback is not None:
            self._reconcile.clicked.disconnect(self._reconcile_callback)
        self._reconcile_callback = reconcile
        self._reconcile.clicked.connect(reconcile)

    def _send(self) -> None:
        if not self._send_button.isEnabled():
            return
        selection = self.delivery_selection
        if not selection:
            self.set_error("请选择投递目标和对应对话。")
            return
        if selection["kind"] == "new" and not selection.get("cwd"):
            self.set_error("请为新会话选择项目目录。")
            return
        self._remember_target()
        thread_id = selection.get("threadId", "")
        key = selection.get("gatewayId") or f"agent:{selection['provider']}:{thread_id}"
        self.send_requested.emit(key, self._text.toPlainText().strip())

    def _finish(self, _result) -> None:
        self._closed = True
        self._voice_revision += 1
        self._target.dismiss()
        if self._voice:
            self._voice.stop()

    def reject(self) -> None:
        if not self._sending:
            super().reject()

    def closeEvent(self, event) -> None:
        if self._sending:
            event.ignore()
            return
        self._finish(0)
        super().closeEvent(event)
