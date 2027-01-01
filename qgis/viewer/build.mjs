import {resolve,join} from "node:path";
import {pathToFileURL} from "node:url";
import {copyFileSync,readFileSync} from "node:fs";
const sdk=resolve(process.env.AMENONU_SDK || "../sdk");
const file=rel=>pathToFileURL(join(sdk,rel)).href;
const {rolldown}=await import(file("node_modules/.pnpm/node_modules/rolldown/dist/index.mjs"));
const bundle=await rolldown({
  input:"viewer/main.js",
  resolve:{alias:{ "@three":join(sdk,"node_modules/three/build/three.module.js"), "@sdk":join(sdk,"dist"), "@orbit":join(sdk,"node_modules/three/examples/jsm/controls/OrbitControls.js") }},
  onLog(level,log,handler){ if(log.code==="UNRESOLVED_IMPORT") throw Error(log.message); handler(level,log); }
});
await bundle.write({file:"amenonu_qgis/viewer.js",format:"es",codeSplitting:false,minify:true});
await bundle.close();
for(const name of ["LICENSE","NOTICE","THIRD_PARTY_NOTICES.txt"])copyFileSync(join(sdk,name),"amenonu_qgis/"+(name==="LICENSE"?"AMENONU_LICENSE.txt":name));
console.log("Amenonu",JSON.parse(readFileSync(join(sdk,"package.json"))).version);
