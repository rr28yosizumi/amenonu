#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p build
test -s amenonu_qgis/viewer.js
# Keep the archive name in sync with the version QGIS reads from the plugin.
version=$(sed -n 's/^version=//p' amenonu_qgis/metadata.txt)
case "$version" in
  ''|*[!0-9.]*) echo "Invalid plugin version" >&2; exit 1 ;;
esac
archive="build/amenonu_qgis-$version.zip"
tmp=$(mktemp -d build/package.XXXXXX)
zip -q "$tmp/plugin.zip" amenonu_qgis/*.py amenonu_qgis/metadata.txt \
  amenonu_qgis/viewer.html amenonu_qgis/viewer.js amenonu_qgis/NOTICE \
  amenonu_qgis/AMENONU_LICENSE.txt amenonu_qgis/THIRD_PARTY_NOTICES.txt
unzip -tq "$tmp/plugin.zip"
mv "$tmp/plugin.zip" "$archive"
rmdir "$tmp"
echo "$archive"
