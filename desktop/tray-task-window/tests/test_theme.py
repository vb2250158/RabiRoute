from __future__ import annotations

import unittest

from PySide6.QtCore import QEvent, Qt
from PySide6.QtGui import QColor, QImage, QPainter, QPalette
from PySide6.QtWidgets import QApplication, QMenu, QScrollBar, QStyle, QStyleOptionSlider, QWidget

from rabiroute_tray.theme import (
    application_theme_definition,
    apply_menu_theme_for_application,
    apply_rabi_application_theme,
    apply_rabi_menu_theme,
    rabi_menu_stylesheet,
    rabi_scrollbar_stylesheet,
    resolve_theme,
    resolved_application_theme,
    theme_stylesheet,
)
from rabiroute_tray.themes import has_theme, register_custom_theme, theme_definition
from rabiroute_tray.widget_style import DesktopSurface


class ThemeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.app = QApplication.instance() or QApplication([])

    def test_each_tray_theme_has_its_own_palette_definition(self) -> None:
        self.assertIn("application_palette", theme_definition("light"))
        self.assertIn("application_palette", theme_definition("dark"))

    def test_palette_listener_leaves_native_frame_submission_to_qt(self) -> None:
        # A Python event() wrapper can hold up the input loop during a GPU present.
        self.assertIs(DesktopSurface.event, QWidget.event)
        changes = []

        class Probe(DesktopSurface):
            def theme_changed(self):
                changes.append(self.colors.radius)

        surface = Probe()
        self.addCleanup(surface.close)
        surface.pack = {"style": {"theme": "follow", "radius": 13}}
        self.app.sendEvent(surface, QEvent(QEvent.UpdateRequest))
        self.assertEqual(changes, [])
        self.app.sendEvent(surface, QEvent(QEvent.ApplicationPaletteChange))
        self.app.sendEvent(surface, QEvent(QEvent.PaletteChange))
        self.assertEqual(changes, [13])
        surface.pack["style"]["radius"] = 17
        self.app.sendEvent(surface, QEvent(QEvent.PaletteChange))
        self.assertEqual(changes, [13, 17])
        self.assertTrue(theme_definition("dark")["color_replacements"])

    def test_dark_stylesheet_replaces_shared_light_surfaces(self) -> None:
        stylesheet = theme_stylesheet("QWidget { background: #f6f8fb; color: #112033; }", "dark")
        self.assertIn("background: #121a22", stylesheet)
        self.assertIn("color: #e9f2f7", stylesheet)

    def test_menu_and_application_use_explicit_dark_theme(self) -> None:
        menu = QMenu()
        resolved = apply_rabi_application_theme(self.app, "dark")
        apply_rabi_menu_theme(menu, theme=resolved)
        self.assertEqual(resolved, "dark")
        self.assertEqual(menu.styleSheet(), rabi_menu_stylesheet("dark"))

    def test_menu_stylesheet_is_only_reapplied_when_it_changes(self) -> None:
        class CountingMenu(QMenu):
            updates = 0

            def setStyleSheet(self, stylesheet: str) -> None:
                self.updates += 1
                super().setStyleSheet(stylesheet)

        menu = CountingMenu()
        apply_rabi_menu_theme(menu, theme="light")
        apply_rabi_menu_theme(menu, theme="light")
        self.assertEqual(menu.updates, 1)
        apply_rabi_menu_theme(menu, theme="dark")
        self.assertEqual(menu.updates, 2)
        self.assertEqual(menu.styleSheet(), rabi_menu_stylesheet("dark"))

    def test_style_only_change_notifies_live_windows_once_with_the_new_tokens(self) -> None:
        seen = []

        class Probe(QWidget):
            def event(self, event):
                if event.type() == QEvent.ApplicationPaletteChange:
                    tokens = application_theme_definition()
                    seen.append((tokens.get("radius"), tokens.get("glass_opacity"), tokens.get("shadow")))
                return super().event(event)

        self.addCleanup(apply_rabi_application_theme, self.app, "light")
        self.addCleanup(register_custom_theme, None)
        probe = Probe()
        self.addCleanup(probe.close)
        probe.show()
        colors = {"surface": "#ffffff", "canvas": "#b4c6dc", "text": "#102030", "accentStrong": "#15266f"}

        def apply(radius, opacity, shadow):
            name = register_custom_theme({
                "id": "custom:live-styles", "colors": colors,
                "styles": {"cornerRadius": radius, "glassOpacity": opacity, "shadow": shadow},
            })
            apply_rabi_application_theme(self.app, name)
            self.app.processEvents()
            return rabi_menu_stylesheet(name)

        before = apply(8, 100, "none")
        self.assertIn("background: #ffffff", before)
        previous_palette = self.app.palette()
        seen.clear()
        after = apply(0, 75, "strong")
        self.assertEqual(previous_palette, self.app.palette())
        self.assertIn("border-radius: 0px", after)
        self.assertNotIn("background: #ffffff", after)
        self.assertEqual(seen, [(0, 75, "strong")])
        apply(0, 75, "strong")
        self.assertEqual(seen, [(0, 75, "strong")])

    def test_route_icons_and_owned_submenus_repaint_without_replacing_actions(self) -> None:
        from rabiroute_tray.manager_client import ManagerSnapshot
        from rabiroute_tray.tray_app import MAX_DIRECT_PERSONAS, _rebuild_persona_menu, _refresh_route_icons

        self.addCleanup(apply_rabi_application_theme, self.app, "light")
        self.addCleanup(register_custom_theme, None)
        apply_rabi_application_theme(self.app, "light")
        root, more, detached = QMenu(), QMenu("更多角色"), QMenu("操作")
        more_action = root.addSeparator()
        root.addMenu(detached)
        nested = detached.addMenu("子菜单")
        gateways = [
            {"id": str(index), "enabled": True, "running": index % 2 == 0}
            for index in range(MAX_DIRECT_PERSONAS + 1)
        ]
        opened = []
        _rebuild_persona_menu(root, more_action, more, ManagerSnapshot(True, "", {}, gateways), "0", opened.append)
        self.assertEqual(len(more.actions()), 1)
        self.assertTrue(more._rabiroute_pending_personas)
        more.aboutToShow.emit()
        direct, overflow = root.actions()[0], more.actions()[0]
        for success, warning in (("#195120", "#922506"), ("#413375", "#632443")):
            name = register_custom_theme({
                "id": "custom:route-dots", "colors": {"success": success, "warning": warning},
            })
            apply_rabi_application_theme(self.app, name)
            apply_rabi_menu_theme(root, more, detached, theme=name)
            _refresh_route_icons(root, more)
            for menu in (root, more, detached, nested):
                self.assertEqual(menu.styleSheet(), rabi_menu_stylesheet(name))
            self.assertIs(root.actions()[0], direct)
            self.assertIs(more.actions()[0], overflow)
            for action, color in ((direct, success), (overflow, warning)):
                pixel = action.icon().pixmap(16, 16).toImage().pixelColor(8, 8)
                self.assertEqual(pixel, QColor(color))
        overflow.trigger()
        self.assertEqual(opened, [gateways[MAX_DIRECT_PERSONAS]])

    def test_custom_palette_keeps_low_contrast_inputs_readable(self) -> None:
        from rabiroute_tray.theme_colors import contrast

        self.addCleanup(register_custom_theme, None)
        name = register_custom_theme({
            "id": "custom:ink-paper",
            "colors": {"text": "#fbfbfb", "input": "#ffffff", "surface": "#eeeeee", "canvas": "#f0f0f0"},
        })
        palette = theme_definition(name)["application_palette"]
        for ink, background in ((QPalette.Text, QPalette.Base), (QPalette.WindowText, QPalette.Window),
                                (QPalette.ButtonText, QPalette.Button)):
            self.assertGreaterEqual(contrast(QColor(palette[ink]), QColor(palette[background])), 4.5)

    def test_owned_menu_follows_the_application_theme_not_the_system_scheme(self) -> None:
        original_palette, original_stylesheet = self.app.palette(), self.app.styleSheet()
        stored = self.app.property("rabiApplicationTheme")
        self.addCleanup(self.app.setPalette, original_palette)
        self.addCleanup(self.app.setStyleSheet, original_stylesheet)
        self.addCleanup(self.app.setProperty, "rabiApplicationTheme", stored)

        resolved = apply_rabi_application_theme(self.app, "light")
        self.assertEqual(resolve_theme("light", self.app), "light")
        self.assertEqual(resolved_application_theme(self.app), resolved)
        menu = QMenu()
        self.addCleanup(menu.deleteLater)
        menu.addAction("陪伴模式")
        self.assertEqual(menu.styleSheet(), "")
        self.assertEqual(apply_menu_theme_for_application(menu), resolved)
        self.assertEqual(menu.styleSheet(), rabi_menu_stylesheet(resolved))
        # The applied stylesheet paints both the surface and the label from one
        # theme, so a dark Windows color scheme cannot leave white text on it.
        self.assertIn("#112033", rabi_menu_stylesheet(resolved))
        self.assertIn("#ffffff", rabi_menu_stylesheet(resolved))

    def test_custom_theme_drives_qt_palette_menu_and_stylesheet(self) -> None:
        theme_id = register_custom_theme({
            "id": "custom:night-rain-green",
            "colors": {
                "canvas": "#101820", "surface": "#17242b", "input": "#1a2b31", "subtle": "#20343b",
                "border": "#31505a", "borderStrong": "#47717d", "text": "#e8f5ee", "heading": "#f4fff8",
                "muted": "#bad0c2", "accent": "#22c55e", "accentStrong": "#16a34a"
            },
            "styles": {"cornerRadius": 12}
        })
        self.assertEqual(theme_id, "custom:night-rain-green")
        self.assertIn("border-radius: 12px", rabi_menu_stylesheet(theme_id))
        self.assertIn("#17242b", theme_stylesheet("QWidget { background: #ffffff; }", theme_id))
        self.assertEqual(apply_rabi_application_theme(self.app, theme_id), theme_id)

    def test_same_brightness_updates_actions_screenshots_and_readable_inks(self) -> None:
        from rabiroute_tray.system_selection import SelectionActionBar
        from rabiroute_tray.system_screenshot import _screenshot_theme_colors
        from rabiroute_tray.theme_colors import contrast

        from PySide6.QtTest import QTest
        bar = SelectionActionBar(lambda: [])
        bar.show()
        try:
            for hue, fill in (("#6847ad", "#f9f4ff"), ("#eaff64", "#f2ffe6")):
                identifier = register_custom_theme({
                    "id": "custom:summer-green", "colors": {"surface": fill, "accent": hue},
                    "styles": {"cornerRadius": 0},
                })
                apply_rabi_application_theme(self.app, identifier)
                # The palette change and stylesheet refresh run in separate event turns.
                for _ in range(10):
                    if hue in bar.styleSheet():
                        break
                    QTest.qWait(5)
                self.assertIn(hue, bar.styleSheet())
                self.assertIn(fill, bar._delivery_menu.styleSheet())
                self.assertEqual(_screenshot_theme_colors()["surface"], fill)
                palette = self.app.palette()
                self.assertGreaterEqual(contrast(palette.highlight().color(), palette.highlightedText().color()), 4.5)
                self.assertIn("border-radius: 0px", rabi_menu_stylesheet(identifier))
        finally:
            bar.close()
            bar.deleteLater()
            register_custom_theme(None)
            apply_rabi_application_theme(self.app, "light")

    def test_custom_palette_is_applied_once_even_when_a_color_is_another_token(self) -> None:
        try:
            identifier = register_custom_theme({
                "id": "custom:single-pass", "colors": {"surface": "#112033", "text": "#ffffff"},
            })
            self.assertEqual(theme_stylesheet("color: #112033; background: #FFFFFF;", identifier),
                             "color: #ffffff; background: #112033;")
        finally:
            register_custom_theme(None)

    def test_custom_theme_registration_rejects_invalid_hex_and_clears_stale_entries(self) -> None:
        first_id = register_custom_theme({
            "id": "custom:first-theme",
            "colors": {"accent": "#nothex"},
        })
        self.assertEqual(first_id, "custom:first-theme")
        self.assertNotIn("#nothex", str(theme_definition(first_id)))
        self.assertTrue(has_theme(first_id))

        second_id = register_custom_theme({"id": "custom:second-theme", "colors": {}})
        self.assertEqual(second_id, "custom:second-theme")
        self.assertFalse(has_theme(first_id))
        self.assertTrue(has_theme(second_id))

        self.assertIsNone(register_custom_theme(None))
        self.assertFalse(has_theme(second_id))


    def test_native_scrollbars_share_six_pixel_geometry_transparent_tracks_and_no_buttons(self) -> None:
        original_palette, original_stylesheet = self.app.palette(), self.app.styleSheet()
        self.addCleanup(self.app.setPalette, original_palette)
        self.addCleanup(self.app.setStyleSheet, original_stylesheet)
        apply_rabi_application_theme(self.app, "light")
        for orientation in (Qt.Orientation.Vertical, Qt.Orientation.Horizontal):
            bar = QScrollBar(orientation)
            self.addCleanup(bar.deleteLater)
            bar.setRange(0, 100)
            bar.setPageStep(20)
            bar.setValue(50)
            bar.resize(6, 180) if orientation == Qt.Orientation.Vertical else bar.resize(180, 6)
            bar.ensurePolished()
            option = QStyleOptionSlider()
            option.initFrom(bar)
            option.orientation = orientation
            option.minimum, option.maximum, option.pageStep = 0, 100, 20
            option.sliderPosition = option.sliderValue = 50
            option.singleStep = 1
            option.subControls = QStyle.SubControl.SC_All
            style = bar.style()
            extent = bar.sizeHint().width() if orientation == Qt.Orientation.Vertical else bar.sizeHint().height()
            self.assertEqual(extent, 6)
            slider = style.subControlRect(QStyle.ComplexControl.CC_ScrollBar, option, QStyle.SubControl.SC_ScrollBarSlider, bar)
            self.assertEqual(slider.width() if orientation == Qt.Orientation.Vertical else slider.height(), 6)
            self.assertGreaterEqual(slider.height() if orientation == Qt.Orientation.Vertical else slider.width(), 28)
            for control in (QStyle.SubControl.SC_ScrollBarAddLine, QStyle.SubControl.SC_ScrollBarSubLine):
                button = style.subControlRect(QStyle.ComplexControl.CC_ScrollBar, option, control, bar)
                self.assertEqual(button.width() * button.height(), 0)
            image = QImage(bar.size(), QImage.Format.Format_ARGB32_Premultiplied)
            image.fill(Qt.GlobalColor.transparent)
            painter = QPainter(image)
            style.drawComplexControl(QStyle.ComplexControl.CC_ScrollBar, option, painter, bar)
            painter.end()
            track = image.pixelColor(3, 5) if orientation == Qt.Orientation.Vertical else image.pixelColor(5, 3)
            self.assertEqual(track.alpha(), 0)
            self.assertGreater(image.pixelColor(slider.center()).alpha(), 0)

    def test_native_scrollbar_palette_updates_for_light_dark_and_registered_custom_theme(self) -> None:
        original_palette, original_stylesheet = self.app.palette(), self.app.styleSheet()
        self.addCleanup(self.app.setPalette, original_palette)
        self.addCleanup(self.app.setStyleSheet, original_stylesheet)
        light = rabi_scrollbar_stylesheet("light")
        dark = rabi_scrollbar_stylesheet("dark")
        self.assertIn("rgba(17, 32, 51, 122)", light)
        self.assertIn("rgba(233, 242, 247, 122)", dark)
        custom = register_custom_theme({"id": "custom:scrollbar-test", "colors": {"text": "#345678"}})
        for theme, expected in (("light", light), ("dark", dark), (custom, rabi_scrollbar_stylesheet(custom))):
            apply_rabi_application_theme(self.app, theme)
            self.assertEqual(self.app.styleSheet(), expected)
        self.assertIn("rgba(52, 86, 120, 122)", self.app.styleSheet())
        self.assertIn("rgba(52, 86, 120, 163)", self.app.styleSheet())
