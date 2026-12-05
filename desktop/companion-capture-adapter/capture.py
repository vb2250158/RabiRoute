"""Production-shaped WGC capture. Original parts publish independently of analysis."""
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import timedelta
import ctypes as c
from ctypes import wintypes as w
import math
import os
from pathlib import Path
import subprocess as sp
import threading
import time
import wave

import numpy as np

from capture_primitives import Audio, ForegroundGuard, Frames, Job, PART, Publication, source_rows, wav
from selection import changes, choose, extract, split, storyboard

NO_WINDOW = sp.CREATE_NO_WINDOW if os.name == "nt" else 0


@dataclass(frozen=True)
class Tools:
    ffmpeg: Path
    loopback: Path


class Window:
    def __init__(self, hwnd, pid):
        self.hwnd = hwnd
        self.pid = pid
        self.user = c.WinDLL("user32", use_last_error=True)
        self.user.GetWindowThreadProcessId.argtypes = [w.HWND, c.POINTER(w.DWORD)]
        self.user.GetForegroundWindow.restype = w.HWND
        self.user.IsWindowVisible.argtypes = [w.HWND]
        self.user.IsIconic.argtypes = [w.HWND]

    def valid(self):
        pid = w.DWORD()
        return bool(self.user.GetWindowThreadProcessId(self.hwnd, c.byref(pid))
                    and pid.value == self.pid and self.user.IsWindowVisible(self.hwnd)
                    and not self.user.IsIconic(self.hwnd))

    def foreground(self):
        return self.user.GetForegroundWindow() == self.hwnd


def utc(begin, delta):
    return (begin + timedelta(seconds=delta)).isoformat(timespec="milliseconds")


def audio_events(path):
    with wave.open(str(path), "rb") as reader:
        width = reader.getframerate() // 20
        values = np.frombuffer(reader.readframes(reader.getnframes()), dtype="<i2").reshape(-1, 2)
    mono = values.mean(axis=1).astype(np.float32) / 32768
    if len(mono) < width:
        return dict(onset_s=[], isolated_onset_s=None)
    blocks = mono[:len(mono) // width * width].reshape(-1, width)
    power = np.sqrt(np.mean(blocks ** 2, axis=1))
    reference = np.r_[0.0, power[:-1]]
    candidates = np.flatnonzero((power > .014) & (power > 2.5 * np.maximum(reference, .002)))
    peaks = []
    isolated = []
    for i in sorted(candidates, key=lambda j: float(power[j] - reference[j]), reverse=True):
        t = (int(i) + .5) / 20
        if all(abs(t - other) >= .24 for other in peaks):
            peaks.append(t)
            if i >= 5 and np.max(power[i-5:i]) <= max(.0025, float(power[i]) * .09):
                isolated.append((float(np.mean(power[i:i+3])), t))
    return dict(onset_s=sorted(peaks), isolated_onset_s=max(isolated)[1] if isolated else None)


class Capture:
    def __init__(self, root, window, options, tools, store):
        self.root, self.window, self.options, self.tools, self.store = root, window, options, tools, store
        self.stop_signal = threading.Event()
        self.status_lock = threading.Lock()
        self.state = dict(state="starting", sourceError=None, throughS=0.0)
        self.publication = Publication(root)
        self.thread = threading.Thread(target=self.run, name="companion-capture", daemon=True)

    def status(self):
        with self.status_lock:
            return dict(self.state)

    def update(self, **fields):
        with self.status_lock:
            self.state.update(fields)

    def start(self):
        self.thread.start()

    def stop(self):
        self.stop_signal.set()

    def close(self):
        self.stop()
        self.thread.join(timeout=15)

    def notify(self, *, kind, sequence=None):
        state = self.status()
        error = self.publication.signal(state["state"], state["throughS"], kind=kind, sequence=sequence)
        self.update(publicationError=error)

    def publish(self, start, end, payload):
        sequence = self.store.publish(start, end, payload)
        self.update(throughS=end)
        self.notify(kind=payload["state"], sequence=sequence)
        return sequence

    def publish_gap(self, start, end, reason):
        if end > start:
            self.publish(start, end, dict(state="gap", reason=reason))

    def clip(self, original, clipped, duration):
        # Cut between the final allowed packet and the next packet. Cutting at
        # exactly duration can include the next Matroska packet after ms rounding.
        packet_limit = duration - .5 / self.options["fps"]
        result = sp.run([str(self.tools.ffmpeg), "-hide_banner", "-v", "error", "-nostdin", "-i", str(original),
                         "-t", f"{packet_limit:.6f}", "-map", "0:v:0", "-an", "-c:v", "copy", "-n", str(clipped)],
                        stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=4, creationflags=NO_WINDOW)
        return result.returncode == 0 and clipped.is_file()

    def frame_command(self):
        fps, width, interval = (self.options[x] for x in ("fps", "width", "segmentSeconds"))
        source = (f"gfxcapture=hwnd={self.window.hwnd}:max_framerate={fps}:capture_cursor=0,"
                  f"hwdownload,format=bgra,scale={width}:-2,format=yuv420p,showinfo")
        return [str(self.tools.ffmpeg), "-hide_banner", "-v", "info", "-nostats", "-filter_threads", "1",
                "-f", "lavfi", "-i", source, "-vf", f"fps={fps}:start_time=0",
                "-c:v", "h264_nvenc", "-preset", "p3", "-cq", "22", "-forced-idr", "1",
                "-g", str(max(1, round(fps * interval))), "-bf", "0", "-map", "0:v", "-an",
                "-force_key_frames", f"expr:gte(t,n_forced*{interval})", "-fps_mode", "passthrough",
                "-f", "segment", "-segment_time", str(interval), "-segment_list", "index.csv",
                "-segment_list_size", str(max(12, round(self.options["retentionSeconds"]/interval)+8)),
                "-segment_list_type", "csv", "-reset_timestamps", "1", "-segment_format", "matroska",
                "-n", "v%09d.mkv"]

    def render(self, sequence, slot, start, end, zero):
        output = slot / "storyboard.jpg"
        try:
            rows, _ = changes(slot / "video.mkv")
            events = audio_events(slot / "playback.wav")
            picks, _ = choose(rows, split(rows, end - start), events, self.options["frames"])
            pictures, _, _ = extract(slot / "video.mkv", set(picks))
            storyboard([pictures[i] for i in sorted(pictures)], output, picks)
            keyframes = [dict(atS=pictures[i][1] + start, atUtc=utc(zero, pictures[i][1] + start),
                              reason=picks[i]) for i in sorted(pictures)]
            if not self.store.update_stage(sequence, "storyboard",
                    dict(state="ready", file=output.relative_to(self.root).as_posix(), keyframes=keyframes)):
                output.unlink(missing_ok=True)
        except Exception as error:
            self.store.update_stage(sequence, "storyboard", dict(state="unavailable", reason=str(error)[:400]))

    def run(self):
        reason = None
        terminal = "failed"
        video = playback = video_thread = audio_thread = job = None
        fps = self.options["fps"]
        frames = Frames(fps)
        fence = ForegroundGuard(self.window) if self.options["foregroundOnly"] else None
        sound = Audio(self.options["retentionSeconds"] + 4)
        source = self.root / "_source"
        try:
            source.mkdir()
        except OSError as error:
            self.update(state="failed", sourceError=str(error)[:400])
            self.notify(kind="terminal")
            return
        stop_file = self.root / "stop.audio"
        pending = deque()
        outstanding = set()
        cleaning = set()
        foreground = []
        executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="companion-storyboard")
        last_index, through = -1, 0.0

        def check_window():
            if fence:
                return fence.refresh()
            if not self.window.valid():
                return "target_window_invalid"
            return None

        def cleanup():
            outstanding.difference_update({work for work in outstanding if work.done()})
            for expired in self.store.expire(max(0, through - self.options["retentionSeconds"])):
                if expired.get("video"):
                    cleaning.add(Path(expired["video"]["file"]).parent)
            for relative in tuple(cleaning):
                folder = self.root / relative
                if folder.resolve() != (self.root / "segments").resolve() / folder.name:
                    raise RuntimeError("Unsafe segment retention path")
                try:
                    for name in ("video.mkv", "playback.wav", "storyboard.jpg"):
                        (folder / name).unlink(missing_ok=True)
                    folder.rmdir()
                    cleaning.discard(relative)
                except FileNotFoundError:
                    cleaning.discard(relative)
                except OSError:
                    continue
            if len(cleaning) > 12:
                raise RuntimeError("Segment retention blocked by open files")

        def publish(final=False):
            nonlocal last_index, through, foreground
            for number, name, start, end in source_rows(source / "index.csv", fps):
                if number > last_index:
                    if end > start:
                        pending.append((number, name, start, end))
                    last_index = number
            while pending:
                number, name, start, end = pending[0]
                if not final and time.perf_counter() < frames.origin + end + .18:
                    break
                path = source / name
                if fence and not fence.allows(frames.origin, end):
                    if not final:
                        break
                    safe_until = (fence.last_verified or frames.origin) - frames.origin - .002
                    # Round down to whole CFR frames so the final packet fits in the verified prefix.
                    duration = math.floor((safe_until - start) * fps) / fps
                    if not fence.reason or duration <= 0:
                        break
                    clipped = source / "fenced-tail.mkv"
                    try:
                        if not self.clip(path, clipped, duration):
                            break
                    except (OSError, sp.TimeoutExpired):
                        break
                    path, end = clipped, start + duration
                pending.popleft()
                if start > through + .08:
                    self.publish_gap(through, start, "capture_segment_missing")
                slot = self.root / "segments" / f"{number:09d}"
                slot.mkdir(parents=True)
                path.replace(slot / "video.mkv")
                pcm, missing = sound.crop(frames.origin + start, frames.origin + end)
                wav(slot / "playback.wav", pcm)
                relative = slot.relative_to(self.root).as_posix()
                view = [item for item in foreground if item["atS"] <= start][-1:]
                view += [item for item in foreground if start < item["atS"] < end]
                foreground = [item for item in foreground if item["atS"] <= end][-1:] + [
                    item for item in foreground if item["atS"] > end]
                with frames.lock:
                    gaps = [dict(startS=max(start, x["start_s"]), endS=min(end, x["end_s"]), reason=x["reason"])
                            for x in frames.gaps if x["end_s"] > start and x["start_s"] < end]
                if missing > .03:
                    gaps.append(dict(startS=start, endS=end, reason="playback_coverage_gap", missingS=missing))
                audio_available = sound.origin is not None and missing < end-start-.01
                analysis = len(outstanding) < 3
                payload = dict(state="ready", startUtc=utc(frames.utc, start), endUtc=utc(frames.utc, end),
                               video=dict(file=relative+"/video.mkv", codec="h264", container="matroska"),
                               audio=dict(file=relative+"/playback.wav", sampleRate=44100, channels=2,
                                          format="pcm_s16le", missingS=missing),
                               foreground=view, sourceGaps=gaps,
                               storyboard=dict(state="pending" if analysis else "deferred"),
                               asr=dict(state="pending" if audio_available else "unavailable",
                                        owner="manager", reason=None if audio_available else sound.failure or "playback_unavailable"))
                sequence = self.publish(start, end, payload)
                if analysis:
                    outstanding.add(executor.submit(self.render, sequence, slot, start, end, frames.utc))
                through = end
                cleanup()

        try:
            with (self.root / "video.log").open("wb") as video_log, (self.root / "audio.log").open("wb") as audio_log:
                if fence:
                    fence.install()
                if reason := check_window():
                    terminal = "interrupted"
                    return
                job = Job()
                self.notify(kind="state")
                playback = sp.Popen([str(self.tools.loopback), "--packets", str(self.window.pid), str(stop_file),
                                     str(os.getpid())], stdout=sp.PIPE, stderr=audio_log, creationflags=NO_WINDOW)
                audio_thread = threading.Thread(target=sound.accept, args=(playback.stdout,), daemon=True)
                audio_thread.start()
                video = sp.Popen(self.frame_command(), cwd=source, stdin=sp.PIPE, stdout=sp.DEVNULL,
                                 stderr=sp.PIPE, creationflags=NO_WINDOW)
                job.add(video)
                video_thread = threading.Thread(target=frames.read, args=(video.stderr, video_log), daemon=True)
                video_thread.start()
                launched = time.perf_counter()
                last_focus = None
                while not self.stop_signal.is_set() and video.poll() is None:
                    now = time.perf_counter()
                    if reason := check_window():
                        break
                    if playback.poll() is not None and sound.failure is None:
                        sound.failure = "playback_source_ended"
                        self.update(audioError=sound.failure)
                    if now - (frames.last_seen or launched) > 8:
                        reason = "video_source_stalled"
                        break
                    if frames.origin is not None:
                        if last_focus is None:
                            self.update(state="recording", startedUtc=utc(frames.utc, 0))
                        focused = True if fence else self.window.foreground()
                        if focused != last_focus:
                            at = 0.0 if last_focus is None else max(0.0, now - frames.origin)
                            foreground.append(dict(atS=at, atUtc=utc(frames.utc, at), targetForeground=focused))
                            last_focus = focused
                        publish()
                    self.stop_signal.wait(.075)
                reason = check_window() or reason
                if fence and fence.reason:
                    stop_file.touch(exist_ok=True)
                if video.poll() is not None and not self.stop_signal.is_set():
                    reason = reason or "video_source_ended"
                self.update(state="draining", sourceError=reason)
                if video.poll() is None:
                    try:
                        video.stdin.write(b"q\n")
                        video.stdin.flush()
                    except BrokenPipeError:
                        pass
                drain_deadline = time.perf_counter() + 8
                while fence and video.poll() is None and time.perf_counter() < drain_deadline:
                    if check_window():
                        stop_file.touch(exist_ok=True)
                    time.sleep(.025)
                if video.wait(timeout=max(0, drain_deadline - time.perf_counter())):
                    reason = reason or "video_capture_failed"
                video_thread.join(timeout=2)
                if frames.origin is not None:
                    rows = source_rows(source / "index.csv", fps)
                    tail = max((row[3] for row in rows), default=through)
                    wait = frames.origin + tail + .05 - time.perf_counter()
                    if wait > 0 and not (fence and fence.reason):
                        time.sleep(min(wait, .65))
                if fence:
                    reason = check_window() or reason
                stop_file.touch(exist_ok=True)
                if playback.wait(timeout=4):
                    self.update(audioError=sound.failure or "playback_source_ended")
                audio_thread.join(timeout=2)
                if frames.origin is not None:
                    publish(final=True)
                    if reason:
                        interruption = fence.lost_at if fence and fence.lost_at is not None else time.perf_counter()
                        self.publish_gap(through, interruption - frames.origin, reason)
                terminal = "interrupted" if reason else "stopped"
        except Exception as error:
            reason = (fence.reason if fence else None) or str(error)[:400]
        finally:
            if fence:
                fence.close()
            stop_file.touch(exist_ok=True)
            for child in (video, playback):
                if child is not None and child.poll() is None:
                    child.kill()
                    child.wait()
            if job:
                job.close()
            self.update(state=terminal, sourceError=reason)
            self.notify(kind="terminal")
            executor.shutdown(wait=True)
            for file in source.iterdir():
                if PART.fullmatch(file.name) or file.name == "fenced-tail.mkv":
                    file.unlink(missing_ok=True)
