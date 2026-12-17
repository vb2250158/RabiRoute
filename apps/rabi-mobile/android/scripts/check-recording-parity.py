"""Compare the installed-profile PCM loop with the Android splitter. Run with the RabiSpeech test environment and a JDK."""
from pathlib import Path
from tempfile import TemporaryDirectory
from dataclasses import replace
import subprocess
import sys

import numpy as np

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / "src/plugins/rabi-speech"))
from rabispeech.microphone import MicrophoneService

JAVA = """
import com.rabi.link.recording.AudioEventSplitter;
import java.io.*;
class SegmentProbe {
    public static void main(String[] args) throws Exception {
        var in = new BufferedReader(new InputStreamReader(System.in));
        for (String line; (line = in.readLine()) != null;) {
            var policy = new AudioEventSplitter.Policy(500, 60000, 1500, 1000, .01, .015, true, 2.5, .004, 1);
            var splitter = new AudioEventSplitter(() -> policy);
            for (String value : line.split(" ")) {
                int sample = Integer.parseInt(value);
                byte[] pcm = new byte[3200];
                for (int i = 0; i < pcm.length; i += 2) {
                    pcm[i] = (byte)sample;
                    pcm[i+1] = (byte)(sample >> 8);
                }
                var parts = splitter.accept("assistant", pcm);
                System.out.println((splitter.isSegmentOpen() ? 1 : 0) + " " +
                    (parts.isEmpty() ? 0 : parts.get(0).pcm.length / 2));
            }
        }
    }
}
"""


def pc_trace(folder, frames):
    mic = MicrophoneService(state_path=folder / "unused.json", temp_dir=folder,
                            transcriber=None, submitter=None, playback_active=lambda: False)
    mic.config = replace(mic.config, min_utterance_ms=1000, max_utterance_ms=60000)
    mic._running = True
    for frame in frames:
        mic.feed_for_test(np.full(1600, frame / 32768, dtype=np.float32))
        length = mic._phrases.get_nowait()[0].size if not mic._phrases.empty() else 0
        yield f"{int(mic._utterance_active)} {length}"


def main():
    background = [n for n in range(100, 601, 50) for _ in range(10)]
    cases = {
        "silence": [0]*650,
        "short": [2000]*9 + [0]*6,
        "soft": [0]*30 + [400]*15 + [0]*6,
        "noise": background + [3000]*10 + [600]*600,
        "pause": [2000]*10 + [0]*4 + [2000]*10 + [0]*5,
        "restart": ([0]*20 + [2000]*10 + [0]*5)*3,
        "limit": [0]*20 + [2000]*1230 + [0]*5,
    }
    with TemporaryDirectory() as work:
        folder = Path(work)
        probe = folder / "SegmentProbe.java"
        probe.write_text(JAVA, encoding="utf-8")
        source = ROOT / "apps/rabi-mobile/android/app/src/main/java/com/rabi/link/recording/AudioEventSplitter.java"
        subprocess.run(["javac", "-encoding", "UTF-8", "-d", work, source, probe], check=True)
        inputs = "".join(" ".join(map(str, frames)) + "\n" for frames in cases.values())
        android = iter(subprocess.run(["java", "-cp", work, "SegmentProbe"], input=inputs,
                                      text=True, stdout=subprocess.PIPE, check=True).stdout.splitlines())
        for name, frames in cases.items():
            saved = []
            for index, expected in enumerate(pc_trace(folder, frames)):
                actual = next(android)
                if actual != expected:
                    raise AssertionError((name, index, expected, actual))
                if expected.split()[1] != "0":
                    saved.append(int(expected.split()[1]) // 16)
            print(name, len(frames), "frames, saved ms", saved)
        if next(android, None) is not None:
            raise AssertionError("extra frame")


if __name__ == "__main__":
    main()
