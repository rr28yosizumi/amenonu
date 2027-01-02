#!/bin/sh
set -eu
version=$(node -p 'require("./package.json").version')
pkg="$PWD/amenonu-$version.tgz"
# Only remove the throwaway consumer project, never the source package.
dir=$(mktemp -d)
dir=$(cd "$dir" && pwd -P)
trap 'cd / && rm -rf -- "$dir"' EXIT
cd "$dir"
printf '%s\n' '{"name":"sdk-smoke","private":true,"type":"module"}' > package.json
flags=--offline; if [ -n "${CI:-}" ]; then flags=--prefer-offline; fi
pnpm add "$flags" "$pkg" three@0.188.0 maplibre-gl@5.24.0 @types/three@0.188.0 @types/webxr@0.5.24 typescript@7.1.2
node --input-type=module -e 'for(const name of ["engine","field","scene","ui","input","geo","grid","timeline","diagnostics","ar","scene-loader","delivery","collaboration","spatial-xr","globe"])await import("amenonu/"+name);import.meta.resolve("maplibre-gl/dist/maplibre-gl.css")'
echo 'import {createGlobe,type Globe} from "amenonu/globe"
if(typeof createGlobe!=="function")throw Error("Missing createGlobe")
export const globeDemo=():Promise<Globe>=>createGlobe({style:{version:8,sources:{},layers:[]},center:[138,37],zoom:2})
import {createField,FieldRig} from "amenonu/field"
import type {MapObject} from "amenonu/engine"
import {inspectSource,csvPoints} from "amenonu/input"
if(!inspectSource(csvPoints(`x,y
139,35`,{x:"x",y:"y"})).ok)throw Error("Missing input")
export async function walk(map: MapObject) {
  const field=await createField(map,{cellSize:1})
  const position=field.nearest(map.displayedCenter)
  if(position)field.diveIn(field.createCharacter({position}))
  field.update(1/60)
  field.dispose()
}
if(typeof FieldRig!=="function")throw Error("Missing FieldRig")
import {toLngLat,type GeoTile,geoJSON,type MapEngine,type GeoLayer,type Comparison,type GeoAdapter,Trajectory,MapTimeline,SharedNotes,MapSketch,measureMapFeature,attachMapUI,createXRMap,createXRMapEngine} from "amenonu"
if(typeof attachMapUI!=="function"||typeof createXRMapEngine!=="function"||typeof createXRMap!=="function")throw Error("Missing export")
if([...geoJSON({type:"Point",coordinates:[139,35]})][0]?.feature.kind!=="pin")throw Error("Missing GeoJSON")
export function compareLayers(engine:MapEngine){
  const a=engine.place({position:[0,0,0]}),b=engine.place({position:[1,0,0]})
  const group:Comparison=engine.compare([a,b],"zoom")
  const geo:GeoLayer=engine.createGeoLayer("external",{type:"Point",coordinates:[139,35]})
  const tile:GeoTile|undefined=engine.createGeoLayer("tiles",{type:"Point",coordinates:[0,0]},{sourceCRS:6677,tiling:"on"}).getTile(0,0,0)
  toLngLat([0,0],"EPSG:6677")
  const asyncLayer:Promise<GeoLayer>=engine.createGeoLayerAsync("async",new Blob([]),{search:"wasm",density:"auto"})
  void asyncLayer
  geo.replace({type:"FeatureCollection",features:[]})
  geo.addTo(a).unbind()
  const convert:GeoAdapter<number>=value=>[{feature:{kind:"pin",at:[139,35],id:"id",label:String(value)}}]
  engine.createGeoLayer("count",1,convert).replace(2)
  group.dispose()
}
const t=new MapTimeline(0,100)
t.play()
const traj=new Trajectory([[139,35],[140,36]],[0,100])
if(traj.sample(t.advance(50)).progress!==.5||typeof SharedNotes!=="function")throw Error("Missing playback")
const sketch=new MapSketch("circle").add([139,35]).add([139.001,35])
if (!measureMapFeature(sketch.finish("test","circle")).areaM2)throw Error("Missing area")
export const demo=()=>createXRMap({container:document.body,center:[139,35],zoom:13,style:{version:8,sources:{},layers:[]}})' > example.ts
pnpm exec tsc --skipLibCheck --target ES2022 --module NodeNext --types webxr example.ts
node example.js
