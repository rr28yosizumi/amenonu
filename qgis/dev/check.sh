#!/bin/zsh
set -eu
cd "${0:A:h:h}"
mkdir -p build
if [[ -z "${CHROMIUM_EXECUTABLE:-}" ]]; then
  browsers=("$HOME"/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-mac-arm64/chrome-headless-shell(Nom))
  if (( ${#browsers} )); then export CHROMIUM_EXECUTABLE="$browsers[1]"; fi
fi
python3 tests/pipeline.py
python3 tests/test_scene_export.py
python3 tests/test_stream.py
node tests/stream.mjs
node tests/ribbon.mjs
node tests/visibility.mjs
node tests/view.mjs build/ribbon-demo.html
node tests/profile.mjs
for edition in ltr latest; do
  label=LTR
  if [[ "$edition" == latest ]]; then label=Latest; fi
  folder="build/Amenonu-$label-Test"
  mkdir -p "$folder"
  touch "$folder/started"
  dev/launch.sh "$edition" test >"build/$edition.log" 2>&1
  if [[ ! "$folder/report.json" -nt "$folder/started" ]] || ! grep -q '"status": "passed"' "$folder/report.json"; then
    echo "Check $folder/report.json and build/$edition.log"
    exit 1
  fi
  node tests/xr.mjs "$folder"
  for item in test sample multi ribbon; do
    node tests/view.mjs "$folder/$item.html"
  done
done
cmp build/Amenonu-LTR-Test/sample.html build/Amenonu-Latest-Test/sample.html
cmp build/Amenonu-LTR-Test/multi.html build/Amenonu-Latest-Test/multi.html
echo "Both QGIS editions and Chromium passed."
