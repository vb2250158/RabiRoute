"""Read the Host desktop appearance without loading tray services or returning unrelated settings."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path


def shared_theme_reader(path, flags):
    if sys.platform != "win32":
        return os.open(path, flags)
    import _winapi
    import msvcrt
    # Let the writer move an open file. Release the handle before parsing as Windows
    # can still refuse to replace an existing destination while it has a reader.
    share_read_write_delete = 1 | 2 | 4
    handle = _winapi.CreateFile(path, _winapi.GENERIC_READ, share_read_write_delete, 0, _winapi.OPEN_EXISTING, 0, 0)
    try:
        return msvcrt.open_osfhandle(handle, flags)
    except OSError:
        _winapi.CloseHandle(handle)
        raise


def read_desktop_theme(path: Path | None) -> tuple[str, dict | None] | None:
    if path is None:
        return None
    try:
        with open(path, "rb", opener=shared_theme_reader) as stream:
            content = stream.read()
        data = json.loads(content)
        if not isinstance(data, dict):
            return None
        name = data.get("theme")
        if name in ("system", "light", "dark"):
            return name, None
        custom = data.get("customThemes")
        if isinstance(name, str) and name.startswith("custom:") and isinstance(custom, list):
            for entry in custom:
                if isinstance(entry, dict) and entry.get("id") == name and isinstance(entry.get("colors"), dict):
                    return name, {key: entry.get(key) for key in ("id", "baseTheme", "colors", "styles")}
    except (OSError, ValueError, RecursionError):
        pass
    return None
