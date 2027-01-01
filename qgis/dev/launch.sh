#!/bin/zsh
set -eu
root=${0:A:h:h}
edition=${1:?latest or ltr}
mode=${2:-dev}
case "$edition" in
 latest)
   apps=(/Applications/QGIS-final-*.app(Nom) /Applications/QGIS.app)
   app=$apps[1]; profile=Amenonu-Latest ;;
 ltr) app=/Applications/QGIS-LTR.app; profile=Amenonu-LTR ;;
 *) exit 2 ;;
esac
case "$mode" in
 dev) ;;
 test) profile="$profile-Test" ;;
 *) exit 2 ;;
esac
home="$HOME/Library/Application Support/Amenonu/QGIS/monorepo/$edition"
plugins="$home/profiles/$profile/python/plugins"
link="$plugins/amenonu_qgis"
cli="$root/../spatial/target/release/amenonu-spatial"
test -x "$cli" || { echo "CLI not found: $cli"; exit 1; }
test -d "$app" || { echo "QGIS not found: $app"; exit 1; }
exe=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")
mkdir -p "$plugins"
if [[ ! -e "$link" && ! -L "$link" ]]; then
  ln -s "$root/amenonu_qgis" "$link"
fi
[[ "$link" -ef "$root/amenonu_qgis" ]] || { echo "別のプラグインが存在します $link"; exit 1; }
export AMENONU_PROJECT="$root" AMENONU_CLI="$cli" AMENONU_MODE="$mode"
export AMENONU_PROFILE="$home/profiles/$profile"
export AMENONU_OUT="$root/build/$profile"
mkdir -p "$AMENONU_OUT"
unset PYTHONPATH PYTHONHOME VIRTUAL_ENV
cd "$root"
exec "$app/Contents/MacOS/$exe" --nologo --profiles-path "$home" --profile "$profile" --code "$root/dev/startup.py"
