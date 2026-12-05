// Windows process-tree playback capture. No endpoint mix or microphone.
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <wrl/implements.h>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <fcntl.h>
#include <io.h>
#include <stdexcept>
#include <vector>

using Microsoft::WRL::ComPtr;
using Clock = std::chrono::steady_clock;

static void check(HRESULT result, const char* operation) {
    if (FAILED(result)) {
        std::fprintf(stderr, "%s: 0x%08lx\n", operation, result);
        throw std::runtime_error(operation);
    }
}

struct Handle {
    HANDLE value = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    Handle() { if (!value) throw std::runtime_error("CreateEventW"); }
    ~Handle() { CloseHandle(value); }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
};

class Completion : public Microsoft::WRL::RuntimeClass<
    Microsoft::WRL::RuntimeClassFlags<Microsoft::WRL::ClassicCom>,
    IActivateAudioInterfaceCompletionHandler, Microsoft::WRL::FtmBase> {
public:
    Handle ready;

    HRESULT STDMETHODCALLTYPE ActivateCompleted(IActivateAudioInterfaceAsyncOperation* operation) override {
        ComPtr<IUnknown> object;
        HRESULT activation = E_FAIL;
        result_ = operation->GetActivateResult(&activation, &object);
        if (SUCCEEDED(result_)) result_ = activation;
        if (SUCCEEDED(result_)) result_ = object.As(&client_);
        SetEvent(ready.value);
        return S_OK;
    }

    ComPtr<IAudioClient> client() {
        if (WaitForSingleObject(ready.value, 3000) != WAIT_OBJECT_0)
            throw std::runtime_error("Process loopback activation timed out");
        check(result_, "GetActivateResult");
        return client_;
    }

private:
    HRESULT result_ = E_PENDING;
    ComPtr<IAudioClient> client_;
};

static uint64_t qpc_100ns() {
    LARGE_INTEGER ticks, frequency;
    QueryPerformanceCounter(&ticks);
    QueryPerformanceFrequency(&frequency);
    return static_cast<uint64_t>(ticks.QuadPart * (10000000.0 / frequency.QuadPart));
}

static void write_stdout(const void* bytes, size_t size) {
    if (std::fwrite(bytes, 1, size, stdout) != size || std::fflush(stdout) != 0)
        throw std::runtime_error("Recorder pipe closed");
}

static void capture(DWORD pid, double seconds, const wchar_t* output, const wchar_t* stop_file, HANDLE owner) {
    constexpr uint32_t rate = 44100;
    constexpr int channels = 2;
    const WAVEFORMATEX format{WAVE_FORMAT_PCM, channels, rate, rate * channels * 2, channels * 2, 16, 0};
    AUDIOCLIENT_ACTIVATION_PARAMS options{};
    options.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    options.ProcessLoopbackParams = {pid, PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE};
    PROPVARIANT activation{};
    activation.vt = VT_BLOB;
    activation.blob = {sizeof(options), reinterpret_cast<BYTE*>(&options)};
    auto callback = Microsoft::WRL::Make<Completion>();
    ComPtr<IActivateAudioInterfaceAsyncOperation> request;
    check(ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient),
        &activation, callback.Get(), &request), "ActivateAudioInterfaceAsync");
    auto client = callback->client();
    constexpr DWORD flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
                            AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM;
    check(client->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 0, 0, &format, nullptr), "Initialize");
    Handle sample_ready;
    check(client->SetEventHandle(sample_ready.value), "SetEventHandle");
    ComPtr<IAudioCaptureClient> stream;
    check(client->GetService(IID_PPV_ARGS(&stream)), "GetService");

    const bool packets = !output;
    const auto sample_count = packets ? 0 : static_cast<size_t>(std::llround(seconds * rate));
    std::vector<int16_t> pcm(sample_count * channels);
    const auto begins = qpc_100ns();
    check(client->Start(), "IAudioClient::Start");
    if (packets) {
        _setmode(_fileno(stdout), _O_BINARY);
        write_stdout(&begins, sizeof(begins));
    } else {
        std::printf("%llu\n", static_cast<unsigned long long>(begins));
        std::fflush(stdout);
    }
    const auto deadline = Clock::now() + std::chrono::duration<double>(seconds);
    uint64_t packet_count = 0, silent_packets = 0, timing_errors = 0, discontinuities = 0;
    while ((packets || Clock::now() < deadline) &&
           (!owner || WaitForSingleObject(owner, 0) == WAIT_TIMEOUT) &&
           (!stop_file || GetFileAttributesW(stop_file) == INVALID_FILE_ATTRIBUTES)) {
        WaitForSingleObject(sample_ready.value, 10);
        UINT32 pending;
        while (SUCCEEDED(stream->GetNextPacketSize(&pending)) && pending) {
            BYTE* bytes;
            UINT32 frames;
            DWORD packet_flags;
            UINT64 timestamp;
            check(stream->GetBuffer(&bytes, &frames, &packet_flags, nullptr, &timestamp), "GetBuffer");
            ++packet_count;
            if (packet_flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) ++discontinuities;
            if (packet_flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR) ++timing_errors;
            if (packet_flags & AUDCLNT_BUFFERFLAGS_SILENT) ++silent_packets;
            if (packets) {
                write_stdout(&timestamp, sizeof(timestamp));
                write_stdout(&frames, sizeof(frames));
                write_stdout(&packet_flags, sizeof(packet_flags));
                if (!(packet_flags & (AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR | AUDCLNT_BUFFERFLAGS_SILENT)))
                    write_stdout(bytes, frames * channels * sizeof(int16_t));
            } else if (!(packet_flags & (AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR | AUDCLNT_BUFFERFLAGS_SILENT))) {
                const auto offset = std::llround((static_cast<int64_t>(timestamp) -
                    static_cast<int64_t>(begins)) * (rate / 10000000.0));
                const auto skip = std::max<int64_t>(0, -offset);
                const auto start = std::max<int64_t>(0, offset);
                const auto take = std::min<int64_t>(frames - skip, static_cast<int64_t>(sample_count) - start);
                if (take > 0) {
                    auto* source = reinterpret_cast<const int16_t*>(bytes);
                    std::copy_n(source + skip * channels, take * channels, pcm.data() + start * channels);
                }
            }
            check(stream->ReleaseBuffer(frames), "ReleaseBuffer");
        }
    }
    check(client->Stop(), "IAudioClient::Stop");
    if (packets) {
        std::fprintf(stderr, "packets=%llu silent=%llu timing_errors=%llu discontinuities=%llu\n",
            static_cast<unsigned long long>(packet_count), static_cast<unsigned long long>(silent_packets),
            static_cast<unsigned long long>(timing_errors), static_cast<unsigned long long>(discontinuities));
        return;
    }
    const auto actual_frames = std::min<uint64_t>(sample_count,
        std::llround((qpc_100ns() - begins) * (rate / 10000000.0)));
    std::ofstream raw(output, std::ios::binary);
    raw.write(reinterpret_cast<const char*>(pcm.data()), actual_frames * channels * sizeof(int16_t));
    if (!raw) throw std::runtime_error("Writing PCM failed");
    std::printf("packets=%llu silent=%llu timing_errors=%llu discontinuities=%llu\n",
        static_cast<unsigned long long>(packet_count), static_cast<unsigned long long>(silent_packets),
        static_cast<unsigned long long>(timing_errors), static_cast<unsigned long long>(discontinuities));
}

int wmain(int argc, wchar_t** argv) {
    if (argc != 4 && argc != 5) {
        std::fprintf(stderr, "Usage: process_loopback PID SECONDS OUTPUT.pcm [STOP_FILE]\n"
                             "       process_loopback --packets PID STOP_FILE OWNER_PID\n");
        return 2;
    }
    const bool packets = argc == 5 && wcscmp(argv[1], L"--packets") == 0;
    const DWORD pid = wcstoul(argv[packets ? 2 : 1], nullptr, 10);
    const double seconds = packets ? 0 : wcstod(argv[2], nullptr);
    if (!pid || (!packets && (!std::isfinite(seconds) || seconds < 1 || seconds > 125))) return 2;
    HANDLE owner = packets ? OpenProcess(SYNCHRONIZE, FALSE, wcstoul(argv[4], nullptr, 10)) : nullptr;
    if (packets && !owner) return 2;
    const HRESULT initialized = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    int result = 1;
    try {
        check(initialized, "CoInitializeEx");
        capture(pid, seconds, packets ? nullptr : argv[3], packets ? argv[3] : argc == 5 ? argv[4] : nullptr, owner);
        result = 0;
    } catch (const std::exception& error) {
        std::fprintf(stderr, "%s\n", error.what());
    }
    if (SUCCEEDED(initialized)) CoUninitialize();
    if (owner) CloseHandle(owner);
    return result;
}
