"""Build the installable plugin from the same allowlist on every platform."""

import configparser
import re
import tempfile
import zipfile
from pathlib import Path


def package(root):
    plugin = root / "amenonu_qgis"
    metadata = configparser.ConfigParser(interpolation=None)
    metadata.read(plugin / "metadata.txt", encoding="utf-8-sig")
    version = metadata["general"]["version"]
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)*", version):
        raise ValueError("Invalid plugin version")
    if not (plugin / "viewer.js").stat().st_size:
        raise ValueError("Empty viewer.js. Run node viewer/build.mjs first.")

    files = sorted(plugin.glob("*.py"))
    if (plugin / "win64").is_dir():
        files.extend(plugin / "win64" / name for name in ("webview.dll", "LICENSE.txt", "NOTICE.txt"))
    files.extend(plugin / name for name in (
        "metadata.txt", "viewer.html", "viewer.js", "NOTICE",
        "AMENONU_LICENSE.txt", "THIRD_PARTY_NOTICES.txt",
    ))
    output = root / "build" / f"amenonu_qgis-{version}.zip"
    output.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as work:
        temporary = Path(work) / "plugin.zip"
        with zipfile.ZipFile(temporary, "w", zipfile.ZIP_DEFLATED) as archive:
            for path in files:
                archive.write(path, path.relative_to(root).as_posix())
        with zipfile.ZipFile(temporary) as archive:
            bad = archive.testzip()
            if bad or "amenonu_qgis/__init__.py" not in archive.namelist():
                raise ValueError(f"Invalid plugin archive: {bad or 'missing __init__.py'}")
        temporary.replace(output)
    return output.relative_to(root)


if __name__ == "__main__":
    print(package(Path(__file__).resolve().parent))
