import { copyFile } from "node:fs/promises";
for (const file of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.txt"]) {
  await copyFile(file, "build-hello/" + file);
}
// Keep only versioned application files. Map data is managed separately.
import { readdir, writeFile, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const files = (await readdir("build-hello", { recursive: true }))
  .filter((f) => /\.(js|css|html|wasm)$/.test(f) && f !== "amenonu-sw.js")
  .sort();
const hash = createHash("sha256");
for (const file of files)
  hash.update(file).update(await readFile("build-hello/" + file));
await writeFile(
  "build-hello/amenonu-sw.js",
  `
const prefix="amenonu-app-"+self.registration.scope+"-";
const version=prefix+${JSON.stringify(hash.digest("hex"))};
const urls=${JSON.stringify(files)}.map(f=>new URL(f,self.registration.scope).href);
self.addEventListener("install",e=>e.waitUntil(caches.open(version).then(cache=>cache.addAll(urls))));
self.addEventListener("activate",e=>e.waitUntil((async()=>{
 for(const id of await caches.keys())if(id.startsWith(prefix)&&id!==version)await caches.delete(id);
 await self.clients.claim();
})()));
self.addEventListener("fetch",e=>{
 if(e.request.method!=="GET")return;
 const u=new URL(e.request.url);
 if(u.pathname.endsWith("/"))u.pathname+="index.html";
 u.search="";
 if(urls.includes(u.href))e.respondWith(caches.open(version).then(async cache=>await cache.match(u.href)||fetch(e.request)));
});
`,
);
