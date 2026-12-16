#pragma once

// A frame never leaves this process uncompressed. DuplicateOutput selects the
// exact authorized monitor and Media Foundation consumes a DXGI-backed sample.
#define NOMINMAX
#include <windows.h>
#include <d3d11_4.h>
#include <dxgi1_2.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mferror.h>
#include <mftransform.h>
#include <strmif.h>
#include <codecapi.h>
#include <wrl/client.h>
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <vector>

using Microsoft::WRL::ComPtr;
using Clock = std::chrono::steady_clock;

struct Failure { HRESULT hr; int line; };
#define CHECK(call) do { const HRESULT status_ = (call); if (FAILED(status_)) throw Failure{status_, __LINE__}; } while (0)
#define REQUIRE(condition) do { if (!(condition)) throw Failure{E_INVALIDARG, __LINE__}; } while (0)

struct Config {
    int x, y, sourceWidth, sourceHeight, width, height, fps, kbps;
    bool localCursor;
};

class Pointer {
    DXGI_OUTDUPL_POINTER_SHAPE_INFO shape{};
    DXGI_OUTDUPL_POINTER_POSITION position{};
    std::vector<BYTE> data;
    ComPtr<ID3D11Texture2D> patch;

public:
    void update(IDXGIOutputDuplication* desktop, const DXGI_OUTDUPL_FRAME_INFO& info) {
        if (info.LastMouseUpdateTime.QuadPart) position = info.PointerPosition;
        if (!info.PointerShapeBufferSize) return;
        REQUIRE(info.PointerShapeBufferSize <= 4 * 1024 * 1024);
        data.resize(info.PointerShapeBufferSize);
        UINT size = 0;
        CHECK(desktop->GetFramePointerShape(UINT(data.size()), data.data(), &size, &shape));
        REQUIRE(shape.Width && shape.Height && shape.Width <= 1024 && shape.Height <= 2048 &&
                uint64_t(shape.Pitch) * shape.Height <= size && size <= data.size());
        bool mono = shape.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MONOCHROME;
        REQUIRE(mono ? shape.Pitch >= (shape.Width + 7) / 8 && !(shape.Height & 1) : shape.Pitch >= shape.Width * 4);
        patch.Reset();
    }

    // Some drivers supply the hardware cursor separately. Only map its small
    // rectangle. Preserve the original desktop for pointer-only updates.
    void draw(ID3D11Device* gpu, ID3D11DeviceContext* context, ID3D11Texture2D* image, const Config& config) {
        if (!position.Visible || data.empty()) return;
        bool mono = shape.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MONOCHROME;
        int height = int(shape.Height) / (mono ? 2 : 1);
        int x = position.Position.x, y = position.Position.y;
        if (x >= config.sourceWidth || y >= config.sourceHeight || x <= -int(shape.Width) || y <= -height) return;
        int left = std::max(0, x), top = std::max(0, y);
        int right = std::min(config.sourceWidth, x + int(shape.Width)), bottom = std::min(config.sourceHeight, y + height);
        if (!patch) {
            D3D11_TEXTURE2D_DESC desc{};
            desc.Width = shape.Width;
            desc.Height = height;
            desc.MipLevels = desc.ArraySize = desc.SampleDesc.Count = 1;
            desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
            desc.Usage = D3D11_USAGE_STAGING;
            desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ | D3D11_CPU_ACCESS_WRITE;
            CHECK(gpu->CreateTexture2D(&desc, nullptr, &patch));
        }
        D3D11_BOX box{UINT(left), UINT(top), 0, UINT(right), UINT(bottom), 1};
        context->CopySubresourceRegion(patch.Get(), 0, 0, 0, 0, image, 0, &box);
        D3D11_MAPPED_SUBRESOURCE mapped{};
        CHECK(context->Map(patch.Get(), 0, D3D11_MAP_READ_WRITE, 0, &mapped));
        for (int row = top; row < bottom; ++row) {
            BYTE* out = static_cast<BYTE*>(mapped.pData) + (row - top) * mapped.RowPitch;
            const BYTE* src = data.data() + (row - y) * shape.Pitch;
            for (int col = left; col < right; ++col, out += 4) {
                int offset = col - x;
                if (mono) {
                    int bit = 128 >> (offset & 7);
                    BYTE andMask = (src[offset / 8] & bit) ? 255 : 0;
                    BYTE xorMask = (src[height * shape.Pitch + offset / 8] & bit) ? 255 : 0;
                    for (int i = 0; i < 3; ++i) out[i] = (out[i] & andMask) ^ xorMask;
                } else {
                    const BYTE* color = src + offset * 4;
                    for (int i = 0; i < 3; ++i) {
                        if (shape.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MASKED_COLOR)
                            out[i] = color[3] ? (out[i] ^ color[i]) : color[i];
                        else
                            out[i] = BYTE((color[i] * color[3] + out[i] * (255 - color[3]) + 127) / 255);
                    }
                }
            }
        }
        context->Unmap(patch.Get(), 0);
        D3D11_BOX region{0, 0, 0, UINT(right - left), UINT(bottom - top), 1};
        context->CopySubresourceRegion(image, 0, left, top, 0, patch.Get(), 0, &region);
    }
};

class Capture {
    Config config;
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    ComPtr<IDXGIOutputDuplication> desktop;
    ComPtr<ID3D11Texture2D> image;
    ComPtr<ID3D11VideoDevice> video;
    ComPtr<ID3D11VideoContext> processing;
    ComPtr<ID3D11VideoProcessorEnumerator> formats;
    ComPtr<ID3D11VideoProcessor> processor;
    ComPtr<ID3D11VideoProcessorInputView> input;
    Pointer pointer;
    bool acquired = false;

    void selectMonitor(const wchar_t* name) {
        ComPtr<IDXGIFactory1> factory;
        CHECK(CreateDXGIFactory1(IID_PPV_ARGS(&factory)));
        for (UINT i = 0; ; ++i) {
            ComPtr<IDXGIAdapter1> adapter;
            CHECK(factory->EnumAdapters1(i, &adapter));
            for (UINT j = 0; ; ++j) {
                ComPtr<IDXGIOutput> output;
                HRESULT status = adapter->EnumOutputs(j, &output);
                if (status == DXGI_ERROR_NOT_FOUND) break;
                CHECK(status);
                DXGI_OUTPUT_DESC desc{};
                CHECK(output->GetDesc(&desc));
                const RECT& r = desc.DesktopCoordinates;
                if (!desc.AttachedToDesktop || (name[0] && _wcsicmp(desc.DeviceName, name)) ||
                    r.left != config.x || r.top != config.y ||
                    r.right - r.left != config.sourceWidth || r.bottom - r.top != config.sourceHeight) continue;
                REQUIRE(desc.Rotation == DXGI_MODE_ROTATION_IDENTITY);
                DEVMODEW mode{};
                mode.dmSize = sizeof(mode);
                if (EnumDisplaySettingsW(desc.DeviceName, ENUM_CURRENT_SETTINGS, &mode) && mode.dmDisplayFrequency >= 20)
                    config.fps = std::min(config.fps, int(mode.dmDisplayFrequency));
                CHECK(D3D11CreateDevice(adapter.Get(), D3D_DRIVER_TYPE_UNKNOWN, nullptr,
                    D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                    nullptr, 0, D3D11_SDK_VERSION, &device, nullptr, &context));
                ComPtr<ID3D11Multithread> threads;
                CHECK(context.As(&threads));
                threads->SetMultithreadProtected(TRUE);
                ComPtr<IDXGIOutput1> source;
                CHECK(output.As(&source));
                CHECK(source->DuplicateOutput(device.Get(), &desktop));
                DXGI_ADAPTER_DESC1 gpu{};
                CHECK(adapter->GetDesc1(&gpu));
                adapterId = gpu.AdapterLuid;
                return;
            }
        }
    }

public:
    LUID adapterId{};
    ComPtr<IMFDXGIDeviceManager> manager;
    int rate() const { return config.fps; }

    Capture(const Config& cfg, const wchar_t* name) : config(cfg) {
        selectMonitor(name);
        UINT token;
        CHECK(MFCreateDXGIDeviceManager(&token, &manager));
        CHECK(manager->ResetDevice(device.Get(), token));
        CHECK(device.As(&video));
        CHECK(context.As(&processing));
        D3D11_VIDEO_PROCESSOR_CONTENT_DESC settings{};
        settings.InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
        settings.InputFrameRate = settings.OutputFrameRate = {UINT(rate()), 1};
        settings.InputWidth = config.sourceWidth;
        settings.InputHeight = config.sourceHeight;
        settings.OutputWidth = config.width;
        settings.OutputHeight = config.height;
        settings.Usage = D3D11_VIDEO_USAGE_PLAYBACK_NORMAL;
        CHECK(video->CreateVideoProcessorEnumerator(&settings, &formats));
        CHECK(video->CreateVideoProcessor(formats.Get(), 0, &processor));
        processing->VideoProcessorSetStreamFrameFormat(processor.Get(), 0, D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
        processing->VideoProcessorSetStreamAutoProcessingMode(processor.Get(), 0, FALSE);
        D3D11_VIDEO_PROCESSOR_COLOR_SPACE colors{};
        colors.YCbCr_Matrix = 1; // ITU-R BT.709
        colors.Nominal_Range = D3D11_VIDEO_PROCESSOR_NOMINAL_RANGE_0_255;
        processing->VideoProcessorSetStreamColorSpace(processor.Get(), 0, &colors);
        colors.Nominal_Range = D3D11_VIDEO_PROCESSOR_NOMINAL_RANGE_16_235;
        processing->VideoProcessorSetOutputColorSpace(processor.Get(), &colors);
        D3D11_TEXTURE2D_DESC desc{};
        desc.Width = config.sourceWidth;
        desc.Height = config.sourceHeight;
        desc.MipLevels = desc.ArraySize = desc.SampleDesc.Count = 1;
        desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
        desc.Usage = D3D11_USAGE_DEFAULT;
        desc.BindFlags = D3D11_BIND_RENDER_TARGET;
        CHECK(device->CreateTexture2D(&desc, nullptr, &image));
        D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC view{};
        view.ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D;
        CHECK(video->CreateVideoProcessorInputView(image.Get(), formats.Get(), &view, &input));
    }

    ~Capture() { if (acquired) desktop->ReleaseFrame(); }

    bool refresh(UINT waitMs, bool initialized) {
        if (acquired) {
            acquired = false;
            CHECK(desktop->ReleaseFrame());
        }
        DXGI_OUTDUPL_FRAME_INFO info{};
        ComPtr<IDXGIResource> resource;
        HRESULT hr = desktop->AcquireNextFrame(waitMs, &info, &resource);
        if (hr == DXGI_ERROR_WAIT_TIMEOUT) return false;
        CHECK(hr);
        acquired = true;
        // DXGI can wake for a hardware pointer alone. Keep the cached image
        // for keyframe requests and idle refreshes when the viewer draws it.
        if (initialized && config.localCursor && !info.LastPresentTime.QuadPart &&
            !info.AccumulatedFrames && !info.TotalMetadataBufferSize &&
            (info.LastMouseUpdateTime.QuadPart || info.PointerShapeBufferSize)) {
            if (waitMs) Sleep(1); // Bound polling under high-rate mice. A keyframe never waits.
            return false;
        }
        ComPtr<ID3D11Texture2D> screen;
        CHECK(resource.As(&screen));
        D3D11_TEXTURE2D_DESC desc{};
        screen->GetDesc(&desc);
        REQUIRE(desc.Width == UINT(config.sourceWidth) && desc.Height == UINT(config.sourceHeight) &&
                desc.Format == DXGI_FORMAT_B8G8R8A8_UNORM);
        context->CopyResource(image.Get(), screen.Get());
        // A local cursor needs neither the separate DXGI shape nor a blocking
        // GPU readback. Preserve pixels already composited by the app or driver.
        if (!config.localCursor) {
            pointer.update(desktop.Get(), info);
            pointer.draw(device.Get(), context.Get(), image.Get(), config);
        }
        return true;
    }

    void convert(IMFSample* sample) {
        ComPtr<IMFMediaBuffer> buffer;
        CHECK(sample->GetBufferByIndex(0, &buffer));
        ComPtr<IMFDXGIBuffer> surface;
        CHECK(buffer.As(&surface));
        ComPtr<ID3D11Texture2D> target;
        CHECK(surface->GetResource(IID_PPV_ARGS(&target)));
        UINT slice;
        CHECK(surface->GetSubresourceIndex(&slice));
        D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC desc{};
        desc.ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2DARRAY;
        desc.Texture2DArray.FirstArraySlice = slice;
        desc.Texture2DArray.ArraySize = 1;
        ComPtr<ID3D11VideoProcessorOutputView> out;
        CHECK(video->CreateVideoProcessorOutputView(target.Get(), formats.Get(), &desc, &out));
        D3D11_VIDEO_PROCESSOR_STREAM stream{};
        stream.Enable = TRUE;
        stream.pInputSurface = input.Get();
        CHECK(processing->VideoProcessorBlt(processor.Get(), out.Get(), 0, 1, &stream));
        CHECK(buffer->SetCurrentLength(config.width * config.height * 3 / 2));
    }
};
