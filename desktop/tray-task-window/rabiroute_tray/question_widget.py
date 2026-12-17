"""A compact, non-activating tray surface for outstanding native questions."""
from __future__ import annotations

from html import escape
from PySide6.QtCore import QPoint, QRect, QRectF, Qt, QTimer, QVariantAnimation, QPropertyAnimation, QEasingCurve, QSize
from PySide6.QtGui import QColor, QIcon, QPainter, QPixmap
from PySide6.QtWidgets import (QApplication, QFrame, QHBoxLayout,
                               QLabel, QLineEdit, QScrollArea, QToolButton, QVBoxLayout, QWidget)

from .widget_style import (ACTION_SIZE, APPEAR_MS, FONT, PRESS_MS, DesktopSurface,
                           agent_mark, allows_motion, stroke, tint)
from .agent_questions import Inbox, providers
from .qt_async import start_qt_task


# All controls use the same optical box, including the animated confirmation mark.
GLYPHS = {
    "skip": ((6, 6, 18, 18), (6, 18, 18, 6)),
    "prev": ((14, 6, 8, 12, 14, 18),),
    "next": ((10, 6, 16, 12, 10, 18),),
    "later": ((12, 7, 12, 12, 15, 14),),
    "send": ((6, 12, 12, 6, 18, 12), (12, 6, 12, 19)),
    "done": ((5, 12, 10, 17, 19, 7),),
    "wait": ((6, 4, 18, 4, 18, 7, 6, 17, 6, 20, 18, 20, 18, 17, 6, 7, 6, 4),),
    "retry": ((4, 4, 4, 10, 10, 10),),
    "edit": ((4, 20, 5, 15, 16, 4, 20, 8, 9, 19, 4, 20), (13, 7, 17, 11)),
}


def glyph(name, color):
    image = QPixmap(48, 48)
    image.fill(Qt.transparent)
    image.setDevicePixelRatio(2)
    p = QPainter(image)
    p.setRenderHint(QPainter.Antialiasing)
    p.setPen(stroke(QColor(color), 1.9))
    if name == "later":
        p.drawEllipse(3, 3, 18, 18)
    if name == "retry":
        p.drawArc(4, 4, 16, 16, 165 * 16, -300 * 16)
    for line in GLYPHS[name]:
        for i in range(0, len(line)-2, 2):
            p.drawLine(*line[i:i+4])
    p.end()
    icon = QIcon(image)
    # Disabled status marks are already drawn in the theme's muted or accent ink.
    icon.addPixmap(image, QIcon.Disabled)
    return icon


def icon_feedback(button):
    size = button.iconSize()
    pulse = QPropertyAnimation(button, b"iconSize", button)
    pulse.setDuration(PRESS_MS)
    pulse.setStartValue(size * .4)
    pulse.setKeyValueAt(.6, size * 1.2)
    pulse.setEndValue(size)
    return pulse


def plain(text=""):
    label = QLabel(text)
    label.setTextFormat(Qt.PlainText)
    return label


class Choice(QFrame):
    def __init__(self, title, description, multiple, callback):
        super().__init__()
        self.setObjectName("choice")
        self.setCursor(Qt.PointingHandCursor)
        row = QHBoxLayout(self)
        row.setContentsMargins(12, 9, 12, 9)
        self.toggle = QToolButton()
        self.toggle.setObjectName("multi" if multiple else "single")
        self.toggle.setCheckable(True)
        self.toggle.setFixedSize(18, 18)
        self.toggle.setIconSize(QSize(15, 15))
        self.pulse = icon_feedback(self.toggle)
        self.toggle.setAccessibleName(title)
        self.toggle.clicked.connect(callback)
        self.toggle.toggled.connect(self.restyle)
        row.addWidget(self.toggle)
        label = plain(title)
        label.setWordWrap(True)
        label.setAttribute(Qt.WA_TransparentForMouseEvents)
        row.addWidget(label, 1)
        if description:
            self.setToolTip("<qt>" + escape(description) + "</qt>")

    def restyle(self, value):
        self.pulse.stop()
        self.toggle.setIconSize(self.pulse.endValue())
        if value and self.isVisible() and allows_motion():
            self.pulse.start()
        self.setProperty("selected", value)
        self.style().unpolish(self)
        self.style().polish(self)
        self.update()

    def mouseReleaseEvent(self, event):
        if event.button() == Qt.LeftButton and self.rect().contains(event.pos()):
            self.toggle.click()


class QuestionWidget(DesktopSurface):
    def __init__(self, inbox):
        super().__init__(interactive=True)
        self.setWindowTitle("Rabi · Agent 待答")
        self.inbox = inbox
        self.configure_position(inbox.directory.parent, "agent-questions")
        self.items = {}
        self.polling = set()
        self.states = {}
        self.checking = set()
        self.snoozed = set()
        self.current = None
        self.finishing = False
        self.stopped = False
        self.controls = []
        self.page = None
        self.drafts = {}
        self.timer = QTimer(self)
        self.timer.timeout.connect(self.poll)
        self.animation = QVariantAnimation(self)
        self.animation.setDuration(APPEAR_MS)
        self.animation.setEasingCurve(QEasingCurve.OutCubic)
        self.animation.setStartValue(0.)
        self.animation.setEndValue(1.)
        self.animation.valueChanged.connect(self.reveal)
        self.outer = QVBoxLayout(self)
        self.outer.setContentsMargins(6, 6, 6, 6)
        self.card = QFrame()
        self.card.setObjectName("card")
        self.outer.addWidget(self.card)
        self.layout_card = QVBoxLayout(self.card)
        self.layout_card.setContentsMargins(18, 12, 18, 18)
        self.layout_card.setSpacing(12)
        head = QHBoxLayout()
        head.setSpacing(4)
        self.layout_card.addLayout(head)
        self.mark = plain()
        head.addWidget(self.mark)
        self.session = plain()
        self.session.setObjectName("session")
        self.session.setMinimumWidth(0)
        head.addWidget(self.session, 1)
        for label in (self.mark, self.session):
            label.setCursor(Qt.OpenHandCursor)
        self.prev = self.button("prev", "上一条", lambda: self.advance(-1))
        self.counter = plain()
        self.next = self.button("next", "下一条", lambda: self.advance(1))
        self.later = self.button("later", "5 分钟后提醒", self.snooze)
        self.skip = self.button("skip", "跳过此题，不再弹出，保留原会话（Esc）", self.dismiss)
        self.skip.setShortcut(Qt.Key_Escape)
        for item in (self.prev, self.counter, self.next, self.later, self.skip):
            head.addWidget(item)
        self.scroll = QScrollArea()
        self.scroll.setWidgetResizable(True)
        self.scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarAlwaysOff)
        self.scroll.setFrameShape(QFrame.NoFrame)
        self.layout_card.addWidget(self.scroll)
        foot = QHBoxLayout()
        self.layout_card.addLayout(foot)
        self.footer = foot
        self.note = plain()
        self.note.setWordWrap(True)
        self.note.setMinimumWidth(80)
        foot.addWidget(self.note, 1)
        self.send = self.button("send", "提交回答", self.submit)
        self.send.setObjectName("submit")
        self.send.setFocusPolicy(Qt.StrongFocus)
        self.send.setFixedSize(34, 34)
        self.feedback = icon_feedback(self.send)
        self.send_glyph = None
        foot.addWidget(self.send)
        self.theme_changed()

    def paintEvent(self, event):
        with QPainter(self) as painter:
            painter.setRenderHint(QPainter.Antialiasing)
            self.pad(painter, QRectF(self.rect()).adjusted(6, 6, -6, -6))

    def theme_changed(self):
        c = self.colors
        fg, muted, accent, ink = (color.name() for color in (c.text, c.secondary, c.accent, c.ink))
        soft = c.css(.075)
        rim = tint(c.ink, .35).name(QColor.HexArgb)
        selected = tint(c.accent, .18).name(QColor.HexArgb)
        self.fg, self.ink, self.muted = fg, ink, muted
        self.setStyleSheet(f"""
          QWidget {{ background: transparent; color: {fg}; font: 14px '{FONT}'; }}
          QLabel#title {{ font-size: 16px; font-weight: 600; padding: 0 1px 5px; }}
          QLabel#session, QLabel#note, QLabel#counter {{ color: {muted}; font-size: 12px; }}
          QToolButton {{ border: 0; border-radius: {min(12, c.corner(12))}px; }}
          QToolButton:hover {{ background: {soft}; }}
          QToolButton:pressed {{ background: {selected}; }}
          QToolButton#submit {{ background: {accent}; border-radius: {min(17, c.corner(17))}px; }}
          QToolButton#submit:disabled {{ background: {soft}; }}
          QToolButton#submit:enabled:hover {{ border: 2px solid {rim}; }}
          QToolButton#submit:enabled:focus {{ border: 2px solid {ink}; }}
          QToolButton#submit:enabled:pressed {{ border: 3px solid {ink}; }}
          QFrame#choice, QLineEdit {{ background: {soft}; border: 1px solid {soft}; border-radius: {min(11, c.corner(11))}px; }}
          QFrame#choice:hover, QLineEdit:focus {{ border-color: {accent}; }}
          QFrame#choice[selected="true"] {{ background: {selected}; border-color: {accent}; }}
          QToolButton#single, QToolButton#multi {{ border: 1px solid {muted}; border-radius: 9px; }}
          QToolButton#multi {{ border-radius: 5px; }}
          QToolButton#single:checked, QToolButton#multi:checked {{ background: {accent}; border: none; }}
          QToolButton:focus {{ border: 1px solid {accent}; }}
          QToolButton#single:focus, QToolButton#multi:focus {{ border: 2px solid {accent}; }}
          QToolButton#single:checked:focus, QToolButton#multi:checked:focus {{ border: 1px solid {ink}; }}
          QLineEdit {{ padding: 6px 8px; }}
        """)
        for button, name in ((self.prev, "prev"), (self.next, "next"), (self.later, "later"), (self.skip, "skip")):
            button.setIcon(glyph(name, muted))
        for label, name in ((self.session, "session"), (self.note, "note"), (self.counter, "counter")):
            label.setObjectName(name)
        # Rebuilding the page would drop the selection, caret, scroll and pending feedback.
        if self.current:
            self.mark.setPixmap(agent_mark(self.current.provider, self.fg, self.devicePixelRatioF()))
            for toggles, edit in self.controls:
                edit.actions()[0].setIcon(glyph("edit", self.muted))
                for toggle in toggles:
                    if toggle.isChecked():
                        toggle.setIcon(glyph("done", self.ink))
            self.update_send_icon()
        self.update()

    def update_send_icon(self):
        color = self.ink if self.send.isEnabled() else self.muted
        if self.send_glyph == "done":
            color = self.colors.accent
        self.send.setIcon(glyph(self.send_glyph, color))

    def set_send(self, name, message, enabled, animate=False):
        # Typing another character or seeing the same receipt should not retrigger feedback.
        if name == self.send_glyph and enabled == self.send.isEnabled() and message == self.send.toolTip():
            return
        if name != self.send_glyph:
            self.feedback.stop()
            self.send.setIconSize(self.feedback.endValue())
        self.send_glyph = name
        self.send.setEnabled(enabled)
        self.send.setToolTip(message)
        self.send.setAccessibleName(message)
        self.update_send_icon()
        if animate and self.isVisible() and allows_motion():
            self.feedback.start()

    def button(self, name, tooltip, action):
        button = QToolButton()
        button.setAccessibleName(tooltip)
        button.setToolTip(tooltip)
        button.setCursor(Qt.PointingHandCursor)
        button.setFocusPolicy(Qt.TabFocus)
        button.setFixedSize(ACTION_SIZE, ACTION_SIZE)
        button.setIconSize(QSize(19, 19))
        button.clicked.connect(action)
        return button

    def start(self):
        self.timer.start(2200)
        self.poll()

    def stop(self):
        self.stopped = True
        self.timer.stop()
        self.hide()

    def hideEvent(self, event):
        self.animation.stop()
        self.feedback.stop()
        self.send.setIconSize(self.feedback.endValue())
        super().hideEvent(event)

    def poll(self):
        if self.stopped or self.finishing:
            return
        for key, source in self.inbox.sources.items():
            if key in self.polling:
                continue
            self.polling.add(key)
            start_qt_task(lambda source=source: self.inbox.visible(source), lambda _, rows, key=key: self.refresh(key, rows))
        request = self.current
        if (request and request.provider == "codex" and request.key not in self.checking
                and self.states.get(request.key) in ("waiting", "queued")):
            self.checking.add(request.key)
            start_qt_task(lambda: self.inbox.check(request), lambda _, result: self.checked(request, result))

    def checked(self, request, result):
        self.checking.discard(request.key)
        if not isinstance(result, Exception):
            self.result(request, result)

    def refresh(self, provider, rows):
        self.polling.discard(provider)
        if self.stopped:
            return
        if isinstance(rows, Exception):
            return
        fresh = {row.key: row for row in rows}
        for key in list(self.items):
            if key[0] == provider and key not in fresh:
                self.items.pop(key)
                self.drafts.pop(key, None)
                self.states.pop(key, None)
                self.snoozed.discard(key)
        if (self.current and self.current.provider == provider and self.current.key not in fresh
                and not self.finishing and self.inbox.receipt(self.current).exists()
                and self.current.key not in self.snoozed):
            self.items.update(fresh)
            self.complete("原问题已关闭")
            return
        self.items.update(fresh)
        self.advance(0)

    def advance(self, step):
        if self.finishing or self.stopped:
            return
        keys = [k for k in self.items if k not in self.snoozed]
        if not keys:
            self.current = None
            self.hide()
            return
        index = keys.index(self.current.key) if self.current and self.current.key in keys else 0
        index = (index + step) % len(keys)
        for button in (self.prev, self.next, self.counter):
            button.setVisible(len(keys) > 1)
        self.counter.setText(f"{index+1} / {len(keys)}")
        request = self.items[keys[index]]
        if self.current != request:
            self.render(request)

    def dismiss(self):
        if self.finishing or not self.current:
            return
        key = self.current.key
        try:
            self.inbox.skip(self.current)
        except OSError:
            self.note.setText("无法保存跳过状态")
            self.note.show()
            return
        # A read started before the click may still return this item.
        self.snoozed.add(key)
        self.drafts.pop(key, None)
        self.advance(0)

    def snooze(self):
        key = self.current.key
        self.snoozed.add(key)
        self.advance(0)
        QTimer.singleShot(300000, self, lambda: self.wake(key))

    def wake(self, key):
        self.snoozed.discard(key)
        self.advance(0)

    def render(self, request):
        if self.current and self.current.key == request.key and self.current.questions != request.questions:
            self.drafts.pop(request.key, None)
        self.current = request
        self.note.clear()
        self.mark.setPixmap(agent_mark(request.provider, self.fg, self.devicePixelRatioF()))
        self.mark.setToolTip(request.provider)
        self.session.ensurePolished()
        self.session.setText(self.session.fontMetrics().elidedText(request.label, Qt.ElideRight, 142 if len(self.items) > 1 else 236))
        self.session.setToolTip("<qt>" + escape(request.label) + "<br>" + escape(request.thread) + "</qt>")
        for _, old in self.controls:
            if self.footer.indexOf(old) >= 0:
                self.footer.removeWidget(old)
                old.hide()
                old.deleteLater()
        self.note.hide()
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(7)
        self.controls = []
        drafts = self.drafts.get(request.key, {})
        for i, field in enumerate(request.questions):
            title = plain(field.title)
            title.setObjectName("title")
            title.setWordWrap(True)
            layout.addWidget(title)
            toggles = []
            selected, custom = drafts.get(i, ([], ""))
            for j, option in enumerate(field.options):
                detail = field.descriptions[j] if field.descriptions else ""
                choice = Choice(option, detail, field.multiple, lambda _, i=i, j=j: self.changed(i, j))
                toggle = choice.toggle
                toggle.toggled.connect(lambda on, b=toggle: b.setIcon(glyph("done", self.ink) if on else QIcon()))
                toggle.setChecked(j in selected)
                toggles.append(toggle)
                layout.addWidget(choice)
            edit = QLineEdit()
            edit.setAccessibleName("自定义回答")
            edit.addAction(glyph("edit", self.muted), QLineEdit.LeadingPosition)
            edit.setMaxLength(4000)
            edit.setText(custom)
            edit.textEdited.connect(lambda _, i=i: self.changed(i, None))
            edit.returnPressed.connect(self.send.click)
            if len(request.questions) == 1 and field.custom:
                self.footer.insertWidget(0, edit, 1)
            else:
                layout.addWidget(edit)
            edit.setVisible(field.custom)
            self.controls.append((toggles, edit))
        self.scroll.setWidget(page)
        self.page = page
        if request.key not in self.states and self.inbox.receipt(request).exists():
            self.states[request.key] = "waiting"
        self.changed()
        self.reposition()
        self.animation.stop()
        enter = not self.isVisible() and allows_motion()
        self.reveal(0. if enter else 1.)
        self.show()
        if enter:
            self.animation.start()

    def reposition(self):
        if not self.page:
            return
        screen = self.placement_screen(QApplication.primaryScreen()).availableGeometry()
        self.setFixedWidth(min(410, screen.width()))
        self.page.ensurePolished()
        height = self.page.layout().totalHeightForWidth(self.width()-54)
        self.scroll.setFixedHeight(min(max(60, height+3), max(100, screen.height()-180), 440))
        self.setFixedHeight(self.outer.sizeHint().height())
        default = screen.bottomRight() - self.rect().bottomRight() - QPoint(14, 14)
        self.set_placed_geometry(QRect(default, self.size()))
        self.origin = self.pos()

    def drag_to(self, top_left, cursor):
        if not self.placement.moving:
            self.animation.stop()
            self.setWindowOpacity(1.)
        super().drag_to(top_left, cursor)

    def mouseReleaseEvent(self, event):
        if event.button() == Qt.LeftButton and self.finish_drag(event):
            self.reposition()
            return
        super().mouseReleaseEvent(event)

    def reveal(self, value):
        direction = self.placement.motion(8)
        self.move(self.origin + direction.offset(12 * (1-value)))
        self.setWindowOpacity(.25+.75*value)

    def changed(self, index=None, choice=None):
        if index is not None and not self.current.questions[index].multiple:
            toggles, edit = self.controls[index]
            if choice is not None:
                edit.clear()
            for j, button in enumerate(toggles):
                if j != choice:
                    button.setChecked(False)
        self.drafts[self.current.key] = {
            i: ([j for j, button in enumerate(buttons) if button.isChecked()], edit.text())
            for i, (buttons, edit) in enumerate(self.controls)}
        self.show_state()

    def answers(self):
        return [[field.options[j] for j in selected] + ([custom.strip()] if custom.strip() else [])
                for field, (selected, custom) in zip(self.current.questions, self.drafts[self.current.key].values())]

    def submit(self):
        if self.finishing or not self.send.isEnabled():
            return
        if not self.current or self.stopped:
            return
        request, answers = self.current, self.answers()
        state = self.states.get(request.key)
        if state not in (None, "failed", "retry"):
            return
        self.states[request.key] = "sending"
        self.show_state()
        start_qt_task(lambda: self.inbox.submit(request, answers, retry=state == "retry"),
                      lambda _, result: self.result(request, result))

    def show_state(self, animate=False):
        state = self.states.get(self.current.key)
        if not state:
            self.set_send("send", "提交回答", all(self.answers()))
            return
        busy = state not in ("failed", "retry")
        self.page.setEnabled(not busy)
        if len(self.controls) == 1 and self.current.questions[0].custom:
            self.controls[0][1].setVisible(not busy)
        message = {"sending": "正在发送，可稍后查看", "queued": "已排队，等待原会话接收",
                   "retry": "未发出，请用原回答重试",
                   "waiting": "等待原会话确认，可稍后查看", "failed": "未送达，请重试"}[state]
        self.set_send("wait" if busy else "retry", message, not busy and all(self.answers()), animate)
        self.note.setText(message)
        self.note.show()

    def result(self, request, state):
        if self.stopped or request.key not in self.items:
            return
        if isinstance(state, Exception):
            state = "waiting" if self.inbox.receipt(request).exists() else "failed"
        if state in ("sent", "expired"):
            self.items.pop(request.key, None)
            self.drafts.pop(request.key, None)
            self.states.pop(request.key, None)
            if self.current and self.current.key == request.key:
                self.complete("已送达" if state == "sent" else "原问题已更新", delivered=state == "sent")
            return
        previous = self.states.get(request.key)
        self.states[request.key] = state
        if self.current and self.current.key == request.key:
            self.show_state(animate=state == "failed" and previous != state)

    def complete(self, message, delivered=False):
        self.finishing = True
        self.card.setEnabled(False)
        self.set_send("done" if delivered else "skip", message, False, animate=delivered)
        if len(self.controls) == 1:
            self.controls[0][1].hide()
        self.note.setText(message)
        self.note.show()
        QTimer.singleShot(550, self, self.finish)

    def finish(self):
        self.finishing = False
        self.card.setEnabled(True)
        self.current = None
        self.advance(0)


def start_agent_questions(resources, directory, manager, events):
    view = QuestionWidget(Inbox(directory, providers(manager)))
    resources.callback(view.deleteLater)
    resources.callback(view.stop)
    view.start()
    return view
