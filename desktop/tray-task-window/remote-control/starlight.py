"""Rabi startup scene. The Windows launcher reads the same logo-centred drawing."""
import ctypes
import hashlib
import json
import math
import re
import sys
from functools import lru_cache
from pathlib import Path

from PySide6.QtCore import QPointF, QRectF, Qt
from PySide6.QtGui import (QBrush, QColor, QFont, QImage, QLinearGradient, QPainter, QPainterPath, QPen,
                           QPixmap, QRadialGradient, QRegion)

from rabiroute_tray.widget_style import FONT, mix, stroke, tint


def artwork_path(name):
    here = Path(__file__).resolve()
    local = here.with_name(name)
    return local if local.is_file() else here.parents[3] / "assets" / name


SCENE = json.loads(artwork_path("rabi-starlight.json").read_text(encoding="utf-8"))


def motion_enabled():
    if sys.platform == "win32":
        value = ctypes.c_int(1)
        if ctypes.windll.user32.SystemParametersInfoW(0x1042, 0, ctypes.byref(value), 0):
            return bool(value.value)
    return True


def orbit(path, angle, spread=0.):
    tilt = math.radians(path[2])
    x, y = (path[0]+spread)*math.cos(angle), (path[1]+spread)*math.sin(angle)
    return QPointF(x*math.cos(tilt)-y*math.sin(tilt), x*math.sin(tilt)+y*math.cos(tilt))


def fade(point):
    return max(0., min(1., (QPointF.dotProduct(point, point)-3800)/2260))


def glow(p, x, y, rx, ry, color, opacity):
    p.save()
    p.translate(x, y)
    p.scale(1., ry/rx)
    gradient = QRadialGradient(0, 0, rx)
    for step in range(9):
        t = step/8
        gradient.setColorAt(t, tint(color, opacity*(1-t*t)**3))
    p.setBrush(gradient)
    p.setPen(Qt.NoPen)
    p.drawEllipse(QPointF(), rx, rx)
    p.restore()


def arc(p, path, start, sweep, width, color, opacity, trail=False):
    # Let the rasterizer antialias the entire curve in one operation.
    curve = QPainterPath()
    ellipse = QRectF(-path[0], -path[1], path[0]*2, path[1]*2)
    curve.arcMoveTo(ellipse, -start)
    curve.arcTo(ellipse, -start, -sweep)
    ramp = QLinearGradient(curve.pointAtPercent(0), curve.pointAtPercent(1))
    for i in range(9):
        t = i/8
        a = (t*t if trail else math.sin(t*math.pi))*fade(curve.pointAtPercent(t))
        ramp.setColorAt(t, tint(color, a*opacity))
    p.save()
    p.rotate(path[2])
    p.setBrush(Qt.NoBrush)
    p.setPen(QPen(QBrush(ramp), width, Qt.SolidLine, Qt.RoundCap))
    p.drawPath(curve)
    p.restore()


def spark_image(color):
    # Render the halo and the four tapered rays once per hue.
    image = QPixmap(96, 96)
    image.fill(Qt.transparent)
    p = QPainter(image)
    p.setRenderHint(QPainter.Antialiasing)
    p.translate(48, 48)
    glow(p, 0, 0, 48, 48, color, .17)
    glow(p, 0, 0, 15, 15, color, .43)
    p.scale(16, 21)
    p.setPen(Qt.NoPen)
    p.setBrush(color)
    star = QPainterPath(QPointF(0, -1))
    star.cubicTo(.08, -.12, .12, -.08, 1, 0)
    star.cubicTo(.12, .08, .08, .12, 0, 1)
    star.cubicTo(-.08, .12, -.12, .08, -1, 0)
    star.cubicTo(-.12, -.08, -.08, -.12, 0, -1)
    p.drawPath(star)
    p.end()
    return image


def spark(p, x, y, radius, image, opacity):
    r = radius*2.3
    p.setOpacity(opacity)
    p.drawPixmap(QRectF(x-r, y-r, r*2, r*2), image, QRectF(image.rect()))
    p.setOpacity(1.)


@lru_cache(maxsize=1)
def aurora_profiles():
    # One small table for subpixel crests. Color and position vary per frame.
    def attenuation(row):
        feather = max(0, 1 - abs(row) / (52 if row < 0 else 19))
        return .32 * feather**2 + .28 * max(0, 1 - abs(row))

    return tuple(bytes(round(255 * level / 32 * attenuation(y - offset / 8))
                       for y in range(-52, 20))
                 for level in range(33) for offset in range(8))


def aurora(p, phase, band, color):
    # A column of indexed alpha replaces a stack of wide, antialiased path strokes.
    # Slice assignment fills the entire column in native code.
    time = math.tau * phase * (1 if band == 0 else -1)
    width, height = 800, 272
    alpha = bytearray(width * height)
    profiles = aurora_profiles()
    for column in range(width):
        x = column - width // 2
        y = (10 if band == 0 else -14) - x*.11 + 29*math.sin(x/72+time+2*band) + 9*math.sin(x/34-time)
        crest, offset = divmod(round(y*8), 8)
        strength = min(1., abs(x)/104)*(.70+.30*math.cos(x/84+time))
        profile = profiles[8*round(32*strength) + offset]
        top = (150 + crest - 52)*width + column
        alpha[top:top + width*len(profile):width] = profile
    layer = QImage(alpha, width, height, width, QImage.Format_Indexed8)
    rgb = color.rgb() & 0xffffff
    layer.setColorTable([rgb | (value << 24) for value in range(256)])
    p.drawImage(-width // 2, -150, layer)


class Starlight:
    def __init__(self, brand):
        self.motion = motion_enabled()
        self.effect = "orbit"
        self.custom = False
        self.logo = brand.toImage().convertToFormat(QImage.Format_ARGB32_Premultiplied)
        self.clear()

    @property
    def animate(self):
        return self.motion and self.effect != "none"

    def load_design(self, directory):
        # Read only the launcher's published local cache, never a user-supplied URL.
        try:
            path = directory / "startup-theme.json"
            if path.stat().st_size > 1024*1024:
                return
            data = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(data, dict) or data.get("schemaVersion") != 1:
                return
            if data.get("motion") in ("orbit", "aurora", "breathe", "none"):
                self.effect = data["motion"]
            if not isinstance(data.get("logoPath"), str):
                return
            icon = Path(data["logoPath"])
            if icon.parent != directory / "startup-theme-assets" or not re.fullmatch(r"[0-9a-f]{64}\.ico", icon.name):
                return
            if icon.stat().st_size > 1024*1024 or icon.is_symlink():
                return
            content = icon.read_bytes()
            if hashlib.sha256(content).hexdigest() != icon.stem:
                return
            image = QImage.fromData(content, "ICO")
            if not image.isNull():
                self.logo = image.convertToFormat(QImage.Format_ARGB32_Premultiplied)
                self.custom = True
        except (OSError, ValueError, RecursionError):
            return

    def clear(self):
        self.backdrop = self.cache_key = None
        self.sparks = ()
        self.animation_region = QRegion()

    def background(self, rect, colors, ratio, notice_top):
        base, accent = colors.surface, colors.accent
        self.light = base.lightnessF() > .56
        values = SCENE["light" if self.light else "dark"]
        self.ink = (mix(base, QColor(values["space"]), .44 if self.light else .68),
                    mix(accent, QColor(values["cyan"]), .62 if self.light else .30),
                    mix(QColor(values["nebula"]), accent, .10),
                    mix(QColor(values["spark"]), colors.text, .18),
                    QColor(values["warm"]))
        self.sparks = tuple(spark_image(color) for color in self.ink)
        self.scale = scale = min(1.55, rect.width()/586, rect.height()/382)
        self.origin = rect.center() - QPointF(0, 54*scale)
        if notice_top is not None:
            # Leave the lower part of the scene clear for the interactive instructions.
            self.scale = scale = min(scale, 1.05, max(.3, (notice_top-rect.top()-38)/218))
            self.origin = QPointF(rect.center().x(), notice_top-110*scale)
        self.backdrop = QPixmap(math.ceil(rect.width()*ratio), math.ceil(rect.height()*ratio))
        self.backdrop.setDevicePixelRatio(ratio)
        self.backdrop.fill(self.ink[0])
        p = QPainter(self.backdrop)
        try:
            p.setRenderHint(QPainter.Antialiasing)
            p.translate(self.origin-rect.topLeft())
            p.scale(scale, scale)
            for x, y, rx, ry, shade, opacity in SCENE["lights"]:
                glow(p, x, y, rx, ry, self.ink[shade], opacity*(.71 if self.light else 1))
            seed = 713

            def sample():
                nonlocal seed
                seed = (seed*1664525+1013904223) & 0xffffffff
                return seed/4294967296

            dots = {}
            def dust(x, y, color, alpha):
                level = round(alpha*16)
                if level:
                    dots.setdefault((color, level), []).append(QPointF(x, y))

            for _ in range(720):
                x, y, intensity, hue = sample()*864-432, sample()*435-191, sample(), sample()
                if x*x+y*y < 5200:
                    continue
                color = 1 if hue < .18 else 2 if hue < .4 else 3
                quiet = min(1., max(0., (abs(x)-105)/85, (119-y)/29, (y-178)/46))
                if intensity > .91 and quiet > .45:
                    spark(p, x, y, 2.1, self.sparks[color], .46*quiet)
                dust(x, y, color, (.13+.87*intensity**2)*quiet)
            if self.effect == "breathe":
                glow(p, 0, 0, 106, 106, self.ink[1], .18)
            elif self.effect != "aurora":
                for ring in SCENE["rings"]:
                    arc(p, ring, ring[3], ring[4], ring[5], self.ink[ring[6]], ring[7])
                for i in range(360):
                    point = orbit(SCENE["orbit"], sample()*math.tau, (sample()+sample()-1)*21)
                    dust(point.x(), point.y(), 3 if i % 4 == 0 else 1, fade(point)*sample()*.82)
            for (color, level), points in dots.items():
                p.setPen(stroke(tint(self.ink[color], level/16), 1.05))
                p.drawPoints(points)
        finally:
            p.end()
        # Invalidate only the moving part of the scene, not a full-screen pixmap.
        region = QRegion(QRectF(-196*scale, -95*scale, 392*scale, 190*scale).translated(self.origin).toAlignedRect())
        if self.effect in ("aurora", "breathe"):
            width = 405 if self.effect == "aurora" else 168
            region += QRectF(-width*scale, -168*scale, 2*width*scale, 336*scale).translated(self.origin).toAlignedRect()
        for x, y, radius, *_ in SCENE["stars"]:
            r = radius*2.5
            region += QRectF((x-r)*scale, (y-r)*scale, 2*r*scale, 2*r*scale).translated(self.origin).toAlignedRect()
        self.animation_region = region

    def draw(self, p, rect, colors, phase, status, device, notice_top=None):
        # Limit the cached background size on high-DPI / maximized displays.
        ratio = min(p.device().devicePixelRatioF(), 2560/rect.width(), 1600/rect.height())
        key = (rect, ratio, self.effect, colors.surface.rgba(), colors.accent.rgba(), colors.text.rgba(), notice_top)
        if self.cache_key != key:
            self.background(rect, colors, ratio, notice_top)
            self.cache_key = key
        p.save()
        clip = QPainterPath()
        clip.addRoundedRect(rect, 11, 11)
        p.setClipPath(clip)
        p.drawPixmap(rect.topLeft(), self.backdrop)
        p.translate(self.origin)
        p.scale(self.scale, self.scale)
        failed = notice_top is not None
        moving = self.animate and not failed
        if not moving:
            phase = 0.
        for x, y, size, shade, offset in SCENE["stars"]:
            strength = .75 + .25*math.cos(math.tau*(offset+2*phase)) if moving else .8
            spark(p, x, y, size*strength, self.sparks[shade], strength)
        if self.effect == "aurora":
            aurora(p, phase, 0, self.ink[1])
            aurora(p, phase, 1, self.ink[2])
        elif self.effect == "breathe":
            strength = .5 - .5*math.cos(phase*math.tau*2) if moving else .5
            radius = 139 + 27*strength
            glow(p, 0, 0, radius, radius, self.ink[1], .09+.32*strength)
        else:
            self.draw_orbit(p, phase, moving)
        self.draw_logo(p, phase, moving, failed)
        p.restore()
        if not failed:
            self.caption(p, rect, colors, status, device)

    def draw_orbit(self, p, phase, moving):
        path = SCENE["orbit"]
        for i in range(2):
            angle = 4+180*i+phase*360
            point = orbit(path, math.radians(angle))
            alpha = fade(point)
            shade = 3 if i == 0 else 1
            if moving:
                arc(p, path, angle-52, 52, 1.15, self.ink[shade], 1., True)
            if alpha < .01:
                continue
            spark(p, point.x(), point.y(), (9 if i == 0 else 5.5)*(.68+.32*alpha), self.sparks[shade], alpha)
    def draw_logo(self, p, phase, moving, failed):
        if self.custom:
            p.drawImage(QRectF(-63, -63, 126, 126), self.logo)
            return
        accent = self.ink[1]
        if failed:
            accent = QColor("#be4057" if self.light else "#ff94a6")
        image = self.logo.copy()
        q = QPainter(image)
        try:
            q.setCompositionMode(QPainter.CompositionMode_SourceIn)
            side = image.width()
            beam = QLinearGradient(.036*side, .797*side, 1.2*side, .053*side)
            light = QColor("#043b66" if self.light else "#f4ffff")
            front = 1.6*((phase*2+.16) % 1)-.22
            stops = [0., 1.]
            if moving:
                stops.extend(t for t in [front-.15, front, front+.15] if 0 < t < 1)
            for t in stops:
                shine = .58*max(0., 1-abs(front-t)/.15) if moving else 0
                beam.setColorAt(t, mix(accent, light, min(1., .05+.62*t+shine)))
            q.fillRect(image.rect(), beam)
        finally:
            q.end()
        p.drawImage(QRectF(-63, -63, 126, 126), image)

    def caption(self, p, rect, colors, status, device):
        p.save()
        p.translate(self.origin)
        s = self.scale
        width = int(min(rect.width()-38, max(338, 474*s)))
        font = QFont("Segoe UI")
        font.setPixelSize(max(18, round(29*s)))
        font.setWeight(QFont.DemiBold)
        p.setFont(font)
        p.setPen(colors.text)
        p.drawText(QRectF(-width/2, 96*s, width, 50*s), Qt.AlignCenter, "RabiRoute")
        font = QFont(FONT)
        font.setPixelSize(max(12, min(18, round(14*s))))
        p.setFont(font)
        p.setPen(colors.secondary)
        metrics = p.fontMetrics()
        if device:
            tail = "  ·  "+status
            status = metrics.elidedText(device, Qt.ElideMiddle, width-metrics.horizontalAdvance(tail)-4) + tail
        p.drawText(QRectF(-width/2, 141*s, width, 36*s), Qt.AlignCenter,
                   metrics.elidedText(status, Qt.ElideRight, width))
        p.restore()
