import fs from 'node:fs'; import fsp from 'node:fs/promises'; import path from 'node:path'; import {spawn} from 'node:child_process'; import {setTimeout as sleep} from 'node:timers/promises';
const ROOT='/mnt/d/Code/web-modpacks/save-editor', PORT=3098, SAMPLE='/mnt/d/Code/log-analysis/save/world';
const argUrl=process.argv.includes('--url')?process.argv[process.argv.indexOf('--url')+1]:null;
const BASE=argUrl??`http://127.0.0.1:${PORT}`;
const server=argUrl?null:spawn(process.execPath,['--import','tsx','server/index.ts'],{cwd:ROOT,env:{...process.env,PORT:String(PORT),SAVE_EDITOR_ROOTS:path.dirname(SAMPLE)},stdio:['ignore','pipe','pipe']});
if(server){server.stderr.on('data',d=>process.stderr.write(d)); for(let i=0;i<60;i++){try{if((await fetch(`${BASE}/api/health`)).ok)break}catch{} await sleep(500)}}
const {chromium}=await import('playwright-core'); const libDir=path.join(ROOT,'.cache/chromium-libs/usr/lib/x86_64-linux-gnu'); const env={...process.env}; if(fs.existsSync(libDir))env.LD_LIBRARY_PATH=`${libDir}:${env.LD_LIBRARY_PATH??''}`; env.FONTCONFIG_FILE=path.join(ROOT,'.cache/fonts.conf');
const exe=[`${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`,`${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`].find(p=>fs.existsSync(p));
const browser=await chromium.launch({headless:true,executablePath:exe,env,args:['--no-sandbox','--disable-gpu','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const page=await browser.newPage({viewport:{width:1600,height:1000}}); page.on('pageerror',e=>console.log('[err]',e.message)); page.on('console',m=>{if(m.type()==='error')console.log('[console]',m.text().slice(0,200))});
await page.goto(BASE);
const level=await fsp.readFile(path.join(SAMPLE,'level.dat')); const region=await fsp.readFile(path.join(SAMPLE,'region','r.-1.0.mca'));
await page.evaluate(async ({level,region})=>{const root=await navigator.storage.getDirectory();const w=async(rel,b64)=>{const parts=rel.split('/');let d=root;for(const p of parts.slice(0,-1))d=await d.getDirectoryHandle(p,{create:true});const fh=await d.getFileHandle(parts.at(-1),{create:true});const bin=atob(b64);const u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);const wr=await fh.createWritable();await wr.write(u);await wr.close()};await w('world/level.dat',level);await w('world/region/r.-1.0.mca',region);await w('world/region/r.0.0.mca',region);await w('world/region/r.0.1.mca',region)},{level:level.toString('base64'),region:region.toString('base64')});
await page.evaluate(()=>window.__openLocalOpfs('mapdbg'));
await page.waitForSelector('.map-canvas',{timeout:120000}); await page.waitForFunction(()=>/\d+ 区块 ·/.test(document.querySelector('.map-toolbar')?.textContent??''),null,{timeout:120000}); await sleep(1500);
console.log('toolbar:',(await page.locator('.map-toolbar').innerText()).replace(/\s+/g,' '));
await page.screenshot({path:'artifacts/debug-map-default.png'});
console.log('transform0:', await page.locator('.map-stage').evaluate(el=>getComputedStyle(el).transform));
for(let i=0;i<8;i++){ await page.locator('.map-toolbar button', { hasText: '＋' }).click(); await sleep(120); }
console.log('toolbar after +8:',(await page.locator('.map-toolbar').innerText()).replace(/\s+/g,' '));
console.log('transform1:', await page.locator('.map-stage').evaluate(el=>getComputedStyle(el).transform));
await page.screenshot({path:'artifacts/debug-map-zoom.png'});
const lit=await page.evaluate(()=>{const c=document.querySelector('.map-canvas');const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let l=0,t=0;for(let i=0;i<d.length;i+=4*97){t++;if(d[i]+d[i+1]+d[i+2]>90)l++}return {lit:l/t,w:c.width,h:c.height}});
console.log('lit',lit);
await page.locator('.map-toolbar button', { hasText: '重置' }).click(); await sleep(400);
const wrap=await page.locator('.map-canvas-wrap').boundingBox();
for(let i=0;i<40;i++){await page.mouse.move(wrap.x+wrap.width/2,wrap.y+wrap.height/2);await page.mouse.wheel(0,120);}
await sleep(600);
console.log('tiles attr:',await page.locator('.map-view').getAttribute('data-tiles'));
console.log('transform2:',await page.locator('.map-stage').evaluate(el=>getComputedStyle(el).transform));
console.log('toolbar2:',(await page.locator('.map-toolbar').innerText()).replace(/\s+/g,' ').slice(0,120));
await page.screenshot({path:'artifacts/debug-map-tiles.png'});
await page.screenshot({path:'artifacts/debug-map.png'});
await browser.close(); server?.kill('SIGTERM');
