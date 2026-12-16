// Private child of the authorized desktop-video sender. No sockets, files or
// input injection. The anonymous control pipe closing ends capture.
#include "encoder.h"
#include <mmsystem.h>

static int number(const wchar_t* text, int low, int high) {
    wchar_t* end;
    long value = wcstol(text, &end, 10);
    REQUIRE(*text && !*end && value >= low && value <= high);
    return int(value);
}

void run(const Config& config, const wchar_t* name) {
    HANDLE control = GetStdHandle(STD_INPUT_HANDLE);
    REQUIRE(GetFileType(control) == FILE_TYPE_PIPE && GetFileType(GetStdHandle(STD_OUTPUT_HANDLE)) == FILE_TYPE_PIPE);
    Capture capture(config, name);
    Encoder encoder(config, capture);
    int fps = capture.rate();
    bool key = false, initialized = false;
    const auto start = Clock::now();
    auto next = start, last = start;
    for (;;) {
        DWORD available;
        if (!PeekNamedPipe(control, nullptr, 0, nullptr, &available, nullptr)) return;
        while (available >= 12) {
            DWORD size;
            uint32_t fields[3];
            if (!ReadFile(control, fields, sizeof(fields), &size, nullptr)) return;
            REQUIRE(size == sizeof(fields) && fields[0] >= 256 && fields[0] <= 80000 &&
                    fields[1] >= 1 && int(fields[1]) <= config.fps && fields[2] <= 1);
            fps = encoder.setRate(fields[0], int(fields[1]));
            key |= fields[2] != 0;
            available -= size;
        }
        if (!encoder.ready()) { Sleep(1); continue; }
        auto now = Clock::now();
        if (now < next) {
            Sleep(DWORD(std::clamp<int64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(next - now).count(), 1, 4)));
            continue;
        }
        bool changed = capture.refresh(key ? 0 : 4, initialized);
        now = Clock::now();
        if (!changed && (!initialized || (!key && now - last < std::chrono::milliseconds(480)))) continue;
        // Stay aligned with the display clock but never queue a burst to catch up.
        auto interval = std::chrono::microseconds(1000000 / fps);
        next = std::max(next + interval, now + interval / 2);
        last = now;
        auto elapsed = std::chrono::duration_cast<std::chrono::microseconds>(now - start).count();
        encoder.send(capture, elapsed * 10, fps, key);
        initialized = true;
        key = false;
    }
}

int wmain(int argc, wchar_t** argv) {
    const bool localCursor = argc == 11 && wcscmp(argv[10], L"--local-cursor") == 0;
    if (argc != 10 && !localCursor) return 2;
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return 3;
    if (FAILED(MFStartup(MF_VERSION))) return 4;
    timeBeginPeriod(1);
    int code = 0;
    try {
        Config config{number(argv[1], -131072, 131072), number(argv[2], -131072, 131072),
                      number(argv[3], 2, 16384), number(argv[4], 2, 16384),
                      number(argv[5], 2, 3840), number(argv[6], 2, 8192),
                      number(argv[7], 1, 240), number(argv[8], 256, 80000), localCursor};
        REQUIRE(!(config.width % 2) && !(config.height % 2) && config.width <= config.sourceWidth &&
                config.height <= config.sourceHeight);
        run(config, argv[9]);
    } catch (Failure error) {
        std::fprintf(stderr, "Desktop video unavailable at %d: 0x%08lx\n", error.line, error.hr);
        code = 5;
    }
    timeEndPeriod(1);
    MFShutdown();
    CoUninitialize();
    return code;
}
