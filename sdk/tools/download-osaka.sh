#!/bin/sh
set -eu
# Optional local OSM extract. Keep the ODbL attribution and source timestamp.
mkdir -p data
file=data/osaka-roads.json
test -s "$file" && exit 0
curl -fLS --max-time 60 -A 'AmenonuSDK/0.29 (local road sample)' -G https://overpass-api.de/api/interpreter \
 --data-urlencode 'data=[out:json][timeout:25];(way[highway][width](34.6988,135.4927,34.7044,135.4993);way[highway][bridge](34.6988,135.4927,34.7044,135.4993);way[footway=crossing](34.6988,135.4927,34.7044,135.4993););out geom;' -o "$file.part"
node -e 'const a=JSON.parse(require("node:fs").readFileSync(process.argv[1]));if(!a.elements?.length||a.remark)throw Error("Incomplete road extract")' "$file.part"
mv "$file.part" "$file"
