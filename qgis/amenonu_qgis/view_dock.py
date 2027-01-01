"""Local 3D pages in a dock owned by the running QGIS plugin."""
import sys

from qgis.PyQt.QtCore import Qt, QTimer
from .controls import MapControls
from qgis.PyQt.QtWidgets import QDockWidget, QLabel, QVBoxLayout, QWidget


def web_widget(parent):
    if sys.platform == "darwin":
        # Some universal QGIS bundles ship only an x86_64 V8 snapshot.
        from .mac_view import MacView
        return MacView(parent)
    if sys.platform == "win32":
        from .windows_view import WindowsView, available
        if available():
            return WindowsView(parent)
    from qgis.PyQt.QtWebEngineWidgets import QWebEngineView
    try:
        from qgis.PyQt.QtWebEngineCore import QWebEnginePage, QWebEngineProfile
    except ImportError:  # Qt 5
        from qgis.PyQt.QtWebEngineWidgets import QWebEnginePage, QWebEngineProfile

    class QtView(QWebEngineView):
        def __init__(self, parent):
            super().__init__(parent)
            self.profile = QWebEngineProfile(self)
            self.setPage(QWebEnginePage(self.profile, self))

        def dispose(self):
            self.stop()
            self.page().deleteLater()
            self.profile.deleteLater()

    return QtView(parent)


class ViewDock(QDockWidget):
    def __init__(self, owner):
        super().__init__("Amenonu 3D", owner.iface.mainWindow())
        self.owner = owner
        self.setObjectName("Amenonu3DView")
        self.web = None
        self.live = False
        self.panel = MapControls(owner.tabs)
        owner.tabs.addTab(self.panel, "3D操作")
        self.check = QTimer(self)
        self.check.setInterval(300)
        self.check.timeout.connect(self.check_state)
        body = QWidget(self)
        self.box = QVBoxLayout(body)
        self.box.setContentsMargins(0, 0, 0, 0)
        self.notice = QLabel(body)
        self.notice.setWordWrap(True)
        self.box.addWidget(self.notice)
        self.setWidget(body)
        self.setMinimumSize(340, 260)

    def display(self, url, live):
        self.live = live
        self.show()
        self.raise_()
        if self.web is None:
            self.web = web_widget(self.widget())
            self.box.addWidget(self.web, 1)
        self.notice.setText("3Dビューを読み込み中…")
        self.notice.show()
        self.ticks = 0
        self.panel.load(self.web, url, self.owner.live.bridge if live else None)
        self.owner.tabs.setCurrentWidget(self.panel)
        self.check.start()

    def check_state(self):
        self.ticks += 1
        title = self.web.title()
        if title.startswith("Amenonu 3D · ready") and self.panel.state:
            self.notice.hide()
            self.check.stop()
        elif title.endswith("error") or self.ticks >= 60:
            self.check.stop()
            error = title + " " if title.startswith("WebView2 ") else ""
            self.notice.setText(error + "読み込みが完了しません。表示を確認し、必要に応じてライブを停止して"
                                "「外部ブラウザで開く」を選んでください。")

    def detach(self):
        self.check.stop()
        self.panel.close_panel()
        self.owner.tabs.removeTab(self.owner.tabs.indexOf(self.panel))
        self.panel.deleteLater()
        if self.web is not None:
            self.web.dispose()
            self.web.deleteLater()
            self.web = None
        self.owner.iface.removeDockWidget(self)
        self.deleteLater()

    def closeEvent(self, event):
        super().closeEvent(event)
        if event.isAccepted() and self.owner.view_dock is self:
            self.owner.close_view()
            if self.live:
                self.owner.stop_live()
