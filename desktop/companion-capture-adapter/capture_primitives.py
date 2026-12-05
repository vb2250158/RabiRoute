"""Local Windows capture ownership and timestamped audio primitives."""
from collections import deque
import csv
import ctypes as c
from ctypes import wintypes as w
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import struct
import threading
import time
import wave

import numpy as np

RATE = 44100
BPF = 4
HEADER = struct.Struct("<QII")
PART = re.compile(r"^v(\d{9})\.mkv$")
SHOW = re.compile(rb"showinfo.* n:\s*\d+\s+pts:\s*-?\d+\s+pts_time:([-0-9.]+)")
PUBLICATION_FILE = "publication.json"


class Publication:
    def __init__(self, root):
        self.path = root / PUBLICATION_FILE
        self.temp = self.path.with_suffix(".tmp")
        self.sequence = 0
        self.generation = 0

    def signal(self, state, through, *, kind, sequence=None):
        if sequence is not None:
            self.sequence = sequence
        self.generation += 1
        notice = dict(version=1, generation=self.generation, indexedThrough=self.sequence,
                      throughS=through, kind=kind, state=state)
        try:
            self.temp.write_text(json.dumps(notice) + "\n", encoding="utf-8")
            for attempt in range(3):
                try:
                    self.temp.replace(self.path)
                    return None
                except PermissionError:
                    if attempt == 2:
                        raise
                    time.sleep(.01)
        except OSError as error:
            return str(error)[:400]


class ForegroundGuard:
    """Latch any change away from the target, even if focus immediately returns."""
    EVENT_SYSTEM_FOREGROUND = 3
    PM_REMOVE = 1

    def __init__(self, window):
        self.window = window
        self.last_verified = None
        self.lost_at = None
        self.reason = None
        self.hook = None

    def lose(self, reason, at=None):
        if self.reason is None:
            self.reason = reason
            self.lost_at = time.perf_counter() if at is None else at

    def on_event(self, _hook, _event, hwnd, _object, _child, _thread, event_tick):
        if hwnd != self.window.hwnd:
            elapsed = ((self.tick_count() - event_tick) & 0xffffffff) / 1000
            event_time = time.perf_counter() - elapsed
            self.lose("target_foreground_lost", event_time)
            if self.last_verified is not None:
                # GetTickCount resolution can be coarser than the media clock.
                self.last_verified = min(self.last_verified, event_time - .02)

    def install(self):
        user = self.window.user
        self.tick_count = c.WinDLL("kernel32").GetTickCount64
        self.tick_count.restype = c.c_uint64
        callback_type = c.WINFUNCTYPE(None, w.HANDLE, w.DWORD, w.HWND, w.LONG, w.LONG, w.DWORD, w.DWORD)
        self.callback = callback_type(self.on_event)
        user.SetWinEventHook.argtypes = [w.DWORD, w.DWORD, w.HMODULE, callback_type, w.DWORD, w.DWORD, w.DWORD]
        user.SetWinEventHook.restype = w.HANDLE
        user.UnhookWinEvent.argtypes = [w.HANDLE]
        user.PeekMessageW.argtypes = [c.POINTER(w.MSG), w.HWND, w.UINT, w.UINT, w.UINT]
        user.DispatchMessageW.argtypes = [c.POINTER(w.MSG)]
        user.DispatchMessageW.restype = c.c_ssize_t
        self.msg = w.MSG()
        self.hook = user.SetWinEventHook(self.EVENT_SYSTEM_FOREGROUND, self.EVENT_SYSTEM_FOREGROUND,
                                         None, self.callback, 0, 0, 0)
        if not self.hook:
            raise RuntimeError("foreground_guard_unavailable")

    def refresh(self):
        now = time.perf_counter()
        user = self.window.user
        while user.PeekMessageW(c.byref(self.msg), None, 0, 0, self.PM_REMOVE):
            user.DispatchMessageW(c.byref(self.msg))
        if not self.window.valid():
            self.lose("target_window_invalid")
        elif not self.window.foreground():
            self.lose("target_foreground_lost")
        if self.reason is None:
            self.last_verified = now
        return self.reason

    def allows(self, origin, end):
        return self.last_verified is not None and origin + end <= self.last_verified

    def close(self):
        if self.hook:
            self.window.user.UnhookWinEvent(self.hook)

class Job:
    """Kill the continuous FFmpeg child if the recording owner exits."""
    def __init__(self):
        class Basic(c.Structure):
            _fields_ = [("process_time", c.c_int64), ("job_time", c.c_int64), ("flags", w.DWORD),
                        ("minimum", c.c_size_t), ("maximum", c.c_size_t), ("active", w.DWORD),
                        ("affinity", c.c_size_t), ("priority", w.DWORD), ("scheduling", w.DWORD)]

        class Extended(c.Structure):
            _fields_ = [("basic", Basic), ("io", c.c_uint64 * 6), ("memory", c.c_size_t * 4)]

        k = c.WinDLL("kernel32", use_last_error=True)
        k.CreateJobObjectW.argtypes = [w.LPVOID, w.LPCWSTR]
        k.CreateJobObjectW.restype = w.HANDLE
        self.handle = k.CreateJobObjectW(None, None)
        self.close_handle = k.CloseHandle
        self.close_handle.argtypes = [w.HANDLE]
        self.assign = k.AssignProcessToJobObject
        self.assign.argtypes = [w.HANDLE, w.HANDLE]
        k.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, w.LPVOID, w.DWORD]
        info = Extended()
        info.basic.flags = 0x2000
        if not self.handle or not k.SetInformationJobObject(self.handle, 9, c.byref(info), c.sizeof(info)):
            if self.handle:
                self.close_handle(self.handle)
            raise c.WinError(c.get_last_error())

    def add(self, child):
        if not self.assign(self.handle, int(child._handle)):
            raise c.WinError(c.get_last_error())

    def close(self):
        self.close_handle(self.handle)


class Audio:
    def __init__(self, retention):
        self.max_samples = round(retention * RATE)
        self.origin = None
        self.latest = 0
        self.packets = deque()
        self.lock = threading.Lock()
        self.failure = None

    def accept(self, stream):
        try:
            header = stream.read(8)
            if len(header) != 8:
                raise RuntimeError("Process playback capture did not start")
            self.origin = struct.unpack("<Q", header)[0] / 1e7
            while data := stream.read(HEADER.size):
                ticks, frames, flags = HEADER.unpack(data)
                if not 0 < frames <= RATE * 2:
                    raise RuntimeError("Invalid playback packet length")
                payload = None if flags & 6 else stream.read(frames * BPF)
                if payload is not None and len(payload) != frames * BPF:
                    raise RuntimeError("Partial playback packet")
                if flags & 4:
                    continue
                begin = round((ticks / 1e7 - self.origin) * RATE)
                with self.lock:
                    self.packets.append((begin, frames, payload))
                    self.latest = max(self.latest, begin + frames)
                    while self.packets and self.packets[0][0] + self.packets[0][1] < self.latest - self.max_samples:
                        self.packets.popleft()
        except (OSError, RuntimeError, struct.error) as error:
            self.failure = str(error)

    def crop(self, first, last):
        size = max(0, round((last - first) * RATE))
        waveform = bytearray(size * BPF)
        covered = np.zeros(size, dtype=bool)
        if self.origin is None:
            return bytes(waveform), size / RATE
        begin = round((first - self.origin) * RATE)
        with self.lock:
            packets = list(self.packets)
        for position, frames, data in packets:
            lo = max(begin, position)
            hi = min(begin + size, position + frames)
            if lo < hi:
                covered[lo - begin:hi - begin] = True
                if data is not None:
                    waveform[(lo - begin) * BPF:(hi - begin) * BPF] = data[(lo - position) * BPF:(hi - position) * BPF]
        return bytes(waveform), np.count_nonzero(~covered) / RATE


def wav(path, data):
    with wave.open(str(path), "wb") as f:
        f.setparams((2, 2, RATE, 0, "NONE", "not compressed"))
        f.writeframes(data)


class Frames:
    def __init__(self, fps):
        self.minimum_gap = max(.35, 4 / fps)
        self.origin = None
        self.utc = None
        self.last_seen = None
        self.pts = None
        self.gaps = deque()
        self.lock = threading.Lock()

    def read(self, stream, log):
        for line in stream:
            match = SHOW.search(line)
            if match:
                now, pts = time.perf_counter(), float(match.group(1))
                with self.lock:
                    if self.origin is None:
                        self.origin = now - pts
                        self.utc = datetime.now(timezone.utc) - timedelta(seconds=pts)
                    if self.pts is not None and pts - self.pts > self.minimum_gap:
                        self.gaps.append(dict(start_s=self.pts, end_s=pts, reason="video_source_gap"))
                    self.last_seen, self.pts = now, pts
                    while self.gaps and self.gaps[0]["end_s"] < pts - 130:
                        self.gaps.popleft()
            # Keep only errors and progress outside of the per-frame stream.
            if not match and b"showinfo" not in line and b"Stream #" not in line and log.tell() < 262144:
                log.write(line)


def source_rows(path, fps):
    try:
        raw = path.read_text(encoding="utf-8")
    except (FileNotFoundError, PermissionError):
        return []
    result = []
    for row in csv.reader(raw.splitlines()):
        if len(row) == 3 and (match := PART.fullmatch(Path(row[0]).name)):
            try:
                # Matroska timestamps are in milliseconds. Restore the CFR frame clock
                # before cropping audio so adjacent segment boundaries agree.
                start = round(float(row[1]) * fps) / fps
                end = round(float(row[2]) * fps) / fps
                result.append((int(match[1]), Path(row[0]).name, start, end))
            except ValueError:
                pass
    return result
