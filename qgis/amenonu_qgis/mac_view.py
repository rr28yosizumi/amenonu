"""Embed the system WebKit view in a Cocoa-backed Qt widget on macOS."""
from ctypes import CDLL, CFUNCTYPE, Structure, c_char_p, c_double, c_ulong, c_void_p
from functools import lru_cache

from qgis.PyQt.QtCore import Qt
from qgis.PyQt.QtWidgets import QWidget

_objc = CDLL("/usr/lib/libobjc.A.dylib")
_webkit = CDLL("/System/Library/Frameworks/WebKit.framework/WebKit")
_objc.objc_getClass.argtypes = [c_char_p]
_objc.objc_getClass.restype = c_void_p
_objc.sel_registerName.argtypes = [c_char_p]
_objc.sel_registerName.restype = c_void_p


class Rect(Structure):
    _fields_ = [(k, c_double) for k in ("x", "y", "width", "height")]


@lru_cache(None)
def _signature(name, result, types):
    # objc_msgSend needs the exact ABI for each selector, especially on arm64.
    call = CFUNCTYPE(result, c_void_p, c_void_p, *types)(("objc_msgSend", _objc))
    return call, _objc.sel_registerName(name.encode())


def send(obj, name, *args, result=c_void_p, types=None):
    fn, selector = _signature(name, result, types or (c_void_p,) * len(args))
    return fn(obj, selector, *args)


def native_url(url):
    value = send(_objc.objc_getClass(b"NSString"), "stringWithUTF8String:",
                 bytes(url.toEncoded()), types=(c_char_p,))
    return send(_objc.objc_getClass(b"NSURL"), "URLWithString:", value)


class MacView(QWidget):
    def __init__(self, parent):
        super().__init__(parent)
        self.setAttribute(Qt.WidgetAttribute.WA_NativeWindow)
        cfg = send(send(_objc.objc_getClass(b"WKWebViewConfiguration"), "alloc"), "init")
        try:
            store = send(_objc.objc_getClass(b"WKWebsiteDataStore"), "nonPersistentDataStore")
            send(cfg, "setWebsiteDataStore:", store, result=None)
            frame = Rect(0, 0, self.width(), self.height())
            self.web = send(send(_objc.objc_getClass(b"WKWebView"), "alloc"),
                            "initWithFrame:configuration:", frame, cfg, types=(Rect, c_void_p))
        finally:
            send(cfg, "release", result=None)
        if not self.web:
            raise RuntimeError("WKWebViewを初期化できません。")
        # NSViewWidthSizable | NSViewHeightSizable in logical points.
        send(self.web, "setAutoresizingMask:", 2 | 16, types=(c_ulong,), result=None)
        send(int(self.winId()), "addSubview:", self.web, result=None)

    def load(self, url):
        target = native_url(url)
        if url.isLocalFile():
            send(self.web, "loadFileURL:allowingReadAccessToURL:", target, target)
        else:
            request = send(_objc.objc_getClass(b"NSURLRequest"), "requestWithURL:", target)
            send(self.web, "loadRequest:", request)

    def title(self):
        return (send(send(self.web, "title"), "UTF8String", result=c_char_p) or b"").decode()

    def dispose(self):
        if self.web:
            send(self.web, "stopLoading", result=None)
            send(self.web, "removeFromSuperview", result=None)
            send(self.web, "release", result=None)
            self.web = None
