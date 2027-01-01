// All calls and WebView2 callbacks run on the Qt GUI thread (STA).
#include <windows.h>
#include <shlwapi.h>
#include <wrl.h>
#include <memory>
#include <string>
#include <WebView2.h>

using namespace Microsoft::WRL;

struct View {
    HWND window;
    std::wstring url;
    ComPtr<ICoreWebView2Controller> controller;
    ComPtr<ICoreWebView2> browser;
    HRESULT status = S_OK;

    void resize() {
        RECT bounds{};
        if (controller && GetClientRect(window, &bounds)) {
            controller->put_Bounds(bounds);
            controller->NotifyParentWindowPositionChanged();
        }
    }

    void ready(HRESULT hr, ICoreWebView2Controller* value) {
        if (!window) {
            if (value) value->Close();
            return;
        }
        if (FAILED(hr) || !value) {
            status = FAILED(hr) ? hr : E_FAIL;
            return;
        }
        controller = value;
        status = controller->get_CoreWebView2(&browser);
        if (FAILED(status)) return;
        EventRegistrationToken token{};
        browser->add_NewWindowRequested(Callback<ICoreWebView2NewWindowRequestedEventHandler>(
            [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) {
                return args->put_Handled(TRUE);
            }).Get(), &token);
        resize();
        controller->put_IsVisible(TRUE);
        if (!url.empty()) status = browser->Navigate(url.c_str());
    }
};

// Callbacks retain the state, never a Python object or a raw widget pointer.
using Handle = std::shared_ptr<View>;
#define API extern "C" __declspec(dllexport)
API BOOL available() {
    LPWSTR version = nullptr;
    HRESULT hr = GetAvailableCoreWebView2BrowserVersionString(nullptr, &version);
    CoTaskMemFree(version);
    return SUCCEEDED(hr);
}

API Handle* createView(HWND window, const wchar_t* folder) {
    if (!IsWindow(window) || FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED)))
        return nullptr;
    auto view = std::make_shared<View>();
    view->window = window;
    view->status = CreateCoreWebView2EnvironmentWithOptions(nullptr, folder, nullptr,
        Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
            [view](HRESULT hr, ICoreWebView2Environment* env) -> HRESULT {
                if (!view->window) return S_OK;
                if (FAILED(hr) || !env) {
                    view->status = FAILED(hr) ? hr : E_FAIL;
                    return S_OK;
                }
                view->status = env->CreateCoreWebView2Controller(view->window,
                    Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                        [view](HRESULT result, ICoreWebView2Controller* value) -> HRESULT {
                            view->ready(result, value);
                            return S_OK;
                        }).Get());
                return S_OK;
            }).Get());
    return new Handle(view);
}

API void navigateView(Handle* handle, const wchar_t* url) {
    auto& view = **handle;
    view.url = url;
    if (view.browser) view.status = view.browser->Navigate(url);
}

API HRESULT viewTitle(Handle* handle, wchar_t* buffer, int length) {
    auto& view = **handle;
    if (view.browser && SUCCEEDED(view.status)) {
        LPWSTR title = nullptr;
        HRESULT hr = view.browser->get_DocumentTitle(&title);
        if (FAILED(hr)) return hr;
        if (title) lstrcpynW(buffer, title, length);
        CoTaskMemFree(title);
    }
    return view.status;
}

API void resizeView(Handle* handle) { (*handle)->resize(); }

// Capture the compositor surface for the Windows integration test. Qt's
// grabWindow cannot read the GPU surface of the WebView2 child.
API HRESULT captureView(Handle* handle, const wchar_t* path) {
    if (!(*handle)->browser) return E_PENDING;
    ComPtr<IStream> stream;
    HRESULT hr = SHCreateStreamOnFileEx(path, STGM_WRITE | STGM_SHARE_EXCLUSIVE | STGM_FAILIFTHERE,
        FILE_ATTRIBUTE_NORMAL, TRUE, nullptr, &stream);
    if (FAILED(hr)) return hr;
    return (*handle)->browser->CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
        stream.Get(), Callback<ICoreWebView2CapturePreviewCompletedHandler>(
            [stream](HRESULT result) -> HRESULT {
                return FAILED(result) ? result : stream->Commit(STGC_DEFAULT);
            }).Get());
}

API void closeView(Handle* handle) {
    auto& view = **handle;
    view.window = nullptr;
    if (view.controller) view.controller->Close();
    view.browser.Reset();
    view.controller.Reset();
    delete handle;
    CoUninitialize();
}
