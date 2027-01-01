#!/bin/sh
set -eu
base=https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/optimal_bvmap-v1.pmtiles
cities=https://api.plateauview.mlit.go.jp/datacatalog/3dtiles/all-bldg-lod1-latest/tileset.json
probe() {
  curl --fail --silent --show-error --max-time 20 -H 'Origin: https://example.org' "$@"
}
probe --range 0-126 --max-filesize 127 -D - "$base" | python3 -c '
import sys
h, data = sys.stdin.buffer.read().split(b"\r\n\r\n",1)
print([x for x in h.decode().splitlines() if x.lower().startswith(("http/", "access-control", "content-range"))])
assert b" 206" in h and len(data)==127 and data[:8]==b"PMTiles\x03"
print("PMTiles v3, type",data[99],"zoom",data[100],data[101])'
probe --max-filesize 5000000 "$cities" | python3 -c '
import sys,json
data=sys.stdin.buffer.read()
doc=json.loads(data)
root=doc["root"]
children=root["children"]
print(len(data),"bytes",doc["asset"],root["refine"],len(children),"children")
assert children and all("region" in x["boundingVolume"] and x["content"]["uri"].startswith("https://") for x in children)'
