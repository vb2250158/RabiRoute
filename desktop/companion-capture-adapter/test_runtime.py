from datetime import datetime, timezone
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import time
import unittest
import wave

from capture import Capture
from capture_primitives import ForegroundGuard, source_rows
from runtime import ProtocolError, Runtime


class WindowStub:
    focused = True

    def __init__(self, hwnd, pid):
        self.hwnd, self.pid = hwnd, pid

    def valid(self):
        return self.hwnd == 40 and self.pid == 50

    def foreground(self):
        return self.focused


class CaptureStub:
    def __init__(self, root, window, options, tools, store):
        self.root, self.store = root, store
        self.state = "starting"
        self.starts = 0

    def start(self):
        self.starts += 1
        self.state = "recording"

    def stop(self):
        self.state = "draining"

    def close(self):
        self.state = "stopped"

    def status(self):
        return dict(state=self.state)

    def part(self, start, end):
        folder = self.root / "segments" / str(start)
        folder.mkdir(parents=True)
        video = folder / "video.mkv"
        video.write_bytes(b"fixture-video")
        audio = folder / "playback.wav"
        with wave.open(str(audio), "wb") as stream:
            stream.setparams((2, 2, 44100, 0, "NONE", "not compressed"))
            stream.writeframes(b"\0" * 44100 * 4 * (end-start))
        return self.store.publish(start, end, dict(
            state="ready", video=dict(file=video.relative_to(self.root).as_posix()),
            audio=dict(file=audio.relative_to(self.root).as_posix()),
            storyboard=dict(state="pending"), asr=dict(state="pending", owner="manager")))


class CaptureProtocolTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.owner = Runtime(Path(self.temp.name), None, WindowStub, CaptureStub)
        self.addCleanup(self.owner.close)
        self.request = dict(op="start", activityId="activity-sample", revision=2, window=dict(hwnd=40, pid=50))
        self.binding = self.owner.handle(self.request)
        self.lease = self.binding["lease"]

    def request_with_lease(self, op, **payload):
        return self.owner.handle(dict(op=op, lease=self.lease, **payload))

    def test_binding_fences_revision_hwnd_and_repeated_start(self):
        self.assertEqual(self.binding, self.owner.handle(self.request))
        self.assertEqual(self.owner.capture.starts, 1)
        for lease in (dict(self.lease, revision=3), dict(self.lease, token="wrong"),
                      dict(self.lease, activityId="someone-else")):
            with self.assertRaisesRegex(ProtocolError, "lease"):
                self.owner.handle(dict(op="read", lease=lease))
        with self.assertRaisesRegex(ProtocolError, "another capture"):
            self.owner.handle(dict(self.request, window=dict(hwnd=41, pid=50)))
        other = Runtime(Path(self.temp.name), None, WindowStub, CaptureStub)
        with self.assertRaisesRegex(ProtocolError, "does not belong"):
            other.handle(dict(self.request, window=dict(hwnd=40, pid=51)))
        with self.assertRaisesRegex(ProtocolError, "policy"):
            other.handle(dict(self.request, options={"captureKeys": True}))

    def test_strict_binding_rejects_background_while_legacy_default_admits_it(self):
        def background_window(hwnd, pid):
            window = WindowStub(hwnd, pid)
            window.focused = False
            return window

        other = Runtime(Path(self.temp.name), None, background_window, CaptureStub)
        self.addCleanup(other.close)
        with self.assertRaises(ProtocolError) as context:
            other.handle(dict(self.request, options={"foregroundOnly": True}))
        self.assertEqual(context.exception.code, "window_not_foreground")
        with self.assertRaisesRegex(ProtocolError, "Invalid foregroundOnly"):
            other.handle(dict(self.request, options={"foregroundOnly": "true"}))
        self.assertEqual(other.handle(self.request)["capture"]["state"], "recording")

    def test_foreground_bounce_latches_and_limits_media_to_verified_prefix(self):
        window = WindowStub(40, 50)
        guard = ForegroundGuard(window)
        origin = time.perf_counter() - 2
        guard.last_verified = origin + 1.5
        guard.tick_count = lambda: 1010
        guard.on_event(None, 3, window.hwnd, 0, 0, 0, 1000)
        self.assertIsNone(guard.reason)
        guard.on_event(None, 3, 41, 0, 0, 0, 1000)
        guard.on_event(None, 3, window.hwnd, 0, 0, 0, 1010)
        self.assertEqual(guard.reason, "target_foreground_lost")
        self.assertTrue(guard.allows(origin, 1.5))
        self.assertFalse(guard.allows(origin, 1.6))

    def test_publication_marker_follows_index_commits_and_preserves_terminal_watermark(self):
        capture = Capture(self.owner.root, WindowStub(40, 50), {}, None, self.owner.store)
        marker = self.owner.root / self.binding["publicationFile"]
        capture.update(state="recording")
        capture.notify(kind="state")
        self.assertEqual(json.loads(marker.read_text())["indexedThrough"], 0)
        capture.publish(0, 3, dict(state="ready", startUtc=datetime.now(timezone.utc).isoformat()))
        published = json.loads(marker.read_text())
        self.assertEqual((published["kind"], published["indexedThrough"], published["throughS"]), ("ready", 1, 3))
        self.assertEqual(self.request_with_lease("read")["items"][0]["sequence"], 1)
        capture.publish_gap(3, 3.25, "target_foreground_lost")
        capture.update(state="interrupted", sourceError="target_foreground_lost")
        capture.notify(kind="terminal")
        self.assertEqual(json.loads(marker.read_text()),
                         dict(version=1, generation=4, indexedThrough=2, throughS=3.25,
                              kind="terminal", state="interrupted"))

    def test_terminal_source_error_does_not_publish_an_empty_or_reversed_gap(self):
        capture = Capture(self.owner.root, WindowStub(40, 50), {}, None, self.owner.store)
        capture.update(state="recording")
        capture.publish(0, 3, dict(state="ready"))
        for observed_end in (3, 2.99):
            capture.publish_gap(3, observed_end, "target_foreground_lost")
        capture.update(state="interrupted", sourceError="target_foreground_lost")
        capture.notify(kind="terminal")

        self.assertEqual([(item["state"], item["startS"], item["endS"])
                          for item in self.request_with_lease("read", limit=2)["items"]], [("ready", 0, 3)])
        self.assertEqual(capture.status()["sourceError"], "target_foreground_lost")
        marker = self.owner.root / self.binding["publicationFile"]
        self.assertEqual(json.loads(marker.read_text()),
                         dict(version=1, generation=2, indexedThrough=1, throughS=3,
                              kind="terminal", state="interrupted"))

    def test_matroska_timestamp_rounding_does_not_duplicate_audio_at_cfr_boundary(self):
        index = self.owner.root / "index.csv"
        index.write_text("v000000000.mkv,0,2.001\nv000000001.mkv,2.000,4.001\n", encoding="utf-8")
        self.assertEqual([row[2:] for row in source_rows(index, 16)], [(0, 2), (2, 4)])
        index.write_text("v000000000.mkv,0,1.334\nv000000001.mkv,1.333,2.666\n", encoding="utf-8")
        self.assertEqual([row[2:] for row in source_rows(index, 24)], [(0, 32/24), (32/24, 64/24)])

    def test_read_at_84_seconds_returns_expiry_and_first_media_in_one_response(self):
        for start in range(0, 84, 3):
            self.owner.capture.part(start, start+3)
        self.owner.store.expire(24)
        packet = self.request_with_lease("read")
        self.assertEqual(packet["expired"], {"state":"expired", "startS":0, "endS":24, "acknowledgeThrough":8})
        self.assertEqual([(p["sequence"],p["startS"],p["endS"]) for p in packet["items"]], [(9,24,27)])
        self.assertEqual(packet["acknowledgeThrough"], 9)
        self.assertEqual(packet, self.request_with_lease("read"))
        self.request_with_lease("ack", through=8)
        recovered = self.request_with_lease("read")
        self.assertNotIn("expired", recovered)
        self.assertEqual(recovered["items"], packet["items"])
        self.request_with_lease("ack", through=9)
        self.assertEqual(self.request_with_lease("ack", through=9)["cursor"], {"through":9,"atS":27})
        self.assertEqual(self.request_with_lease("read")["items"][0]["startS"], 27)

    def test_slow_and_deferred_asr_do_not_withhold_original_media(self):
        first = self.owner.capture.part(36,39)
        second = self.owner.capture.part(39,42)
        self.request_with_lease("asrState", sequence=first, state="processing")
        self.request_with_lease("asrState", sequence=second, state="deferred", reason="asr_queue_full")
        packet = self.request_with_lease("read", limit=2)
        self.assertEqual([p["state"] for p in packet["items"]], ["ready", "ready"])
        self.assertEqual([p["asr"]["state"] for p in packet["items"]], ["processing", "deferred"])
        for item in packet["items"]:
            for media in ("audio", "video"):
                self.assertTrue((self.owner.root / item[media]["file"]).is_file())
        review = self.request_with_lease("review", startS=38, endS=41)
        self.assertEqual(review["cursor"]["through"],0)
        self.assertEqual([(p["reviewStartS"],p["reviewEndS"]) for p in review["items"]],[(38,39),(39,41)])
        self.assertEqual(review["items"][1]["audio"],packet["items"][1]["audio"])
        self.request_with_lease("ack", through=second)
        self.owner.store.expire(42)
        self.assertFalse(self.request_with_lease("asrState", sequence=second,
                                                state="transcribed")["retained"])

    def test_stop_keeps_tail_readable_and_review_cannot_offer(self):
        self.owner.capture.part(0,2)
        self.assertTrue(self.request_with_lease("stop")["accepted"])
        self.assertEqual(self.request_with_lease("status")["capture"]["state"],"draining")
        last = self.owner.capture.part(2,3)
        self.owner.capture.close()
        self.request_with_lease("review", startS=2, endS=3)
        with self.assertRaisesRegex(ProtocolError, "returned by read"):
            self.request_with_lease("ack", through=last)
        packet = self.request_with_lease("read", limit=2)
        self.assertEqual(packet["capture"]["state"],"stopped")
        self.assertEqual(packet["items"][-1]["endS"],3)


if __name__ == "__main__":
    unittest.main()
