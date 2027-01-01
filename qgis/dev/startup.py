"""QGIS --code entrypoint for the isolated Amenonu profiles only."""
import os
import sys
import json
import traceback
from pathlib import Path

from qgis import utils
from qgis.core import QgsApplication, Qgis
from qgis.PyQt.QtCore import QSettings, QTimer, QT_VERSION_STR, PYQT_VERSION_STR
from qgis.PyQt.QtWidgets import QApplication
try:
    from qgis.PyQt.QtGui import QAction
except ImportError:
    from qgis.PyQt.QtWidgets import QAction

root = Path(os.environ["AMENONU_PROJECT"])
out = Path(os.environ["AMENONU_OUT"])
profile = Path(os.environ["AMENONU_PROFILE"])
testing = os.environ["AMENONU_MODE"] == "test"
name = "amenonu_qgis"
iface = utils.iface
report = dict(version=Qgis.QGIS_VERSION, qt=QT_VERSION_STR, pyqt=PYQT_VERSION_STR,
              python=sys.version.split()[0], profile=QgsApplication.qgisSettingsDirPath(),
              settings=QSettings().fileName(), checks=[])


def save(status):
    report["status"] = status
    (out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8")


def failure():
    report["error"] = traceback.format_exc()
    save("failed")
    print(report["error"], flush=True)
    if testing:
        QTimer.singleShot(50, QApplication.quit)
    else:
        iface.messageBar().pushCritical("Amenonu", "起動エラー " + str(out / "report.json"))


def show_plugin():
    if name not in utils.plugins:
        if not utils.loadPlugin(name) or not utils.startPlugin(name):
            raise RuntimeError("Failed to start " + name)
    plugin = utils.plugins[name]
    source = Path(sys.modules[name].__file__).resolve()
    assert source == (root / name / "__init__.py").resolve(), str(source)
    plugin.action.trigger()
    assert plugin.dock is not None
    assert Path(plugin.dock.cli.text()).samefile(os.environ["AMENONU_CLI"])
    return plugin


def reload_plugin(*_):
    try:
        utils.reloadPlugin(name)
        show_plugin()
        iface.messageBar().pushInfo("Amenonu", "プラグインを再読み込みしました")
    except Exception:
        failure()


def initialize():
    try:
        assert Path(report["profile"]).samefile(profile), report["profile"]
        settings = QSettings()
        settings.setValue("Amenonu/SpatialCli", str(Path(os.environ["AMENONU_CLI"]).resolve()))
        settings.setValue("PythonPlugins/amenonu_qgis", True)
        settings.sync()
        plugin = show_plugin()
        report["checks"].append("startup + CLI")
        if testing:
            script = root / "dev" / "acceptance.py"
            exec(compile(script.read_text(encoding="utf8"),str(script),"exec"),globals())
        else:
            action = QAction("Amenonu を再読み込み", iface.mainWindow())
            action.triggered.connect(reload_plugin)
            iface.addPluginToMenu("Amenonu 開発", action)
            iface.mainWindow().amenonu_reload = action
            save("ready")
            if os.environ.get("AMENONU_VERIFY") == "1":
                action.trigger()
                if report["status"] == "ready":
                    assert utils.plugins[name] is not plugin
                    report["checks"].append("reload menu")
                    save("ready")
                QTimer.singleShot(800, QApplication.quit)
    except Exception:
        failure()


save("starting")
QTimer.singleShot(600, initialize)
