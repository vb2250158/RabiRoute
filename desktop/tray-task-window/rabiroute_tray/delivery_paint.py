"""One time-based, non-interactive frame of a delivery notice, in Qt logical pixels."""
from __future__ import annotations

from math import cos, pi, sin

from PySide6.QtCore import QPointF, QRect, QRectF, Qt
from PySide6.QtGui import QLinearGradient, QPainterPath, QPen, QPolygonF

from .theme_colors import mix
from .widget_style import agent_mark, check, stroke, tint, widget_text


def progress(ms, start, duration):
    return max(0., min(1., (ms - start) / duration))


def ease(ms, start, duration):
    value = progress(ms, start, duration)
    return value * value * (3 - 2 * value)


def lerp(a, b, k):
    return a + (b - a) * k


class Timeline:
    """One clock drives the sheet, envelope and both endpoints, including across a drag."""
    read = 2090
    fold = 1140
    insert = 640
    seal = 450
    fly = 1100

    def __init__(self, hold):
        self.hold = hold
        self.fold_at = self.read + hold
        self.seal_at = self.fold_at + self.fold + self.insert
        self.link_at = self.seal_at + self.seal + 120
        self.target_at = self.link_at + 485
        self.fly_at = self.target_at + 1050
        self.arrive_at = self.fly_at + self.fly
        self.center_at = self.arrive_at + 730
        self.rest_at = self.center_at + 490
        self.close_at = self.rest_at + 650
        self.end = self.close_at + 240

    def delay(self, ms):
        # Static frames do not need to wake the compositor on every frame.
        for start, end in ((300, 1030), (self.read, self.fold_at),
                           (self.target_at + 640, self.fly_at), (self.rest_at, self.close_at)):
            if start <= ms < end:
                return end - ms
        return 16


class DeliveryFrame:
    def __init__(self, view, painter):
        self.view = view
        self.p = painter
        self.c = view.colors
        self.timing = view.timeline
        self.ms = view.elapsed_ms if view.animated else self.timing.read
        self.folding = self.ms - self.timing.fold_at
        self.arrived = self.ms - self.timing.arrive_at
        self.regions = []
        self.scale = min(1., view.width() / 292, view.height() / 190)
        self.width = view.width() / self.scale
        self.compact = self.width < 550
        self.margin = 6
        self.size = min(154, self.width / 2 - 10)
        self.paper_left = (self.width - 272) / 2
        self.top = 18 if self.compact else 70
        self.direction = view.placement.motion(1)

    def paint(self):
        self.p.scale(self.scale, self.scale)
        if not self.view.animated:
            self.static_notice()
            return self.regions
        if self.arrived < 730:
            self.sender()
        if self.ms >= self.timing.target_at:
            self.target()
        if self.ms >= 1490 and self.arrived < 640:
            self.letter()
        return self.regions

    def static_notice(self):
        # A static equivalent keeps both device/task pairs, receipt and message
        # legible without asking users with reduced motion to follow a flight.
        center = self.width / 2
        width = min(self.size, center-21)
        self.endpoint(0, QRectF(center-width-15, 12, width, 50), 1., 1.)
        self.endpoint(1, QRectF(center+15, 12, width, 50), 1., 1., receipt=1.)
        self.p.setPen(stroke(self.c.link, 1.8))
        self.p.drawLine(QPointF(center-9, 37), QPointF(center+9, 37))
        self.p.drawPolyline(QPolygonF([QPointF(center+4, 32), QPointF(center+9, 37), QPointF(center+4, 42)]))
        self.p.translate(self.paper_left, 70)
        self.sheet()

    def endpoint(self, index, box, opacity, scale, stamp=0., receipt=0.):
        if opacity <= 0:
            return
        provider, device, title = self.view.labels[index]
        p, c = self.p, self.c
        p.save()
        p.setOpacity(opacity)
        pivot = box.center()
        if not index and self.ms < 300 or index and self.ms > self.timing.close_at:
            pivot += QPointF(self.direction.x * box.width()/2, self.direction.y * box.height()/2)
        p.translate(pivot)
        p.scale(scale, scale)
        p.translate(-pivot)
        if opacity > .55:
            self.regions.append(p.transform().mapRect(box))
        # Clip the bottom corners away as the capsule joins the paper.
        p.setClipRect(box.adjusted(-3, -3, 3, 4 - 4*stamp))
        self.view.pad(p, box.adjusted(0, 0, 0, 21*stamp), 25 - 9*stamp, receipt)
        p.translate(box.topLeft())
        icon_size = 20 if box.width() < 150 else 24
        x = 11 if icon_size == 20 else 16
        key = provider, c.text.rgba(), self.view.devicePixelRatioF()
        if key not in self.view.icons:
            self.view.icons[key] = agent_mark(provider, c.text, key[2])
        icon = self.view.icons[key]
        if icon.isNull():
            self.plane(x+icon_size/2, 25, 1.25, c.link)
        else:
            p.drawPixmap(QRect(x, (50-icon_size)//2, icon_size, icon_size), icon)
        x += icon_size + (6 if icon_size == 20 else 9)
        width = int(box.width())-x-13-round(65*stamp)
        widget_text(p, QRect(x, 6, width, 17), device, c.secondary, 12)
        widget_text(p, QRect(x, 23, width, 20), title, c.text, 13 if icon_size == 20 else 14, True)
        if stamp > 0:
            p.setOpacity(opacity * stamp * .72)
            self.postmark(box.width()-35)
        if receipt > 0:
            p.setClipping(False)
            p.setOpacity(opacity * receipt)
            p.setPen(stroke(c.surface, 2))
            p.setBrush(c.accent)
            point = QPointF(box.width()-12, 7)
            radius = 10*receipt + 1.5*sin(receipt*pi)
            p.drawEllipse(point, radius, radius)
            check(p, point.x(), point.y(), c.ink, receipt)
        p.restore()

    def sender(self):
        t = self.folding
        enter = 1 - (1 - progress(self.ms, 0, 300))**3
        opening, move = ease(self.ms, 1030, 460), ease(t, 170, 615)
        settle = move if self.compact else ease(t, 775, 335)
        width = lerp(self.size, 272, opening * (1-move))
        left = lerp(lerp((self.width-self.size)/2, self.paper_left, opening), self.margin, move)
        top = lerp(lerp(70, 21, opening), self.top, settle)
        fade = ease(self.arrived, 390, 340)
        self.endpoint(0, QRectF(left, top, width, 50), enter*(1-fade),
                      (.4+.6*enter)*(1-.22*fade), stamp=opening*(1-ease(t, 0, 365)))

    def target(self):
        opening = 1 - (1-progress(self.ms, self.timing.target_at, 315))**3
        center = ease(self.ms, self.timing.center_at, 490)
        k = opening * (1-ease(self.ms, self.timing.close_at, 240))
        x = lerp(self.width-self.size-self.margin, (self.width-self.size)/2, center)
        y = lerp(self.top, 70, center)
        pulse = .04*sin(pi*progress(self.arrived, 0, 460))
        self.endpoint(1, QRectF(x, y, self.size, 50), k, .35+.65*k+pulse,
                      receipt=ease(self.arrived, 30, 230))

    def postmark(self, x):
        p = self.p
        p.save()
        p.translate(x, 25)
        p.rotate(-12)
        p.setBrush(Qt.NoBrush)
        p.setPen(stroke(self.c.link, 1))
        p.drawEllipse(QPointF(), 14., 14.)
        p.setPen(QPen(self.c.link, 1, Qt.DotLine))
        p.drawEllipse(QPointF(), 11., 11.)
        p.setPen(stroke(self.c.link, 1))
        for y in (-5, 0, 5):
            wave = QPainterPath(QPointF(-45, y))
            wave.cubicTo(-35, y-5, -28, y+5, -18, y)
            p.drawPath(wave)
        self.plane(0, 0, 1, self.c.link)
        p.restore()

    def plane(self, x, y, scale, color):
        p = self.p
        p.save()
        p.translate(x, y)
        p.scale(scale, scale)
        p.setPen(stroke(color, 1.4/scale))
        p.setBrush(Qt.NoBrush)
        p.drawPolygon(QPolygonF([QPointF(-7, -2), QPointF(7, -6), QPointF(1, 7), QPointF(-1, 1)]))
        p.drawLine(-1, 1, 7, -6)
        p.restore()

    def route(self):
        x = self.margin + self.size * (.5 if self.compact else 1)
        right = self.width - x
        y = self.top+50 if self.compact else 95
        path = QPainterPath(QPointF(x, y))
        if self.compact:
            path.lineTo(x, 127)
            path.quadTo(x, 145, x+18, 145)
            path.lineTo(right-18, 145)
            path.quadTo(right, 145, right, 127)
            gap = 145 - y + 25
        else:
            gap = min(66., max(48., (right-x)*.2))
        path.lineTo(right, y)
        return path, gap

    def wire(self, path, gap, travel):
        p, c = self.p, self.c
        level = ease(self.ms, self.timing.link_at, 495)
        if level <= 0:
            return
        length = path.length()
        p.save()
        p.setOpacity(min(1., level*6) * (1-ease(self.arrived, 320, 320)))
        p.setBrush(Qt.NoBrush)
        for amount, color, width in ((length*level, tint(c.link, .48), 2),
                                     (min(length*level, travel), c.accent, 2.5)):
            pen = stroke(color, width)
            pen.setDashPattern([amount/width, (length+1)/width])
            p.setPen(pen)
            p.drawPath(path)
        p.setBrush(c.surface)
        p.setPen(stroke(c.accent, 2))
        p.drawEllipse(path.pointAtPercent(0), 3.6, 3.6)
        if level > .94:
            p.drawEllipse(path.pointAtPercent(1), 3.6, 3.6)
        if self.ms > self.timing.target_at + 400 and travel < gap + .55*(length-gap):
            p.translate(path.pointAtPercent(path.percentAtLength(lerp(gap, length, .60))))
            for x, alpha in ((-7, .4), (0, .85)):
                p.setPen(stroke(tint(c.link, alpha), 1.7))
                p.drawPolyline(QPolygonF([QPointF(x, -5), QPointF(x+5, 0), QPointF(x, 5)]))
        p.restore()

    def letter(self):
        p, c = self.p, self.c
        path, gap = self.route()
        sending = ease(self.ms, self.timing.fly_at, self.timing.fly)
        travel = lerp(gap, path.length(), sending)
        self.wire(path, gap, travel)
        if self.arrived < 180:
            pos = path.pointAtPercent(path.percentAtLength(travel))
            mail = 1 - (1-progress(self.folding, 905, 320))**3
            lid = ease(self.ms, self.timing.seal_at, 350)
            if mail:
                self.envelope(pos, mail, sending, lid, front=False)
            if lid < 1:
                self.paper(pos)
            if mail:
                self.envelope(pos, mail, sending, lid, front=True)
        ring = progress(self.arrived, -65, 570)
        if 0 < ring < 1:
            radius = 5 + 22*(1-(1-ring)**3)
            p.setBrush(Qt.NoBrush)
            p.setPen(stroke(tint(c.accent, sin(pi*ring)*(1-ring)), 2))
            p.drawEllipse(path.pointAtPercent(1), radius, radius)

    def envelope(self, pos, mail, sending, lid, *, front):
        p, c = self.p, self.c
        end = ease(self.arrived, 0, 180)
        phase = progress(self.ms, self.timing.fly_at, self.timing.fly)
        size = (.48+.52*mail)*(1-.16*sin(pi*phase))*(1-.68*ease(phase, .83, .17))*(1-end)
        p.save()
        p.translate(pos)
        p.setOpacity(mail*(1-end))
        if not front and .12 < sending < .8:
            trail = QLinearGradient(-84, 0, -23, 0)
            trail.setColorAt(0., tint(c.accent, 0))
            trail.setColorAt(1., tint(c.accent, .8*sin(pi*sending)))
            p.setPen(QPen(trail, 2))
            for i, length in ((-7, 66), (0, 84), (7, 56)):
                p.drawLine(-length, i, -21, i)
        p.rotate(-6*sin(2*pi*phase))
        p.scale(size, size)
        p.setPen(stroke(c.accent, 1))
        if not front:
            self.regions.append(p.transform().mapRect(QRectF(-30, -19, 60, 39)))
            p.setBrush(mix(c.surface, c.accent, .87))
            p.drawRoundedRect(QRectF(-30, -19, 60, 39), 4, 4)
        else:
            p.setBrush(mix(c.surface, c.accent, .52))
            p.drawPolygon(QPolygonF([QPointF(-30,-18), QPointF(0,2), QPointF(30,-18),
                                     QPointF(30,19), QPointF(-30,19)]))
            p.setBrush(mix(c.surface, c.accent, .34))
            p.drawPolygon(QPolygonF([QPointF(-29,19), QPointF(0,-3), QPointF(29,19)]))
        if front == (lid >= .5):
            depth = -21*cos(pi*lid)
            gradient = QLinearGradient(0, -18, 0, -18+depth)
            gradient.setColorAt(0, mix(c.surface, c.accent, .31 if front else .79))
            gradient.setColorAt(1, mix(c.surface, c.accent, .56))
            p.setBrush(gradient)
            p.drawPolygon(QPolygonF([QPointF(-29,-18), QPointF(0,-18+depth), QPointF(29,-18)]))
        if front and self.ms > self.timing.seal_at+290:
            k = progress(self.ms, self.timing.seal_at+290, 170)
            p.translate(0, 2)
            p.scale(k, k)
            p.setBrush(c.link)
            p.setPen(Qt.NoPen)
            p.drawEllipse(QPointF(), 7., 7.)
            self.plane(0, 0, .52, c.surface)
        p.restore()

    def paper(self, pos):
        p = self.p
        t = self.folding
        tuck = progress(t, self.timing.fold, self.timing.insert)
        x = lerp(self.paper_left, pos.x()-34, ease(t, 550, 590))
        y = lerp(70, 73 if self.compact else 11, ease(t, 660, 480))
        scale = 1 - .265*ease(tuck, 0, .64)
        p.save()
        p.translate(lerp(x, pos.x()-25, ease(tuck, 0, .60)), lerp(y, pos.y()-16, ease(tuck, 0, 1)))
        p.scale(scale, scale)
        p.setPen(stroke(tint(self.c.link, .32), 1))
        p.setBrush(self.c.surface)
        if t < 400:
            self.sheet()
        else:
            # The second and third creases each halve the remaining paper.
            width, start, duration = (136, 400, 390) if t < 790 else (68, 790, 350)
            angle = pi*ease(t, start, duration)
            p.drawRoundedRect(QRectF(.5, .5, width-1, 47), 3, 3)
            p.translate(width, 0)
            p.scale(cos(angle), 1)
            p.setBrush(mix(self.c.surface, self.c.secondary, .16*sin(angle)))
            p.drawRoundedRect(QRectF(0, .5, width-.5, 47), 3, 3)
        p.restore()

    def sheet(self):
        p, c = self.p, self.c
        reveal = 1-(1-progress(self.ms, 1490, 385))**3
        paper = QRectF(0, 0, 272, 96*reveal)
        self.regions.append(p.transform().mapRect(paper))
        p.save()
        p.setClipRect(QRectF(0, 0, 272, 48) if self.folding > 0 else paper)
        p.setOpacity(reveal)
        self.view.pad(p, QRectF(.5, -18, 271, 113) if self.view.animated else QRectF(.5, .5, 271, 95), 16)
        p.setPen(stroke(tint(c.secondary, .20), .8))
        p.drawLine(18, 43, 254, 43)
        p.setOpacity(ease(self.ms, 1530, 240))
        widget_text(p, QRect(17, 15, 238, 26), self.view.lines[0], c.text, 15, True)
        # Fold the lower half up about the crease, keeping its text on the face.
        angle = pi*ease(self.folding, 0, 400)
        p.restore()
        p.setClipRect(paper)
        p.translate(0, 48)
        p.scale(1, cos(angle))
        if self.folding > 0:
            p.setPen(stroke(tint(c.link, .32), 1))
            p.setBrush(mix(c.surface, c.secondary, .16*sin(angle)))
            p.drawRoundedRect(QRectF(.5, 0, 271, 47.5), 3, 3)
        if angle < pi/2:
            p.setOpacity(ease(self.ms, 1840, 250))
            p.setPen(stroke(tint(c.secondary, .20), .8))
            p.drawLine(18, 24, 254, 24)
            widget_text(p, QRect(17, -3, 238, 24), self.view.lines[1], c.text, 14)
