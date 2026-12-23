"""Windows desktop viewer. A single queued notification owns the newest decoded frame."""
import asyncio
import ctypes
from ctypes import wintypes
import base64
import json
import sys
import threading
import time

from pathlib import Path
from uuid import UUID

from PySide6.QtCore import QPointF, Qt, Signal, QSize, QTimer, QEvent, Slot, QRectF, QRect, QPoint, QVariantAnimation, QEasingCurve
from PySide6.QtCore import QCoreApplication, QFileSystemWatcher, QObject, QThreadPool
from PySide6.QtGui import QPlatformSurfaceEvent
from PySide6.QtGui import QImage, QPainter, QCursor, QPainterPath, QIcon, QRegion, QSurfaceFormat, QPixmap, QTextCursor
from PySide6.QtWidgets import QApplication, QWidget, QAbstractButton, QMenu, QLabel, QPushButton, QTextEdit
from rabiroute_tray.desktop_widgets import create_session_widget
from rabiroute_tray.widget_style import (DesktopSurface, WidgetColors, ACTION_SIZE, APPEAR_MS, EXIT_MS, PRESS_MS,
                                          stroke, tint, widget_text, mix)
from rabiroute_tray.theme import apply_menu_theme_for_application, apply_rabi_application_theme
from rabiroute_tray.themes import register_custom_theme
from desktop_theme_file import read_desktop_theme
from session import ControlEnded, InputFailure, MacPermissionError, Session, RATES, auto_rate
from starlight import SCENE, Starlight, artwork_path
from window_layout import MINIMUM, ResizeFrame, WindowLayout
from av.video.reformatter import VideoReformatter


VIEWER_APP_ID = "RabiRoute.Desktop.RemoteControl"


def viewer_icon():
    return QIcon(str(artwork_path("rabiroute-icon.ico")))


def set_taskbar_icon(hwnd, icon_path):
    """Set the Windows taskbar group icon. None clears the two properties before HWND destruction."""
    iid = UUID("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99").bytes_le  # IPropertyStore
    fmt = UUID("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3").bytes_le  # System.AppUserModel
    ptr = ctypes.c_void_p
    store = ptr()
    shell = ctypes.OleDLL("shell32")
    shell.SHGetPropertyStoreForWindow(wintypes.HWND(hwnd), iid, ctypes.byref(store))
    if not store.value:
        raise OSError("Windows did not provide a window property store")
    table = ctypes.cast(store, ctypes.POINTER(ctypes.POINTER(ptr))).contents
    release = ctypes.WINFUNCTYPE(wintypes.ULONG, ptr)(table[2])
    try:
        set_value = ctypes.WINFUNCTYPE(ctypes.HRESULT, ptr, ptr, ptr)(table[6])

        # PROPVARIANT holds VT_LPWSTR or VT_EMPTY and two pointer-sized words.
        class Property(ctypes.Structure):
            _fields_ = [("vt", wintypes.WORD), ("reserved", wintypes.WORD * 3),
                        ("text", wintypes.LPWSTR), ("unused", ptr)]

        # RelaunchIconResource precedes ID. Do not register any command or connection data.
        values = ((3, f"{icon_path},0"), (5, VIEWER_APP_ID)) if icon_path else ((5, None), (3, None))
        for pid, text in values:
            key = fmt + pid.to_bytes(4, "little")
            value = Property(vt=31, text=text) if text else Property()
            set_value(store, key, ctypes.byref(value))
    finally:
        release(store)


class ViewerTaskbarIcon(QObject):
    """Only install on the standalone viewer, before the first show."""
    def __init__(self, view):
        super().__init__(view)
        self.hwnd = None
        view.installEventFilter(self)

    def eventFilter(self, view, event):
        if event.type() == QEvent.PlatformSurface:
            try:
                if event.surfaceEventType() == QPlatformSurfaceEvent.SurfaceCreated:
                    self.hwnd = int(view.winId())
                    set_taskbar_icon(self.hwnd, artwork_path("rabiroute-icon.ico"))
                elif event.surfaceEventType() == QPlatformSurfaceEvent.SurfaceAboutToBeDestroyed and self.hwnd:
                    hwnd, self.hwnd = self.hwnd, None
                    set_taskbar_icon(hwnd, None)
            except (OSError, AttributeError, ctypes.ArgumentError) as error:
                print(f"[RabiRoute] Could not update taskbar icon: {error}", file=sys.stderr)
        return False


class ViewerTheme(QObject):
    """Follow the desktop for the window lifetime, independent of a control lease or retry."""
    loaded = Signal(int, object)

    def __init__(self, view, directory):
        super().__init__(view)
        self.path = directory / "settings.json"
        self.closed = self.reading = self.local = False
        self.revision = 0
        self.current = ("system", None)
        self.watcher = QFileSystemWatcher(self)
        self.debounce = QTimer(self, interval=60, singleShot=True)
        self.debounce.timeout.connect(self.load)
        self.watcher.directoryChanged.connect(self.changed)
        self.watcher.fileChanged.connect(self.changed)
        self.loaded.connect(self.accept, Qt.QueuedConnection)
        app = QApplication.instance()
        app.styleHints().colorSchemeChanged.connect(self.system_changed)
        app.aboutToQuit.connect(self.stop)
        self.load()

    @Slot()
    def changed(self):
        if not self.closed:
            self.revision += 1
            self.debounce.start()

    def load(self):
        if self.closed or self.reading:
            return
        # An atomic save removes the file watch. Watch the directory as well, and its
        # parent while the directory is missing. No timer runs between writes.
        watched = self.watcher.files() + self.watcher.directories()
        directory = self.path.parent
        if str(directory) not in watched and not self.watcher.addPath(str(directory)):
            if str(directory.parent) not in watched:
                self.watcher.addPath(str(directory.parent))
        elif str(directory.parent) in watched:
            self.watcher.removePath(str(directory.parent))
        if str(self.path) not in watched:
            self.watcher.addPath(str(self.path))
        self.reading = True
        revision = self.revision

        def read():
            result = read_desktop_theme(self.path)
            if not self.closed:
                self.loaded.emit(revision, result)

        QThreadPool.globalInstance().start(read)

    @Slot(int, object)
    def accept(self, revision, theme):
        self.reading = False
        if self.closed:
            return
        if revision != self.revision:
            if not self.debounce.isActive():
                self.load()
            return
        if theme is not None:
            self.local = True
        if self.local:
            self.select(theme or ("system", None))

    def select(self, theme):
        if not self.closed and theme != self.current:
            self.current = theme
            self.parent().apply_theme(*theme)

    @Slot()
    def system_changed(self):
        if not self.closed and self.current[0] == "system":
            self.parent().apply_theme(*self.current)

    @Slot()
    def stop(self):
        if self.closed:
            return
        self.closed = True
        self.debounce.stop()
        paths = self.watcher.files() + self.watcher.directories()
        if paths:
            self.watcher.removePaths(paths)
        QApplication.instance().styleHints().colorSchemeChanged.disconnect(self.system_changed)


class Action(QAbstractButton):
    def __init__(self, owner, label, icon, handler):
        super().__init__(owner.bar)
        self.owner = owner
        self.icon = icon
        self.setAccessibleName(label)
        self.setToolTip(label)
        self.setCursor(Qt.PointingHandCursor)
        self.setFocusPolicy(Qt.NoFocus)
        self.setFixedSize(ACTION_SIZE + 4, ACTION_SIZE + 4)
        self.clicked.connect(handler)
        self.feedback = QVariantAnimation(self, duration=PRESS_MS, startValue=1., endValue=0.)
        self.feedback.valueChanged.connect(self.update)
        self.pressed.connect(self.feedback.start)

    def paintEvent(self, event):
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        c = self.owner.colors
        p.translate(self.rect().center() + QPoint(1, 1))
        active = self.isChecked() or self.underMouse()
        if active or self.feedback.state() == QVariantAnimation.Running:
            p.setPen(Qt.NoPen)
            p.setBrush(tint(c.accent if self.isChecked() else c.text, .12 + .11 * self.feedback.currentValue()))
            p.drawEllipse(QPoint(), 15, 15)
        p.setPen(stroke(c.accent if self.isChecked() else c.text, 1.25))
        p.setBrush(Qt.NoBrush)
        if self.icon == "pause":
            if self.isChecked():
                p.drawPolygon([QPoint(-4, -6), QPoint(5, 0), QPoint(-4, 6)])
            else:
                for x in (-3, 3):
                    p.drawLine(x, -5, x, 5)
        elif self.icon == "bubble":
            p.drawEllipse(QPoint(), 6, 6)
            p.drawEllipse(QPoint(), 1, 1)
        elif self.icon == "monitors":
            p.drawRoundedRect(QRectF(-7, -6, 14, 10), 1.8, 1.8)
            p.drawLine(0, 4, 0, 7)
            p.drawLine(-4, 7, 4, 7)
        elif self.icon == "mini":
            p.drawRoundedRect(QRectF(-7, -5, 14, 10), 1.5, 1.5)
            p.fillRect(QRectF(0, 0, 5, 3), c.text)
        elif self.icon == "min":
            p.drawLine(-5, 4, 5, 4)
        elif self.icon == "max":
            if self.owner.maximized:
                p.drawRoundedRect(QRectF(-3, -6, 9, 9), 1, 1)
                p.setBrush(c.surface)
                p.drawRoundedRect(QRectF(-6, -3, 9, 9), 1, 1)
            else:
                p.drawRoundedRect(QRectF(-5.5, -5.5, 11, 11), 1, 1)
        elif self.icon == "full":
            for _ in range(4):
                p.drawLine(-6, -6, -6, -2)
                p.drawLine(-6, -6, -2, -6)
                p.rotate(90)
        else:
            p.drawLine(-5, -5, 5, 5)
            p.drawLine(-5, 5, 5, -5)
        p.end()

KEYS = {8: "Backspace", 9: "Tab", 13: "Enter", 16: "Shift", 17: "Control", 18: "Alt", 27: "Escape",
        32: "Space", 33: "PageUp", 34: "PageDown", 35: "End", 36: "Home", 37: "ArrowLeft", 38: "ArrowUp",
        39: "ArrowRight", 40: "ArrowDown", 46: "Delete", 91: "Meta", 92: "Meta", 186: "Semicolon",
        187: "Equal", 188: "Comma", 189: "Minus", 190: "Period", 191: "Slash", 192: "Backquote",
        219: "BracketLeft", 220: "Backslash", 221: "BracketRight", 222: "Quote",
        **{i: "Key" + chr(i) for i in range(65, 91)}, **{i: "Digit" + chr(i) for i in range(48, 58)},
        **{i: "F" + str(i - 111) for i in range(112, 136)}}
NAMES = {"Control": "Ctrl", "Meta": "Win", "Backquote": "OEM3", "Minus": "OEM_MINUS", "Equal": "OEM_PLUS",
         "BracketLeft": "OEM4", "BracketRight": "OEM6", "Backslash": "OEM5", "Semicolon": "OEM1",
         "Quote": "OEM7", "Comma": "OEM_COMMA", "Period": "OEM_PERIOD", "Slash": "OEM2"}
BUTTONS = {Qt.LeftButton: "left", Qt.RightButton: "right", Qt.MiddleButton: "middle"}


class Surface(QWidget):
    def __init__(self, owner):
        super().__init__(owner)
        self.owner = owner
        self.setMouseTracking(True)
        self.setFocusPolicy(Qt.StrongFocus)
        self.setAttribute(Qt.WA_OpaquePaintEvent)
        self.image = None
        self.paints = 0
        self.new_frame = False
        self.last_drag_point = None
        self.converter = VideoReformatter()
        self.layer = None
        if QApplication.platformName() == "windows":
            try:
                from video_layer import VideoLayer
                self.layer = VideoLayer(self)
            except (ImportError, OSError, RuntimeError, ValueError):
                # The CPU path is also used for legacy snapshots and unsupported layouts.
                pass

    def resizeEvent(self, event):
        if self.layer:
            self.layer.setGeometry(self.rect())
        super().resizeEvent(event)

    def display_frame(self, frame):
        self.image = frame
        self.new_frame = True
        if self.isVisible():
            self.present_image()

    def showEvent(self, event):
        super().showEvent(event)
        # The first frame can arrive while connecting or switching window modes.
        if self.image is not None:
            self.present_image()

    def present_image(self):
        if self.layer:
            if not isinstance(self.image, str) and self.layer.present(self.image):
                return
            self.layer.hide()
        self.update()

    def paintEvent(self, event):
        if self.layer and self.layer.isVisible():
            return
        p = QPainter(self)
        p.fillRect(self.rect(), Qt.black)
        if self.image is not None:
            frame = self.image
            if isinstance(frame, str):
                image = QImage.fromData(base64.b64decode(frame))
            else:
                # Convert only the latest visible frame. Keep the AV plane alive through drawImage.
                scale = min(1., self.devicePixelRatioF()*min(self.width()/frame.width, self.height()/frame.height))
                pixels = self.converter.reformat(frame, width=max(2, round(frame.width*scale)),
                                                  height=max(2, round(frame.height*scale)),
                                                  format="bgra", interpolation="FAST_BILINEAR")
                plane = pixels.planes[0]
                image = QImage(plane, pixels.width, pixels.height, plane.line_size, QImage.Format_RGB32)
            box = QRect(QPoint(), image.size().scaled(self.size(), Qt.KeepAspectRatio))
            box.moveCenter(self.rect().center())
            p.drawImage(box, image)
            if self.new_frame and not image.isNull():
                self.paints += 1
                self.new_frame = False
        p.end()

    def pointer(self, event, kind, **extra):
        source = self.owner.input_source()
        if not source or self.owner.mode != "window" or self.owner.pause.isChecked():
            return
        width, height = source["width"], source["height"]
        size = QSize(width, height).scaled(self.size(), Qt.KeepAspectRatio)
        if size.isEmpty():
            return
        x = event.position().x() - (self.width()-size.width())//2
        y = event.position().y() - (self.height()-size.height())//2
        dragging = kind == "move" and self.owner.buttons
        if not dragging and not (0 <= x < size.width() and 0 <= y < size.height()):
            return
        # The border is not clickable. A drag past it still reaches the last
        # image pixel, even if Qt combined the last move with button release.
        x = max(0, min(width-1, int(x * width / size.width())))
        y = max(0, min(height-1, int(y * height / size.height())))
        if dragging and self.last_drag_point == (x, y):
            return True
        if dragging or kind == "press":
            self.last_drag_point = (x, y)
        self.owner.send(type=kind, x=x, y=y, **extra)
        return True

    def mouseMoveEvent(self, event):
        if self.owner.buttons:
            self.pointer(event, "move")
            return
        position = self.mapToParent(event.position())
        self.owner.hover_at(position)
        if self.hasFocus() and not (self.owner.bar.isVisible() and self.owner.bar.geometry().contains(position.toPoint())):
            self.pointer(event, "move")

    def mousePressEvent(self, event):
        self.setFocus()
        button = BUTTONS.get(event.button())
        if button and self.pointer(event, "press", button=button):
            self.owner.buttons.add(button)

    mouseDoubleClickEvent = mousePressEvent

    def mouseReleaseEvent(self, event):
        button = BUTTONS.get(event.button())
        if button in self.owner.buttons:
            self.pointer(event, "move")
            self.owner.buttons.remove(button)
            self.owner.send(type="release", button=button)

    def wheelEvent(self, event):
        delta = event.angleDelta()
        self.pointer(event, "scroll", deltaX=delta.x() / 120, deltaY=delta.y() / 120)

    def focusOutEvent(self, event):
        self.owner.release()
        super().focusOutEvent(event)

    def event(self, event):
        if event.type() in (QEvent.KeyPress, QEvent.KeyRelease):
            return self.owner.key(event)
        return super().event(event)


class Toolbar(QWidget):
    """A floating child leaves the video size and its input coordinates unchanged."""
    def __init__(self, owner):
        super().__init__(owner)
        self.owner = owner
        self.setMouseTracking(True)
        self.hide()

    def paintEvent(self, event):
        view = self.owner
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        p.setRenderHint(QPainter.SmoothPixmapTransform)
        view.pad(p, QRectF(self.rect()).adjusted(.5, .5, -.5, -.5), 15)
        p.drawPixmap(13, 11, 18, 18, view.brand)
        right = self.width()-35*len(view.actions)-16
        label = view.toolbar_state()
        reserve = 56 if view.mode == "mini" else 138
        if right > reserve+126:
            widget_text(p, QRect(right-reserve, 0, reserve, 40), label, view.colors.secondary, 12, center=True)
            right -= reserve
        widget_text(p, QRect(39, 0, max(0, right-41), 40), view.device_name, view.colors.text, 14, True)
        p.end()


class Hint(QWidget):
    def __init__(self, owner):
        super().__init__(owner)
        self.setAttribute(Qt.WA_TransparentForMouseEvents)
        self.dismiss = QTimer(self, interval=3500, singleShot=True)
        self.dismiss.timeout.connect(self.hide)
        self.hide()

    def display(self, text):
        self.text = text
        self.arrange()
        self.show()
        self.raise_()
        self.update()
        self.dismiss.start()

    def arrange(self):
        owner = self.parent()
        width = min(owner.width()-16, max(216, self.fontMetrics().horizontalAdvance(self.text)+44))
        self.setGeometry((owner.width()-width)//2, 54 if owner.bar.isVisible() else 14, width, 36)

    def paintEvent(self, event):
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        self.parent().pad(p, QRectF(self.rect()).adjusted(.5,.5,-.5,-.5), 18)
        widget_text(p, self.rect(), self.text, self.parent().colors.text, 13, True, True)
        p.end()


class ConnectionHelp(QWidget):
    """Local controls only. The Mac app is installed for the current user."""
    path = "~/Applications/RabiRoute 远程控制.app"

    def __init__(self, owner):
        super().__init__(owner)
        self.art = self.can_retry = False
        self.title = QLabel(self, alignment=Qt.AlignCenter)
        self.body = QTextEdit(self, readOnly=True)
        self.body.setHorizontalScrollBarPolicy(Qt.ScrollBarAlwaysOff)
        self.body.document().setDocumentMargin(0)
        self.copy = QPushButton(self.path, self)
        self.copy.setToolTip("复制应用路径到本机剪贴板")
        self.copy.setAccessibleName("复制应用路径 " + self.path)
        self.copy.clicked.connect(self.copy_path)
        self.feedback = QTimer(self, interval=1600, singleShot=True)
        self.feedback.timeout.connect(lambda: self.copy.setText(self.path))
        self.dismiss = QPushButton("关闭窗口", self)
        self.dismiss.clicked.connect(owner.close)
        self.retry = QPushButton("重新连接", self)
        self.retry.clicked.connect(owner.retry_connection)
        for button in (self.dismiss, self.retry, self.copy):
            button.setCursor(Qt.PointingHandCursor)
        self.hide()

    def copy_path(self):
        QApplication.clipboard().setText(self.path)
        self.copy.setText("已复制到本机")
        self.feedback.start()

    def display(self, problem):
        mac = isinstance(problem, MacPermissionError)
        self.can_retry = isinstance(problem, (MacPermissionError, InputFailure, ControlEnded)) and problem.can_retry
        self.feedback.stop()
        self.copy.setText(self.path)
        self.copy.setVisible(mac)
        self.retry.setVisible(self.can_retry)
        self.title.setText("远程连接已中断")
        text = str(problem)
        if isinstance(problem, ControlEnded):
            self.title.setText("远控已结束")
            text = "远端已结束本次会话。如需继续操作，请重新连接。"
        if isinstance(problem, InputFailure):
            self.title.setText("键鼠控制已停止")
            text = "未能确认上次操作的结果，重连后请先检查远端画面。"
        if mac:
            self.title.setText("在 Mac 上允许键鼠控制" if problem.section == "辅助功能" else "在 Mac 上允许屏幕录制")
            text = (f"系统设置  ›  隐私与安全性  ›  {problem.section}\n"
                    "打开「RabiRoute 远程控制」的开关。\n"
                    "找不到应用时，点「＋」，按 Shift + ⌘ + G 输入下方路径。")
            if not self.can_retry:
                text += "\n连接状态待确认，请关闭窗口后从设备列表重连。"
        # Keep server text inert, selectable and scrollable, including long unbroken paths.
        self.body.setPlainText(text)
        self.body.selectAll()
        self.body.setAlignment(Qt.AlignHCenter)
        cursor = self.body.textCursor()
        paragraph = cursor.blockFormat()
        paragraph.setBottomMargin(4)
        cursor.mergeBlockFormat(paragraph)
        self.body.moveCursor(QTextCursor.Start)
        self.body.verticalScrollBar().setValue(0)
        self.arrange()
        self.show()

    def arrange(self):
        owner = self.parent()
        c = owner.colors
        compact = owner.height() < 370
        small = compact or owner.width() < 520
        width = min(540, owner.width()-36)
        height = 164 if compact else 228
        if self.copy.isHidden():
            height = 141 if len(self.body.toPlainText()) < 40 else 200
        elif not self.can_retry:
            height += 22
        height = min(owner.height()-62, height)
        self.art = owner.height() - height >= 154
        top = (owner.height()-height)//2 + (min(118, (owner.height()-height-46)//2) if self.art else 15)
        self.setGeometry((owner.width()-width)//2, top, width, height)
        self.title.setStyleSheet(f"color:{c.text.name()};font-size:{18 if small else 25}px;font-weight:600")
        self.body.setStyleSheet(f"QTextEdit {{background:transparent;border:0;padding:0;color:{c.secondary.name()};"
                                f"font-size:{12 if small else 15}px}}")
        self.title.setGeometry(0, 0, width, 26 if compact else 40)
        y = self.title.height() + (3 if compact else 10)
        h = 31 if compact else 38
        gap = 6 if compact else 15
        self.body.setGeometry(0, y, width, height-y-h-gap-(0 if self.copy.isHidden() else h+gap))
        for button in (self.dismiss, self.retry, self.copy):
            primary = button is self.retry or (button is self.dismiss and not self.can_retry)
            bg, fg = (c.accent, c.ink) if primary else (c.surface, c.text)
            border = c.accent if primary else mix(c.surface, c.text, .18)
            button.setStyleSheet(
                f"QPushButton {{color:{fg.name()};background:{bg.name()};border:1px solid {border.name()};"
                f"border-radius:9px;font-size:{12 if small else 14}px}}"
                f"QPushButton:hover,QPushButton:focus {{background:{mix(bg, fg, .09).name()};border-color:{c.accent.name()}}}"
                f"QPushButton:pressed {{background:{mix(bg, fg, .17).name()}}}")
        icon = QPixmap(32, 32)
        icon.setDevicePixelRatio(2)
        icon.fill(Qt.transparent)
        p = QPainter(icon)
        p.setRenderHint(QPainter.Antialiasing)
        p.setPen(stroke(c.secondary, 1.25))
        p.drawRoundedRect(QRectF(2, 2, 8, 9), 1.6, 1.6)
        p.setBrush(c.surface)
        p.drawRoundedRect(QRectF(6, 5, 8, 9), 1.6, 1.6)
        p.end()
        self.copy.setIcon(QIcon(icon))
        w = min(width, 316 if small else 364)
        self.copy.setGeometry((width-w)//2, height-h*2-gap, w, h)
        w = 96 if small else 116
        self.dismiss.setGeometry((width-w)//2 if not self.can_retry else width//2-w-6, height-h, w, h)
        self.retry.setGeometry(width//2+6, height-h, w, h)


class Viewer(DesktopSurface):
    theme = Signal(str, object)
    ready = Signal()
    rate = Signal(int)
    monitors = Signal(list, object)
    notice = Signal(object)
    input_reset = Signal(int)
    input_hint = Signal(str)
    refreshing = Signal()

    def __init__(self, config):
        super().__init__(interactive=True)
        self.floating_flags = self.windowFlags()
        self.window_policy("window")
        self.device_name = config.get("name") or config["instanceId"]
        self.setWindowTitle(f"{self.device_name} · RabiRoute 远程控制")
        self.home = QApplication.screenAt(QCursor.pos()) or QApplication.primaryScreen()
        self.config = dict(config)
        self.session = Session(self.config, self)
        self.input_epoch = self.session.input_epoch
        self.input_reset.connect(self.clear_input)
        self.loop = None
        self.closing = self.connected = self.failed = self.exclusive = self.maximized = False
        self.mode = "window"
        self.setWindowIcon(viewer_icon())
        self.brand = self.windowIcon().pixmap(256, 256)
        self.sky = Starlight(self.brand)
        shortcut = config["exitShortcut"]
        self.shortcut = "+".join([key for key in ("Ctrl", "Alt", "Shift", "Meta") if shortcut[key.lower()+"Key"]]
                                 + [shortcut["code"].removeprefix("Key").removeprefix("Digit")])
        self.indicator = ""
        self.lock = threading.Lock()
        self.latest = None
        self.latest_epoch = self.input_epoch
        self.presenting_epoch = None
        self.paint_baseline = 0
        self.next_paint = 0.
        self.paint_timer = QTimer(self, singleShot=True, timerType=Qt.PreciseTimer)
        self.paint_timer.timeout.connect(self.present)
        self.keys, self.buttons = set(), set()
        self.pending_alt = False
        self.previous, self.submitted, self.negotiated = 0, 0, None
        self.last = time.monotonic()
        self.surface = Surface(self)
        self.surface.hide()
        self.setMouseTracking(True)
        self.bar = Toolbar(self)
        self.hint = Hint(self)
        self.input_hint.connect(self.show_input_hint)
        self.refresh_active = False
        self.refresh_hint = "正在刷新远程画面，键鼠已暂停"
        self.screen_hint = ""
        self.refreshing.connect(self.begin_refresh)
        self.help = ConnectionHelp(self)
        self.stall_hint = "画面停顿，键鼠已暂停"
        self.locked = False
        self.last_escape = 0.
        self.exit_hint = f"按 {self.shortcut} 退出完全全屏并断开远控"
        app = QApplication.instance()
        app.aboutToQuit.connect(self.unlock)
        app.applicationStateChanged.connect(self.application_state)
        self.status = "连接中…"
        self.screens, self.selected = [], None
        self.monitor = Action(self, "切换显示器", "monitors", self.choose_monitor)
        self.monitors.connect(self.set_monitors)
        self.pause = Action(self, "暂停键鼠", "pause", self.toggle_pause)
        self.pause.setCheckable(True)
        self.fold = Action(self, "收起为气泡", "bubble", lambda: self.set_mode("bubble"))
        self.preview = Action(self, "Mini 只读预览", "mini", lambda: self.set_mode("window" if self.mode == "mini" else "mini"))
        self.minimize = Action(self, "最小化到任务栏", "min", self.showMinimized)
        self.maximize = Action(self, "窗口全屏", "max", self.maximize_window)
        self.full = Action(self, f"完全全屏并锁定鼠标 · 按 {self.shortcut} 断开远控", "full", self.fullscreen)
        self.disconnect = Action(self, "断开连接", "close", self.close)
        self.motion = QVariantAnimation(self, startValue=0., endValue=1., duration=APPEAR_MS)
        self.motion.setEasingCurve(QEasingCurve.OutCubic)
        self.motion.valueChanged.connect(self.place)
        self.motion.finished.connect(self.settled)
        self.border = ResizeFrame(self)
        self.pulse = QVariantAnimation(self, startValue=0., endValue=1., duration=SCENE["period"], loopCount=-1)
        self.pulse.valueChanged.connect(lambda _: self.update(self.sky.animation_region))
        self.appearance = None
        self.theme.connect(self.manager_theme)
        self.ready.connect(self.present, Qt.QueuedConnection)
        self.rate.connect(self.set_rate)
        self.notice.connect(self.failure)
        self.stats = QTimer(self, interval=1000)
        self.stats.timeout.connect(self.report)
        self.stats.start()
        keepalive = QTimer(self, interval=600)
        keepalive.timeout.connect(self.hold)
        keepalive.start()

    def window_policy(self, mode):
        # Keep the shared floating widget policy for the two compact modes only.
        floating = mode != "window"
        flags = (Qt.Window | Qt.FramelessWindowHint | Qt.WindowSystemMenuHint
                 | Qt.WindowMinMaxButtonsHint | Qt.WindowCloseButtonHint)
        self.setWindowFlags(self.floating_flags if floating else flags)
        self.setAttribute(Qt.WA_ShowWithoutActivating, floating)

    def configure_position(self, directory, key):
        super().configure_position(directory, key)
        self.appearance = ViewerTheme(self, directory)
        self.layout_state = WindowLayout(directory, self.config, self.placement)
        screen = self.placement_screen(self.home)
        if self.config.get("autoFps"):
            self.config["fps"] = auto_rate(screen.refreshRate())
        if self.config.get("autoWidth"):
            self.config["maxWidth"] = min(3840, round(screen.size().width() * screen.devicePixelRatio()))

    def remember_window(self):
        if (self.mode != "window" or self.failed or self.exclusive or self.closing
                or self.motion.state() == QVariantAnimation.Running):
            return
        rect = None if self.isFullScreen() else self.normalGeometry()
        self.layout_state.remember(rect, self.maximized)

    def save_position(self, cursor):
        super().save_position(cursor)
        self.remember_window()

    @Slot(str, object)
    def manager_theme(self, name, custom):
        # A delayed first response or a permission retry cannot override a newer file event.
        if not self.closing and self.appearance and not self.appearance.local:
            self.appearance.select((name, custom))

    def apply_theme(self, name, custom):
        apply_rabi_application_theme(QApplication.instance(), register_custom_theme(custom) or name)
        # Older desktop runtimes publish the theme after the palette notification.
        colors = WidgetColors.current(getattr(self, "pack", {}).get("style"))
        if colors != self.colors:
            self.colors = colors
            self.theme_changed()
        for menu in self.findChildren(QMenu, options=Qt.FindDirectChildrenOnly):
            apply_menu_theme_for_application(menu)

    def open_widget(self):
        self.setWindowOpacity(0. if self.sky.animate else 1.)
        self.reposition()
        if self.layout_state.full:
            self.maximized = True
            self.showFullScreen()
        else:
            self.show()
        self.refresh_buttons()
        if self.sky.animate:
            self.pulse.start()
        self.fade = QVariantAnimation(self, startValue=0., endValue=1., duration=APPEAR_MS if self.sky.animate else 0)
        self.fade.valueChanged.connect(self.setWindowOpacity)
        if self.sky.animate:
            self.fade.start()

    def bounds(self, mode):
        screen = self.placement_screen(self.home if self.home in QApplication.screens() else QApplication.primaryScreen())
        area = screen.availableGeometry()
        if self.maximized and mode != "bubble":
            return screen.geometry()
        if mode == "bubble":
            size = QSize(54, 54)
        elif mode == "window" and not self.layout_state.size.isEmpty():
            size = self.layout_state.size.expandedTo(MINIMUM).boundedTo(area.size())
        else:
            width = min(396 if mode == "mini" else 1280, area.width()-24, round((area.height()-76)*16/9))
            size = QSize(width, round((width-16)*9/16)+16)
        if self.placement.saved:
            return self.placement.saved.geometry(size)
        rect = QRect(QPoint(), size)
        rect.moveCenter(area.center())
        return rect

    def reposition(self):
        if not self.exclusive and not self.isMinimized() and not self.maximized:
            self.setGeometry(self.bounds(self.mode))
            if self.mode == "window":
                self.layout_state.applied = self.geometry()

    def place(self, phase):
        if not self.placement.moving and not self.exclusive:
            rect = self.placement.motion(4).frame(self.destination, self.initial.width(), self.initial.height(), phase)
            # Keep the same logical anchor even if clamping moved it at a work-area edge.
            rect.moveTopLeft(self.initial.topLeft() * (1-phase) + self.destination.topLeft() * phase)
            self.setGeometry(rect.toRect())

    def resizeEvent(self, event):
        self.layout_surface()

    def layout_surface(self):
        if self.exclusive:
            self.surface.setGeometry(self.rect())
            self.surface.clearMask()
        else:
            self.surface.setGeometry(8, 8, max(1, self.width()-16), max(1, self.height()-16))
            clip = QPainterPath()
            clip.addRoundedRect(QRectF(self.surface.rect()), 11, 11)
            self.surface.setMask(QRegion(clip.toFillPolygon().toPolygon()))
        self.border.sync()
        self.refresh_buttons()
        if self.hint.isVisible():
            self.hint.arrange()
        if self.failed:
            self.help.arrange()

    def theme_changed(self):
        super().theme_changed()
        if getattr(self, "failed", False):
            self.help.arrange()

    def refresh_buttons(self):
        width = min(self.width()-16, 680)
        self.bar.setGeometry((self.width()-width)//2, 5, max(1, width), 40)
        self.actions = []
        if self.mode != "bubble" and not self.exclusive:
            self.actions = [self.disconnect]
            if not self.failed:
                self.actions.append(self.maximize)
                if self.mode == "window":
                    self.actions.append(self.minimize)
                self.actions.append(self.fold)
                if self.connected:
                    self.actions.append(self.preview)
                    if self.mode == "window":
                        self.actions.extend([self.full, self.pause])
                        if len(self.screens) > 1:
                            self.actions.append(self.monitor)
        for button in (self.disconnect, self.maximize, self.minimize, self.fold, self.preview, self.full, self.pause, self.monitor):
            button.setVisible(button in self.actions)
        for i, button in enumerate(self.actions):
            button.move(self.bar.width()-41-35*i, 3)
        for button, label in ((self.preview, "返回远控窗口" if self.mode == "mini" else "Mini 只读预览 · 拖动画面可移动窗口"),
                              (self.maximize, "还原窗口" if self.maximized else
                               "全屏预览 · 只读" if self.mode == "mini" else "窗口全屏 · 不锁定鼠标"),
                              (self.disconnect, "关闭窗口" if self.failed else "关闭窗口并断开远控"),
                              (self.pause, "恢复键鼠" if self.pause.isChecked() else "暂停键鼠")):
            button.setToolTip(label)
            button.setAccessibleName(label)
            button.update()
        self.setToolTip(f"展开远控窗口 · {self.device_name}" if self.mode == "bubble" else "")
        self.update_details()
        self.bar.update()
        if self.exclusive or self.mode == "bubble":
            self.bar.hide()

    def toolbar_state(self):
        if self.failed:
            return "已断开"
        if self.refresh_active:
            return "刷新中"
        if not self.connected:
            return "连接中"
        if self.mode == "mini":
            return "只读"
        return "键鼠已暂停" if self.pause.isChecked() else self.indicator

    def update_details(self):
        mode = "Mini 只读预览" if self.mode == "mini" else "远程控制"
        if self.mode == "window" and self.connected and self.pause.isChecked():
            mode += " · 键鼠已暂停"
        detail = self.refresh_hint if self.refresh_active else self.status
        self.bar.setToolTip(f"{mode} · {self.device_name}\n{detail}")

    def hover_at(self, point):
        if self.exclusive or self.locked or self.mode == "bubble" or self.closing or self.placement.moving or self.buttons:
            return
        reveal = self.mode == "mini" or point.y() < 8 or (self.bar.isVisible() and point.y() <= self.bar.geometry().bottom()+2)
        if reveal != self.bar.isVisible():
            self.bar.setVisible(reveal)
            if reveal:
                self.bar.raise_()
            if self.hint.isVisible():
                self.hint.arrange()

    def enterEvent(self, event):
        self.hover_at(event.position())
        super().enterEvent(event)

    def mousePressEvent(self, event):
        # Only a settled, movable widget may start a new placement gesture.
        if not self.maximized and not self.exclusive and self.motion.state() == QVariantAnimation.Stopped:
            super().mousePressEvent(event)

    def mouseMoveEvent(self, event):
        self.hover_at(event.position())
        super().mouseMoveEvent(event)

    def leaveEvent(self, event):
        self.bar.hide()
        if self.hint.isVisible():
            self.hint.arrange()
        super().leaveEvent(event)

    def paintEvent(self, event):
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing)
        p.setRenderHint(QPainter.SmoothPixmapTransform)
        c = self.colors
        if self.exclusive:
            p.fillRect(self.rect(), Qt.black)
        elif self.mode == "bubble":
            self.pad(p, QRectF(self.rect()).adjusted(.5,.5,-.5,-.5), min(self.width(),self.height())/2)
            p.drawPixmap(self.width()//2-14, self.height()//2-14, 28, 28, self.brand)
            p.setPen(stroke(c.surface, 2))
            p.setBrush(c.accent)
            p.drawEllipse(QPoint(self.width()//2+13, self.height()//2+12), 5, 5)
        else:
            self.pad(p, QRectF(self.rect()).adjusted(.5,.5,-.5,-.5))
            if not self.connected and self.height() > 160 and self.motion.state() == QVariantAnimation.Stopped:
                self.startup(p)
        p.end()

    def startup(self, p):
        if self.failed and not self.help.art:
            return
        self.sky.draw(p, QRectF(self.surface.geometry()), self.colors, self.pulse.currentValue(),
                      self.status, self.config.get("name"), self.help.y() if self.failed else None)

    def set_mode(self, mode):
        if self.exclusive or self.closing or self.motion.state() == QVariantAnimation.Running:
            return
        self.remember_window()
        self.release()
        self.surface.hide()
        self.initial = self.geometry()
        self.unlock()
        self.hint.hide()
        self.bar.hide()
        if self.isFullScreen() or self.isMaximized():
            self.showNormal()
        self.mode = mode
        self.layout_state.select(mode)
        self.window_policy(mode)
        # Changing the native window type hides the QWidget. Reuse the same
        # widget, renderer and session, and start the animation at its last bounds.
        self.setGeometry(self.initial)
        self.show()
        if mode == "window":
            self.activateWindow()
        if not self.connected and not self.failed and self.sky.animate:
            if mode == "bubble":
                self.pulse.stop()
                self.sky.clear()
            else:
                self.pulse.start()
        self.surface.setAttribute(Qt.WA_TransparentForMouseEvents, mode == "mini")
        self.setCursor(Qt.OpenHandCursor if mode == "mini" else Qt.ArrowCursor)
        self.maximized = mode == "window" and self.layout_state.full
        self.destination = self.bounds(mode)
        if self.sky.motion:
            self.motion.setDuration(EXIT_MS if self.destination.width() < self.width() else APPEAR_MS)
            self.motion.start()
        else:
            self.setGeometry(self.destination)
            self.settled()
        self.refresh_buttons()
        self.update()

    def maximize_window(self):
        self.remember_window()
        self.unlock()
        self.hint.hide()
        self.maximized = not self.maximized
        if self.maximized:
            self.showFullScreen()
        else:
            self.showNormal()
            self.reposition()
        self.layout_surface()
        self.remember_window()

    def unlock(self):
        if self.locked:
            ctypes.windll.user32.ClipCursor(None)
            self.locked = False

    def lock_pointer(self):
        if (sys.platform != "win32" or not self.connected or self.mode != "window" or self.closing
                or not self.isActiveWindow() or not self.exclusive):
            return
        # The native client origin is in physical pixels even on mixed-DPI monitors.
        pos = wintypes.POINT()
        user = ctypes.windll.user32
        hwnd = wintypes.HWND(int(self.winId()))
        if not user.ClientToScreen(hwnd, ctypes.byref(pos)):
            return
        ratio = self.devicePixelRatioF()
        box = self.surface.geometry()
        rect = wintypes.RECT(pos.x + round(box.x()*ratio), pos.y + round(box.y()*ratio),
                             pos.x + round((box.x()+box.width())*ratio), pos.y + round((box.y()+box.height())*ratio))
        self.bar.hide()
        self.locked = bool(user.ClipCursor(ctypes.byref(rect)))

    def application_state(self, state):
        if state != Qt.ApplicationActive:
            self.unlock()
            self.release()
        elif self.exclusive:
            QTimer.singleShot(80, self.lock_pointer)

    def changeEvent(self, event):
        if event.type() == QEvent.WindowStateChange and hasattr(self, "locked"):
            if self.isMinimized():
                self.bar.hide()
                self.release()
            elif not self.exclusive:
                self.maximized = self.isFullScreen() or self.isMaximized()
                self.border.sync()
                self.refresh_buttons()
        elif event.type() == QEvent.ActivationChange and not self.isActiveWindow() and hasattr(self, "locked"):
            self.unlock()
            self.release()
        elif event.type() == QEvent.ActivationChange and getattr(self, "exclusive", False):
            QTimer.singleShot(80, self.lock_pointer)
        super().changeEvent(event)

    def settled(self):
        if not self.placement.moving and not self.exclusive and self.motion.state() == QVariantAnimation.Stopped:
            if self.maximized and not self.isMinimized() and not self.isFullScreen() and not self.isMaximized():
                self.showFullScreen()
            else:
                self.reposition()
            self.border.sync()
        if self.connected and not self.closing and self.mode != "bubble":
            self.surface.show()
            if self.refresh_active:
                self.show_refresh_hint()
            if self.mode == "window" and not self.isMinimized():
                # Give the video keyboard focus within this window without
                # stealing activation from another application during connect.
                self.surface.setFocus(Qt.OtherFocusReason)
        self.update()

    def mouseReleaseEvent(self, event):
        if event.button() == Qt.LeftButton and self.placement.press is not None:
            if not self.finish_drag(event) and self.mode == "bubble":
                self.set_mode("window")
        else:
            super().mouseReleaseEvent(event)

    def publish(self, image):
        with self.lock:
            notify = self.latest is None
            self.latest = image
            self.latest_epoch = self.session.input_epoch
        if notify:
            self.ready.emit()

    @Slot()
    def present(self):
        # Keep draining the video and input channel. When video outruns the
        # display, leave one wakeup pending and take the newest frame then.
        hz = self.screen().refreshRate() if self.connected and self.surface.isVisible() else 0
        if hz > 0 and self.negotiated and self.negotiated > round(hz):
            now = time.monotonic()
            period = 1 / hz
            remaining = self.next_paint - now
            delay_ms = round(remaining * 1000)
            # An early timer tick can leave slightly more than one period
            # until the next slot. It is still a future deadline.
            if delay_ms > 0:
                self.paint_timer.start(delay_ms)
                return
            # Keep fractional milliseconds across ticks, but skip missed slots.
            if remaining <= -period:
                self.next_paint = now
            self.next_paint += period
        else:
            self.next_paint = 0.
        with self.lock:
            image, self.latest = self.latest, None
            epoch = self.latest_epoch
        if image is not None and epoch == self.session.input_epoch and not self.closing and not self.failed:
            if self.refresh_active:
                self.check_refresh()
            if epoch != self.presenting_epoch:
                # Both D3D and painting a JPEG complete after display_frame.
                # The old picture must stay inert until the new one is drawn.
                self.presenting_epoch = epoch
                self.paint_baseline = self.surface.paints
            self.surface.display_frame(image)
            if self.hint.isVisible() and self.hint.text == self.stall_hint and self.session.source is not None:
                self.hint.hide()
            if not self.connected:
                self.connected = True
                self.pulse.stop()
                self.sky.clear()
                self.status = "已连接"
                self.refresh_buttons()
                self.settled()

    @Slot(list, object)
    def set_monitors(self, screens, selected):
        if (self.refresh_active and self.selected is not None and self.selected != selected
                and not any(d["displayId"] == self.selected for d in screens)):
            for number, screen in enumerate(screens, 1):
                if screen["displayId"] == selected:
                    name = "主屏" if screen.get("primary") else f"显示器 {number}"
                    self.screen_hint = f"原显示器已断开，已切换到{name}"
                    break
        self.screens, self.selected = screens, selected
        self.refresh_buttons()

    def choose_monitor(self):
        if self.mode != "window" or self.exclusive or not self.loop or self.loop.is_closed():
            return
        self.release()
        menu = QMenu(self)
        apply_menu_theme_for_application(menu)
        for index, screen in enumerate(self.screens, 1):
            size = screen.get("nativeBounds", {})
            label = f"显示器 {index}"
            if screen.get("primary"):
                label += " · 主屏"
            if size:
                label += f"    {size.get('width')} × {size.get('height')}"
            entry = menu.addAction(label)
            entry.setCheckable(True)
            entry.setChecked(self.selected == screen["displayId"])
            entry.setData(screen["displayId"])
        menu.addSeparator()
        all_displays = menu.addAction("全部显示器")
        all_displays.setCheckable(True)
        all_displays.setChecked(self.selected is None)
        chosen = menu.exec(self.monitor.mapToGlobal(QPoint(0, self.monitor.height() + 4)))
        if chosen is not None and chosen.data() != self.selected and self.loop and not self.loop.is_closed():
            self.loop.call_soon_threadsafe(self.session.select, chosen.data())
            self.hint.display("正在切换显示器…")
        menu.deleteLater()
        self.surface.setFocus()

    @Slot(int)
    def set_rate(self, value):
        self.negotiated = value
        self.next_paint = 0.

    @Slot(object)
    def failure(self, message):
        if self.closing:
            return
        self.paint_timer.stop()
        minimized = self.isMinimized()
        self.remember_window()
        self.unlock()
        self.maximized = False
        self.hint.hide()
        self.stats.stop()
        self.pulse.stop()
        self.status = str(message)
        self.refresh_active = False
        self.screen_hint = ""
        self.failed = True
        self.connected = False
        self.surface.hide()
        self.motion.stop()
        self.exclusive = False
        self.mode = "window"
        self.layout_state.select(self.mode)
        self.window_policy(self.mode)
        if minimized:
            self.setWindowState(Qt.WindowMinimized)
        else:
            self.showNormal()
        self.setCursor(Qt.ArrowCursor)
        self.surface.setAttribute(Qt.WA_TransparentForMouseEvents, False)
        self.reposition()
        self.help.display(message)
        self.refresh_buttons()
        self.update()
        self.pause.setEnabled(False)

    def retry_connection(self):
        # The previous worker has finished and the previous lease is gone.
        if self.closing or not self.failed or not self.help.can_retry or not self.session.stopped.is_set():
            return
        self.failed = self.help.can_retry = False
        self.help.hide()
        self.session = Session(self.config, self)
        self.clear_input(self.session.input_epoch)
        with self.lock:
            self.latest = None
            self.latest_epoch = self.input_epoch
        self.presenting_epoch = None
        self.surface.image = None
        self.next_paint = 0.
        self.previous, self.submitted, self.negotiated = 0, self.surface.paints, None
        self.screens, self.selected, self.indicator = [], None, ""
        self.status = "连接中…"
        self.pause.setEnabled(True)
        self.last = time.monotonic()
        self.stats.start()
        if self.sky.animate:
            self.pulse.start()
        self.refresh_buttons()
        self.update()
        self.start_connection()

    def report(self):
        if self.refresh_active:
            self.check_refresh()
        now = time.monotonic()
        elapsed, self.last = now - self.last, now
        frames = self.session.frames
        if self.negotiated is not None and self.connected:
            renderer = "D3D11" if self.surface.layer and self.surface.layer.isVisible() else "CPU"
            mode = f"H.264 · {renderer}  ·  上限 {self.negotiated}" if self.negotiated else "截图回退"
            target = "自动" if self.config.get("autoFps") else f"目标 {self.config['fps']}"
            self.status = (f"{mode}  ·  {target}  ·  接收 {(frames-self.previous)/elapsed:.1f}"
                                f"  ·  绘制 {(self.surface.paints-self.submitted)/elapsed:.1f} FPS  ·  屏幕 {self.screen().refreshRate():.0f} Hz")
            if self.session.local_cursor:
                self.status += "  ·  本地光标"
            if self.session.input_ms is not None:
                self.status += f"  ·  输入排队 {self.session.queue_ms} ms  ·  输入回执 {self.session.input_ms} ms"
            self.indicator = f"{'视频' if self.negotiated else '截图'}   ·   {(frames-self.previous)/elapsed:.0f} FPS"
            if self.mode != "bubble":
                self.update_details()
            self.bar.update()
        self.previous, self.submitted = frames, self.surface.paints

    def input_source(self):
        if (not self.session.refresh_pending and not self.session.switch.is_set()
                and self.session.input_epoch == self.input_epoch == self.presenting_epoch
                and self.surface.paints > self.paint_baseline):
            return self.session.source

    @Slot()
    def begin_refresh(self):
        if self.failed or self.closing:
            return
        self.refresh_active = True
        if not self.connected:
            self.status = "正在刷新远程画面…"
            self.update()
        self.show_refresh_hint()
        self.update_details()
        self.bar.update()

    def show_refresh_hint(self):
        if (self.connected and self.mode == "window"
                and not (self.hint.isVisible() and self.hint.text == self.exit_hint)):
            self.hint.display(self.refresh_hint)
            self.hint.dismiss.stop()

    def check_refresh(self):
        # Only a frame painted with a fresh grant can complete the transition.
        if self.input_source() is None:
            if not self.hint.isVisible():
                self.show_refresh_hint()
            return
        self.refresh_active = False
        if self.hint.isVisible() and self.hint.text == self.refresh_hint:
            self.hint.hide()
        if self.screen_hint:
            self.show_input_hint(self.screen_hint)
            self.screen_hint = ""
        self.update_details()
        self.bar.update()

    @Slot(str)
    def show_input_hint(self, text):
        if self.connected and not self.closing and self.mode == "window" and not self.hint.isVisible():
            self.hint.display(text)

    @Slot(int)
    def clear_input(self, epoch):
        # The worker handles outstanding gestures before enabling the next source.
        self.input_epoch = epoch
        self.pending_alt = False
        self.keys.clear()
        self.buttons.clear()
        self.surface.last_drag_point = None
        if (self.mode == "window" and self.connected and not self.closing and not self.pause.isChecked()
                and not self.hint.isVisible() and self.session.source is None and self.session.input_stalled()
                and not self.session.switch.is_set() and not self.session.stopped.is_set()):
            self.hint.display(self.stall_hint)
            self.hint.dismiss.stop()

    def send(self, **action):
        if self.loop and not self.loop.is_closed():
            if self.pending_alt and action["type"] in ("keyDown", "press", "scroll"):
                self.pending_alt = False
                self.keys.add("Alt")
                self.loop.call_soon_threadsafe(self.session.enqueue, {"type": "keyDown", "keys": ["Alt"]}, self.input_epoch)
            self.loop.call_soon_threadsafe(self.session.enqueue, action, self.input_epoch)

    def release(self):
        self.pending_alt = False
        while self.keys:
            self.send(type="keyUp", keys=[self.keys.pop()])
        while self.buttons:
            self.send(type="release", button=self.buttons.pop())

    def hold(self):
        if self.keys or self.buttons:
            self.send(type="wait", durationMs=0)

    def toggle_pause(self, paused):
        self.release()
        if paused:
            self.unlock()
        self.refresh_buttons()
        self.surface.setFocus()

    def fullscreen(self):
        if self.mode != "window" or not self.connected:
            return
        if self.config["exitShortcut"]["code"] not in KEYS.values():
            self.hint.display("请先在远程控制设置中更换退出快捷键")
            return
        self.remember_window()
        self.release()
        self.bar.hide()
        self.pause.setChecked(False)
        self.exclusive = True
        self.showFullScreen()
        self.layout_surface()
        self.activateWindow()
        self.surface.setFocus()
        self.hint.display(self.exit_hint)
        QTimer.singleShot(80, self.lock_pointer)

    def key(self, event):
        code = KEYS.get(event.nativeVirtualKey())
        if not code or event.isAutoRepeat():
            return True
        shortcut = self.config["exitShortcut"]
        if event.type() == QEvent.KeyPress and code == shortcut["code"] and all(
                bool(event.modifiers() & mask) == shortcut[key] for key, mask in
                (("ctrlKey", Qt.ControlModifier), ("shiftKey", Qt.ShiftModifier),
                 ("altKey", Qt.AltModifier), ("metaKey", Qt.MetaModifier))):
            self.exclusive = False
            self.close()
            return True
        down = event.type() == QEvent.KeyPress
        if (not self.exclusive and code in ("F4", "Tab") and event.modifiers() & Qt.AltModifier):
            self.release()
            if down and code == "F4":
                self.close()
            return True
        if down and self.exclusive and code == "Escape":
            now = time.monotonic()
            if now - self.last_escape < .85:
                self.hint.display(self.exit_hint)
                return True
            self.last_escape = now
        if self.mode == "window" and not self.pause.isChecked() and self.input_source():
            name = NAMES.get(code, code.removeprefix("Key").removeprefix("Digit").removeprefix("Arrow"))
            # Windows can take Alt+Tab before Qt ever sees Tab. Hold Alt until
            # a remote chord, mouse action or standalone tap disambiguates it.
            if name == "Alt" and not self.exclusive and len(self.keys) < 16:
                if down:
                    self.pending_alt = True
                    return True
                if self.pending_alt:
                    self.pending_alt = False
                    self.send(type="keyDown", keys=["Alt"])
                    self.send(type="keyUp", keys=["Alt"])
                    return True
            if down and name not in self.keys and len(self.keys) + self.pending_alt < 16:
                self.keys.add(name)
                self.send(type="keyDown", keys=[name])
            elif event.type() == QEvent.KeyRelease and name in self.keys:
                self.keys.remove(name)
                self.send(type="keyUp", keys=[name])
        return True

    def closeEvent(self, event):
        if self.exclusive:
            event.ignore()
            return
        if self.closing:
            QApplication.instance().quit()
            return super().closeEvent(event)
        self.remember_window()
        self.closing = True
        if self.appearance:
            self.appearance.stop()
        self.paint_timer.stop()
        self.unlock()
        self.surface.hide()
        self.motion.stop()
        self.stats.stop()
        self.pulse.stop()
        self.fade.stop()
        self.release()
        if self.loop and not self.loop.is_closed():
            self.loop.call_soon_threadsafe(self.session.stopped.set)
        if not self.sky.motion:
            QApplication.instance().quit()
            return super().closeEvent(event)
        event.ignore()
        self.fade.setStartValue(self.windowOpacity())
        self.fade.setEndValue(0.)
        self.fade.setDuration(EXIT_MS)
        self.fade.finished.connect(self.close)
        self.fade.start()

    def start_connection(self):
        self.worker = threading.Thread(target=self.run)
        self.worker.start()

    def run(self):
        async def work():
            self.loop = asyncio.get_running_loop()
            if not self.closing:
                await self.session.run()
        problem = None
        try:
            asyncio.run(work())
        except Exception as error:
            problem = error.with_traceback(None) if isinstance(error, RuntimeError) else "连接中断，请重新连接"
        finally:
            self.loop = None
        if problem is not None:
            self.notice.emit(problem)


def create_viewer_application():
    app = QCoreApplication.instance()
    if app is not None:
        return app
    # The viewer runs under python.exe. Give the shell its own taskbar group
    # before Qt creates any native windows, including its hidden helpers.
    if sys.platform == "win32":
        try:
            ctypes.OleDLL("shell32").SetCurrentProcessExplicitAppUserModelID(VIEWER_APP_ID)
        except (OSError, AttributeError) as error:
            print(f"[RabiRoute] Could not set viewer AppUserModelID: {error}", file=sys.stderr)
    # The stream paces redraws. Waiting for the monitor here can starve the
    # worker receiving both video and input receipts on high-rate streams.
    surface = QSurfaceFormat.defaultFormat()
    surface.setSwapInterval(0)
    QSurfaceFormat.setDefaultFormat(surface)
    app = QApplication([])
    # An explicit display name would also be appended to every native title.
    app.setApplicationName("RabiRoute · 远程控制")
    app.setWindowIcon(viewer_icon())
    return app


def main():
    config = json.load(sys.stdin.buffer)
    if config["fps"] not in RATES:
        raise ValueError("Unsupported rate")
    standalone = QCoreApplication.instance() is None
    app = create_viewer_application()
    directory = Path(__file__).resolve().parents[4] / "Programs/RabiRoute/data/desktop"
    apply_rabi_application_theme(app, "system")
    view = create_session_widget("remote-control", Viewer, directory, config)
    if standalone and app.platformName() == "windows":
        view.taskbar_icon = ViewerTaskbarIcon(view)
    view.sky.load_design(directory)
    view.open_widget()
    print("READY", flush=True)
    view.start_connection()
    app.exec()
    view.worker.join()


if __name__ == "__main__":
    main()
