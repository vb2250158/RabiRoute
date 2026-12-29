from __future__ import annotations

import os
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from pathlib import Path

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

TRAY_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, TRAY_ROOT)

from PySide6.QtCore import QEvent, QMimeData, QObject, QPoint, QPointF, QRect, QSize, Qt, QUrl, Signal  # noqa: E402
from PySide6.QtGui import QColor, QDragEnterEvent, QDropEvent, QEnterEvent, QImage, QKeyEvent, QMouseEvent  # noqa: E402
from PySide6.QtTest import QTest  # noqa: E402
from PySide6.QtWidgets import QApplication, QPushButton  # noqa: E402

from rabiroute_tray.manager_client import DesktopSettings, RolePanelSendResult  # noqa: E402
from rabiroute_tray.plugin_catalog import DesktopPluginHotkey  # noqa: E402
from rabiroute_tray.system_selection import SelectionDeliveryTarget  # noqa: E402
from rabiroute_tray.system_screenshot import (  # noqa: E402
    ScreenshotAnnotation,
    ScreenshotAnnotationTool,
    ScreenshotCaptureOverlay,
    ScreenshotComposer,
    ScreenshotWindowCandidate,
    PinnedImageWindow,
    PinnedScreenshotStore,
    ScreenshotHistory,
    ScreenCaptureLayout,
    ScreenCaptureSegment,
    ScreenshotRegionStore,
    ScreenshotSettings,
    SystemScreenshotController,
    _next_plugin_hotkey_id,
    parse_hotkey,
    save_screenshot_image,
    screenshot_history,
    screenshot_window_candidate_at,
)


def _plugin_hotkey(command_id: str, handler_id: str, binding: str) -> DesktopPluginHotkey:
    return DesktopPluginHotkey(
        plugin_id="io.rabiroute.manager.desktop",
        instance_id="manager:desktop",
        contribution_id=f"{command_id}-hotkey",
        command_id=command_id,
        handler_id=handler_id,
        default_binding=binding,
        label=command_id,
        order=10,
    )


class _FakeScreen:
    def __init__(self, geometry: QRect, device_pixel_ratio: float, name: str = "", available: QRect | None = None) -> None:
        self._geometry = geometry
        self._device_pixel_ratio = device_pixel_ratio
        self._name = name
        self._available = QRect(available if available is not None else geometry)

    def geometry(self) -> QRect:
        return QRect(self._geometry)

    def availableGeometry(self) -> QRect:
        return QRect(self._available)

    def devicePixelRatio(self) -> float:
        return self._device_pixel_ratio

    def name(self) -> str:
        return self._name


class SystemScreenshotTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.app = QApplication.instance() or QApplication([])

    def _wait_for(self, condition, timeout_ms: int = 1000) -> bool:
        deadline = time.monotonic() + timeout_ms / 1000
        while not condition() and time.monotonic() < deadline:
            QTest.qWait(10)
        return bool(condition())

    def test_plugin_hotkey_id_capacity_fails_closed(self) -> None:
        self.assertEqual(_next_plugin_hotkey_id(set(range(0x5300, 0x53FF))), 0x53FF)
        self.assertIsNone(_next_plugin_hotkey_id(set(range(0x5300, 0x5400))))

    def test_hotkey_parser_accepts_common_windows_shortcuts(self) -> None:
        modifiers, key = parse_hotkey("Ctrl + Shift + S") or (0, 0)
        self.assertEqual(modifiers & 0x0002, 0x0002)
        self.assertEqual(modifiers & 0x0004, 0x0004)
        self.assertEqual(key, ord("S"))

    def test_hotkey_parser_accepts_function_key(self) -> None:
        modifiers, key = parse_hotkey("Alt+F8") or (0, 0)
        self.assertEqual(modifiers & 0x0001, 0x0001)
        self.assertEqual(key, 0x77)

    def test_hotkey_parser_accepts_unmodified_function_key(self) -> None:
        modifiers, key = parse_hotkey("F1") or (0, 0)
        self.assertEqual(modifiers & 0x4000, 0x4000)
        self.assertEqual(key, 0x70)

    def test_older_segmented_history_remains_readable(self) -> None:
        layout = ScreenCaptureLayout.from_payload({
            "virtual": [-1024, -2160, 3585, 3600],
            "image": [4865, 3600],
            "segments": [{"logical": [1025, 0, 2560, 1440], "source": [1025, 0, 3840, 2160]}],
        })
        self.assertIsNotNone(layout)
        self.assertIsNone(layout.native_geometry)
        self.assertEqual(layout.source_rect_for_logical(QRect(1035, 10, 20, 20)), QRect(1040, 15, 30, 30))

    def test_overlay_selection_uses_native_pixels_for_high_dpi_screen(self) -> None:
        layout = ScreenCaptureLayout(
            QRect(0, 0, 300, 100),
            QSize(500, 100),
            (
                # The right half is displayed at 2x native pixels.
                ScreenCaptureSegment(QRect(0, 0, 100, 100), QRect(0, 0, 100, 100)),
                ScreenCaptureSegment(QRect(100, 0, 200, 100), QRect(100, 0, 400, 100)),
            ),
        )
        image = QImage(500, 100, QImage.Format.Format_ARGB32)
        image.fill(Qt.GlobalColor.blue)
        overlay = ScreenshotCaptureOverlay(
            ScreenshotHistory(()),
            QRect(0, 0, 300, 100),
            capture_layout=layout,
        )
        overlay.set_capture_image(image)
        overlay._selection = QRect(110, 10, 20, 20)

        self.assertEqual(overlay._image_selection().size(), QSize(40, 20))
        overlay.close()


    def test_hotkey_parser_rejects_invalid_unmodified_or_incomplete_shortcuts(self) -> None:
        self.assertIsNone(parse_hotkey(""))
        self.assertIsNone(parse_hotkey("S"))
        self.assertIsNone(parse_hotkey("Ctrl+Shift"))
        self.assertIsNone(parse_hotkey("Ctrl+Shift+S+T"))

    def test_overlay_preview_preserves_native_pixels_at_fractional_display_scale(self) -> None:
        for ratio in (1.0, 1.25, 1.5, 2.0):
            with self.subTest(ratio=ratio):
                size = QSize(round(200 * ratio), round(120 * ratio))
                image = QImage(size, QImage.Format.Format_ARGB32)
                for y in range(size.height()):
                    for x in range(size.width()):
                        image.setPixelColor(x, y, QColor(255 if x % 2 else 0, 255 if y % 2 else 0, 73))
                overlay = ScreenshotCaptureOverlay(ScreenshotHistory(()), QRect(0, 0, 200, 120))
                overlay.set_capture_image(image)
                overlay.set_capture_layout(ScreenCaptureLayout(overlay.geometry(), size, (), QRect(QPoint(), size)))
                rendered = QImage(size, QImage.Format.Format_ARGB32)
                rendered.setDevicePixelRatio(ratio)
                rendered.fill(Qt.GlobalColor.transparent)
                for mode in ("full", "selection", "hover"):
                    overlay._selection = QRect(60, 55, 70, 45) if mode == "selection" else QRect()
                    overlay._hover_window_candidate = (
                        ScreenshotWindowCandidate(QRect(round(60 * ratio), round(55 * ratio), round(70 * ratio), round(45 * ratio)))
                        if mode == "hover" else None
                    )
                    with patch.object(overlay, "devicePixelRatioF", return_value=ratio):
                        overlay.render(rendered)
                    # Sample away from tooltips, handles and labels: every pixel
                    # edge/color must survive both normal and dimmed paint paths.
                    for y in range(round(70 * ratio), round(90 * ratio)):
                        for x in range(round(70 * ratio), round(110 * ratio)):
                            self.assertEqual(rendered.pixelColor(x, y), image.pixelColor(x, y), (ratio, mode, x, y))
                    if mode != "full":
                        self.assertLess(rendered.pixelColor(round(181 * ratio), round(109 * ratio)).green(), 200)
                overlay.close()

    def test_history_moves_from_current_screen_to_previous_screen(self) -> None:
        current = Path("C:/tmp/current-screen.png")
        previous = Path("C:/tmp/previous-screen.png")
        history = ScreenshotHistory((current, previous))

        self.assertEqual(history.current, current)
        self.assertEqual(history.move(1).current, previous)
        self.assertEqual(history.move(1).move(1).current, previous)
        self.assertEqual(history.move(-1).current, current)

    def test_window_candidate_at_prefers_the_frontmost_matching_window(self) -> None:
        front = ScreenshotWindowCandidate(QRect(10, 8, 40, 30))
        behind = ScreenshotWindowCandidate(QRect(0, 0, 80, 50))

        self.assertEqual(screenshot_window_candidate_at((front, behind), QPoint(15, 12)), front)
        self.assertIsNone(screenshot_window_candidate_at((front, behind), QPoint(100, 80)))

    def test_saved_screenshots_are_ordered_with_current_screen_first(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            image = QImage(8, 6, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.red)
            previous = save_screenshot_image(root, image)
            time.sleep(0.002)
            current = save_screenshot_image(root, image)

            history = screenshot_history(current.parent)

            self.assertIsNone(history.current)
            self.assertEqual(history.move(1).current, current)
            self.assertEqual(history.move(2).current, previous)

    def test_overlay_copies_the_selected_area(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            overlay._selection = QRect(10, 8, 30, 20)
            emitted: list[QImage] = []
            overlay.copy_requested.connect(emitted.append)

            overlay._copy()

            self.assertEqual(len(emitted), 1)
            self.assertEqual(emitted[0].size().width(), 30)
            self.assertEqual(emitted[0].size().height(), 20)
            overlay.close()

    def test_pending_capture_overlay_is_transparent(self) -> None:
        overlay = ScreenshotCaptureOverlay(ScreenshotHistory(()), QRect(0, 0, 100, 60))

        self.assertTrue(overlay.testAttribute(Qt.WidgetAttribute.WA_TranslucentBackground))
        overlay.close()

    def test_selection_dims_only_the_area_outside_the_selection(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.white)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            overlay._selection = QRect(40, 40, 30, 20)
            overlay._color_tip.hide()
            rendered = QImage(100, 60, QImage.Format.Format_ARGB32)
            rendered.fill(Qt.GlobalColor.black)

            overlay.render(rendered)

            self.assertEqual(rendered.pixelColor(55, 55), QColor(Qt.GlobalColor.white))
            self.assertLess(rendered.pixelColor(90, 55).red(), 200)
            overlay.close()

    def test_hovered_window_candidate_dims_only_the_area_outside_the_candidate(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.white)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            candidate_rect = QRect(40, 40, 30, 20)
            candidate = ScreenshotWindowCandidate(QRect(overlay.mapToGlobal(candidate_rect.topLeft()), candidate_rect.size()))
            overlay.set_window_candidates((candidate,))
            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseMove, QPointF(55, 55), QPointF(55, 55), Qt.MouseButton.NoButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier),
            )
            overlay._color_tip.hide()
            rendered = QImage(100, 60, QImage.Format.Format_ARGB32)
            rendered.fill(Qt.GlobalColor.black)

            overlay.render(rendered)

            self.assertEqual(rendered.pixelColor(55, 55), QColor(Qt.GlobalColor.white))
            self.assertLess(rendered.pixelColor(90, 55).red(), 200)
            overlay.close()

    def test_right_click_cancels_the_open_capture(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            destroyed: list[bool] = []
            overlay.destroyed.connect(lambda *_: destroyed.append(True))
            overlay.show()
            QApplication.processEvents()

            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseButtonPress, QPointF(20, 18), QPointF(20, 18), Qt.MouseButton.RightButton, Qt.MouseButton.RightButton, Qt.KeyboardModifier.NoModifier),
            )
            QApplication.processEvents()

            self.assertEqual(destroyed, [True])

    def test_right_click_on_the_capture_toolbar_cancels_the_open_capture(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            overlay._selection = QRect(10, 8, 30, 20)
            overlay._complete_selection()
            destroyed: list[bool] = []
            overlay.destroyed.connect(lambda *_: destroyed.append(True))
            overlay.show()
            QApplication.processEvents()

            QApplication.sendEvent(
                overlay._copy_button,
                QMouseEvent(QEvent.Type.MouseButtonPress, QPointF(5, 5), QPointF(5, 5), Qt.MouseButton.RightButton, Qt.MouseButton.RightButton, Qt.KeyboardModifier.NoModifier),
            )
            QApplication.processEvents()

            self.assertEqual(destroyed, [True])

    def test_dragging_only_creates_a_selection_until_it_is_confirmed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            overlay._selection = QRect(10, 8, 30, 20)
            copied: list[QImage] = []
            overlay.copy_requested.connect(copied.append)

            overlay._complete_selection()
            self.assertEqual(copied, [])

            QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_Return, Qt.KeyboardModifier.NoModifier))
            self.assertEqual(len(copied), 1)

    def test_delivery_shortcuts_confirm_and_send_the_selected_area(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            for key, modifiers in (
                (Qt.Key.Key_F2, Qt.KeyboardModifier.NoModifier),
                (Qt.Key.Key_Return, Qt.KeyboardModifier.ControlModifier),
                (Qt.Key.Key_Enter, Qt.KeyboardModifier.ControlModifier | Qt.KeyboardModifier.KeypadModifier),
            ):
                with self.subTest(key=key, modifiers=modifiers):
                    overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
                    overlay._selection = QRect(10, 8, 30, 20)
                    copied: list[QImage] = []
                    sent: list[QImage] = []
                    overlay.copy_requested.connect(copied.append)
                    overlay.send_requested.connect(sent.append)

                    QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, key, modifiers))

                    self.assertEqual(len(copied), 1)
                    self.assertEqual(len(sent), 1)
                    self.assertEqual(sent[0].size(), QSize(30, 20))

    def test_capture_starts_without_encoding_or_listing_history(self) -> None:
        image = QImage(200, 100, QImage.Format.Format_RGB888)
        image.fill(Qt.GlobalColor.blue)
        with (
            tempfile.TemporaryDirectory() as directory,
            patch("rabiroute_tray.system_screenshot.capture_desktop_image", return_value=image) as grab,
            patch("rabiroute_tray.system_screenshot.screenshot_history") as history,
            patch("rabiroute_tray.system_screenshot.save_screenshot_image") as save,
        ):
            controller = SystemScreenshotController(None, Path(directory), lambda: [], lambda *_: None)
            controller._settings = ScreenshotSettings(enabled=True)
            self.addCleanup(controller.stop)
            controller.request_capture()
            controller.request_capture()
            self.assertTrue(self._wait_for(lambda: controller._capture_overlay is not None, 1000))
            overlay = controller._capture_overlay
            self.assertEqual(overlay._image.pixelColor(0, 0), QColor(Qt.GlobalColor.blue))
            grab.assert_called_once()
            overlay._set_selection(QRect(10, 8, 30, 20))
            overlay._complete_selection()
            history.assert_not_called()
            save.assert_not_called()
            overlay.close()
            self.assertFalse(list(Path(directory).iterdir()))

    def test_prepared_overlay_is_hidden_and_contains_no_desktop_pixels(self) -> None:
        controller = SystemScreenshotController(None, Path(tempfile.gettempdir()), lambda: [], lambda *_: None)
        self.addCleanup(controller.stop)
        controller._started = True
        controller._settings = ScreenshotSettings(enabled=True)
        with patch("rabiroute_tray.system_screenshot.capture_desktop_image") as grab:
            controller._prepare_overlay()
            prepared = controller._prepared_overlay
            self.assertFalse(prepared.isVisible())
            self.assertFalse(prepared._color_tip.isVisible())
            self.assertTrue(prepared._image.isNull())
            grab.assert_not_called()
            grab.return_value = QImage(100, 60, QImage.Format.Format_RGB32)
            grab.return_value.fill(Qt.GlobalColor.blue)
            controller.request_capture()
            self.assertTrue(self._wait_for(lambda: controller._capture_overlay is not None))
            self.assertIs(controller._capture_overlay, prepared)
            self.assertIsNone(controller._prepared_overlay)
            grab.assert_called_once()

    def test_capture_failure_leaves_no_overlay_and_can_retry(self) -> None:
        notifications = []
        controller = SystemScreenshotController(
            None, Path(tempfile.gettempdir()), lambda: [],
            lambda *args: notifications.append(args),
        )
        controller._settings = ScreenshotSettings(enabled=True)
        image = QImage(200, 100, QImage.Format.Format_ARGB32)
        image.fill(Qt.GlobalColor.blue)
        with patch(
            "rabiroute_tray.system_screenshot.capture_desktop_image",
            side_effect=[RuntimeError("capture unavailable"), image],
        ):
            controller.request_capture()
            self.assertTrue(self._wait_for(lambda: bool(notifications), 1000))
            self.assertIsNone(controller._capture_overlay)
            self.assertIn("capture unavailable", notifications[0][1])
            controller.request_capture()
            self.assertTrue(self._wait_for(lambda: controller._capture_overlay is not None, 1000))
        controller.stop()

    def test_captured_virtual_desktop_uses_one_native_canvas_in_one_overlay(self) -> None:
        controller = SystemScreenshotController(
            None, Path(tempfile.gettempdir()), lambda: [], lambda *_: None,
        )
        image = QImage(250, 150, QImage.Format.Format_ARGB32)
        image.fill(Qt.GlobalColor.blue)
        screens = (
            _FakeScreen(QRect(0, 0, 100, 100), 1.0, "Left"),
            _FakeScreen(QRect(100, 0, 100, 100), 1.5, "Right"),
        )

        with patch("rabiroute_tray.system_screenshot.QApplication.screens", return_value=list(screens)):
            controller._open_capture_overlay(None, (image, QPoint()))

        overlay = controller._capture_overlay
        self.assertEqual(overlay.geometry(), QRect(0, 0, 200, 100))
        self.assertIsNotNone(overlay.capture_layout)
        self.assertEqual(overlay.capture_layout.segments, ())
        self.assertEqual(overlay._source_rect(QRect(110, 10, 20, 20)), QRect(138, 15, 24, 30))
        controller.stop()

    def test_native_canvas_preserves_negative_origin_hover_crop_and_history(self) -> None:
        # Three physical monitors, including 200% and 150% displays to the left.
        native = QRect(-7680, -729, 10240, 2171)
        image = QImage(native.size(), QImage.Format.Format_ARGB32)
        image.fill(Qt.GlobalColor.blue)
        overlay = ScreenshotCaptureOverlay(ScreenshotHistory(()), QRect(-7680, -729, 5120, 1086))
        overlay.set_capture_image(image)
        layout = ScreenCaptureLayout(overlay.geometry(), image.size(), (), native)
        overlay.set_capture_layout(layout)
        self.assertEqual(ScreenCaptureLayout.from_payload(layout.to_payload()), layout)
        candidate = ScreenshotWindowCandidate(QRect(-3800, -600, 600, 400))
        selection = overlay._selection_from_window_candidate(candidate)
        overlay._window_candidates = (candidate,)
        overlay._update_window_hover(selection.center())
        self.assertEqual(overlay._hover_window_candidate, candidate)
        source = overlay._source_rect(selection)
        self.assertLessEqual(abs(source.x() - 3880), 1)
        self.assertLessEqual(abs(source.y() - 129), 1)
        self.assertLessEqual(abs(source.width() - 600), 1)
        self.assertLessEqual(abs(source.height() - 400), 1)
        self.assertEqual(overlay._source_rect(overlay.rect()), image.rect())
        overlay.close()

    def test_ctrl_a_and_snapping_stay_on_pointer_monitor_but_drags_can_span(self) -> None:
        screens = [_FakeScreen(QRect(-300, 0, 200, 160), 1.5), _FakeScreen(QRect(0, 0, 320, 240), 1)]
        native = QRect(-300, 0, 620, 240)
        overlay = ScreenshotCaptureOverlay(ScreenshotHistory(()), native)
        self.addCleanup(overlay.close)
        image = QImage(native.size(), QImage.Format.Format_RGB32)
        image.fill(Qt.GlobalColor.green)
        overlay.set_capture_image(image, ScreenCaptureLayout(native, image.size(), (), native))
        candidate = ScreenshotWindowCandidate(QRect(-120, 0, 300, 180))
        with patch("rabiroute_tray.system_screenshot.QApplication.screens", return_value=screens):
            for x, expected in [(290, QRect(0, 0, 300, 240)), (310, QRect(300, 0, 320, 240))]:
                overlay._pointer_position = QPoint(x, 50)
                QTest.keyClick(overlay, Qt.Key.Key_A, Qt.KeyboardModifier.ControlModifier)
                self.assertEqual(overlay._selection, expected)
                self.assertEqual(overlay._selection_from_window_candidate(candidate),
                                 QRect(180, 0, 300, 180).intersected(expected))
                self.assertTrue(expected.contains(overlay._color_tip_position(overlay._pointer_position)))
            overlay._set_selection(QRect(250, 10, 100, 100))
            self.assertEqual(overlay._image_selection().size(), QSize(100, 100))

    def test_native_canvas_tracks_delayed_window_resize(self) -> None:
        image = QImage(1000, 600, QImage.Format.Format_ARGB32)
        image.fill(Qt.GlobalColor.blue)
        overlay = ScreenshotCaptureOverlay(ScreenshotHistory(()), QRect(0, 0, 500, 300))
        overlay.set_capture_image(image)
        overlay.set_capture_layout(ScreenCaptureLayout(overlay.geometry(), image.size(), (), QRect(-800, -50, 1000, 600)))
        overlay.show()
        overlay.resize(1000, 600)
        QApplication.processEvents()
        self.assertEqual(overlay.capture_layout.virtual_geometry.size(), overlay.size())
        self.assertEqual(overlay._source_rect(QRect(200, 100, 100, 80)), QRect(200, 100, 100, 80))
        overlay.close()

    def test_window_candidate_hover_uses_the_current_cursor_without_mouse_move(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            local_point = QPoint(15, 12)
            selection = QRect(10, 8, 50, 30)
            candidate = ScreenshotWindowCandidate(QRect(overlay.mapToGlobal(selection.topLeft()), selection.size()))

            with patch("rabiroute_tray.system_screenshot.QCursor.pos", return_value=overlay.mapToGlobal(local_point)):
                overlay.set_window_candidates((candidate,))

            self.assertEqual(overlay._pointer_position, local_point)
            self.assertEqual(overlay._hover_window_candidate, candidate)
            overlay.close()

    def test_hovered_window_candidate_is_focused_by_a_confirm_action_without_a_click(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            selection = QRect(10, 8, 50, 30)
            candidate = ScreenshotWindowCandidate(QRect(overlay.mapToGlobal(selection.topLeft()), selection.size()))
            copied: list[QImage] = []
            overlay.copy_requested.connect(copied.append)
            overlay.set_window_candidates((candidate,))

            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseMove, QPointF(15, 12), QPointF(15, 12), Qt.MouseButton.NoButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier),
            )
            self.assertEqual(overlay._hover_window_candidate, candidate)
            QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_Return, Qt.KeyboardModifier.NoModifier))

            self.assertEqual(len(copied), 1)
            self.assertEqual(copied[0].size(), QSize(50, 30))
            self.assertEqual(overlay._selection, selection)
            overlay.close()

    def test_color_follow_does_not_repaint_the_full_overlay_while_staying_on_one_candidate(self) -> None:
        class CountingOverlay(ScreenshotCaptureOverlay):
            def __init__(self, *args, **kwargs) -> None:
                self.update_calls = 0
                super().__init__(*args, **kwargs)

            def update(self, *args) -> None:
                self.update_calls += 1
                super().update(*args)

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = CountingOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            candidate_rect = QRect(10, 8, 50, 30)
            candidate = ScreenshotWindowCandidate(QRect(overlay.mapToGlobal(candidate_rect.topLeft()), candidate_rect.size()))
            # Hold the initial pointer inside this candidate. An actual transition
            # from another window must repaint its outline once.
            with patch("rabiroute_tray.system_screenshot.QCursor.pos",
                       return_value=overlay.mapToGlobal(QPoint(14, 12))):
                overlay.set_window_candidates((candidate,))
            self.assertEqual(overlay._hover_window_candidate, candidate)
            overlay.update_calls = 0

            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseMove, QPointF(15, 12), QPointF(15, 12), Qt.MouseButton.NoButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier),
            )
            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseMove, QPointF(25, 18), QPointF(25, 18), Qt.MouseButton.NoButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier),
            )

            self.assertEqual(overlay.update_calls, 0)
            overlay.close()

    def test_hovered_window_click_selects_the_window_without_confirming_an_action(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            selection = QRect(10, 8, 50, 30)
            candidate = ScreenshotWindowCandidate(QRect(overlay.mapToGlobal(selection.topLeft()), selection.size()))
            copied: list[QImage] = []
            pinned: list[QImage] = []
            sent: list[QImage] = []
            overlay.copy_requested.connect(copied.append)
            overlay.pin_requested.connect(lambda image, _origin: pinned.append(image))
            overlay.send_requested.connect(sent.append)
            overlay.set_window_candidates((candidate,))

            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseMove, QPointF(15, 12), QPointF(15, 12), Qt.MouseButton.NoButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier),
            )
            self.assertEqual(overlay._hover_window_candidate, candidate)
            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseButtonPress, QPointF(15, 12), QPointF(15, 12), Qt.MouseButton.LeftButton, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier),
            )
            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseButtonRelease, QPointF(15, 12), QPointF(15, 12), Qt.MouseButton.LeftButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier),
            )

            self.assertEqual(overlay._selection, selection)
            self.assertEqual(copied, [])
            self.assertEqual(pinned, [])
            self.assertEqual(sent, [])
            overlay.close()

    def test_dragging_after_a_window_candidate_click_returns_to_manual_selection(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            candidate_selection = QRect(10, 8, 50, 30)
            candidate = ScreenshotWindowCandidate(QRect(overlay.mapToGlobal(candidate_selection.topLeft()), candidate_selection.size()))
            overlay.set_window_candidates((candidate,))
            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseMove, QPointF(15, 12), QPointF(15, 12), Qt.MouseButton.NoButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier),
            )
            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseButtonPress, QPointF(15, 12), QPointF(15, 12), Qt.MouseButton.LeftButton, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier),
            )
            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseMove, QPointF(70, 45), QPointF(70, 45), Qt.MouseButton.NoButton, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier),
            )
            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseButtonRelease, QPointF(70, 45), QPointF(70, 45), Qt.MouseButton.LeftButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier),
            )

            self.assertFalse(overlay._candidate_click_pending)
            self.assertEqual(overlay._selection.topLeft(), QPoint(15, 12))
            self.assertNotEqual(overlay._selection, candidate_selection)
            overlay.close()

    def test_c_copies_the_current_color_without_entering_a_separate_mode(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(QColor("#12ab34"))
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            copied: list[QImage] = []
            colors: list[str] = []
            overlay.copy_requested.connect(copied.append)
            overlay.color_copy_requested.connect(colors.append)

            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseMove, QPointF(20, 18), QPointF(20, 18), Qt.MouseButton.NoButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier),
            )
            self.assertEqual(overlay._color_value_label.text(), "#12AB34")
            self.assertTrue(overlay._color_tip.testAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents))
            self.assertEqual(overlay._color_tip.size(), QSize(224, 156))
            self.assertEqual(overlay._color_tip.copy_hint.text(), "C 取色")
            self.assertEqual(overlay._color_tip.format_hint.text(), "Shift 切换 RGB / HTML")
            self.assertEqual(overlay._color_tip.copy_hint.geometry().top(), overlay._color_tip.format_hint.geometry().top())
            self.assertGreater(overlay._color_swatch.geometry().top(), overlay._color_magnifier.geometry().bottom())
            self.assertIn("#12AB34", overlay._color_swatch.styleSheet())
            magnifier = overlay._color_magnifier.pixmap().toImage()
            self.assertEqual(magnifier.size(), QSize(110, 110))
            self.assertEqual(magnifier.pixelColor(5, 5), QColor("#12ab34"))
            QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_C, Qt.KeyboardModifier.NoModifier))

            self.assertEqual(colors, ["#12AB34"])
            self.assertEqual(copied, [])
            self.assertTrue(overlay._selection.isEmpty())
            self.assertTrue(overlay.copy_current_color())
            overlay.close()

    def test_candidate_hover_keeps_color_tip_above_overlay_and_copies_color(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(500, 400, QImage.Format.Format_ARGB32)
            image.fill(QColor("#12ab34"))
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 500, 400))
            colors: list[str] = []
            overlay.color_copy_requested.connect(colors.append)
            overlay._pointer_position = QPoint(25, 25)
            candidate = ScreenshotWindowCandidate(QRect(overlay.mapToGlobal(QPoint(10, 10)), QSize(300, 250)))
            overlay.set_window_candidates((candidate,))
            self.assertTrue(overlay._color_tip.isVisible())

            # Production raises the capture window after pixels initialize the tip.
            with patch.object(overlay._color_tip, "raise_") as raise_tip:
                overlay.show()
                overlay.raise_()
                for point in (QPoint(30, 30), QPoint(45, 45)):
                    QApplication.sendEvent(
                        overlay,
                        QMouseEvent(QEvent.Type.MouseMove, QPointF(point), QPointF(point), Qt.MouseButton.NoButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier),
                    )
                self.assertGreaterEqual(raise_tip.call_count, 2)

            self.assertEqual(overlay._hover_window_candidate, candidate)
            self.assertTrue(overlay._selection.isEmpty())
            self.assertTrue(overlay._color_tip.isVisible())
            self.assertEqual(overlay._color_value_label.text(), "#12AB34")
            QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_C, Qt.KeyboardModifier.NoModifier))
            self.assertEqual(colors, ["#12AB34"])
            self.assertTrue(overlay._selection.isEmpty())
            self.assertTrue(overlay._focus_hovered_window_candidate())
            self.assertFalse(overlay._color_tip.isVisible())
            overlay.close()

    def test_shift_toggles_color_format_without_committing_candidate_or_copying(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(500, 400, QImage.Format.Format_ARGB32)
            image.fill(QColor("#12ab34"))
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 500, 400))
            colors: list[str] = []
            overlay.color_copy_requested.connect(colors.append)
            overlay._pointer_position = QPoint(25, 25)
            candidate = ScreenshotWindowCandidate(QRect(overlay.mapToGlobal(QPoint(10, 10)), QSize(300, 250)))
            overlay.set_window_candidates((candidate,))
            try:
                QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_Shift, Qt.KeyboardModifier.ShiftModifier))
                self.assertEqual(overlay._color_value_label.text(), "rgb(18, 171, 52)")
                self.assertEqual(overlay._color_tip.copy_hint.text(), "C 取色")
                self.assertEqual(colors, [])
                self.assertTrue(overlay._selection.isEmpty())
                self.assertEqual(overlay._hover_window_candidate, candidate)
                self.assertTrue(overlay._color_tip.isVisible())
                self.assertIn("#12AB34", overlay._color_swatch.styleSheet())
                for modifiers, repeat in ((Qt.KeyboardModifier.ShiftModifier, True), (Qt.KeyboardModifier.ControlModifier | Qt.KeyboardModifier.ShiftModifier, False)):
                    QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_Shift, modifiers, "", repeat))
                    self.assertEqual(overlay._color_value_label.text(), "rgb(18, 171, 52)")
                QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyRelease, Qt.Key.Key_Shift, Qt.KeyboardModifier.NoModifier))
                QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_C, Qt.KeyboardModifier.NoModifier))
                self.assertEqual(colors, [overlay._color_value_label.text()])
                QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_Shift, Qt.KeyboardModifier.ShiftModifier))
                self.assertEqual(overlay._color_value_label.text(), "#12AB34")
                self.assertEqual(overlay._color_tip.copy_hint.text(), "C 取色")
                QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_C, Qt.KeyboardModifier.NoModifier))
                self.assertEqual(colors, ["rgb(18, 171, 52)", "#12AB34"])
                self.assertTrue(overlay._focus_hovered_window_candidate())
                QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_Shift, Qt.KeyboardModifier.ShiftModifier))
                self.assertFalse(overlay._color_tip.isVisible())
                with patch.object(overlay, "_copy") as copy_selection:
                    QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_C, Qt.KeyboardModifier.ControlModifier))
                    copy_selection.assert_called_once()
                self.assertEqual(colors, ["rgb(18, 171, 52)", "#12AB34"])
            finally:
                overlay.close()

    def test_pinned_image_has_no_buttons_even_on_hover_and_keeps_copy_shortcut(self) -> None:
        image = QImage(100, 60, QImage.Format.Format_ARGB32)
        image.fill(QColor("#12ab34"))
        pin = PinnedImageWindow(image, QPoint(20, 20))
        pin.show()
        QApplication.sendEvent(pin, QEnterEvent(QPointF(15, 12), QPointF(15, 12), QPointF(35, 32)))
        self.assertEqual(pin.findChildren(QPushButton), [])
        self.assertEqual(pin.size(), image.size())
        self.assertEqual(pin._image_label.geometry(), pin.rect())
        clipboard = QApplication.clipboard()
        with patch.object(clipboard, "setImage") as set_image:
            QApplication.sendEvent(pin, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_C, Qt.KeyboardModifier.ControlModifier))
            set_image.assert_called_once()
            self.assertEqual(set_image.call_args.args[0], image)
        pin.close()

    def test_color_tip_is_an_independent_mouse_transparent_window(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(500, 400, QImage.Format.Format_ARGB32)
            image.fill(QColor("#12ab34"))
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(120, 80, 500, 400))
            cursor = QPoint(32, 380)

            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseMove, QPointF(cursor), QPointF(cursor), Qt.MouseButton.NoButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier),
            )

            tip = overlay._color_tip
            self.assertIsNone(tip.parentWidget())
            self.assertTrue(tip.testAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents))
            self.assertTrue(tip.windowFlags() & Qt.WindowType.WindowTransparentForInput)
            self.assertLess(tip.geometry().bottom(), overlay.mapToGlobal(cursor).y())
            overlay.close()
            self.assertFalse(tip.isVisible())

    def test_color_tip_moves_above_the_cursor_near_the_bottom_edge(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(500, 400, QImage.Format.Format_ARGB32)
            image.fill(QColor("#12ab34"))
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 500, 400))
            cursor = QPoint(32, 380)

            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseMove, QPointF(cursor), QPointF(cursor), Qt.MouseButton.NoButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier),
            )

            self.assertLess(overlay._color_tip.geometry().bottom(), cursor.y())
            overlay.close()

    def test_dragging_selection_repaints_only_the_changed_region(self) -> None:
        class TrackingOverlay(ScreenshotCaptureOverlay):
            def __init__(self, *args, **kwargs) -> None:
                self.update_calls: list[tuple[object, ...]] = []
                super().__init__(*args, **kwargs)

            def update(self, *args) -> None:
                self.update_calls.append(args)
                super().update(*args)

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(1000, 600, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = TrackingOverlay(ScreenshotHistory((path,)), QRect(0, 0, 1000, 600))

            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseButtonPress, QPointF(100, 100), QPointF(100, 100), Qt.MouseButton.LeftButton, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier),
            )
            overlay.update_calls.clear()
            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseMove, QPointF(420, 280), QPointF(420, 280), Qt.MouseButton.NoButton, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier),
            )

            self.assertEqual(len(overlay.update_calls), 1)
            dirty = overlay.update_calls[0][0]
            self.assertIsInstance(dirty, QRect)
            self.assertNotEqual(dirty, overlay.rect())
            self.assertTrue(dirty.contains(overlay._selection))
            overlay.close()

    def test_moving_selection_repaints_only_the_old_and_new_selection_area(self) -> None:
        class TrackingOverlay(ScreenshotCaptureOverlay):
            def __init__(self, *args, **kwargs) -> None:
                self.update_calls: list[tuple[object, ...]] = []
                super().__init__(*args, **kwargs)

            def update(self, *args) -> None:
                self.update_calls.append(args)
                super().update(*args)

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(1000, 600, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = TrackingOverlay(ScreenshotHistory((path,)), QRect(0, 0, 1000, 600))
            original = QRect(100, 100, 220, 140)
            overlay._selection = QRect(original)
            overlay._complete_selection()
            overlay.update_calls.clear()

            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseButtonPress, QPointF(130, 120), QPointF(130, 120), Qt.MouseButton.LeftButton, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier),
            )
            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseMove, QPointF(230, 190), QPointF(230, 190), Qt.MouseButton.NoButton, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier),
            )

            self.assertEqual(len(overlay.update_calls), 1)
            dirty = overlay.update_calls[0][0]
            self.assertIsInstance(dirty, QRect)
            self.assertNotEqual(dirty, overlay.rect())
            self.assertTrue(dirty.contains(original))
            self.assertTrue(dirty.contains(overlay._selection))
            self.assertTrue(overlay._toolbar.isHidden())
            overlay.close()

    def test_selection_edge_handle_resizes_the_existing_area(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            overlay._selection = QRect(10, 8, 30, 20)

            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseButtonPress, QPointF(39, 18), QPointF(39, 18), Qt.MouseButton.LeftButton, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier),
            )
            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseMove, QPointF(65, 18), QPointF(65, 18), Qt.MouseButton.NoButton, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier),
            )
            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseButtonRelease, QPointF(65, 18), QPointF(65, 18), Qt.MouseButton.LeftButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier),
            )

            self.assertEqual(overlay._selection, QRect(10, 8, 56, 20))
            overlay.close()

    def test_rectangle_arrow_and_text_annotations_are_baked_into_the_selected_image(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.white)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            overlay._selection = QRect(0, 0, 100, 60)
            overlay._annotations = [
                ScreenshotAnnotation(ScreenshotAnnotationTool.RECTANGLE, QPoint(10, 10), QPoint(30, 25), "#ef4444", 3),
                ScreenshotAnnotation(ScreenshotAnnotationTool.ARROW, QPoint(40, 12), QPoint(70, 28), "#3b82f6", 3),
                ScreenshotAnnotation(ScreenshotAnnotationTool.TEXT, QPoint(12, 34), QPoint(12, 34), "#22c55e", 3, "注", 18),
            ]

            rendered = overlay._image_selection()

            self.assertEqual(rendered.size(), QSize(100, 60))
            self.assertGreater(rendered.pixelColor(10, 10).red(), 180)
            self.assertGreater(rendered.pixelColor(55, 20).blue(), 100)
            self.assertTrue(any(rendered.pixelColor(x, y) != QColor(Qt.GlobalColor.white) for y in range(34, 58) for x in range(12, 80)))
            overlay.close()

    def test_annotation_tools_add_and_undo_a_rectangle(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.white)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            overlay._selection = QRect(10, 8, 80, 40)
            overlay._set_annotation_tool(ScreenshotAnnotationTool.RECTANGLE)

            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseButtonPress, QPointF(22, 18), QPointF(22, 18), Qt.MouseButton.LeftButton, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier),
            )
            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseMove, QPointF(60, 34), QPointF(60, 34), Qt.MouseButton.NoButton, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier),
            )
            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseButtonRelease, QPointF(60, 34), QPointF(60, 34), Qt.MouseButton.LeftButton, Qt.MouseButton.NoButton, Qt.KeyboardModifier.NoModifier),
            )

            self.assertEqual(len(overlay._annotations), 1)
            self.assertEqual(overlay._annotations[0].tool, ScreenshotAnnotationTool.RECTANGLE)
            overlay._undo_annotation()
            self.assertEqual(overlay._annotations, [])
            overlay.close()

    def test_screenshot_toolbar_uses_icons_and_exposes_the_selected_state(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 200, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.white)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 200))

            for button in overlay._annotation_tool_buttons.values():
                self.assertFalse(button.icon().isNull())
                self.assertTrue(button.accessibleName())
            self.assertFalse(overlay._copy_button.icon().isNull())
            self.assertFalse(overlay._pin_button.icon().isNull())
            self.assertFalse(overlay._send_button.icon().isNull())
            self.assertTrue(overlay._selection_tool_button.isChecked())
            self.assertEqual(overlay._selection_tool_button.accessibleName(), "调整选区")

            overlay._set_annotation_tool(ScreenshotAnnotationTool.ARROW)
            self.assertFalse(overlay._selection_tool_button.isChecked())
            self.assertTrue(overlay._arrow_tool_button.isChecked())

            selected_color = "#3B82F6"
            overlay._set_annotation_color(selected_color)
            self.assertEqual(overlay._annotation_color_buttons[selected_color].property("selected"), True)
            self.assertEqual(overlay._annotation_color_buttons["#EF4444"].property("selected"), False)
            self.assertEqual(overlay._undo_shortcut.key().toString(), "Ctrl+Z")
            self.assertIs(overlay._text_smaller_button.parentWidget(), overlay._text_properties_bar)
            self.assertIs(overlay._text_larger_button.parentWidget(), overlay._text_properties_bar)
            self.assertIs(overlay._text_font_size_label.parentWidget(), overlay._text_properties_bar)
            self.assertNotIn(overlay._text_smaller_button, overlay._toolbar.findChildren(type(overlay._text_smaller_button)))
            self.assertNotIn(overlay._text_larger_button, overlay._toolbar.findChildren(type(overlay._text_larger_button)))
            overlay.show()
            QApplication.processEvents()
            overlay._selection = QRect(10, 8, 80, 40)
            overlay._complete_selection()
            toolbar_width = overlay._toolbar.width()
            overlay._set_annotation_tool(ScreenshotAnnotationTool.TEXT)
            self.assertTrue(overlay._text_properties_bar.isVisible())
            self.assertGreaterEqual(overlay._text_properties_bar.y(), overlay._toolbar.y() + overlay._toolbar.height())
            self.assertEqual(overlay._toolbar.width(), toolbar_width)
            overlay._set_annotation_tool(ScreenshotAnnotationTool.ARROW)
            self.assertFalse(overlay._text_properties_bar.isVisible())
            overlay._annotations = [ScreenshotAnnotation(ScreenshotAnnotationTool.RECTANGLE, QPoint(10, 10), QPoint(20, 20))]
            overlay._undo_shortcut.activated.emit()
            self.assertEqual(overlay._annotations, [])
            overlay.close()

    def test_screenshot_toolbar_is_right_aligned_to_the_selection(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(760, 300, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.white)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 760, 300))
            overlay.show()
            QApplication.processEvents()

            overlay._selection = QRect(100, 60, 600, 120)
            overlay._complete_selection()

            self.assertEqual(
                overlay._toolbar.x() + overlay._toolbar.width(),
                overlay._selection.right() + 1,
            )
            overlay.close()

    def test_screenshot_toolbar_avoids_the_taskbar_area(self) -> None:
        # 800x800 screen with a 48px taskbar: the available area stops at 752.
        screen = _FakeScreen(QRect(0, 0, 800, 800), 1.0, "Main", QRect(0, 0, 800, 752))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(800, 800, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.white)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 800, 800))
            overlay.show()
            QApplication.processEvents()

            with patch("rabiroute_tray.system_screenshot.QApplication.screenAt", return_value=screen):
                overlay._selection = QRect(100, 691, 300, 40)
                overlay._complete_selection()
                toolbar = overlay._toolbar.geometry()

            self.assertTrue(QRect(0, 0, 800, 752).contains(toolbar))
            self.assertLessEqual(toolbar.bottom(), 752 - 8)
            overlay.close()

    def test_screenshot_toolbar_uses_the_screen_that_owns_the_selection(self) -> None:
        left = _FakeScreen(QRect(0, 0, 800, 800), 1.0, "Left")
        right = _FakeScreen(QRect(800, 0, 800, 800), 1.0, "Right", QRect(800, 0, 800, 700))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(1600, 800, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.white)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 1600, 800))
            overlay.show()
            QApplication.processEvents()

            with patch(
                "rabiroute_tray.system_screenshot.QApplication.screenAt",
                side_effect=lambda point: right if point.x() >= 800 else left,
            ):
                overlay._selection = QRect(1200, 640, 200, 120)
                overlay._complete_selection()
                toolbar = overlay._toolbar.geometry()

            self.assertTrue(QRect(800, 0, 800, 700).contains(toolbar))
            overlay.close()

    def test_screenshot_toolbar_keeps_its_origin_visible_on_a_tiny_overlay(self) -> None:
        screen = _FakeScreen(QRect(0, 0, 800, 800), 1.0, "Main")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(300, 200, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.white)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 300, 200))
            overlay.show()
            QApplication.processEvents()

            with patch("rabiroute_tray.system_screenshot.QApplication.screenAt", return_value=screen):
                overlay._selection = QRect(0, 0, 300, 200)
                overlay._complete_selection()
                toolbar = overlay._toolbar.geometry()

            self.assertGreaterEqual(toolbar.x(), 0)
            self.assertGreaterEqual(toolbar.y(), 0)
            overlay.close()

    def test_resize_reanchors_a_visible_toolbar(self) -> None:
        screen = _FakeScreen(QRect(0, 0, 800, 800), 1.0, "Main")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(800, 800, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.white)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 800, 800))
            overlay.show()
            QApplication.processEvents()

            with patch("rabiroute_tray.system_screenshot.QApplication.screenAt", return_value=screen):
                overlay._selection = QRect(100, 100, 400, 100)
                overlay._complete_selection()
                overlay.resize(600, 400)
                QApplication.processEvents()
                toolbar = overlay._toolbar.geometry()

            self.assertTrue(overlay.rect().contains(toolbar))
            overlay.close()

    def test_text_annotation_commits_the_editor_value(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.white)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            overlay._selection = QRect(10, 8, 80, 40)
            overlay._set_annotation_tool(ScreenshotAnnotationTool.TEXT)
            overlay._start_text_annotation(QPoint(20, 20))
            self.assertIsNotNone(overlay._text_editor)
            self.assertIn("background: transparent", overlay._text_editor.styleSheet())  # type: ignore[union-attr]
            self.assertIn("border: none", overlay._text_editor.styleSheet())  # type: ignore[union-attr]
            self.assertEqual(overlay._text_editor.placeholderText(), "")  # type: ignore[union-attr]
            overlay._text_editor.setPlainText("重点")  # type: ignore[union-attr]
            overlay._commit_text_annotation()

            self.assertEqual(len(overlay._annotations), 1)
            self.assertEqual(overlay._annotations[0].text, "重点")
            self.assertEqual(overlay._annotations[0].tool, ScreenshotAnnotationTool.TEXT)
            overlay.close()

    def test_text_defaults_ime_continuation_and_style_history(self) -> None:
        from PySide6.QtGui import QInputMethodEvent
        from rabiroute_tray.screenshot_text import TextDefaults, TextEffects, ink_color
        self.assertEqual(ink_color(QColor("#D92035")).name(), "#ffffff")
        self.assertEqual(ink_color(QColor("#eeeeee")).name(), "#000000")
        self.assertEqual(TextDefaults.read({"color": "bad"}), TextDefaults())
        for scale in (1, 1.5):
            image = QImage(int(900 * scale), int(500 * scale), QImage.Format.Format_ARGB32)
            image.fill(QColor("#142637"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory(()), QRect(0, 0, 900, 500))
            overlay.set_capture_image(image)
            overlay.show()
            overlay._set_selection(QRect(30, 30, 810, 330))
            overlay._complete_selection()
            overlay._set_annotation_tool(ScreenshotAnnotationTool.TEXT)
            QApplication.processEvents()
            QTest.mouseClick(overlay, Qt.MouseButton.LeftButton, pos=QPoint(690, 80))
            editor = overlay._text_editor
            self.assertEqual(editor.font().pixelSize(), 20)
            self.assertTrue(editor.font().bold())
            for char in "这里需要检查登录按钮的位置":
                QApplication.sendEvent(editor, QInputMethodEvent("zhong", []))
                event = QInputMethodEvent()
                event.setCommitString(char)
                QApplication.sendEvent(editor, event)
                self.assertEqual(editor.pos(), QPoint(690, 80))
                self.assertEqual(editor.horizontalScrollBar().value(), 0)
                self.assertEqual(editor.verticalScrollBar().value(), 0)
            self.assertGreater(editor.content_bounds().height(), 35)
            QTest.mouseClick(overlay, Qt.MouseButton.LeftButton, pos=QPoint(100, 140))
            self.assertIsNot(overlay._text_editor, editor)
            self.assertEqual(len(overlay._annotations), 1)
            annotation = overlay._annotations[0]
            self.assertEqual(annotation.color, "#D92035")
            self.assertEqual(annotation.font_size, 20 * scale)
            self.assertEqual(annotation.effects, TextEffects(True, True, False))
            self.assertEqual(ScreenshotAnnotation.from_payload(annotation.to_payload()), annotation)
            legacy = annotation.to_payload()
            del legacy["textEffects"]
            self.assertEqual(ScreenshotAnnotation.from_payload(legacy).effects, TextEffects(False, False, False))
            overlay._text_editor.setPlainText("  第二处")
            overlay._effects_buttons["shadow"].click()
            QTest.keyClick(overlay._text_editor, Qt.Key.Key_Tab)
            self.assertEqual(len(overlay._annotations), 2)
            self.assertEqual(overlay._annotations[-1].text, "  第二处")
            self.assertTrue(overlay._annotations[-1].effects.shadow)
            self.assertEqual(overlay._text_editor.x(), 100)
            overlay._text_editor.setPlainText("临时")
            self.assertTrue(overlay._editor_move.isVisible())
            for handle in (overlay._editor_move, overlay._editor_width):
                QTest.mousePress(handle, Qt.MouseButton.LeftButton, pos=QPoint(10, 10))
                QTest.mouseMove(handle, QPoint(42, 10))
                QTest.mouseRelease(handle, Qt.MouseButton.LeftButton)
            self.assertEqual(overlay._text_editor.x(), 132)
            self.assertTrue(overlay._text_editor.fixed_width)
            overlay._text_editor.clear()
            QTest.keyClick(overlay._text_editor, Qt.Key.Key_Escape)
            self.assertIsNone(overlay._text_editor)
            self.assertTrue(overlay.isVisible())
            overlay._select_text_annotation(annotation)
            overlay._adjust_annotation_font_size(2)
            overlay._undo_annotation()
            self.assertEqual(overlay._annotations[0], annotation)
            self.assertEqual(len(overlay._annotations), 2)
            result = overlay._image_selection()
            crop = result.copy(annotation.start.x()-int(30*scale), annotation.start.y()-int(30*scale), int(148*scale),int(60*scale))
            self.assertTrue(any(crop.pixelColor(x,y).green() > 225 for y in range(crop.height()) for x in range(crop.width())))
            overlay.close()

    def test_text_editor_range_grows_with_the_text_content(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(180, 120, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.black)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 180, 120))
            overlay._selection = QRect(10, 8, 160, 100)
            overlay._set_annotation_tool(ScreenshotAnnotationTool.TEXT)
            overlay._start_text_annotation(QPoint(20, 20))
            editor = overlay._text_editor
            self.assertIsNotNone(editor)
            overlay.show()
            QApplication.processEvents()
            empty_size = editor.content_bounds().size()  # type: ignore[union-attr]

            editor.setPlainText("XXXX")  # type: ignore[union-attr]
            one_line_size = editor.content_bounds().size()  # type: ignore[union-attr]
            self.assertGreater(one_line_size.width(), empty_size.width())

            editor.setPlainText("XXXX\nXXXXXXX\nXX")  # type: ignore[union-attr]
            multiline_size = editor.content_bounds().size()  # type: ignore[union-attr]
            self.assertGreater(multiline_size.width(), one_line_size.width())
            self.assertGreater(multiline_size.height(), one_line_size.height())
            self.assertEqual(overlay._text_editor_source_bounds, overlay._source_rect(editor.content_bounds()))  # type: ignore[union-attr]
            overlay.close()

    def test_text_overflow_keeps_the_editor_open_and_blocks_truncated_copy(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(180, 120, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.white)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 180, 120))
            overlay._selection = QRect(10, 8, 160, 100)
            overlay._set_annotation_tool(ScreenshotAnnotationTool.TEXT)
            overlay._start_text_annotation(QPoint(20, 20))
            overlay.show()
            QApplication.processEvents()
            overlay._text_editor.setPlainText("第一行\n第二行" * 80)  # type: ignore[union-attr]

            QApplication.sendEvent(
                overlay,
                QMouseEvent(QEvent.Type.MouseButtonPress, QPointF(170, 100), QPointF(170, 100), Qt.MouseButton.LeftButton, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.NoModifier),
            )

            self.assertIsNotNone(overlay._text_editor)
            self.assertFalse(overlay._run_selection_action("copy"))
            self.assertEqual(overlay._text_editor.toPlainText(), "第一行\n第二行" * 80)
            overlay._text_editor.setPlainText("第一行\n第二行")
            self.assertTrue(overlay._commit_text_annotation())
            self.assertEqual(overlay._annotations[0].text, "第一行\n第二行")
            overlay.close()

    def test_selected_text_can_reopen_move_resize_and_change_font_size(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(180, 120, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.white)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 180, 120))
            overlay._selection = QRect(10, 8, 160, 100)
            text = ScreenshotAnnotation(ScreenshotAnnotationTool.TEXT, QPoint(20, 20), QPoint(90, 54), "#ef4444", 3, "重点\n说明", 18)
            overlay._annotations = [text]
            overlay._select_text_annotation(text)

            overlay._update_selected_text_bounds(QRect(32, 26, 96, 48))
            moved = overlay._selected_text_annotation
            self.assertIsNotNone(moved)
            self.assertEqual(moved.start, QPoint(32, 26))  # type: ignore[union-attr]
            self.assertEqual(moved.end, QPoint(127, 73))  # type: ignore[union-attr]
            overlay._adjust_annotation_font_size(4)
            self.assertEqual(overlay._selected_text_annotation.font_size, 22)  # type: ignore[union-attr]

            overlay._start_text_annotation(QPoint(40, 32), overlay._selected_text_annotation)
            self.assertEqual(overlay._text_editor.toPlainText(), "重点\n说明")  # type: ignore[union-attr]
            overlay._text_editor.setPlainText("已修改\n文字")  # type: ignore[union-attr]
            overlay._commit_text_annotation()
            self.assertEqual(len(overlay._annotations), 1)
            self.assertEqual(overlay._annotations[0].text, "已修改\n文字")
            overlay.close()

    def test_existing_selection_can_be_dragged_without_changing_its_size(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(0, 0, 100, 60))
            overlay._selection = QRect(10, 8, 30, 20)

            QApplication.sendEvent(
                overlay,
                QMouseEvent(
                    QEvent.Type.MouseButtonPress,
                    QPointF(15, 12),
                    QPointF(15, 12),
                    Qt.MouseButton.LeftButton,
                    Qt.MouseButton.LeftButton,
                    Qt.KeyboardModifier.NoModifier,
                ),
            )
            QApplication.sendEvent(
                overlay,
                QMouseEvent(
                    QEvent.Type.MouseMove,
                    QPointF(45, 32),
                    QPointF(45, 32),
                    Qt.MouseButton.NoButton,
                    Qt.MouseButton.LeftButton,
                    Qt.KeyboardModifier.NoModifier,
                ),
            )
            QApplication.sendEvent(
                overlay,
                QMouseEvent(
                    QEvent.Type.MouseButtonRelease,
                    QPointF(45, 32),
                    QPointF(45, 32),
                    Qt.MouseButton.LeftButton,
                    Qt.MouseButton.NoButton,
                    Qt.KeyboardModifier.NoModifier,
                ),
            )

            self.assertEqual(overlay._selection, QRect(40, 28, 30, 20))
            overlay.close()

    def test_confirm_copies_immediately_and_saves_editable_history_in_background(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            image = QImage(100, 60, QImage.Format.Format_RGB888)
            image.fill(Qt.GlobalColor.blue)
            controller = SystemScreenshotController(None, root, lambda: [], lambda *_: None)
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory(()), QRect(0, 0, 100, 60))
            selection = QRect(10, 8, 30, 20)
            layout = ScreenCaptureLayout(overlay.geometry(), image.size(), ())
            overlay.set_capture_image(image, layout)
            overlay._selection = selection
            annotation = ScreenshotAnnotation(ScreenshotAnnotationTool.RECTANGLE, QPoint(14, 12), QPoint(22, 19))
            overlay._annotations.append(annotation)
            overlay.archive_requested.connect(controller._archive_capture)
            copied: list[QImage] = []
            overlay.copy_requested.connect(copied.append)

            overlay._copy()

            history_dir = root / ".rabiroute-message-images"
            self.assertEqual(len(copied), 1)
            self.assertEqual(copied[0].size(), selection.size())
            self.assertNotEqual(copied[0].pixelColor(4, 4), QColor(Qt.GlobalColor.blue))
            self.assertFalse(list(history_dir.glob("screenshot-*.png")))
            self.assertTrue(self._wait_for(lambda: bool(list(history_dir.glob("screenshot-*.png"))), 1000))
            self.assertFalse(list(history_dir.glob("capture-*.png")))

            reopened = ScreenshotCaptureOverlay(
                ScreenshotHistory(()), QRect(0, 0, 100, 60),
                ScreenshotRegionStore(root), history_provider=lambda: screenshot_history(history_dir),
            )
            reopened.set_capture_image(image)
            QTest.keyClick(reopened, Qt.Key.Key_Comma, Qt.KeyboardModifier.ShiftModifier)
            self.assertEqual(reopened._selection, selection)
            self.assertEqual(reopened._annotations, [annotation])
            self.assertEqual(reopened.capture_layout, layout)
            QTest.keyClick(reopened, Qt.Key.Key_Period, Qt.KeyboardModifier.ShiftModifier)
            self.assertIsNone(reopened._history.current)
            self.assertTrue(reopened._selection.isEmpty())
            reopened.close()
            controller.stop()

    def test_overlay_shortcuts_select_full_screen_and_switch_history(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            current = root / "current.png"
            previous = root / "previous.png"
            for path, color in ((current, Qt.GlobalColor.red), (previous, Qt.GlobalColor.green)):
                image = QImage(100, 60, QImage.Format.Format_ARGB32)
                image.fill(color)
                self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((current, previous)), QRect(0, 0, 100, 60))

            QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_A, Qt.KeyboardModifier.ControlModifier))
            self.assertEqual(overlay._selection, QRect(0, 0, 100, 60))
            QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_Comma, Qt.KeyboardModifier.ShiftModifier, "<"))
            self.assertEqual(overlay._history.index, 1)
            QApplication.sendEvent(overlay, QKeyEvent(QEvent.Type.KeyPress, Qt.Key.Key_Period, Qt.KeyboardModifier.ShiftModifier, ">"))
            self.assertEqual(overlay._history.index, 0)
            overlay.close()

    def test_region_history_restores_the_previous_area_for_a_saved_screen(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            store = ScreenshotRegionStore(root)
            source_rect = QRect(10, 8, 30, 20)
            store.remember(path, source_rect)

            overlay = ScreenshotCaptureOverlay(
                ScreenshotHistory((path,)),
                QRect(0, 0, 100, 60),
                store,
            )

            self.assertEqual(overlay._selection, source_rect)
            overlay.close()

    def test_region_history_persists_the_capture_layout(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / "screen.png"
            image = QImage(400, 100, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            layout = ScreenCaptureLayout(
                QRect(0, 0, 300, 100),
                QSize(400, 100),
                (ScreenCaptureSegment(QRect(100, 0, 200, 100), QRect(100, 0, 300, 100)),),
            )
            store = ScreenshotRegionStore(root)

            store.remember(path, image.rect(), layout)

            restored = store.get_layout(path)
            self.assertIsNotNone(restored)
            self.assertEqual(restored, layout)

    def test_pin_uses_the_selected_screen_position(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(120, 80, 100, 60))
            overlay._selection = QRect(10, 8, 30, 20)
            emitted: list[tuple[QImage, QRect]] = []
            overlay.pin_requested.connect(lambda selection, origin: emitted.append((selection, origin)))

            overlay._pin()

            self.assertEqual(len(emitted), 1)
            self.assertEqual(emitted[0][0].size(), QSize(30, 20))
            self.assertEqual(emitted[0][1].topLeft(), overlay.mapToGlobal(QPoint(10, 8)))
            self.assertEqual(emitted[0][1].size(), QSize(30, 20))

    def test_pin_confirmation_can_skip_auto_copy(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(
                ScreenshotHistory((path,)),
                QRect(0, 0, 100, 60),
                auto_copy_on_confirm=False,
            )
            overlay._selection = QRect(10, 8, 30, 20)
            copied: list[QImage] = []
            pinned: list[tuple[QImage, QRect]] = []
            overlay.copy_requested.connect(copied.append)
            overlay.pin_requested.connect(lambda selection, origin: pinned.append((selection, origin)))

            overlay.pin_selection()

            self.assertEqual(copied, [])
            self.assertEqual(len(pinned), 1)

    def test_pin_shortcut_pins_the_open_capture_selection(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "screen.png"
            image = QImage(100, 60, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.blue)
            self.assertTrue(image.save(str(path), "PNG"))
            overlay = ScreenshotCaptureOverlay(ScreenshotHistory((path,)), QRect(120, 80, 100, 60))
            overlay._selection = QRect(10, 8, 30, 20)
            controller = SystemScreenshotController(
                None,  # type: ignore[arg-type]
                Path(directory),
                lambda: [],
                lambda _title, _message, _is_error: None,
            )
            controller._settings = ScreenshotSettings(enabled=True)
            controller._capture_overlay = overlay
            emitted: list[tuple[QImage, QRect]] = []
            copied: list[QImage] = []
            overlay.pin_requested.connect(lambda selection, origin: emitted.append((selection, origin)))
            overlay.copy_requested.connect(copied.append)
            clipboard = QImage(24, 18, QImage.Format.Format_ARGB32)
            clipboard.fill(Qt.GlobalColor.red)
            QApplication.clipboard().setImage(clipboard)

            controller._pin_requested()

            self.assertEqual(len(emitted), 1)
            self.assertEqual(len(copied), 1)
            self.assertEqual(copied[0].size(), QSize(30, 20))
            self.assertEqual(emitted[0][0].size(), QSize(30, 20))
            self.assertEqual(emitted[0][1].topLeft(), overlay.mapToGlobal(QPoint(10, 8)))
            self.assertEqual(emitted[0][1].size(), QSize(30, 20))
            overlay.deleteLater()
            QApplication.processEvents()

    def test_pinned_store_persists_geometry_opacity_and_image(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            image = QImage(24, 18, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.yellow)
            store = PinnedScreenshotStore(root)
            record = store.create(image, QPoint(120, 80), QSize(24, 18), 0.8)

            loaded = store.load()
            self.assertEqual(len(loaded), 1)
            self.assertEqual(loaded[0].pin_id, record.pin_id)
            self.assertEqual(loaded[0].image_path.name, f"{record.pin_id}.png")
            self.assertEqual((loaded[0].x, loaded[0].y, loaded[0].width, loaded[0].height), (120, 80, 24, 18))
            self.assertAlmostEqual(loaded[0].opacity, 0.8)

            store.update(record.pin_id, QPoint(140, 90), QSize(30, 20), 0.6)
            updated = store.load()[0]
            self.assertEqual((updated.x, updated.y, updated.width, updated.height), (140, 90, 30, 20))
            self.assertAlmostEqual(updated.opacity, 0.6)

            store.delete(record.pin_id)
            self.assertEqual(store.load(), ())
            self.assertFalse(record.image_path.exists())

    def test_controller_restores_pinned_image_without_deleting_it_on_stop(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            image = QImage(24, 18, QImage.Format.Format_ARGB32)
            image.fill(Qt.GlobalColor.yellow)
            origin = QRect(120, 80, 24, 18)
            controller = SystemScreenshotController(
                None,  # type: ignore[arg-type]
                root,
                lambda: [],
                lambda _title, _message, _is_error: None,
            )

            controller._pin_image(image, origin)
            self.assertEqual(len(controller._pins), 1)
            controller.stop()
            self.assertEqual(len(PinnedScreenshotStore(root).load()), 1)

            restored = SystemScreenshotController(
                None,  # type: ignore[arg-type]
                root,
                lambda: [],
                lambda _title, _message, _is_error: None,
            )
            restored._restore_pinned_images()
            self.assertEqual(len(restored._pins), 1)
            pin = next(iter(restored._pins))
            self.assertEqual(pin.pos(), origin.topLeft())
            self.assertEqual(pin.size(), origin.size())

            pin._set_opacity(0.6)
            saved = PinnedScreenshotStore(root).load()[0]
            self.assertAlmostEqual(saved.opacity, 0.6)
            pin.close()
            QApplication.processEvents()
            self.assertEqual(PinnedScreenshotStore(root).load(), ())
            restored.stop()

    def test_plugin_catalog_controls_existing_screenshot_hotkeys(self) -> None:
        class FakeHotkey(QObject):
            activated = Signal()

            def __init__(self) -> None:
                super().__init__()
                self.configurations: list[tuple[bool, str]] = []

            def configure(self, enabled: bool, shortcut: str) -> None:
                self.configurations.append((enabled, shortcut))

            def stop(self) -> None:
                pass

        screenshot_hotkey = FakeHotkey()
        clipboard_hotkey = FakeHotkey()
        controller = SystemScreenshotController(
            None,  # type: ignore[arg-type]
            Path(tempfile.gettempdir()),
            lambda: [],
            lambda _title, _message, _is_error: None,
            hotkey=screenshot_hotkey,  # type: ignore[arg-type]
            clipboard_hotkey=clipboard_hotkey,  # type: ignore[arg-type]
        )
        controller._started = True
        controller._settings = ScreenshotSettings(True, "Ctrl+Alt+S", "F4", False)

        controller.set_plugin_hotkeys((
            _plugin_hotkey("capture-screenshot", "desktop.capture-screenshot", "Ctrl+Shift+S"),
        ))

        self.assertEqual(screenshot_hotkey.configurations[-1], (True, "Ctrl+Alt+S"))
        self.assertEqual(clipboard_hotkey.configurations[-1], (False, "F4"))
        controller.set_plugin_hotkeys((
            _plugin_hotkey("pin-clipboard-image", "desktop.pin-clipboard-image", "Ctrl+Alt+V"),
        ))
        self.assertEqual(screenshot_hotkey.configurations[-1], (False, "Ctrl+Alt+S"))
        self.assertEqual(clipboard_hotkey.configurations[-1], (True, "F4"))
        controller.stop()

    def test_public_plugin_actions_reuse_existing_capture_and_pin_paths(self) -> None:
        controller = SystemScreenshotController(
            None,  # type: ignore[arg-type]
            Path(tempfile.gettempdir()),
            lambda: [],
            lambda _title, _message, _is_error: None,
        )
        with patch.object(controller, "_capture_requested") as capture, patch.object(controller, "_pin_requested") as pin:
            controller.request_capture()
            controller.request_clipboard_pin()

        capture.assert_called_once_with()
        pin.assert_called_once_with()
        controller.stop()

    def test_settings_refresh_retries_after_a_transient_manager_error(self) -> None:
        class RetryManager:
            def __init__(self) -> None:
                self.calls = 0

            def desktop_settings(self) -> DesktopSettings:
                self.calls += 1
                if self.calls == 1:
                    raise OSError("Manager is starting")
                return DesktopSettings(True, "F1", "F3", False)

        class FakeHotkey(QObject):
            activated = Signal()

            def __init__(self) -> None:
                super().__init__()
                self.configurations: list[tuple[bool, str]] = []
                self.stopped = False

            def configure(self, enabled: bool, shortcut: str) -> None:
                self.configurations.append((enabled, shortcut))

            def stop(self) -> None:
                self.stopped = True

        with tempfile.TemporaryDirectory() as directory, patch("rabiroute_tray.system_screenshot.sync_startup_shortcut"):
            manager = RetryManager()
            screenshot_hotkey = FakeHotkey()
            clipboard_hotkey = FakeHotkey()
            controller = SystemScreenshotController(
                manager,  # type: ignore[arg-type]
                Path(directory),
                lambda: [],
                lambda _title, _message, _is_error: None,
                hotkey=screenshot_hotkey,  # type: ignore[arg-type]
                clipboard_hotkey=clipboard_hotkey,  # type: ignore[arg-type]
            )
            controller._settings_retry_delay_ms = 1
            controller.set_plugin_hotkeys((
                _plugin_hotkey("capture-screenshot", "desktop.capture-screenshot", "Ctrl+Shift+S"),
                _plugin_hotkey("pin-clipboard-image", "desktop.pin-clipboard-image", "Ctrl+Alt+V"),
            ))
            controller.start()
            deadline = time.monotonic() + 2
            while (
                time.monotonic() < deadline
                and (not screenshot_hotkey.configurations or screenshot_hotkey.configurations[-1] != (True, "F1"))
            ):
                QApplication.processEvents()
                time.sleep(0.01)

            self.assertGreaterEqual(manager.calls, 2)
            self.assertEqual(screenshot_hotkey.configurations[-1], (True, "F1"))
            self.assertEqual(clipboard_hotkey.configurations[-1], (True, "F3"))
            controller.stop()
            self.assertTrue(screenshot_hotkey.stopped)
            self.assertTrue(clipboard_hotkey.stopped)

    def test_login_shortcut_failure_notifies_once_until_recovery(self) -> None:
        from unittest.mock import Mock
        from rabiroute_tray.windows_app_identity import StartupShortcutConflict

        controller = Mock(_startup_failure=None)
        sync = SystemScreenshotController._sync_login_startup
        conflict = StartupShortcutConflict("cannot verify shortcut")
        results = [conflict, conflict, None, conflict, OSError("full"), OSError("still full"), None]
        with patch("rabiroute_tray.system_screenshot.sync_startup_shortcut", side_effect=results) as apply:
            for expected in (1, 1, 1, 2, 3, 3, 3):
                sync(controller, True)
                self.assertEqual(controller._notify.call_count, expected)
            self.assertEqual(apply.call_count, len(results))
        self.assertIn("RabiRoute.lnk", controller._notify.call_args_list[0].args[1])
        self.assertIn("磁盘空间", controller._notify.call_args.args[1])
        self.assertIsNone(controller._startup_failure)

    def test_clipboard_image_creates_a_pinned_window(self) -> None:
        image = QImage(24, 18, QImage.Format.Format_ARGB32)
        image.fill(Qt.GlobalColor.yellow)
        QApplication.clipboard().setImage(image)
        notifications: list[tuple[str, str, bool]] = []
        controller = SystemScreenshotController(
            None,  # type: ignore[arg-type]
            Path(tempfile.gettempdir()),
            lambda: [],
            lambda title, message, is_error: notifications.append((title, message, is_error)),
        )
        controller._settings = ScreenshotSettings(enabled=True)

        controller._pin_clipboard_image()

        self.assertEqual(len(controller._pins), 1)
        self.assertEqual(notifications, [])
        controller.stop()
    def test_composer_emits_entered_text_and_selected_persona(self) -> None:
        composer = ScreenshotComposer(
            Path("C:/tmp/rabiroute-screenshot.png"),
            [
                SelectionDeliveryTarget("route-a", "角色 A"),
                SelectionDeliveryTarget("route-b", "角色 B"),
            ],
        )
        emitted: list[tuple[str, str]] = []
        composer.send_requested.connect(lambda gateway_id, text: emitted.append((gateway_id, text)))
        composer.show()
        QTest.mouseClick(composer._target, Qt.MouseButton.LeftButton)
        channels = composer._target._channels
        QTest.mouseClick(channels.viewport(), Qt.MouseButton.LeftButton, pos=channels.visualItemRect(channels.item(1)).center())
        composer._text.setPlainText("  请查看截图中的按钮布局。  ")

        composer._send()

        self.assertEqual(emitted, [("route-b", "请查看截图中的按钮布局。")])
        composer.close()

    def test_composer_carries_the_rabiroute_brand_icon(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            image = Path(directory) / "capture.png"
            image.write_bytes(b"png")
            composer = ScreenshotComposer(image, [SelectionDeliveryTarget("route-a", "角色 A")])
            self.assertFalse(composer.windowIcon().isNull())
            self.assertTrue(composer.windowIcon().availableSizes())
            composer.close()

    def test_project_picker_shows_recent_directories_and_loads_each_agent_independently(self) -> None:
        composer = ScreenshotComposer(Path("capture.png"), [])
        self.addCleanup(composer.close)
        picker = composer._target
        picker._manager = object()
        picker.load_agents([{"provider": "codex", "label": "Codex"},
                            {"provider": "workbuddy", "label": "WorkBuddy"}], None)
        pending = []

        def schedule(operation, callback):
            pending.append(callback)

        def values():
            view = picker._projects_view
            return [view.item(row).data(picker._DATA) for row in range(view.count())]

        with patch("rabiroute_tray.screenshot_target_picker.start_qt_task", side_effect=schedule):
            composer.show()
            picker._open_panel()
            picker._channels.setCurrentRow(0)
            picker._open_projects()
            self.assertEqual(values(), [None])
            codex_threads, codex_projects = pending
            recent = str(Path.cwd() / "recent")
            codex_threads(None, {"code": 0, "threads": [
                {"id": "codex-chat", "title": "Codex chat", "cwd": recent},
            ], "nextOffset": 30})
            self.assertEqual(values(), [recent, None])
            thread = picker._threads.item(1)
            self.assertEqual(thread.text(), "Codex chat")
            self.assertEqual(thread.data(Qt.ItemDataRole.AccessibleDescriptionRole), recent)
            self.assertIn("recent", thread.toolTip())
            project = picker._projects_view.item(0)
            self.assertEqual(project.text(), "recent")
            self.assertIn("recent", project.toolTip())

            picker._channels.setCurrentRow(1)
            picker._open_projects()
            workbuddy_threads, workbuddy_projects = pending[2:]
            extra = str(Path.cwd() / "extra")
            codex_projects(None, [recent, extra])
            self.assertEqual(values(), [None])
            workbuddy_projects(None, OSError("unavailable"))
            self.assertEqual(values(), ["retry"])
            workbuddy_threads(None, {"code": 0, "threads": []})

            picker._channels.setCurrentRow(0)
            picker._open_projects()
            self.assertEqual(values(), [recent, extra])
            self.assertEqual(picker._next_offset, 30)
            self.assertEqual(len(pending), 4)
            picker.setText("extra")
            picker._search("extra")
            self.assertTrue(picker._projects_view.isVisible())
            self.assertEqual(values(), [extra])
            picker.setText("")
            picker._search("")
            self.assertEqual(values(), [recent, extra])
            picker._projects_view.setCurrentRow(0)
            picker._projects_view.setFocus()
            QTest.keyClick(picker._projects_view, Qt.Key.Key_Return)
            self.assertEqual(picker.selection, {"kind": "new", "provider": "codex", "cwd": recent})

    def test_append_capture_preserves_draft_on_cancel_and_adds_the_next_selection(self) -> None:
        desktop = QImage(200, 160, QImage.Format.Format_RGB32)
        desktop.fill(QColor("steelblue"))
        with (
            tempfile.TemporaryDirectory() as directory,
            patch("rabiroute_tray.system_screenshot.capture_desktop_image", return_value=desktop),
            patch("rabiroute_tray.system_screenshot.windows_virtual_screen_origin", return_value=QPoint()),
            patch("rabiroute_tray.system_screenshot.screenshot_window_candidates", return_value=()),
        ):
            root = Path(directory)
            first = root / "first.png"
            self.assertTrue(desktop.save(str(first)))
            manager = type("Manager", (), {
                "screenshot_preferences": lambda self: {},
                "screenshot_agents": lambda self: [],
            })()
            targets = [SelectionDeliveryTarget("role-a", "角色 A")]
            controller = SystemScreenshotController(manager, root, lambda: targets, lambda *_: None)
            controller._settings = ScreenshotSettings(enabled=True, auto_copy=False)
            controller._open_composer(first)
            draft = controller._composer
            self.addCleanup(draft.close)
            draft._target._set_role(targets[0])
            draft._text.setPlainText("保留这段文字")

            draft._capture.click()
            self.assertFalse(draft.isVisible())
            self.assertTrue(self._wait_for(lambda: controller._capture_overlay is not None, 1000))
            QTest.keyClick(controller._capture_overlay, Qt.Key.Key_Escape)
            for _ in range(100):
                if draft.isVisible():
                    break
                QTest.qWait(10)
            self.assertTrue(draft.isVisible())
            self.assertEqual(draft.image_paths, (first,))

            draft._capture.click()
            self.assertTrue(self._wait_for(lambda: controller._capture_overlay is not None, 1000))
            overlay = controller._capture_overlay
            overlay._set_selection(overlay.rect())
            QTest.keyClick(overlay, Qt.Key.Key_Return)
            for _ in range(100):
                if draft.isVisible():
                    break
                QTest.qWait(10)
            self.assertIs(controller._composer, draft)
            self.assertTrue(draft.isVisible())
            self.assertEqual(draft._text.toPlainText(), "保留这段文字")
            self.assertEqual(draft.delivery_selection, {"kind": "role", "gatewayId": "role-a"})
            self.assertEqual(len(draft.image_paths), 2)
            self.assertEqual(draft.image_paths[0], first)
            self.assertEqual(QImage(str(draft.image_paths[1])).size(), desktop.size())
            draft._remove_attachment(first)
            self.assertEqual(len(draft.image_paths), 1)

    def test_frameless_composer_accepts_a_file_drop_without_inserting_its_path(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            image_path = root / "wide.png"
            wide = QImage(240, 120, QImage.Format.Format_RGB32)
            wide.fill(QColor("steelblue"))
            self.assertTrue(wide.save(str(image_path)))
            document = root / "notes.txt"
            document.write_text("a file attachment", encoding="utf-8")
            draft = ScreenshotComposer(image_path, [SelectionDeliveryTarget("role-a", "角色 A")])
            self.addCleanup(draft.close)
            draft.show()
            self.assertEqual(draft.windowTitle(), "投递至 Agent")
            self.assertTrue(draft.windowFlags() & Qt.WindowType.FramelessWindowHint)
            preview = draft._attachments[image_path][0].layout().itemAt(0).widget().pixmap()
            self.assertEqual(preview.width(), preview.height())
            draft._text.setPlainText("保持原消息")
            data = QMimeData()
            data.setUrls([QUrl.fromLocalFile(str(document)), QUrl.fromLocalFile(str(root))])
            options = Qt.DropAction.CopyAction | Qt.DropAction.MoveAction
            point = draft._text.geometry().center()
            enter = QDragEnterEvent(point, options, data, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.ShiftModifier)
            QApplication.sendEvent(draft, enter)
            self.assertTrue(enter.isAccepted())
            drop = QDropEvent(QPointF(point), options, data, Qt.MouseButton.LeftButton, Qt.KeyboardModifier.ShiftModifier)
            QApplication.sendEvent(draft, drop)
            self.assertEqual(drop.dropAction(), Qt.DropAction.CopyAction)
            self.assertEqual(draft.attachments, ((image_path, "image"), (document, "file")))
            self.assertEqual(draft._text.toPlainText(), "保持原消息")
            self.assertTrue(document.is_file())
            self.assertTrue(draft._error.isVisible())
            draft._close.click()
            self.assertFalse(draft.isVisible())

    def test_slow_delivery_releases_the_window_without_discarding_a_failed_draft(self) -> None:
        notifications = []
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            image = root / "capture.png"
            image.write_bytes(b"png")
            targets = [SelectionDeliveryTarget("role-a", "角色 A")]
            controller = SystemScreenshotController(None, root, lambda: targets, lambda *args: notifications.append(args))
            controller._open_composer(image)
            composer = controller._composer
            composer._text.setPlainText("保留草稿")
            pending = object()
            with patch("rabiroute_tray.system_screenshot.start_qt_task", return_value=pending) as start:
                controller._send_screenshot("role-a", "保留草稿")
                completion = start.call_args.args[1]
                deadline = time.monotonic() + 0.5
                while composer.isVisible() and time.monotonic() < deadline:
                    QTest.qWait(5)
                self.assertFalse(composer.isVisible())
                self.assertFalse(notifications[-1][2])
                completion(pending, RolePanelSendResult(ok=False, message="fixture unavailable"))
            self.assertTrue(composer.isVisible())
            self.assertEqual(composer._text.toPlainText(), "保留草稿")
            self.assertEqual(composer.image_paths, (image,))
            self.assertIn("fixture unavailable", composer._error.text())
            composer.close()

    def test_new_session_delivery_creates_the_session_in_the_chosen_project(self) -> None:
        notifications: list[tuple[str, str, bool]] = []

        class Manager:
            def __init__(self) -> None:
                self.created: list[dict[str, object]] = []
                self.sent: list[object] = []

            def create_screenshot_session(self, target, text, image_paths, delivery_id):
                self.created.append({"target": dict(target), "text": text, "images": image_paths})
                return RolePanelSendResult(ok=True)

            def send_screenshot_to_thread(self, target, text, image_path, delivery_id):
                self.sent.append(target)
                return RolePanelSendResult(ok=True)

            def send_role_panel_message(self, gateway_id, text, attachments):
                self.sent.append(gateway_id)
                return RolePanelSendResult(ok=True)

        with tempfile.TemporaryDirectory() as directory:
            image = Path(directory) / "capture.png"
            extra = Path(directory) / "extra.png"
            document = Path(directory) / "notes.txt"
            for path in (image, extra):
                path.write_bytes(b"png")
            document.write_text("test", encoding="utf-8")
            manager = Manager()
            controller = SystemScreenshotController(
                manager,  # type: ignore[arg-type]
                Path(directory),
                lambda: [],
                lambda title, message, is_error: notifications.append((title, message, is_error)),
            )
            composer = ScreenshotComposer(image, [SelectionDeliveryTarget("route-a", "角色 A")], manager=manager)  # type: ignore[arg-type]
            controller._composer = composer
            composer.append_attachment(extra)
            composer.append_attachment(document, screenshot=False)
            composer._target.selection = {"kind": "new", "provider": "codex", "cwd": "C:/project/two"}
            controller._send_screenshot("agent:codex:", "看图")
            deadline = time.monotonic() + 3
            while time.monotonic() < deadline and controller._send_task is not None:
                QApplication.processEvents()
                time.sleep(0.01)
            QApplication.processEvents()
            self.assertEqual(manager.created, [{"target": {"kind": "new", "provider": "codex", "cwd": "C:/project/two"},
                                                "text": f"看图\n\n本地附件（请按需读取）：\n- {document}",
                                                "images": (str(image), str(extra))}])
            self.assertEqual(manager.sent, [])
            self.assertEqual(notifications, [("系统截图", "已新建会话并投递至 codex · C:/project/two。", False)])


if __name__ == "__main__":
    unittest.main()
