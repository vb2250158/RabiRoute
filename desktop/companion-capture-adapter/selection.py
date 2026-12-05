"""Bounded temporal coverage and audiovisual keyframe ranking from the validated prototype."""
from bisect import bisect_left
import math
import time
from typing import NamedTuple

import cv2
import numpy as np
from PIL import Image, ImageDraw

ZONE_W, ZONE_H = 160, 90
TEXT_KERNEL = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 3))

class FrameChange(NamedTuple):
    at: float
    overall: float
    local: float
    subtitle: float


def decoded(path):
    video = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG)
    if not video.isOpened():
        raise RuntimeError("OpenCV FFmpeg failed to open video")
    previous = -math.inf
    try:
        while True:
            started = time.perf_counter()
            if not video.grab():
                break
            ok, pixels = video.retrieve()
            decode_s = time.perf_counter() - started
            if not ok:
                raise RuntimeError("Video decode failed")
            t = video.get(cv2.CAP_PROP_POS_MSEC) / 1000
            if not math.isfinite(t) or t < previous:
                raise RuntimeError("Video presentation timestamps move backward or are missing")
            if t == previous:
                continue  # WGC can emit two frames that quantize to the same PTS.
            previous = t
            yield t, pixels, decode_s
    finally:
        video.release()


def subtitle_profile(pixels):
    """Horizontal profile of small bright strokes in the usual subtitle region."""
    height, width = pixels.shape[:2]
    region = pixels[round(height * .65):round(height * .86), round(width * .23):round(width * .77)]
    gray = cv2.resize(cv2.cvtColor(region, cv2.COLOR_BGR2GRAY), (256, 52), interpolation=cv2.INTER_AREA)
    contrast = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, TEXT_KERNEL)
    marks = (gray >= 145) & (contrast >= 27)
    return np.count_nonzero(marks, axis=1)


def changes(path):
    result, global_prev, local_prev, subtitle_prev = [], None, None, None
    decode_s = score_s = subtitle_s = 0.0
    for t, pixels, cost in decoded(path):
        decode_s += cost
        started = time.perf_counter()
        small = cv2.resize(pixels, (ZONE_W, ZONE_H), interpolation=cv2.INTER_AREA).astype(np.float32)
        whole = cv2.resize(small, (32, 18), interpolation=cv2.INTER_AREA)
        overall = float(np.abs(whole - global_prev).mean()) if global_prev is not None else 0.0
        if local_prev is not None:
            delta = np.abs(small - local_prev).mean(axis=2)
            zones = delta.reshape(6, 15, 8, 20).mean(axis=(1, 3))
            local = float(zones.max())
        else:
            local = 0.0
        global_prev, local_prev = whole, small
        score_s += time.perf_counter() - started
        started = time.perf_counter()
        profile = subtitle_profile(pixels)
        subtitle = float(np.mean(np.abs(profile - subtitle_prev))) if subtitle_prev is not None else 0.0
        subtitle_prev = profile
        subtitle_s += time.perf_counter() - started
        result.append(FrameChange(t, overall, local, subtitle))
    if not result:
        raise ValueError("Video has no frames")
    return result, {"decode_pass_1_s": decode_s, "change_scores_s": score_s, "subtitle_scores_s": subtitle_s}


def split(rows, end, max_seconds=3.0):
    """Cut on large visual transitions, source gaps, or bounded review length."""
    times = [r[0] for r in rows]
    if len(times) == 1:
        return [dict(start=times[0], end=end, reason="start")]
    cadence = statistics_median(np.diff(times))
    starts = [(times[0], "start")]
    for i, row in enumerate(rows[1:], 1):
        t, overall = row.at, row.overall
        since = t - starts[-1][0]
        gap = t - times[i - 1]
        if gap > max(0.35, cadence * 4):
            starts.append((t, "source_gap"))
        elif since >= 0.45 and overall >= 18:
            starts.append((t, "visual_cut"))
        elif since >= max_seconds:
            starts.append((t, "max_duration"))
    return [dict(start=t, end=starts[i + 1][0] if i + 1 < len(starts) else end, reason=why)
            for i, (t, why) in enumerate(starts)]


def statistics_median(values):
    return float(np.median(values))


def nearest(times, t):
    n = min(len(times) - 1, bisect_left(times, t))
    return n - 1 if n and abs(t - times[n - 1]) < abs(t - times[n]) else n


def timed_bonus(times, events, *, radius, height):
    bonus = np.zeros_like(times, dtype=float)
    for at in events:
        if times[0] <= at <= times[-1]:
            np.maximum(bonus, height * np.maximum(0.0, 1.0 - np.abs(times - at) / radius), out=bonus)
    return bonus


def feedback_bonus(times, visual_change, events):
    """A press only contributes when a nearby later frame has visible change."""
    bonus = np.zeros_like(times, dtype=float)
    minimum_feedback = max(0.40, float(np.median(visual_change)) + 0.12)
    for event in events:
        if event["edge"] != "down":
            continue
        left = int(np.searchsorted(times, event["at_s"] + 0.04))
        right = int(np.searchsorted(times, event["at_s"] + 0.43, side="right"))
        if left < right:
            peak = left + int(np.argmax(visual_change[left:right]))
            if visual_change[peak] >= minimum_feedback:
                bonus[peak] = max(bonus[peak], 0.65)
    return bonus


def covered_indices(times, ideals, score, fallback):
    """Rank globally within overlapping slots, with hard spacing and coverage."""
    spacing = ideals[1] - ideals[0]
    max_gap, min_gap = 1.75 * spacing, .32 * spacing
    prior = np.array([0])
    previous_score = np.zeros(1)
    parents = []
    for slot, center in enumerate(ideals[1:], 1):
        if slot == len(ideals) - 1:
            candidates = np.array([len(times) - 1])
        else:
            candidates = np.flatnonzero(abs(times - center) <= .90 * spacing)
            candidates = candidates[(candidates > 0) & (candidates < len(times) - 1)]
        totals = np.full(len(candidates), -np.inf)
        links = np.full(len(candidates), -1, dtype=int)
        for n, i in enumerate(candidates):
            gaps = times[i] - times[prior]
            allowed = np.flatnonzero((gaps >= min_gap) & (gaps <= max_gap))
            if allowed.size:
                j = allowed[int(np.argmax(previous_score[allowed]))]
                totals[n] = previous_score[j] + score[i] - .85 * abs(times[i] - center) / spacing
                links[n] = j
        if not np.isfinite(totals).any():
            return fallback
        parents.append((candidates, links))
        prior, previous_score = candidates, totals
    position = int(np.argmax(previous_score))
    chosen = []
    for candidates, links in reversed(parents):
        chosen.append(int(candidates[position]))
        position = links[position]
    return [0, *reversed(chosen)]


def choose(rows, segments, audio, budget, *, speech=(), inputs=()):
    """Give each time slot a frame, then rank evidence within that slot."""
    times = np.array([row.at for row in rows])
    budget = min(budget, len(rows))
    ideals = np.linspace(times[0], times[-1], budget)
    fixed = [nearest(times, t) for t in ideals]
    # A source gap can make two fixed targets resolve to the same timestamp.
    used = {0, len(rows) - 1}
    if len(set(fixed)) != budget:
        fixed = []
        for center in ideals[1:-1]:
            i = min((i for i in range(len(rows)) if i not in used), key=lambda i: abs(times[i] - center))
            fixed.append(i)
            used.add(i)
        fixed = [0, *sorted(fixed), len(rows) - 1] if budget > 1 else [0]
    selected = {0: "anchor", len(rows) - 1: "anchor"}
    if budget <= 2:
        return selected, fixed

    values = np.array([row[1:] for row in rows])
    scale = np.maximum([3.2, 6.0, 1.3], np.quantile(values, .8, axis=0))
    visual = np.minimum(values / scale, 2.4)
    impulse = .55 * visual[:, 0] + .45 * visual[:, 1]
    # Smooth a short interval so a sustained jump beats a lone noisy frame.
    average = np.empty_like(impulse)
    rise = np.empty_like(impulse)
    for i, at in enumerate(times):
        left, right = np.searchsorted(times, (at - .13, at + .14))
        average[i] = np.mean(impulse[left:right])
        before = float(np.mean(impulse[left:i])) if left < i else 0.0
        after = float(np.mean(impulse[i + 1:right])) if i + 1 < right else 0.0
        rise[i] = np.clip(.85 * (after - before), -.5, .5)
    motion = np.maximum(0.0, .75 * impulse + .25 * average + rise)
    subtitle = np.maximum(0, visual[:, 2] - .35) * .45
    spoken = timed_bonus(times, [seg["start"] for seg in speech
                                 if isinstance(seg.get("start"), (int, float))],
                        radius=.39, height=.67)
    onsets = timed_bonus(times, audio["onset_s"], radius=.18, height=.83)
    isolated = audio["isolated_onset_s"]
    if isolated is not None:
        onsets = np.maximum(onsets, timed_bonus(times, [isolated], radius=.16, height=1.55))
    cuts = timed_bonus(times, [s["start"] for s in segments if s["reason"] == "visual_cut"],
                       radius=.22, height=1.2)
    gaps = timed_bonus(times, [s["start"] for s in segments if s["reason"] == "source_gap"],
                       radius=.18, height=.35)
    keys = feedback_bonus(times, motion, inputs)
    signals = np.column_stack((motion, subtitle, spoken, onsets, cuts, gaps, keys))
    reasons = ("motion", "subtitle_change", "speech_start", "audio_onset", "visual_cut",
               "source_gap", "input_feedback")
    score = signals.sum(axis=1)
    for i in covered_indices(times, ideals, score, fixed)[1:-1]:
        shape = signals[i]
        reason = reasons[int(np.argmax(shape))] if float(shape.max()) >= .33 else "coverage"
        if keys[i] > 0:
            reason = f"{reason}+input" if reason != "input_feedback" else reason
        selected[i] = reason
    return selected, fixed


def storyboard(entries, path, reasons=None, width=640):
    rows = (len(entries) + 1) // 2
    columns = min(2, len(entries))
    height = width * 9 // 16
    label = 26
    sheet = Image.new("RGB", (width * columns, rows * (height + label)), "#171a20")
    draw = ImageDraw.Draw(sheet)
    for k, (index, t, frame) in enumerate(entries):
        x, y = k % columns * width, k // columns * (height + label)
        frame = frame.copy()
        frame.thumbnail((width, height), Image.Resampling.LANCZOS)
        sheet.paste(frame, (x + (width - frame.width) // 2, y + label + (height - frame.height) // 2))
        text = f"{k + 1}  +{t:06.3f}s"
        if reasons:
            text += f"  {reasons[index]}"
        draw.text((x + 9, y + 6), text, fill="#f1f5f9")
    sheet.save(path, quality=82)


def extract(path, wanted):
    kept, decode_s, tile_s = {}, 0.0, 0.0
    top = max(wanted)
    for i, (t, bgr, cost) in enumerate(decoded(path)):
        decode_s += cost
        if i in wanted:
            start = time.perf_counter()
            tile = Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
            tile.thumbnail((640, 360), Image.Resampling.LANCZOS)
            kept[i] = (i, t, tile)
            tile_s += time.perf_counter() - start
        if i == top:
            break
    return kept, decode_s, tile_s
