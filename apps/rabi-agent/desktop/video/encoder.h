#pragma once

#include "capture.h"

// One asynchronous hardware transform per stream. The allocator recycles an
// NV12 texture only after the driver releases the sample that owns it.
class Encoder {
    Config config;
    ComPtr<IMFTransform> transform;
    ComPtr<IMFMediaEventGenerator> events;
    ComPtr<IMFVideoSampleAllocatorEx> allocator;
    ComPtr<ICodecAPI> codec;
    ComPtr<IMFActivate> active;
    bool streaming = false;
    unsigned needsInput = 0;

    HRESULT option(const GUID& key, UINT32 n, bool flag = false) {
        VARIANT value{};
        value.vt = VARTYPE(flag ? VT_BOOL : VT_UI4);
        if (flag) value.boolVal = n ? VARIANT_TRUE : VARIANT_FALSE;
        else value.ulVal = n;
        return codec->SetValue(&key, &value);
    }

    ComPtr<IMFMediaType> makeType(const GUID& format) {
        ComPtr<IMFMediaType> type;
        CHECK(MFCreateMediaType(&type));
        CHECK(type->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video));
        CHECK(type->SetGUID(MF_MT_SUBTYPE, format));
        CHECK(type->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive));
        CHECK(MFSetAttributeSize(type.Get(), MF_MT_FRAME_SIZE, config.width, config.height));
        CHECK(MFSetAttributeRatio(type.Get(), MF_MT_FRAME_RATE, config.fps, 1));
        CHECK(MFSetAttributeRatio(type.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1));
        CHECK(type->SetUINT32(MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709));
        CHECK(type->SetUINT32(MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709));
        CHECK(type->SetUINT32(MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235));
        return type;
    }

    void open(IMFActivate* candidate, Capture& capture) {
        active = candidate;
        CHECK(active->ActivateObject(IID_PPV_ARGS(&transform)));
        ComPtr<IMFAttributes> attributes;
        CHECK(transform->GetAttributes(&attributes));
        CHECK(attributes->SetUINT32(MF_TRANSFORM_ASYNC_UNLOCK, TRUE));
        REQUIRE(MFGetAttributeUINT32(attributes.Get(), MF_SA_D3D11_AWARE, FALSE));
        CHECK(transform.As(&codec));
        CHECK(transform.As(&events));
        CHECK(transform->ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, ULONG_PTR(capture.manager.Get())));
        attributes->SetUINT32(MF_LOW_LATENCY, TRUE);
        option(CODECAPI_AVLowLatencyMode, TRUE, true);
        option(CODECAPI_AVEncCommonRateControlMode, eAVEncCommonRateControlMode_CBR);
        option(CODECAPI_AVEncMPVDefaultBPictureCount, 0);
        option(CODECAPI_AVEncMPVGOPSize, config.fps);
        option(CODECAPI_AVEncCommonBufferSize, config.kbps * 125);
        auto output = makeType(MFVideoFormat_H264);
        CHECK(output->SetUINT32(MF_MT_AVG_BITRATE, config.kbps * 1000));
        CHECK(output->SetUINT32(MF_MT_MPEG2_PROFILE, 66)); // H.264 baseline, no B pictures
        CHECK(transform->SetOutputType(0, output.Get(), 0));
        auto input = makeType(MFVideoFormat_NV12);
        CHECK(transform->SetInputType(0, input.Get(), 0));
        CHECK(MFCreateVideoSampleAllocatorEx(IID_PPV_ARGS(&allocator)));
        CHECK(allocator->SetDirectXManager(capture.manager.Get()));
        ComPtr<IMFAttributes> options;
        CHECK(MFCreateAttributes(&options, 1));
        CHECK(options->SetUINT32(MF_SA_D3D11_BINDFLAGS, D3D11_BIND_RENDER_TARGET));
        CHECK(allocator->InitializeSampleAllocatorEx(3, 6, options.Get(), input.Get()));
        CHECK(transform->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0));
        CHECK(transform->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0));
        streaming = true;
    }

    bool drain() {
        if (FAILED(transform->ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0)) ||
            FAILED(transform->ProcessMessage(MFT_MESSAGE_COMMAND_DRAIN, 0))) return false;
        const auto deadline = Clock::now() + std::chrono::milliseconds(180);
        while (Clock::now() < deadline) {
            ComPtr<IMFMediaEvent> event;
            HRESULT hr = events->GetEvent(MF_EVENT_FLAG_NO_WAIT, &event);
            if (hr == MF_E_NO_EVENTS_AVAILABLE) {
                Sleep(1);
                continue;
            }
            CHECK(hr);
            CHECK(event->GetStatus(&hr));
            CHECK(hr);
            MediaEventType type;
            CHECK(event->GetType(&type));
            if (type == METransformDrainComplete) return true;
            if (type == METransformHaveOutput) take(false);
        }
        return false;
    }

    void close() {
        bool drained = false;
        if (streaming) {
            try { drained = drain(); }
            catch (Failure) {}
        }
        if (!drained && transform) transform->ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0);
        if (streaming && transform) transform->ProcessMessage(MFT_MESSAGE_NOTIFY_END_STREAMING, 0);
        streaming = false;
        if (active) active->ShutdownObject();
        allocator.Reset();
        codec.Reset();
        events.Reset();
        transform.Reset();
        active.Reset();
        needsInput = 0;
    }

    static void write(const void* bytes, DWORD length) {
        while (length) {
            DWORD n;
            REQUIRE(WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), bytes, length, &n, nullptr) && n);
            bytes = static_cast<const BYTE*>(bytes) + n;
            length -= n;
        }
    }

    void take(bool deliver = true) {
        MFT_OUTPUT_STREAM_INFO info{};
        CHECK(transform->GetOutputStreamInfo(0, &info));
        ComPtr<IMFSample> sample;
        if (!(info.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES))) {
            ComPtr<IMFMediaBuffer> memory;
            CHECK(MFCreateMemoryBuffer(info.cbSize, &memory));
            CHECK(MFCreateSample(&sample));
            CHECK(sample->AddBuffer(memory.Get()));
        }
        MFT_OUTPUT_DATA_BUFFER result{};
        result.pSample = sample.Get();
        DWORD status;
        HRESULT hr = transform->ProcessOutput(0, 1, &result, &status);
        if (result.pEvents) result.pEvents->Release();
        if (!sample) sample.Attach(result.pSample);
        if (hr == MF_E_TRANSFORM_STREAM_CHANGE) {
            ComPtr<IMFMediaType> type;
            CHECK(transform->GetOutputAvailableType(0, 0, &type));
            CHECK(transform->SetOutputType(0, type.Get(), 0));
            return;
        }
        if (hr == MF_E_TRANSFORM_NEED_MORE_INPUT) return;
        CHECK(hr);
        REQUIRE(sample);
        if (!deliver) return;
        LONGLONG pts;
        CHECK(sample->GetSampleTime(&pts));
        ComPtr<IMFMediaBuffer> data;
        CHECK(sample->ConvertToContiguousBuffer(&data));
        BYTE* bytes;
        DWORD size;
        CHECK(data->Lock(&bytes, nullptr, &size));
        struct Unlock {
            IMFMediaBuffer* buffer;
            ~Unlock() { buffer->Unlock(); }
        } unlock{data.Get()};
        REQUIRE(size && size <= 8 * 1024 * 1024);
        // Little-endian length, RTP clock and effective capture ceiling. One
        // record is one complete Annex B picture, never a slice or raw pixels.
        uint32_t header[] = {size, uint32_t(pts * 9 / 1000), uint32_t(config.fps)};
        write(header, sizeof(header));
        write(bytes, size);
    }

public:
    Encoder(const Config& cfg, Capture& capture) : config(cfg) {
        config.fps = capture.rate();
        MFT_REGISTER_TYPE_INFO raw{MFMediaType_Video, MFVideoFormat_NV12};
        MFT_REGISTER_TYPE_INFO coded{MFMediaType_Video, MFVideoFormat_H264};
        ComPtr<IMFAttributes> selection;
        CHECK(MFCreateAttributes(&selection, 1));
        CHECK(selection->SetBlob(MFT_ENUM_ADAPTER_LUID, reinterpret_cast<BYTE*>(&capture.adapterId), sizeof(LUID)));
        IMFActivate** list = nullptr;
        UINT count = 0;
        CHECK(MFTEnum2(MFT_CATEGORY_VIDEO_ENCODER, MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER,
                       &raw, &coded, selection.Get(), &list, &count));
        Failure problem{MF_E_TOPO_CODEC_NOT_FOUND, __LINE__};
        for (UINT i = 0; i < count; ++i) {
            if (!transform) {
                try { open(list[i], capture); }
                catch (Failure error) { problem = error; close(); }
            }
            list[i]->Release();
        }
        CoTaskMemFree(list);
        if (!transform) throw problem;
    }

    ~Encoder() { close(); }

    bool ready() {
        for (;;) {
            ComPtr<IMFMediaEvent> event;
            HRESULT hr = events->GetEvent(MF_EVENT_FLAG_NO_WAIT, &event);
            if (hr == MF_E_NO_EVENTS_AVAILABLE) break;
            CHECK(hr);
            CHECK(event->GetStatus(&hr));
            CHECK(hr);
            MediaEventType type;
            CHECK(event->GetType(&type));
            if (type == METransformNeedInput) ++needsInput;
            else if (type == METransformHaveOutput) take();
        }
        return needsInput > 0;
    }

    int setRate(uint32_t kbps, int requested) {
        int limit = config.fps;
        if (int(kbps) != config.kbps) {
            if (option(CODECAPI_AVEncCommonMeanBitRate, kbps * 1000) == S_OK) {
                config.kbps = int(kbps);
            } else if (int(kbps) < config.kbps) {
                // Some hardware only accepts a bitrate at initialization.
                // Reduce submitted samples instead of terminating the stream.
                limit = std::max(1, config.fps * int(kbps) / config.kbps);
            }
        }
        return std::min(requested, limit);
    }

    void send(Capture& capture, LONGLONG time, int fps, bool key) {
        ComPtr<IMFSample> sample;
        CHECK(allocator->AllocateSample(&sample));
        capture.convert(sample.Get());
        CHECK(sample->SetSampleTime(time));
        CHECK(sample->SetSampleDuration(10000000 / fps));
        if (key) option(CODECAPI_AVEncVideoForceKeyFrame, TRUE);
        CHECK(transform->ProcessInput(0, sample.Get(), 0));
        --needsInput;
    }
};
