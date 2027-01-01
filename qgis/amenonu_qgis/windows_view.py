"""Native WebView2 child hosted by a Qt HWND on 64-bit Windows."""
import ctypes as ct
from functools import lru_cache
import os
from pathlib import Path

from qgis.PyQt.QtCore import Qt
from qgis.PyQt.QtWidgets import QWidget


@lru_cache(None)
def library():
    dll = ct.WinDLL(str(Path(__file__).resolve().parent / "win64" / "webview.dll"))
    pointer = ct.c_void_p
    for name, result, args in (
        ("available", ct.c_int, []),
        ("createView", pointer, [pointer, ct.c_wchar_p]),
        ("navigateView", None, [pointer, ct.c_wchar_p]),
        ("resizeView", None, [pointer]),
        ("viewTitle", ct.c_long, [pointer, ct.c_wchar_p, ct.c_int]),
        ("closeView", None, [pointer]),
    ):
        func = getattr(dll, name)
        func.restype = result
        func.argtypes = args
    return dll


def available():
    try:
        return bool(library().available())
    except (AttributeError, OSError):
        return False


class WindowsView(QWidget):
    def __init__(self, parent):
        super().__init__(parent)
        self.handle = None
        self.setAttribute(Qt.WidgetAttribute.WA_NativeWindow)
        folder = Path(os.environ["LOCALAPPDATA"]) / "Amenonu" / "WebView2"
        self.handle = library().createView(int(self.winId()), str(folder))
        if not self.handle:
            raise RuntimeError("WebView2を初期化できません。")
        # Also release on parent destruction without a dock close event.
        release = library().closeView
        self.cleanup = lambda *_, handle=self.handle: release(handle)
        self.destroyed.connect(self.cleanup)

    def load(self, url):
        library().navigateView(self.handle, bytes(url.toEncoded()).decode("ascii"))

    def title(self):
        text = ct.create_unicode_buffer(512)
        hr = library().viewTitle(self.handle, text, len(text))
        if hr < 0:
            return f"WebView2 0x{hr & 0xffffffff:08X} error"
        return text.value

    def resizeEvent(self, event):
        super().resizeEvent(event)
        if self.handle:
            library().resizeView(self.handle)

    def dispose(self):
        if self.handle:
            self.destroyed.disconnect(self.cleanup)
            self.cleanup()
            self.handle = None
