"""Exercise the Windows QA launcher with a disposable Node runner."""

import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


@unittest.skipUnless(sys.platform == "win32", "uses Windows job objects")
class WindowsQaTest(unittest.TestCase):
    def test_arguments_priority_and_exit(self):
        with tempfile.TemporaryDirectory(prefix="qa windows ") as tmp:
            root = Path(tmp)
            (root / "tests").mkdir()
            (root / "scripts").mkdir()
            launcher = root / "tests" / "qa-manager-windows.py"
            shutil.copyfile(Path(__file__).with_name(launcher.name), launcher)
            (root / "scripts" / "qa-manager.mjs").write_text("""
import { getPriority } from "node:os";
import { execFileSync } from "node:child_process";
const child = execFileSync(process.execPath, ["-p", "require('node:os').getPriority()"]);
console.log(JSON.stringify([getPriority(), Number(child), process.argv.slice(2)]));
process.exitCode = 7;
""", encoding="utf-8")
            args = ["--output", "qa sample & more", "--jobs", "3"]
            result = subprocess.run([sys.executable, str(launcher), *args], cwd=root,
                                    timeout=60, capture_output=True, text=True)
            self.assertEqual(result.returncode, 7, result.stderr)
            self.assertIn("CPU cap 25%", result.stdout)
            # Node maps ABOVE_NORMAL_PRIORITY_CLASS to PRIORITY_ABOVE_NORMAL (-7).
            self.assertEqual(json.loads(result.stdout.splitlines()[-1]), [-7, -7, args])

    def test_invalid_count(self):
        launcher = Path(__file__).with_name("qa-manager-windows.py")
        result = subprocess.run([sys.executable, str(launcher), "--jobs", "0"],
                                timeout=60, capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn("Invalid count for --jobs", result.stderr)


if __name__ == "__main__":
    unittest.main()
