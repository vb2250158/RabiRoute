"""Exercise the Windows QA launcher with a disposable Node runner."""

import json
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest


class CpuBudgetTest(unittest.TestCase):
    def test_budget_is_optional_validated_and_consumed(self):
        launcher = Path(__file__).with_name("qa-manager-windows.py")
        split = runpy.run_path(str(launcher))["split_cpu_budget"]
        args = ["--jobs", "3", "--api-only"]
        self.assertEqual(split(args), (25, args))
        for value in (1, 10, 25, 100):
            self.assertEqual(split(args[:2] + ["--cpu-percent", str(value)] + args[2:]), (value, args))
        for values in ([], ["0"], ["-5"], ["101"], ["5.2"], ["--jobs"], ["10", "--cpu-percent", "15"]):
            with self.subTest(values=values), self.assertRaises(SystemExit):
                split(["--cpu-percent", *values])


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
console.log(JSON.stringify([getPriority(), Number(child), process.argv.slice(2), process.env.RABIROUTE_QA_WINDOWS_CPU_PERCENT]));
process.exitCode = 7;
""", encoding="utf-8")
            args = ["--output", "qa sample & more", "--jobs", "3"]
            result = subprocess.run([sys.executable, str(launcher), *args], cwd=root,
                                    timeout=60, capture_output=True, text=True)
            self.assertEqual(result.returncode, 7, result.stderr)
            self.assertIn("CPU cap 25%", result.stdout)
            # Node maps ABOVE_NORMAL_PRIORITY_CLASS to PRIORITY_ABOVE_NORMAL (-7).
            self.assertEqual(json.loads(result.stdout.splitlines()[-1]), [-7, -7, args, "25"])
            constrained = subprocess.run([sys.executable, str(launcher), "--cpu-percent", "10", *args],
                                         cwd=root, timeout=60, capture_output=True, text=True)
            self.assertEqual(constrained.returncode, 7, constrained.stderr)
            self.assertIn("CPU cap 10%", constrained.stdout)
            self.assertEqual(json.loads(constrained.stdout.splitlines()[-1]), [-7, -7, args, "10"])

    def test_invalid_count(self):
        launcher = Path(__file__).with_name("qa-manager-windows.py")
        result = subprocess.run([sys.executable, str(launcher), "--jobs", "0"],
                                timeout=60, capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertIn("Invalid count for --jobs", result.stderr)


if __name__ == "__main__":
    unittest.main()
