import os
os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

import io
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
from PySide6.QtCore import QPoint, QPointF, QRect, Qt
from PySide6.QtWidgets import QApplication, QWidget
from PySide6.QtGui import QPalette, QColor, QImage, QPainter
from PySide6.QtTest import QTest
from rabiroute_tray.computer_control_overlay import ControlBar, DrawingSurface, Presentation, map_source_point, centered_bar_position
from rabiroute_tray.themes import theme_definition


class ComputerControlOverlayTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def test_capture_coordinates_keep_negative_desktop_bounds(self):
        source = {"coordinateSpace": "capture", "width": 800, "height": 600,
                  "bounds": {"x": -1600, "y": 100, "width": 1600, "height": 1200}}
        self.assertEqual(map_source_point(source, 400, 300), (-800, 700))
        self.assertEqual(map_source_point({"coordinateSpace": "desktop"}, -120, 30), (-120, 30))

    def test_native_pipe_reads_utf8_on_chinese_windows(self):
        data = '{"observerLabel":"评估远程电脑控制效率"}\n'.encode("utf-8")
        stream = io.TextIOWrapper(io.BytesIO(data), encoding="gbk")
        bridge = SimpleNamespace(incoming=Mock(), eof=Mock())
        with patch.object(sys, "stdin", stream):
            Presentation.read(SimpleNamespace(bridge=bridge))
        bridge.incoming.emit.assert_called_once_with({"observerLabel": "评估远程电脑控制效率"})
        bridge.eof.emit.assert_called_once_with()

    def test_all_six_shapes_render_without_becoming_input_widgets(self):
        surface = DrawingSurface(self.app.primaryScreen())
        surface.resize(320, 240)
        surface.physical = (0, 0, 320, 240)
        source = {"coordinateSpace": "desktop"}
        surface.state = {"layers": [{"source": source, "objects": [
            {"id": "r", "type": "rect", "bounds": {"x": 10, "y": 10, "width": 30, "height": 20}},
            {"id": "e", "type": "ellipse", "bounds": {"x": 60, "y": 10, "width": 30, "height": 20}},
            {"id": "a", "type": "arrow", "points": [{"x": 10, "y": 50}, {"x": 90, "y": 50}]},
            {"id": "p", "type": "path", "points": [{"x": 10, "y": 80}, {"x": 50, "y": 100}, {"x": 90, "y": 80}]},
            {"id": "t", "type": "text", "bounds": {"x": 10, "y": 130}, "text": "<b>pure text</b>"},
            {"id": "h", "type": "highlight", "bounds": {"x": 100, "y": 10, "width": 20, "height": 20}}
        ]}]}
        surface.show()
        self.app.processEvents()
        image = surface.grab().toImage()
        self.assertGreater(image.pixelColor(10, 10).alpha(), 0)
        self.assertGreater(image.pixelColor(70, 10).alpha(), 0)
        self.assertGreater(image.pixelColor(50, 50).alpha(), 0)
        self.assertGreater(image.pixelColor(50, 100).alpha(), 0)
        self.assertGreater(image.pixelColor(110, 20).alpha(), 0)
        self.assertEqual(len(surface.findChildren(type(surface))), 0)
        surface.close()

    def test_draw_effect_completes_and_keeps_its_progress_when_shapes_move(self):
        surface = DrawingSurface(self.app.primaryScreen())
        self.addCleanup(surface.close)
        surface.resize(320, 240)
        surface.physical = (0, 0, 320, 240)
        style = {"color": "#ffdd00", "lineWidth": 4, "opacity": 0.75}
        animation = {"type": "draw", "durationMs": 1000}
        shapes = [
            {"type": "rect", "bounds": {"x": 20, "y": 20, "width": 100, "height": 50}},
            {"type": "ellipse", "bounds": {"x": 160, "y": 20, "width": 100, "height": 60}},
            {"type": "path", "points": [{"x": 20, "y": 140}, {"x": 90, "y": 140}, {"x": 140, "y": 160}]},
            {"type": "arrow", "points": [{"x": 160, "y": 140}, {"x": 260, "y": 140}]},
        ]
        sample_points = [((50, 20), (50, 70)), ((210, 20), (210, 80)),
                         ((40, 140), (140, 160)), ((180, 140), (260, 140))]
        layer = {
            "source": {"coordinateSpace": "capture", "width": 320, "height": 240,
                       "bounds": {"x": 0, "y": 0, "width": 320, "height": 240}},
            "objects": [{"id": shape["type"], "style": style, "animation": animation, **shape} for shape in shapes],
            "animationStarts": {shape["type"]: 1000 for shape in shapes},
        }
        surface.show()
        surface.state = {"layers": [layer]}
        with patch("rabiroute_tray.computer_control_overlay.time.time", return_value=1.32):
            part = surface.grab().toImage()
        layer["source"]["bounds"].update({"x": 12, "y": 55})
        with patch("rabiroute_tray.computer_control_overlay.time.time", return_value=2.1):
            # A tracking update can replace the coordinates without resetting animationStarts.
            surface.resize(360, 260)
            surface.physical = (0, 0, 360, 260)
            done = surface.grab().toImage()
        for kind, (start, end) in zip(("rect", "ellipse", "path", "arrow"), sample_points):
            with self.subTest(shape=kind):
                yellow = part.pixelColor(*start)
                self.assertGreater(yellow.red(), 245)
                self.assertLess(yellow.blue(), 10)
                self.assertTrue(175 <= yellow.alpha() <= 205)
                self.assertEqual(part.pixelColor(*end).alpha(), 0)
                self.assertEqual(done.pixelColor(*start).alpha(), 0)
                self.assertGreater(done.pixelColor(end[0] + 12, end[1] + 55).alpha(), 140)
        surface.state = {"layers": []}
        self.assertEqual(surface.grab().toImage().pixelColor(62, 125).alpha(), 0)

    def test_glow_follows_current_stroke_and_keeps_core_distinct_on_dark_and_light(self):
        surface = DrawingSurface(self.app.primaryScreen())
        self.addCleanup(surface.close)
        surface.resize(160, 100)
        surface.physical = (0, 0, 160, 100)
        rectangle = {"id": "outline", "type": "rect", "bounds": {"x": 20, "y": 25, "width": 120, "height": 55},
                     "style": {"color": "#ffdd00", "lineWidth": 4, "glow": {"radius": 5, "opacity": .42}},
                     "animation": {"type": "draw", "durationMs": 1000}}
        surface.state = {"layers": [{"source": {"coordinateSpace": "desktop"},
                                     "objects": [rectangle], "animationStarts": {"outline": 1000}}]}
        surface.show()
        with patch("rabiroute_tray.computer_control_overlay.time.time", return_value=1.22):
            stroke = surface.grab().toImage()
        core = stroke.pixelColor(60, 25)
        self.assertEqual(core.name(), "#ffdd00")
        self.assertEqual(core.alpha(), 255)
        self.assertTrue(8 <= stroke.pixelColor(60, 21).alpha() <= 48)
        self.assertEqual(stroke.pixelColor(60, 12).alpha(), 0)
        self.assertEqual(stroke.pixelColor(60, 80).alpha(), 0)
        self.assertEqual(stroke.pixelColor(120, 25).alpha(), 0)
        for background in ("#101010", "#f4f4f4"):
            with self.subTest(background=background):
                canvas = QImage(160, 100, QImage.Format.Format_RGB32)
                canvas.fill(QColor(background))
                painter = QPainter(canvas)
                painter.drawImage(0, 0, stroke)
                painter.end()
                self.assertEqual(canvas.pixelColor(60, 25).name(), "#ffdd00")
                self.assertNotEqual(canvas.pixelColor(60, 21).name(), background)
                self.assertEqual(canvas.pixelColor(60, 12).name(), background)

    def test_delay_hold_and_fade_apply_to_the_whole_stroke_stack(self):
        surface = DrawingSurface(self.app.primaryScreen())
        self.addCleanup(surface.close)
        surface.resize(160, 100)
        surface.physical = (0, 0, 160, 100)
        shape = {"id": "sequence", "type": "rect", "bounds": {"x": 25, "y": 30, "width": 105, "height": 50},
                 "style": {"color": "#ffdd00", "lineWidth": 4, "glow": {"radius": 5, "opacity": .4},
                           "outline": {"width": 2, "opacity": .9},
                           "shadow": {"color": "#2244ff", "offsetX": -8, "offsetY": -10, "blur": 2, "opacity": .8}},
                 "animation": {"type": "draw", "durationMs": 1000, "delayMs": 350, "holdMs": 300, "fadeOutMs": 400}}
        surface.state = {"layers": [{"source": {"coordinateSpace": "desktop"},
                                     "objects": [shape], "animationStarts": {"sequence": 1000}}]}
        surface.show()
        images = []
        for now in (1.2, 2.45, 2.85, 3.1):
            with patch("rabiroute_tray.computer_control_overlay.time.time", return_value=now):
                images.append(surface.grab().toImage())
        hidden, held, faded, ended = images
        core, outline, glow, shadow = (60, 30), (60, 27), (60, 25), (60, 20)
        self.assertEqual(held.pixelColor(*core).name(), "#ffdd00")
        self.assertLess(held.pixelColor(*outline).red(), 40)
        self.assertGreater(held.pixelColor(*glow).red(), 160)
        self.assertGreater(held.pixelColor(*shadow).blue(), 220)
        for point in (core, outline, glow, shadow):
            self.assertEqual(hidden.pixelColor(*point).alpha(), 0)
            self.assertEqual(ended.pixelColor(*point).alpha(), 0)
            self.assertGreater(faded.pixelColor(*point).alpha(), 0)
            self.assertLess(faded.pixelColor(*point).alpha(), held.pixelColor(*point).alpha())

    def test_native_source_label_and_configured_shortcut_are_plain_text(self):
        presentation = Presentation(self.app)
        presentation.update({"revision": 1, "controlSessionId": "fixture", "source": {"label": "<b>Agent</b>"},
                             "exitShortcut": "Ctrl+Shift+F12", "countdownSeconds": 5,
                             "remainingMs": 4000, "layers": []})
        self.assertEqual(presentation.bar.title_label.text(), "<b>Agent</b>")
        self.assertEqual(presentation.bar.avatar.text(), "?")
        self.assertEqual(presentation.bar.button.text(), "停止")
        self.assertIn("Ctrl+Shift+F12", presentation.bar.subtitle_label.text())
        presentation.update({"revision": 2, "layers": []})
        self.assertFalse(presentation.bar.isVisible())
        for surface in presentation.surfaces:
            surface.close()
        presentation.bar.close()

    def test_agent_icon_and_name_survive_dark_to_light_theme_change(self):
        presentation = Presentation(self.app)
        self.addCleanup(presentation.bar.close)
        for surface in presentation.surfaces:
            self.addCleanup(surface.close)
        icon = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMCIgaGVpZ2h0PSIxMCI+PHJlY3Qgd2lkdGg9IjEwIiBoZWlnaHQ9IjEwIiBmaWxsPSIjMDA4ODAwIi8+PC9zdmc+"
        state = {"phase": "operating", "controlSessionId": "fixture",
                 "source": {"label": "Agent 会话", "agentIcon": icon}}
        for theme in ("dark", "light"):
            presentation.update({**state, "presentationTheme": {"theme": theme}})
            self.assertEqual(presentation.bar.title_label.text(), "Agent 会话")
            self.assertFalse(presentation.bar.avatar.pixmap().isNull())
            text = presentation.bar.subtitle_label.palette().color(QPalette.ColorRole.WindowText)
            self.assertEqual(text.name(), self.app.palette().color(QPalette.ColorRole.WindowText).name())
        presentation.update({**state, "source": {}})
        self.assertEqual(presentation.bar.title_label.text(), "未知 Agent")
        self.assertEqual(presentation.bar.avatar.text(), "?")

    def test_pointer_paints_the_current_session_name_and_clears_with_its_control(self):
        surface = DrawingSurface(self.app.primaryScreen())
        self.addCleanup(surface.close)
        surface.physical = (0, 0, 320, 240)
        surface.state = {"controlSessionId": "fixture", "pointer": {"x": 90, "y": 60},
                         "source": {"label": "设备操作 · 测试会话"}}
        with patch("rabiroute_tray.computer_control_overlay.QPainter") as painter:
            surface.paintEvent(None)
            self.assertEqual(painter.return_value.drawText.call_args.args[-1], "设备操作 · 测试会话")
            painter.return_value.drawText.reset_mock()
            surface.state.pop("controlSessionId")
            surface.paintEvent(None)
            painter.return_value.drawText.assert_not_called()

    def test_concurrent_pointers_keep_both_landing_points_and_offset_the_labels(self):
        surface = DrawingSurface(self.app.primaryScreen())
        self.addCleanup(surface.close)
        surface.physical = (0, 0, 320, 240)
        surface.resize(320, 240)
        pointers = [
            {"id": "first", "label": "前台会话", "space": "desktop", "x": 90, "y": 60, "color": "#3de0cf"},
            {"id": "second", "label": "后台会话", "space": "desktop", "x": 90, "y": 60, "color": "#b6a0ff"},
            {"id": "third", "label": "最小化窗口", "space": "window-client", "x": 90, "y": 60},
        ]
        with patch("rabiroute_tray.computer_control_overlay.QPainter") as factory:
            painter = factory.return_value
            surface.state = {"pointers": pointers}
            surface.paintEvent(None)
            points = [call.args[0] for call in painter.drawEllipse.call_args_list]
            self.assertEqual(points, [QPointF(90, 60), QPointF(90, 60)])
            labels = [call.args for call in painter.drawText.call_args_list]
            self.assertEqual([label for _, label in labels], ["前台会话", "后台会话"])
            self.assertNotEqual(labels[0][0], labels[1][0])
            painter.reset_mock()
            surface.state = {"pointers": pointers[1:]}
            surface.paintEvent(None)
            self.assertEqual(painter.drawText.call_args.args[-1], "后台会话")

    def test_control_and_observation_keep_independent_rows_and_only_control_can_stop(self):
        presentation = Presentation(self.app)
        for surface in presentation.surfaces:
            self.addCleanup(surface.close)
        self.addCleanup(presentation.bar.close)
        viewing = {"id": "observe", "mode": "observation", "phase": "capturing", "label": "看图会话"}
        background = {"id": "background", "mode": "background", "phase": "operating", "label": "后台会话",
                      "windowTitle": "测试窗口", "stopAction": {"action": "input.detached.cancel", "requestId": "background"}}
        with patch("builtins.print") as output:
            presentation.update({"revision": 1, "phase": "operating", "controlSessionId": "foreground",
                                 "source": {"label": "前台会话"}, "activities": [background, viewing]})
            controls = presentation.bar.secondary_controls
            self.assertEqual(presentation.bar.title_label.text(), "前台会话")
            self.assertIn("后台会话 正在操作", controls[0][1].text())
            self.assertTrue(controls[0][2].isVisible())
            self.assertEqual(controls[1][1].text(), "看图会话 正在看你的屏幕")
            self.assertFalse(controls[1][2].isVisible())
            controls[0][2].click()
            self.assertIn('"requestId": "background"', output.call_args.args[0])
            presentation.update({"revision": 2, "phase": "stopped", "activities": [viewing]})
            presentation.hide_completed_notice()
            self.assertTrue(presentation.bar.isVisible())
            self.assertTrue(presentation.bar.title_label.isHidden())
            self.assertEqual(presentation.bar.secondary_controls[0][1].text(), "看图会话 正在看你的屏幕")
            presentation.update({"revision": 3, "activities": []})
            self.assertFalse(presentation.bar.isVisible())
            QTest.qWait(1)

    def test_centered_bar_respects_negative_screen_and_bottom_work_area(self):
        area = QRect(-1600, 100, 1600, 900)
        top = centered_bar_position(area, 480, 64, "top-center")
        bottom = centered_bar_position(area, 480, 64, "bottom-center")
        self.assertEqual((top.x(), top.y()), (-1040, 116))
        self.assertEqual((bottom.x(), bottom.y()), (-1040, 920))

    def test_image_view_coordinates_preserve_original_frame_dimensions(self):
        source = {"coordinateSpace": "capture", "width": 3840, "height": 2160,
                  "frameId": "original", "imageItemId": "original-image",
                  "bounds": {"x": -3840, "y": 0, "width": 3840, "height": 2160},
                  "imageView": {"width": 512, "height": 288}}
        self.assertEqual(map_source_point(source, 256, 144), (-1920, 1080))
        self.assertEqual(source["width"], 3840)
        self.assertEqual(source["imageItemId"], "original-image")

    @unittest.skipUnless(os.name == "nt", "Windows native message coordinates")
    def test_native_hit_test_uses_message_coordinates_on_negative_screen(self):
        import ctypes
        from ctypes import wintypes
        from unittest.mock import patch
        presentation = Presentation(self.app)
        bar = presentation.bar
        bar.move(-1200, 200)
        bar.resize(520, 70)
        bar.show()
        self.app.processEvents()
        def client_rect(_handle, pointer):
            rectangle = ctypes.cast(pointer, ctypes.POINTER(wintypes.RECT)).contents
            rectangle.left, rectangle.top = 0, 0
            rectangle.right, rectangle.bottom = bar.width() * 2, bar.height() * 2
            return True

        def screen_to_client(_handle, pointer):
            point = ctypes.cast(pointer, ctypes.POINTER(wintypes.POINT)).contents
            point.x += 2400
            point.y -= 400
            return True

        with (
            patch.object(ctypes.windll.user32, "GetClientRect", client_rect),
            patch.object(ctypes.windll.user32, "ScreenToClient", screen_to_client),
            patch.object(QWidget, "nativeEvent", return_value=(False, 0)) as default_hit
        ):
            for local, transparent in [(QPoint(100, 30), True), (bar.button.geometry().center(), False)]:
                x, y = -2400 + local.x() * 2, 400 + local.y() * 2
                message = wintypes.MSG()
                message.message = 0x84
                message.lParam = (x & 0xffff) | ((y & 0xffff) << 16)
                result = bar.nativeEvent(b"windows_generic_MSG", ctypes.addressof(message))
                self.assertEqual(result == (True, -1), transparent)
            default_hit.assert_called_once()
        for surface in presentation.surfaces:
            surface.close()
        bar.close()

    def test_observation_notice_names_the_session_and_expires_without_a_control_button(self):
        presentation = Presentation(self.app)
        observed = {"revision": 1, "requestId": "observation", "phase": "capturing",
                    "observerLabel": "<b>Agent 会话</b>", "source": {"label": "Previous controller"},
                             "sourceDisplay": {"displayId": self.app.primaryScreen().name(), "name": "屏幕 2"},
                    "presentationSettings": {"barPlacement": "bottom-center", "textSize": "large", "noticeDurationMs": 30},
                    "layers": []}
        presentation.update(observed)
        self.assertEqual(presentation.bar.title_label.text(), "<b>Agent 会话</b> 正在看你的屏幕")
        self.assertEqual(presentation.bar.subtitle_label.text(), "屏幕 2")
        self.assertFalse(presentation.bar.button.isVisible())
        self.assertTrue(presentation.bar.isVisible())
        area = self.app.primaryScreen().availableGeometry()
        self.assertEqual(presentation.bar.pos(), centered_bar_position(area, presentation.bar.width(), presentation.bar.height(), "bottom-center"))
        completed = {**observed, "revision": 2, "phase": "prepared"}
        presentation.update(completed)
        QTest.qWait(80)
        self.assertFalse(presentation.bar.isVisible())
        presentation.update({**completed, "revision": 3})
        self.assertFalse(presentation.bar.isVisible(), "a repeated snapshot must not revive a finished notice")
        presentation.update({**completed, "requestId": "next-observation", "revision": 4})
        self.assertTrue(presentation.bar.isVisible())
        presentation.update({"revision": 5, "phase": "operating", "controlSessionId": "control", "layers": []})
        presentation.hide_completed_notice()
        self.assertTrue(presentation.bar.isVisible(), "old completed notice must not hide current operation")
        self.assertEqual(presentation.bar.title_label.text(), "未知 Agent")
        self.assertIn("正在控制鼠标和键盘", presentation.bar.subtitle_label.text())
        self.assertTrue(presentation.bar.button.isVisible())
        self.assertEqual(presentation.bar.button.accessibleName(), "退出控制")
        for surface in presentation.surfaces:
            surface.close()
        presentation.bar.close()

    def test_bar_uses_target_native_screen_instead_of_primary_screen(self):
        from types import SimpleNamespace
        presentation = Presentation(self.app)
        original_app, original_surfaces = presentation.app, presentation.surfaces
        left = SimpleNamespace(name=lambda: "left", availableGeometry=lambda: QRect(-1280, 0, 1280, 720))
        right = SimpleNamespace(name=lambda: "right", availableGeometry=lambda: QRect(0, 0, 1920, 1040))
        presentation.app = SimpleNamespace(screens=lambda: [left, right], primaryScreen=lambda: right)
        presentation.surfaces = [SimpleNamespace(screen_name="left", physical=(-2560, 0, 2560, 1440)),
                                 SimpleNamespace(screen_name="right", physical=(0, 0, 1920, 1080))]
        presentation.state = {"sourceDisplay": {"displayId": "left"}}
        self.assertIs(presentation.active_screen(), left)
        presentation.state = {"pointer": {"x": -2200, "y": 400}}
        self.assertIs(presentation.active_screen(), left)
        presentation.app, presentation.surfaces = original_app, original_surfaces
        for surface in presentation.surfaces:
            surface.close()
        presentation.bar.close()

    def test_returned_title_matches_actual_return_result(self):
        presentation = Presentation(self.app)
        cases = [
            ({"state": "restored", "cursor": "restored", "foreground": "restored"}, "已归还你的鼠标和前台"),
            ({"state": "partial", "cursor": "partial", "foreground": "restored"}, "归还需要检查"),
            ({"state": "yielded", "cursor": "yielded", "foreground": "yielded"}, "已让出操作"),
            ({"state": "unavailable"}, "归还需要检查"),
            ({"state": "restored", "cursor": "disabled", "foreground": "restored"}, "按设置保留"),
            ({}, "归还状态待确认")
        ]
        for returned, expected in cases:
            presentation.update({"phase": "returned", "returnState": returned, "layers": []})
            self.assertIn(expected, presentation.bar.title_label.text())
        for surface in presentation.surfaces:
            surface.close()
        presentation.bar.close()

    def test_desktop_theme_snapshot_uses_existing_palette_and_custom_registration(self):
        presentation = Presentation(self.app)
        for theme in ("dark", "light"):
            presentation.update({"revision": 1, "layers": [], "presentationTheme": {"theme": theme, "customThemes": []}})
            expected = QColor(theme_definition(theme)["application_palette"][QPalette.ColorRole.Window]).name()
            self.assertEqual(self.app.palette().color(QPalette.ColorRole.Window).name(), expected)
            presentation.update({"phase": "operating", "layers": []})
            self.assertEqual(presentation.bar.background_color.name(), expected)
        presentation.update({"revision": 2, "layers": [], "presentationTheme": {
            "theme": "custom:control-fixture", "customThemes": [{"id": "custom:control-fixture", "colors": {"canvas": "#112233"}}]}})
        self.assertEqual(presentation.resolved_theme, "custom:control-fixture")
        self.assertEqual(self.app.palette().color(QPalette.ColorRole.Window).name(), "#112233")
        for surface in presentation.surfaces:
            surface.close()
        presentation.bar.close()

    def test_compact_pill_has_transparent_corners_and_bounded_width(self):
        bar = ControlBar(lambda: None)
        bar.set_content("Rabi 正在操作 · 屏幕 2", "星海 · Ctrl+Alt+Esc 退出", "退出控制")
        bar.resize(bar.preferred_width(), bar.height())
        bar.show()
        self.app.processEvents()
        self.assertEqual(bar.height(), 46)
        self.assertLessEqual(bar.width(), 360)
        self.assertTrue(bar.testAttribute(Qt.WidgetAttribute.WA_TranslucentBackground))
        image = bar.grab().toImage()
        self.assertEqual(image.pixelColor(0, 0).alpha(), 0)
        self.assertGreater(image.pixelColor(image.width() // 2, image.height() // 2).alpha(), 240)
        bar.set_content("操作状态" * 100, "来源" * 100, "停止本次操作")
        self.assertLessEqual(bar.preferred_width(), 400)
        self.assertEqual(bar.title_label.text(), "操作状态" * 100)
        self.assertEqual(bar.button.accessibleName(), "停止本次操作")
        self.assertIn("来源" * 100, bar.button.toolTip())
        bar.apply_appearance(True)
        self.assertEqual(bar.height(), 58)
        self.assertLessEqual(bar.preferred_width(), 460)
        bar.close()


if __name__ == "__main__":
    unittest.main()
