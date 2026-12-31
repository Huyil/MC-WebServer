import fs from 'node:fs'; import fsp from 'node:fs/promises'; import path from 'node:path'; import {spawn} from 'node:child_process'; import {setTimeout as sleep} from 'node:timers/promises';
const ROOT=path.resolve(import.meta.dirname,'..'), PORT=3098, SAMPLE='/mnt/d/Code/log-analysis/save/world';
const BASE=`http://127.0.0.1:${PORT}`;
const server=spawn(process.execPath,['--import','tsx','server/index.ts'],{cwd:ROOT,env:{...process.env,PORT:String(PORT),SAVE_EDITOR_ROOTS:path.dirname(SAMPLE)},stdio:['ignore','pipe','pipe']});
for(let i=0;i<60;i++){try{if((await fetch(`${BASE}/api/health`)).ok)break}catch{} await sleep(500)}
const {chromium}=await import('playwright-core'); const libDir=path.join(ROOT,'.cache/chromium-libs/usr/lib/x86_64-linux-gnu'); const env={...process.env}; if(fs.existsSync(libDir))env.LD_LIBRARY_PATH=`${libDir}:${env.LD_LIBRARY_PATH??''}`; env.FONTCONFIG_FILE=path.join(ROOT,'.cache/fonts.conf');
const exe=[`${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`,`${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`].find(p=>fs.existsSync(p));
const browser=await chromium.launch({headless:true,executablePath:exe,env,args:['--no-sandbox','--disable-gpu','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const page=await browser.newPage({viewport:{width:1600,height:1000}}); page.on('pageerror',e=>console.log('[err]',e.message));
await page.goto(BASE);
const level=await fsp.readFile(path.join(SAMPLE,'level.dat')); const region=await fsp.readFile(path.join(SAMPLE,'region','r.-1.0.mca'));
await page.evaluate(async ({level,region})=>{const root=await navigator.storage.getDirectory();const w=async(rel,b64)=>{const parts=rel.split('/');let d=root;for(const p of parts.slice(0,-1))d=await d.getDirectoryHandle(p,{create:true});const fh=await d.getFileHandle(parts.at(-1),{create:true});const bin=atob(b64);const u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);const wr=await fh.createWritable();await wr.write(u);await wr.close()};await w('world/level.dat',level);await w('world/region/r.-1.0.mca',region);await w('world/region/r.0.0.mca',region);await w('world/region/r.0.1.mca',region)},{level:level.toString('base64'),region:region.toString('base64')});
await page.evaluate(()=>window.__openLocalOpfs('mapdbg'));
await page.waitForSelector('.map-canvas',{timeout:120000}); await page.waitForFunction(()=>/\d+ 区块 ·/.test(document.querySelector('.map-toolbar')?.textContent??''),null,{timeout:120000}); await sleep(1500);

const geom=()=>page.evaluate(()=>{
  const wrap=document.querySelector('.map-canvas-wrap'); const stage=document.querySelector('.map-stage');
  const wr=wrap.getBoundingClientRect(); const sr=stage.getBoundingClientRect();
  const marginL=sr.x-wr.x, marginT=sr.y-wr.y, marginR=wr.right-sr.right, marginB=wr.bottom-sr.bottom;
  return {wrap:{x:+wr.x.toFixed(1),y:+wr.y.toFixed(1),w:+wr.width.toFixed(1),h:+wr.height.toFixed(1)},
          stage:{x:+sr.x.toFixed(1),y:+sr.y.toFixed(1),w:+sr.width.toFixed(1),h:+sr.height.toFixed(1)},
          margins:[+marginL.toFixed(1),+marginT.toFixed(1),+marginR.toFixed(1),+marginB.toFixed(1)],
          t:getComputedStyle(stage).transform, o:getComputedStyle(stage).transformOrigin};
});
console.log('toolbar:', (await page.locator('.map-toolbar').innerText()).replace(/\s+/g,' ').slice(0,140));
console.log('stages:', await page.locator('.map-stage').count());
console.log('BEFORE', JSON.stringify(await geom()));
// 找一个非空像素的世界点作为锚：直接用 wrap 内 70%/30% 的鼠标点
const wb=await page.locator('.map-canvas-wrap').boundingBox();
const mx=wb.x+wb.width*0.7, my=wb.y+wb.height*0.3;
const top=await page.evaluate(([x,y])=>{const el=document.elementFromPoint(x,y);return el?`${el.tagName}.${el.className}`:null},[mx,my]);
console.log('elementFromPoint:', top);
// ＋ 按钮是否能改变 zoom
const scale0=await page.locator('.map-scale').innerText().catch(()=>'');
await page.locator('.map-toolbar button', { hasText: '＋' }).click(); await sleep(500);
const t1=await page.locator('.map-stage').evaluate(el=>getComputedStyle(el).transform);
const scale1=await page.locator('.map-scale').innerText().catch(()=>'');
console.log('plus button:', scale0, '->', scale1, '|', t1);
await page.locator('.map-toolbar button', { hasText: '重置' }).click(); await sleep(500);
console.log('after reset:', await page.locator('.map-stage').evaluate(el=>getComputedStyle(el).transform));
await page.mouse.move(mx,my);
await page.mouse.wheel(0,-120);
await sleep(600);
console.log('AFTER ', JSON.stringify(await geom()));
// 验证：鼠标下的世界坐标是否不变 —— 用 hover tooltip 的 X/Z 对比
const tip1=(await page.locator('.jade').innerText().catch(()=>'')).replace(/\s+/g,' ');
await page.mouse.wheel(0,-120);
await sleep(600);
const tip2=(await page.locator('.jade').innerText().catch(()=>'')).replace(/\s+/g,' ');
console.log('tip after 1 wheel:', tip1.slice(0,80));
console.log('tip after 2 wheel:', tip2.slice(0,80));
await browser.close(); server.kill('SIGTERM'); process.exit(0);
