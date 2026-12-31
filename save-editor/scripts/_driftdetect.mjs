import fs from 'node:fs'; import fsp from 'node:fs/promises'; import path from 'node:path'; import {spawn} from 'node:child_process'; import {setTimeout as sleep} from 'node:timers/promises';
const ROOT=path.resolve(import.meta.dirname,'..'), PORT=3097, SAMPLE='/mnt/d/Code/log-analysis/save/world';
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

const state=async()=>{
  const st=await page.evaluate(()=>{
    const se=document.scrollingElement;
    const stage=document.querySelector('.map-stage').getBoundingClientRect();
    const wrap=document.querySelector('.map-canvas-wrap').getBoundingClientRect();
    return {scrollY:+se.scrollTop.toFixed(1), pageH:se.scrollHeight, innerH:window.innerHeight,
            stageMidY:+(stage.y+stage.height/2).toFixed(1), wrapMidY:+(wrap.y+wrap.height/2).toFixed(1),
            transform:getComputedStyle(document.querySelector('.map-stage')).transform};
  });
  return st;
};
const tipAt=async(x,y)=>{await page.mouse.move(x,y);await sleep(350);const t=await page.locator('.jade').innerText().catch(()=>'');const m=/X (-?\d+).*Z (-?\d+)/.exec(t.replace(/\s+/g,' '));return m?`${m[1]},${m[2]}`:'?'};

const wb=await page.locator('.map-canvas-wrap').boundingBox();
const cx=wb.x+wb.width/2, cy=wb.y+wb.height/2;

// A) 在中心连续放大 5 次：中心的世界坐标必须纹丝不动，页面不能滚动
let prev=await state();
console.log('初始:',JSON.stringify(prev));
const center0=await tipAt(cx,cy);
for(let i=0;i<5;i++){await page.mouse.move(cx,cy);await page.mouse.wheel(0,-120);await sleep(500)}
const center1=await tipAt(cx,cy);
const after=await state();
console.log(`中心放大5次: 世界坐标 ${center0} -> ${center1} | scrollY ${prev.scrollY} -> ${after.scrollY} (pageH=${after.pageH}/${after.innerH})`);
console.log('  stage中点 vs wrap中点:',after.stageMidY,after.wrapMidY,'transform:',after.transform);

// B) 缩小（span 增长）路径：payload 重建，鼠标下的世界坐标也必须不动
await page.locator('.map-toolbar button',{hasText:'重置'}).click();await sleep(400);
const out0=await tipAt(cx,cy);
for(let i=0;i<6;i++){await page.mouse.move(cx,cy);await page.mouse.wheel(0,120);await sleep(600)}
const out1=await tipAt(cx,cy);
const stOut=await state();
console.log(`中心缩小6次: 世界坐标 ${out0} -> ${out1} | transform ${stOut.transform} | stageMid ${stOut.stageMidY} vs wrapMid ${stOut.wrapMidY}`);

// B2) 页面是否可滚动（放大后地图区被推高的证据）
const scrollable=await page.evaluate(()=>document.scrollingElement.scrollHeight-window.innerHeight);
console.log('页面可滚动余量:',scrollable,'px');

// C) 上半/下半对称性：同一缩放级别下，距中心等距的两点世界坐标差应对称（仅差缩放）
await page.locator('.map-toolbar button',{hasText:'重置'}).click();await sleep(400);
const topP=await tipAt(cx,cy-200), botP=await tipAt(cx,cy+200);
console.log('重置后 上点/下点 世界坐标:',topP,'/',botP);
await browser.close(); server.kill('SIGTERM'); process.exit(0);
