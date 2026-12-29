from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path

TRAY_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TRAY_ROOT))

from unittest.mock import patch

from rabiroute_tray.windows_app_identity import (
    _create_windows_shortcut,
    _shortcut_target,
    _startup_shortcut_ownership,
    sync_startup_shortcut,
)


class WindowsShortcutTargetTest(unittest.TestCase):
    def test_shortcuts_target_the_single_host_executable(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            project_root = Path(directory)
            host = project_root / "RabiRoute-Host.exe"
            host.touch()

            target, arguments = _shortcut_target(project_root, host)

            self.assertEqual(target, host.resolve())
            self.assertEqual(arguments, "")

    def test_shortcuts_never_fall_back_to_a_tray_or_batch_entry(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            project_root = Path(directory)
            (project_root / "Start-RabiRoute-Desktop.bat").touch()
            (project_root / "RabiRoute-Tray.exe").touch()

            with self.assertRaises(ValueError):
                _shortcut_target(project_root, project_root / "missing-host.exe")

    def test_startup_ownership_requires_exact_host_arguments_and_working_directory(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            project_root = Path(directory)
            host = project_root / "RabiRouteHost.exe"
            shortcut = project_root / "RabiRoute.lnk"
            host.touch()
            shortcut.touch()
            with patch(
                "rabiroute_tray.windows_app_identity._read_windows_shortcut",
                return_value=(host, "", project_root),
            ):
                self.assertEqual(_startup_shortcut_ownership(shortcut, project_root, host), "owned")
            with patch(
                "rabiroute_tray.windows_app_identity._read_windows_shortcut",
                return_value=(host, "--legacy", project_root),
            ):
                self.assertEqual(_startup_shortcut_ownership(shortcut, project_root, host), "foreign")

    @unittest.skipUnless(sys.platform == "win32", "ShellLink requires Windows")
    def test_repeated_sync_preserves_valid_shortcut_and_removes_only_on_disable(self) -> None:
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"APPDATA": directory}):
            root = Path(directory)
            host = root / "RabiRouteHost.exe"
            host.touch()
            shortcut = root / "Microsoft/Windows/Start Menu/Programs/Startup/RabiRoute.lnk"
            sync_startup_shortcut(root, True, host)
            self.assertEqual(_startup_shortcut_ownership(shortcut, root, host), "owned")
            before = shortcut.read_bytes()
            with patch("rabiroute_tray.windows_app_identity._create_windows_shortcut") as write:
                sync_startup_shortcut(root, True, host)
                write.assert_not_called()
                self.assertEqual(shortcut.read_bytes(), before)
                sync_startup_shortcut(root, False, host)
                self.assertFalse(shortcut.exists())

    @unittest.skipUnless(sys.platform == "win32", "ShellLink requires Windows")
    def test_unrecognized_files_are_preserved_with_either_setting(self) -> None:
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"APPDATA": directory}):
            root = Path(directory)
            host = root / "RabiRouteHost.exe"
            host.touch()
            shortcut = root / "Microsoft/Windows/Start Menu/Programs/Startup/RabiRoute.lnk"
            shortcut.parent.mkdir(parents=True)
            for data in (b"", b"not a shell link"):
                shortcut.write_bytes(data)
                for enabled in (True, False):
                    with self.assertRaises(RuntimeError):
                        sync_startup_shortcut(root, enabled, host)
                    self.assertEqual(shortcut.read_bytes(), data)

    @unittest.skipUnless(sys.platform == "win32", "Uses Windows rename semantics")
    def test_interrupted_or_invalid_save_is_never_published(self) -> None:
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"APPDATA": directory}):
            root = Path(directory)
            host = root / "RabiRouteHost.exe"
            host.touch()
            shortcut = root / "Microsoft/Windows/Start Menu/Programs/Startup/RabiRoute.lnk"
            for interrupted in (True, False):
                def fail_write(*, shortcut_path: Path, **kwargs: object) -> None:
                    self.assertFalse(shortcut_path.is_relative_to(shortcut.parent))
                    shortcut_path.touch()
                    if interrupted:
                        raise OSError("disk full")

                with patch("rabiroute_tray.windows_app_identity._create_windows_shortcut", fail_write):
                    with self.assertRaises(OSError):
                        sync_startup_shortcut(root, True, host)
                self.assertFalse(shortcut.exists())
                self.assertEqual(list(shortcut.parent.parent.glob(".rabiroute-*")), [])

    @unittest.skipUnless(sys.platform == "win32", "Uses Windows rename semantics")
    def test_concurrent_creator_is_not_overwritten(self) -> None:
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {"APPDATA": directory}):
            root = Path(directory)
            host = root / "RabiRouteHost.exe"
            host.touch()
            shortcut = root / "Microsoft/Windows/Start Menu/Programs/Startup/RabiRoute.lnk"

            def create_competing_shortcut(*, shortcut_path: Path, **kwargs: object) -> None:
                _create_windows_shortcut(shortcut_path=shortcut_path, **kwargs)
                shortcut.write_bytes(b"external")

            with patch("rabiroute_tray.windows_app_identity._create_windows_shortcut", create_competing_shortcut):
                with self.assertRaises(RuntimeError):
                    sync_startup_shortcut(root, True, host)
            self.assertEqual(shortcut.read_bytes(), b"external")


if __name__ == "__main__":
    unittest.main()
