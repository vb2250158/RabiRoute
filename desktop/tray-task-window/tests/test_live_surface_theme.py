"""Verify the painted surface and keep in-progress interactions across live changes."""
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from PySide6.QtCore import QPoint, QRect, Qt
from PySide6.QtGui import QColor, QImage
from PySide6.QtWidgets import QApplication

from rabiroute_tray import agent_overlay
from rabiroute_tray.agent_activity import Session
from rabiroute_tray.desktop_pet_bubble import DesktopPetBubble, DesktopPetTranscriptBubble, DesktopPetWorkBubble
from rabiroute_tray.desktop_pet_bubble_settings import DesktopPetBubbleSettings
from rabiroute_tray.system_screenshot import (
    PinnedImageWindow, ScreenshotAnnotationTool, ScreenshotCaptureOverlay, ScreenshotColorCopyFormat,
    ScreenshotColorPreviewWindow, ScreenshotHistory,
)
from rabiroute_tray.theme import apply_rabi_application_theme
from rabiroute_tray.theme_colors import contrast
from rabiroute_tray.themes import register_custom_theme
from rabiroute_tray.widget_style import WidgetColors


class LiveSurfaceThemeTests(unittest.TestCase):
    def setUp(self):
        self.app = QApplication.instance() or QApplication([])
        palette = self.app.palette()
        sheet = self.app.styleSheet()
        theme = self.app.property("rabiApplicationTheme")
        definition = getattr(self.app, "_rabi_applied_definition", None)

        def reset():
            register_custom_theme(None)
            self.app.setProperty("rabiApplicationTheme", theme)
            self.app._rabi_applied_definition = definition
            self.app.setPalette(palette)
            self.app.setStyleSheet(sheet)
            self.app.processEvents()

        self.addCleanup(reset)
        self.switch("light")

    def switch(self, name):
        apply_rabi_application_theme(self.app, name)
        self.app.processEvents()

    def test_overlay_paints_the_pack_ink_on_both_canvases(self):
        with tempfile.TemporaryDirectory() as directory:
            view = agent_overlay.AgentOverlay(Path(directory))
            self.addCleanup(view.stop)
            job = Session("test", "one", "开发电脑", "codex", "Codex", "检查时钟和便签")
            view.received(({job.key: job}, False))
            view.expanded = True
            view.arrange()
            style = {"theme": "custom", "accent": "#92366e", "background": "#f9e9e7",
                     "radius": 7, "opacity": 93}
            view.apply_record(dict(placement=1, anchor=8, pack={"name": "动态", "style": style}))
            for name, base in (("dark", "#f9e9e7"), ("light", "#17253d")):
                style = {**style, "background": base}
                view.apply_record(dict(placement=1, anchor=8, pack={"name": "动态", "style": style}))
                apply_rabi_application_theme(self.app, name)
                # Synchronous grab also checks the first frame before the next event loop.
                with patch.object(agent_overlay, "text", wraps=agent_overlay.text) as draw:
                    view.grab()
                inks = {call.args[2]: call.args[3] for call in draw.call_args_list}
                self.assertIn("检查时钟和便签", inks)
                for label, ink in inks.items():
                    self.assertGreaterEqual(contrast(ink, QColor(base)), 4.5, label)
                self.assertEqual(view.colors.surface.name(), base)
                self.assertEqual((view.colors.radius, view.colors.opacity), (7, 93))
            view.stop()

    def test_same_id_updates_shape_without_replacing_explicit_widget_overrides(self):
        with tempfile.TemporaryDirectory() as directory:
            view = agent_overlay.AgentOverlay(Path(directory))
            self.addCleanup(view.stop)
            view.show()
            for radius, opacity, shadow in ((0, 100, "none"), (20, 83, "strong")):
                name = register_custom_theme({
                    "id": "custom:material", "colors": {"canvas": "#15213d", "text": "#192336"},
                    "styles": dict(cornerRadius=radius, glassOpacity=opacity, shadow=shadow),
                })
                self.switch(name)
                colors = view.colors
                self.assertEqual((colors.radius, colors.opacity, colors.shadow_style), (radius, opacity, shadow))
                self.assertGreaterEqual(contrast(colors.text, colors.surface), 4.5)
                fixed = WidgetColors.current(dict(theme="accent", radius=8, opacity=96, accent="#fcf8e4"))
                self.assertEqual((fixed.radius, fixed.opacity), (8, 96))
            view.stop()

    def test_picker_capture_and_pin_restyle_the_same_instances(self):
        pixels = QImage(660, 520, QImage.Format_RGB32)
        pixels.fill(QColor("#d4636a"))
        tip = ScreenshotColorPreviewWindow()
        self.addCleanup(tip.close)
        tip.present(QPoint(20, 30), pixels.copy(0, 0, 110, 110), QColor("#d4636a"), ScreenshotColorCopyFormat.HTML)
        pin = PinnedImageWindow(pixels, QPoint(46, 52), opacity=.82)
        self.addCleanup(pin.close)
        pin._zoom = 1.5
        pin._apply_image_size()
        pin.show()
        overlay = ScreenshotCaptureOverlay(ScreenshotHistory(()), QRect(0, 0, 660, 520))
        self.addCleanup(overlay.close)
        overlay.show()
        self.app.processEvents()
        selection = QRect(40, 50, 430, 290)
        overlay._selection = QRect(selection)
        overlay._set_annotation_tool(ScreenshotAnnotationTool.TEXT)
        overlay._start_text_annotation(QPoint(84, 98))
        editor = overlay._text_editor
        editor.setPlainText("保留未提交标注")
        painted = lambda: (tip.styleSheet(), pin.styleSheet(), overlay._toolbar.styleSheet(),
                           overlay._history_label.styleSheet(), overlay._text_properties_bar.styleSheet(),
                           overlay._copy_button.icon().pixmap(20, 20).toImage())
        before = painted()
        sample = tip.swatch.styleSheet(), tip.value_label.text()
        snapshot = pin.geometry(), pin._source.copy(), pin.windowOpacity()
        self.switch("dark")
        for old, new in zip(before, painted()):
            self.assertNotEqual(old, new)
        self.assertEqual((tip.swatch.styleSheet(), tip.value_label.text()), sample)
        self.assertEqual((pin.geometry(), pin._source, pin.windowOpacity()), snapshot)
        self.assertEqual(overlay._selection, selection)
        self.assertEqual(overlay._annotation_tool, ScreenshotAnnotationTool.TEXT)
        self.assertIs(overlay._text_editor, editor)
        self.assertEqual(editor.toPlainText(), "保留未提交标注")
        self.switch("light")
        self.assertEqual(painted(), before)

    def test_pet_dialogue_preview_work_and_transcript_change_without_replacing_text(self):
        work = DesktopPetWorkBubble(Qt.Tool)
        self.addCleanup(work.close)
        work.set_open_key("conversation")
        transcript = DesktopPetTranscriptBubble(Qt.Tool)
        self.addCleanup(transcript.close)
        transcript.set_preview(("保留转写", False))
        dialog = DesktopPetBubbleSettings({})
        self.addCleanup(dialog.close)
        for window in (work, transcript, dialog):
            window.show()
        work.set_content("保持滚动位置。" * 240)
        self.app.processEvents()
        bar = work._text.verticalScrollBar()
        bar.setValue(40)
        old = (work._skin_fill.name(), dialog.preview._skin_fill.name(), transcript._frame.styleSheet())
        self.switch("dark")
        for first, second in zip(old, (work._skin_fill.name(), dialog.preview._skin_fill.name(), transcript._frame.styleSheet())):
            self.assertNotEqual(first, second)
        self.assertEqual(bar.value(), 40)
        self.assertEqual(work.open_key, "conversation")
        self.assertEqual(transcript.text.text(), "保留转写")
        self.assertGreaterEqual(contrast(work._text.palette().text().color(), work._skin_fill), 4.5)
        work.apply_style(dict(skin="plain", backgroundColor="#fff0de", textColor="#332233", opacity=.8))
        self.switch("light")
        self.assertEqual(work._text.palette().text().color().name(), "#332233")
        self.assertAlmostEqual(work.windowOpacity(), .8, delta=.01)

    def test_reduced_motion_does_not_require_a_fade_to_finish(self):
        bubble = DesktopPetBubble(Qt.Tool)
        self.addCleanup(bubble.close)
        with patch("rabiroute_tray.desktop_pet_bubble.allows_motion", return_value=False):
            bubble.transition_to(QPoint(80, 20), animate_reflow=True)
            self.assertTrue(bubble.isVisible())
            self.assertEqual(bubble.pos(), QPoint(80, 20))
            bubble.dismiss()
            self.assertFalse(bubble.isVisible())
