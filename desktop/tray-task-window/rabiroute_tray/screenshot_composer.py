from __future__ import annotations

from pathlib import Path
from typing import Any
from PySide6.QtCore import QRect, QRectF, QSize, Qt, QUrl, Signal
from PySide6.QtGui import (
    QCursor, QDesktopServices, QGuiApplication, QImageReader, QKeySequence, QPainter,
    QPainterPath, QPalette, QPen, QPixmap, QShortcut, QTextCursor,
)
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

_PREVIEW_SIZE = 92
_IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"}


def default_project_root() -> Path:
    """The checkout root that owns `assets/`, used when no project root was passed in."""
    return Path(__file__).resolve().parents[3]


class SendButton(QToolButton):
    def paintEvent(self, event) -> None:
        with QPainter(self) as painter:
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            palette = self.palette()
            group = QPalette.ColorGroup.Active
            if self.isEnabled():
                background = palette.color(group, QPalette.ColorRole.Highlight)
                foreground = palette.color(group, QPalette.ColorRole.HighlightedText)
            else:
                background = palette.color(group, QPalette.ColorRole.AlternateBase)
                foreground = palette.color(group, QPalette.ColorRole.Mid)
            painter.setBrush(background)
            painter.setPen(Qt.PenStyle.NoPen)
            bounds = QRectF(self.rect()).adjusted(1, 1, -1, -1)
            painter.drawRoundedRect(bounds, 12, 12)
            if self.isEnabled() and (self.underMouse() or self.hasFocus() or self.isDown()):
                painter.setBrush(Qt.BrushStyle.NoBrush)
                painter.setPen(QPen(foreground, 2 if self.isDown() else 1,
                                    Qt.PenStyle.DashLine if self.hasFocus() else Qt.PenStyle.SolidLine))
                painter.drawRoundedRect(bounds.adjusted(2, 2, -2, -2), 10, 10)
            painter.translate(self.width() / 2, self.height() / 2)
            painter.setPen(QPen(foreground, 2, Qt.PenStyle.SolidLine,
                                Qt.PenCapStyle.RoundCap, Qt.PenJoinStyle.RoundJoin))
            arrow = QPainterPath()
            arrow.moveTo(-6, -1)
            arrow.lineTo(0, -7)
            arrow.lineTo(6, -1)
            arrow.moveTo(0, -7)
            arrow.lineTo(0, 7)
            painter.drawPath(arrow)


class ScreenshotComposer(QDialog):
    send_requested = Signal(str, str)
    capture_requested = Signal()

    def __init__(self, image_path: Path | None, targets: list[SelectionDeliveryTarget], parent: QWidget | None = None,
                 *, manager: ManagerClient | None = None, app_icon=None, completion=None) -> None:
        super().__init__(parent)
        self.setWindowTitle("投递至 Agent")
        self.setWindowFlag(Qt.WindowType.FramelessWindowHint, True)
        self.setWindowFlag(Qt.WindowType.WindowStaysOnTopHint, True)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
        self.setAcceptDrops(True)
        self.setModal(False)
        icon = app_icon if app_icon is not None else project_app_icon(default_project_root())
        if icon is not None and not icon.isNull():
            self.setWindowIcon(icon)
        self._attachments: dict[Path, tuple[QWidget, str]] = {}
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
            QFrame#screenshotInput { background: palette(base); border-radius: 16px; }
            QFrame#screenshotInput[dropActive="true"] { border: 1px solid palette(highlight); }
            QLabel#composerTitle { color: palette(text); font-size: 15px; font-weight: 600; }
            QPlainTextEdit, QScrollArea, QWidget#screenshotAttachments, QWidget#screenshotAttachmentViewport {
                background: transparent; border: none;
            }
            QToolButton#composerAction, QToolButton#composerRemove {
                background: transparent; color: palette(text);
                border: 1px solid transparent; border-radius: 6px; padding: 0 5px;
            }
            QToolButton#composerAction:hover:enabled {
                background: palette(alternate-base); border-color: palette(highlight);
            }
            QToolButton#composerAction:focus, QToolButton#composerRemove:focus {
                border: 1px dashed palette(highlight);
            }
            QToolButton#composerRemove {
                background: palette(base); border-color: palette(mid);
                font-size: 16px; padding: 0;
            }
            QToolButton#composerAction:checked,
            QToolButton#composerAction[composerClose="true"]:hover:enabled,
            QToolButton#composerRemove:hover:enabled {
                background: palette(highlight); color: palette(highlighted-text);
            }
            QToolButton#composerAction:pressed, QToolButton#composerRemove:pressed {
                border: 2px solid palette(text);
            }
            QToolButton#composerAction:disabled, QToolButton#composerRemove:disabled {
                color: palette(mid); border-color: transparent;
            }
            QToolButton#composerAction[composerClose="true"] { font-size: 20px; padding: 0; }
            QLabel#composerSendStatus { color: palette(text); font-size: 12px; }
        """)
        self._surface = surface
        surface.setProperty("dropActive", False)
        input_layout = QVBoxLayout(surface)
        input_layout.setContentsMargins(16, 12, 16, 12)
        input_layout.setSpacing(8)
        title = QLabel(self.windowTitle(), objectName="composerTitle")
        self._close = QToolButton(text="×", objectName="composerAction")
        self._close.setProperty("composerClose", True)
        self._close.setFixedSize(28, 28)
        self._close.setAccessibleName("关闭")
        self._close.setToolTip("关闭 (Esc)")
        self._close.setCursor(Qt.CursorShape.PointingHandCursor)
        self._close.clicked.connect(self.reject)
        header = QHBoxLayout()
        header.addWidget(title)
        header.addStretch()
        header.addWidget(self._close)
        input_layout.addLayout(header)
        self._attachment_strip = QScrollArea()
        self._attachment_strip.viewport().setObjectName("screenshotAttachmentViewport")
        self._attachment_strip.setAccessibleName("截图附件")
        self._attachment_strip.setWidgetResizable(True)
        self._attachment_strip.setFrameShape(QFrame.Shape.NoFrame)
        self._attachment_strip.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        scrollbar = self._attachment_strip.horizontalScrollBar()
        self._attachment_strip.setFixedHeight(_PREVIEW_SIZE + scrollbar.sizeHint().height() + 2)
        self._reveal_attachment = False
        scrollbar.rangeChanged.connect(self._show_latest_attachment)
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
        self._text.setAcceptDrops(False)
        self._text.viewport().setAcceptDrops(False)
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
        self._send_button = SendButton()
        self._send_button.setFixedSize(36, 36)
        self._send_button.setAttribute(Qt.WidgetAttribute.WA_Hover)
        self._send_button.setCursor(Qt.CursorShape.PointingHandCursor)
        self._send_button.setAccessibleName("发送")
        self._send_button.setToolTip("发送（Ctrl+Enter）")
        self._send_button.clicked.connect(self._send)
        send_shortcut = QShortcut(self._text)
        send_shortcut.setKeys([QKeySequence("Ctrl+Return"), QKeySequence("Ctrl+Enter")])
        send_shortcut.setContext(Qt.ShortcutContext.WidgetWithChildrenShortcut)
        send_shortcut.setAutoRepeat(False)
        send_shortcut.activated.connect(self._send)
        tools = QHBoxLayout()
        tools.setSpacing(6)
        tools.addWidget(self._target, 2)
        tools.addWidget(self._capture)
        tools.addStretch(1)
        for button in (self._voice_toggle, self._speech_settings):
            button.setMinimumHeight(30)
            tools.addWidget(button)
        for button in (self._capture, self._voice_toggle, self._speech_settings):
            button.setCursor(Qt.CursorShape.PointingHandCursor)
        tools.addSpacing(8)
        self._send_status = QLabel("正在投递…", objectName="composerSendStatus")
        self._send_status.hide()
        tools.addWidget(self._send_status)
        tools.addWidget(self._send_button)
        input_layout.addLayout(tools)

        self._error = QLabel()
        self._error.setWordWrap(True)
        self._error.hide()
        self._reconcile = QPushButton("核对原投递")
        self._reconcile.hide()
        input_layout.insertWidget(input_layout.count() - 1, self._voice_status)
        input_layout.insertWidget(input_layout.count() - 1, self._error)
        input_layout.insertWidget(input_layout.count() - 1, self._reconcile, 0, Qt.AlignmentFlag.AlignLeft)
        self._voice_status.hide()
        self._voice_status.setWordWrap(True)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.addWidget(surface, 1)
        if completion is not None:
            self._target.select_completion(completion)
        self._attachment_strip.setVisible(image_path is not None)
        self.resize(664, 246 if image_path is not None else 156)
        screen = QGuiApplication.screenAt(QCursor.pos()) or self.screen()
        if screen:
            self.move(screen.availableGeometry().center() - self.rect().center())
        if image_path is not None:
            self.append_attachment(image_path)
        self._update_send_button()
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
        return tuple(path for path, kind in self.attachments if kind == "image")

    @property
    def attachments(self) -> tuple[tuple[Path, str], ...]:
        return tuple((path, kind) for path, (_, kind) in self._attachments.items())

    @property
    def can_add_attachment(self) -> bool:
        return not (self._closed or self._sending or self._delivery_uncertain)

    def append_attachment(self, path: Path, *, screenshot: bool = True) -> None:
        if not self.can_add_attachment or path in self._attachments:
            return
        reader = QImageReader(str(path))
        is_image = screenshot or (path.suffix.lower() in _IMAGE_EXTENSIONS and reader.canRead())
        kind = "image" if is_image else "file"
        tile = QWidget()
        tile.setFixedSize(_PREVIEW_SIZE, _PREVIEW_SIZE)
        grid = QGridLayout(tile)
        grid.setContentsMargins(0, 0, 0, 0)
        preview = QLabel()
        preview.setAlignment(Qt.AlignmentFlag.AlignCenter)
        preview.setAccessibleName(path.name)
        preview.setToolTip(path.name)
        preview.setStyleSheet("background: palette(alternate-base); border-radius: 8px;")
        if is_image:
            size = reader.size()
            side = min(size.width(), size.height())
            if side > 0:
                reader.setClipRect(QRect((size.width() - side) // 2, (size.height() - side) // 2, side, side))
                reader.setScaledSize(QSize(_PREVIEW_SIZE, _PREVIEW_SIZE))
                image = reader.read()
                if not image.isNull():
                    pixmap = QPixmap(_PREVIEW_SIZE, _PREVIEW_SIZE)
                    pixmap.fill(Qt.GlobalColor.transparent)
                    with QPainter(pixmap) as painter:
                        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
                        rounded = QPainterPath()
                        rounded.addRoundedRect(QRectF(pixmap.rect()), 8, 8)
                        painter.setClipPath(rounded)
                        painter.drawImage(pixmap.rect(), image)
                    preview.setPixmap(pixmap)
        else:
            file_layout = QVBoxLayout(preview)
            file_layout.setContentsMargins(6, 14, 6, 6)
            file_icon = QLabel()
            file_icon.setAlignment(Qt.AlignmentFlag.AlignCenter)
            file_icon.setPixmap(self.style().standardIcon(QStyle.StandardPixmap.SP_FileIcon).pixmap(24, 24))
            name = QLabel()
            name.setAlignment(Qt.AlignmentFlag.AlignCenter)
            name.setTextFormat(Qt.TextFormat.PlainText)
            name.setText(name.fontMetrics().elidedText(path.name, Qt.TextElideMode.ElideMiddle, _PREVIEW_SIZE - 12))
            file_layout.addWidget(file_icon)
            file_layout.addWidget(name)
        remove = QToolButton(text="×", objectName="composerRemove")
        remove.setFixedSize(24, 24)
        remove.setCursor(Qt.CursorShape.PointingHandCursor)
        remove.setAccessibleName(f"移除 {path.name}")
        remove.setToolTip("移除附件")
        remove.clicked.connect(self._remove_clicked_attachment)
        grid.addWidget(preview, 0, 0)
        grid.addWidget(remove, 0, 0, Qt.AlignmentFlag.AlignTop | Qt.AlignmentFlag.AlignRight)
        self._attachments[path] = (tile, kind)
        self._reveal_attachment = True
        self._attachment_layout.insertWidget(self._attachment_layout.count() - 1, tile)
        self._attachment_strip.show()
        self._update_send_button()

    def _show_latest_attachment(self, minimum: int, maximum: int) -> None:
        if self._reveal_attachment and maximum > minimum:
            self._reveal_attachment = False
            self._attachment_strip.horizontalScrollBar().setValue(maximum)

    def _remove_clicked_attachment(self) -> None:
        tile = self.sender().parentWidget()
        for path, (candidate, _) in self._attachments.items():
            if candidate is tile:
                self._remove_attachment(path)
                return

    def _remove_attachment(self, path: Path) -> None:
        tile, _ = self._attachments.pop(path)
        focus = self.focusWidget()
        if focus and tile.isAncestorOf(focus):
            self._text.setFocus()
        self._attachment_layout.removeWidget(tile)
        tile.hide()
        tile.deleteLater()
        self._attachment_strip.setVisible(bool(self._attachments))
        self._update_send_button()

    def _update_send_button(self) -> None:
        self._send_button.setEnabled(
            self.can_add_attachment and bool(self._attachments or self._text.toPlainText().strip())
        )

    def _set_drop_indicator(self, active: bool) -> None:
        self._surface.setProperty("dropActive", active)
        self._surface.style().unpolish(self._surface)
        self._surface.style().polish(self._surface)
        self._surface.update()

    def dragEnterEvent(self, event) -> None:
        if (self.can_add_attachment and event.possibleActions() & Qt.DropAction.CopyAction
                and any(url.isLocalFile() for url in event.mimeData().urls())):
            self._set_drop_indicator(True)
            event.setDropAction(Qt.DropAction.CopyAction)
            event.accept()

    def dragLeaveEvent(self, event) -> None:
        self._set_drop_indicator(False)
        super().dragLeaveEvent(event)

    def dropEvent(self, event) -> None:
        self._set_drop_indicator(False)
        if not self.can_add_attachment or not event.possibleActions() & Qt.DropAction.CopyAction:
            return
        unavailable = []
        for url in event.mimeData().urls():
            if not url.isLocalFile():
                continue
            path = Path(url.toLocalFile())
            if path.is_file():
                self.append_attachment(path, screenshot=False)
            else:
                unavailable.append(path.name)
        if unavailable:
            self.set_error(f"无法添加这些文件：{', '.join(unavailable)}")
        event.setDropAction(Qt.DropAction.CopyAction)
        event.accept()

    def mousePressEvent(self, event) -> None:
        window = self.windowHandle()
        if event.button() == Qt.MouseButton.LeftButton and window and window.startSystemMove():
            event.accept()
            return
        super().mousePressEvent(event)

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
        self._text.setFocus()

    def _remember_target(self, *_args) -> None:
        selection = self.delivery_selection
        if selection and "sourceId" not in selection:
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
        was_sending = self._sending
        self._sending = sending
        for widget in (self._target, self._text, self._close):
            widget.setEnabled(not sending)
        self._voice_toggle.setEnabled(not sending and self._manager is not None and self._preferences_loaded)
        self._capture.setEnabled(self.can_add_attachment)
        self._attachment_strip.setEnabled(self.can_add_attachment)
        self._send_status.setVisible(sending)
        self._update_send_button()
        if was_sending and not sending and self.isVisible() and not self._delivery_uncertain:
            self._text.setFocus()
        if sending and self._voice:
            self._voice_revision += 1
            self._voice.stop()
            if self._voice_toggle.isChecked():
                self._set_voice_status("语音已暂停，重新开关可继续")

    def set_delivery_uncertain(self, reconcile) -> None:
        self._delivery_uncertain = reconcile is not None
        self.set_sending(False)
        self._reconcile.setVisible(self._delivery_uncertain)
        if self._reconcile_callback is not None:
            self._reconcile.clicked.disconnect(self._reconcile_callback)
        self._reconcile_callback = reconcile
        if reconcile is not None:
            self._reconcile.clicked.connect(reconcile)

    def _send(self) -> None:
        if not self.can_add_attachment:
            return
        text = self._text.toPlainText().strip()
        if not (self._attachments or text):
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
        self.send_requested.emit(key, text)

    def _finish(self, _result) -> None:
        self._closed = True
        self._voice_revision += 1
        self._target.dismiss()
        if self._voice:
            self._voice.stop()

    def reject(self) -> None:
        if not self._sending:
            super().reject()

    def showEvent(self, event) -> None:
        super().showEvent(event)
        if self.can_add_attachment:
            self._text.setFocus()

    def closeEvent(self, event) -> None:
        if self._sending:
            event.ignore()
            return
        self._finish(0)
        super().closeEvent(event)
