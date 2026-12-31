import fs from 'node:fs'; import fsp from 'node:fs/promises'; import path from 'node:path'; import {spawn} from 'node:child_process'; import {setTimeout as sleep} from 'node:timers/promises';
const ROOT=path.resolve(import.meta.dirname,'..'), PORT=3099, SAMPLE='/mnt/d/Code/log-analysis/save/world';
const BASE=`http://127.0.0.1:${PORT}`;
const server=spawn(process.execPath,['--import','tsx','server/index.ts'],{cwd:ROOT,env:{...process.env,PORT:String(PORT),SAVE_EDITOR_ROOTS:path.dirname(SAMPLE)},stdio:['ignore','pipe','pipe']});
for(let i=0;i<60;i++){try{if((await fetch(`${BASE}/api/health`)).ok)break}catch{} await sleep(500)}
const {chromium}=await import('playwright-core'); const libDir=path.join(ROOT,'.cache/chromium-libs/usr/lib/x86_64-linux-gnu'); const env={...process.env}; if(fs.existsSync(libDir))env.LD_LIBRARY_PATH=`${libDir}:${env.LD_LIBRARY_PATH??''}`; env.FONTCONFIG_FILE=path.join(ROOT,'.cache/fonts.conf');
const exe=[`${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`,`${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`].find(p=>fs.existsSync(p));
const browser=await chromium.launch({headless:true,executablePath:exe,env,args:['--no-sandbox','--disable-gpu','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const page=await browser.newPage({viewport:{width:1600,height:1000}});
await page.goto(BASE);
const level=await fsp.readFile(path.join(SAMPLE,'level.dat')); const region=await fsp.readFile(path.join(SAMPLE,'region','r.-1.0.mca'));
await page.evaluate(async ({level,region})=>{const root=await navigator.storage.getDirectory();const w=async(rel,b64)=>{const parts=rel.split('/');let d=root;for(const p of parts.slice(0,-1))d=await d.getDirectoryHandle(p,{create:true});const fh=await d.getFileHandle(parts.at(-1),{create:true});const bin=atob(b64);const u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);const wr=await fh.createWritable();await wr.write(u);await wr.close()};await w('world/level.dat',level);await w('world/region/r.-1.0.mca',region);await w('world/region/r.0.0.mca',region);await w('world/region/r.0.1.mca',region)},{level:level.toString('base64'),region:region.toString('base64')});
await page.evaluate(()=>window.__openLocalOpfs('mapdbg'));
await page.waitForSelector('.map-canvas',{timeout:120000});
await page.waitForFunction(()=>/\d+ 区块 ·/.test(document.querySelector('.map-toolbar')?.textContent??''),null,{timeout:120000});
await sleep(1500);
// 验证 detail 层的定位：它必须和 wrap 完全重合
const layerAlign=await page.evaluate(()=>{
  const wrap=document.querySelector('.map-canvas-wrap').getBoundingClientRect();
  const detail=document.querySelector('.map-detail').getBoundingClientRect();
  return {wrap:{x:wrap.x,y:wrap.y,w:wrap.width,h:wrap.height},detail:{x:detail.x,y:detail.y,w:detail.width,h:detail.height},same:Math.abs(wrap.x-detail.x)<2.5&&Math.abs(wrap.y-detail.y)<2.5&&Math.abs(wrap.width-detail.width)<3&&Math.abs(wrap.height-detail.height)<3};
});
console.log('detail layer aligned to wrap:', layerAlign.same, JSON.stringify(layerAlign));
// 鼠标锚定：连续放大，鼠标下的世界坐标必须不变
const wb=await page.locator('.map-canvas-wrap').boundingBox();
const mx=wb.x+wb.width*0.7,my=wb.y+wb.height*0.3;
await page.mouse.move(mx,my); await sleep(600);
const readTip=()=>page.locator('.jade').innerText().catch(()=>'');
await page.mouse.move(mx,my); await sleep(300);
const t1=(await readTip()).replace(/\s+/g,' ');
await page.mouse.wheel(0,-120); await sleep(700);
const t2=(await readTip()).replace(/\s+/g,' ');
await page.mouse.wheel(0,-120); await sleep(700);
const t3=(await readTip()).replace(/\s+/g,' ');
await page.screenshot({path:'artifacts/zoom-anchor-check.png'});
const coord=t=>{const m=/X (-?\d+).*Z (-?\d+)/.exec(t);return m?`${m[1]},${m[2]}`:null};
console.log('hover coords across zoom:', coord(t1),'->',coord(t2),'->',coord(t3));
console.log('ANCHORED:', coord(t1)&&coord(t1)===coord(t2)&&coord(t2)===coord(t3));
await browser.close(); server.kill('SIGTERM'); process.exit(0);
