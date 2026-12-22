"""Run the existing parallel QA command in a CPU-bounded Windows job."""

import ctypes as c
from ctypes import wintypes as wt
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys


# Win32 JOBOBJECT_BASIC_LIMIT_INFORMATION and JOBOBJECT_CPU_RATE_CONTROL_INFORMATION.
class Limits(c.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", c.c_longlong), ("PerJobUserTimeLimit", c.c_longlong),
        ("LimitFlags", wt.DWORD), ("MinimumWorkingSetSize", c.c_size_t),
        ("MaximumWorkingSetSize", c.c_size_t), ("ActiveProcessLimit", wt.DWORD),
        ("Affinity", c.c_size_t), ("PriorityClass", wt.DWORD), ("SchedulingClass", wt.DWORD),
    ]


class CpuRate(c.Structure):
    _fields_ = [("ControlFlags", wt.DWORD), ("CpuRate", wt.DWORD)]


JOB_BASIC_LIMITS = 2
JOB_CPU_RATE = 15
LIMIT_PRIORITY = 0x20
CPU_ENABLE = 0x1
CPU_HARD_CAP = 0x4
CPU_PERCENT = 25


def check(success):
    if not success:
        raise c.WinError(c.get_last_error())


def split_cpu_budget(args):
    flag = "--cpu-percent"
    if flag not in args:
        return CPU_PERCENT, args
    i = args.index(flag)
    value = args[i + 1] if i + 1 < len(args) else ""
    if (args.count(flag) != 1 or not value.isascii() or not value.isdecimal()
            or len(value) > 3 or not 1 <= int(value) <= 100):
        raise SystemExit("Specify --cpu-percent once with an integer from 1 to 100.")
    return int(value), args[:i] + args[i + 2:]


def join_job(percent=CPU_PERCENT):
    kernel = c.WinDLL("kernel32", use_last_error=True)
    handle, pointer, size = wt.HANDLE, wt.LPVOID, wt.DWORD
    kernel.CreateJobObjectW.argtypes = [pointer, wt.LPCWSTR]
    kernel.CreateJobObjectW.restype = handle
    kernel.GetCurrentProcess.argtypes = []
    kernel.GetCurrentProcess.restype = handle
    kernel.SetInformationJobObject.argtypes = [handle, c.c_int, pointer, size]
    kernel.QueryInformationJobObject.argtypes = [handle, c.c_int, pointer, size, pointer]
    kernel.AssignProcessToJobObject.argtypes = [handle, handle]
    kernel.IsProcessInJob.argtypes = [handle, handle, c.POINTER(wt.BOOL)]
    kernel.CloseHandle.argtypes = [handle]

    job = kernel.CreateJobObjectW(None, None)
    check(job)
    try:
        def configure(kind, expected):
            actual = type(expected)()
            check(kernel.SetInformationJobObject(job, kind, c.byref(expected), c.sizeof(expected)))
            check(kernel.QueryInformationJobObject(job, kind, c.byref(actual), c.sizeof(actual), None))
            return actual

        rate = CpuRate(CPU_ENABLE | CPU_HARD_CAP, percent * 100)
        applied = configure(JOB_CPU_RATE, rate)
        if (applied.ControlFlags, applied.CpuRate) != (rate.ControlFlags, rate.CpuRate):
            raise RuntimeError("Windows did not apply the QA CPU budget")
        priority = Limits(LimitFlags=LIMIT_PRIORITY, PriorityClass=subprocess.ABOVE_NORMAL_PRIORITY_CLASS)
        applied = configure(JOB_BASIC_LIMITS, priority)
        if not (applied.LimitFlags & LIMIT_PRIORITY) or applied.PriorityClass != priority.PriorityClass:
            raise RuntimeError("Windows did not apply the QA priority")

        # Only this launcher joins. The QA runner and its descendants inherit the same budget.
        process = kernel.GetCurrentProcess()
        check(kernel.AssignProcessToJobObject(job, process))
        joined = wt.BOOL()
        check(kernel.IsProcessInJob(process, job, c.byref(joined)))
        if not joined.value:
            raise RuntimeError("QA launcher did not join the Windows job")
    finally:
        # The unnamed job lives until its last process exits. No kill-on-close flag.
        kernel.CloseHandle(job)


def main():
    if sys.platform != "win32":
        raise SystemExit("Windows only. Use npm run qa:parallel on other platforms.")
    node = shutil.which("node.exe")
    if not node:
        raise SystemExit("Install Node.js and put node.exe on PATH.")
    runner = Path(__file__).resolve().parents[1] / "scripts" / "qa-manager.mjs"
    if not runner.is_file():
        raise SystemExit(f"Missing QA runner {runner}")
    percent, args = split_cpu_budget(sys.argv[1:])
    try:
        join_job(percent)
    except (OSError, RuntimeError) as error:
        raise SystemExit(f"Could not start the bounded QA job. {error}") from error
    print(f"Windows QA job | CPU cap {percent}% | AboveNormal", flush=True)
    # Ctrl+C also reaches Node through the shared console. Wait for its report and shutdown.
    signal.signal(signal.SIGINT, lambda *_: None)
    env = {**os.environ, "RABIROUTE_QA_WINDOWS_CPU_PERCENT": str(percent)}
    return subprocess.call([node, str(runner), *args], env=env)


if __name__ == "__main__":
    sys.exit(main())
