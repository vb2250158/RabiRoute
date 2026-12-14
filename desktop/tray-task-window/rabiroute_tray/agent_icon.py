from pathlib import Path

from PySide6.QtCore import QSize
from PySide6.QtGui import QIcon


def agent_icon(provider: str) -> QIcon:
    if provider and provider.replace("-", "").replace("_", "").isalnum():
        module = Path(__file__).resolve()
        bundled = module.parent / "assets" / "agent-icons"
        source = module.parents[3] / "src" / "plugins" / f"io.rabiroute.agent.{provider}" / "web" / "assets"
        for directory in (bundled, source):
            for extension in (".png", ".svg", ".ico", ".jpg"):
                candidate = directory / f"{provider}{extension}"
                if candidate.is_file():
                    asset = QIcon(str(candidate))
                    if not asset.pixmap(QSize(20, 20)).isNull():
                        return asset
    return QIcon()
