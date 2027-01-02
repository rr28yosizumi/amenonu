#!/bin/sh
# Requires a built SDK and Spatial CLI. Run from any working directory.
set -eu
cd "$(dirname "$0")/../qgis"
node viewer/build.mjs
sh package.sh
python3 tests/test_stream.py
python3 tests/test_scene_export.py
python3 tests/pipeline.py
node tests/ribbon.mjs
node tests/visibility.mjs
if [ "${CHECK_QT:-0}" = 1 ]; then
  python3 tests/source_test.py
  python3 tests/qt_smoke.py
fi
