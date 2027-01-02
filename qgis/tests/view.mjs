import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const {chromium}=await import(pathToFileURL(resolve(process.env.AMENONU_SDK||'../sdk','node_modules/playwright-core/index.mjs')));
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--enable-unsafe-swiftshader']});
try{
const page=await browser.newPage({viewport:{width:960,height:660}});
const errors=[];
page.on("pageerror",e=>{errors.push(e.message);console.error(e.message.slice(0,350))});
page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,300))});
page.on("request",r=>{if(/^http/.test(r.url()))errors.push(r.url())});
await page.goto(pathToFileURL(resolve(process.argv[2])).href);
await page.waitForFunction(()=>document.body.dataset.state,{},{timeout:12000});
assert.equal(await page.locator("body").getAttribute("data-state"),"ready",await page.locator("#status").textContent());
await page.waitForTimeout(800);
await page.screenshot({path:process.argv[2].replace(".html",".png")});
await page.mouse.click(589,330);
console.log(await page.locator("#summary").textContent(),await page.locator("#pick").textContent());
if(process.argv[2].endsWith("test.html")) assert.match(await page.locator("#pick").textContent(),/42/);
if(process.argv[2].endsWith("ribbon-demo.html")){
 assert.match(await page.locator("#metric").textContent(), /幅員 11 m · 厚み 1.8 m/);
 assert.equal(await page.locator("#performance").getAttribute("data-visible"),"4");
 await page.getByRole("button",{name:"直角道路（90°）"}).click();
 assert.match(await page.locator("#metric").textContent(), /幅員 12 m · 厚み 2 m/);
}else if(process.argv[2].endsWith("ribbon.html")){
 const tabs=page.locator("#layers button");
 assert.equal(await tabs.count(),3);
 for(const [i,mode] of ["地表相対高","絶対標高","頂点Z"].entries()){
   await tabs.nth(i).click();
   assert.ok((await page.locator("#grid").textContent()).includes(mode));
 }
 assert.match(await page.locator("#height").textContent(),/12 – 24 m/);
 assert.equal(await page.locator("#performance").getAttribute("data-visible"),"3");
 assert.ok(Number(await page.locator("#performance").getAttribute("data-bytes")) > 0);
}else assert.ok((await page.locator("#grid").textContent()).endsWith("10"));
if(process.argv[2].endsWith("multi.html")){
 const tabs=page.locator("#layers button"), checks=page.locator("#layers input");
 assert.equal(await tabs.count(),3);
 await tabs.nth(1).click();
 assert.match(await page.locator("#grid").textContent(),/正方形/);
 assert.equal(await page.locator("#meters").inputValue(),"180");
 assert.equal(await page.locator("#opacity").inputValue(),"70");
 await page.locator("#split").click();
  const gap=page.locator("#gap");
  assert.ok(await gap.isVisible());
  assert.equal(await gap.inputValue(),"28");
  await gap.press("Home");
  assert.equal(await page.locator("#gapValue").textContent(),"1%");
  await gap.press("End");
  assert.equal(await page.locator("#gapValue").textContent(),"60%");
 await page.waitForTimeout(500);
 await page.screenshot({path:process.argv[2].replace(".html","-split.png")});
 await page.locator("#palette").selectOption("forest");
 await page.locator("#meters").fill("210");
 await page.locator("#meters").press("Tab");
 await page.locator("#opacity").press("ArrowRight");
 await checks.nth(1).uncheck();
 await tabs.nth(2).click();
 assert.match(await page.locator("#grid").textContent(),/標準地域メッシュ/);
 assert.equal(await page.locator("#palette").inputValue(),"violet");
 assert.equal(await page.locator("#opacity").inputValue(),"85");
 await tabs.nth(1).click();
 assert.equal(await page.locator("#palette").inputValue(),"forest");
 assert.equal(await page.locator("#meters").inputValue(),"210");
 assert.equal(await page.locator("#opacity").inputValue(),"71");
 assert.equal(await checks.nth(1).isChecked(),false);
 await checks.nth(1).check();
 await page.locator("#overlay").click();
  assert.ok(await gap.isHidden());
  await page.locator("#split").click();
  assert.equal(await gap.inputValue(),"60");
  await page.locator("#overlay").click();
 console.log("three independent grids OK");
}
await page.locator("#reset").click();
assert.deepEqual(errors,[]);
}finally{await browser.close()}
