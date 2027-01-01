#!/bin/sh
set -eu
mkdir -p data
cd data
for suffix in json pmtiles; do
 file=japan-20260806.$suffix
 test -s "$file" && continue
 curl -fLS --retry 3 -C - "https://armd-01.sakura.ne.jp/tiles/$file" -o "$file.part"
 mv "$file.part" "$file"
done
