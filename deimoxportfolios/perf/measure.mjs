/**
 * Reproducible performance probe (no npm dependencies; Node 22+ built-in WebSocket).
 *
 *   node perf/measure.mjs --url http://127.0.0.1:5173/ --label before --out perf/results/before.json
 *
 * Launches a separate Chrome profile with GPU enabled, then for each scenario
 * (desktop 1920x1080, mobile 390x844@3x with CPU throttling) records:
 *  - time until the 3D scene is ready (.hero.is-ready) and the main-thread
 *    long tasks (total blocking time, longest task) during load;
 *  - FPS / frame time percentiles from a requestAnimationFrame probe for each
 *    chapter (hero, cube, process);
 *  - main-thread CPU busy % (CDP Performance.getMetrics TaskDuration);
 *  - GPU time per frame (EXT_disjoint_timer_query_webgl2 around the app frame).
 */
import {spawn,execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';

const args=process.argv.slice(2),opt=(n,f)=>{const i=args.indexOf('--'+n);return i<0?f:args[i+1];};
const URL_=opt('url','http://127.0.0.1:5173/'),LABEL=opt('label','run'),OUT=opt('out',null);
const CHROME=opt('chrome','C:/Program Files/Google/Chrome/Application/chrome.exe');
const PORT=Number(opt('port','9339')),RUNS=Number(opt('runs','2'));
const only=opt('only',null),PROFILE=args.includes('--profile'),PROFILE_CHAPTER=opt('profile-chapter',null),TRACE_CHAPTER=opt('trace-chapter',null);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

let chrome=null;
function launch(){
 const profile=mkdtempSync(join(tmpdir(),'deimox-perf-'));
 chrome=spawn(CHROME,[`--remote-debugging-port=${PORT}`,`--user-data-dir=${profile}`,'--headless=new','--enable-gpu','--ignore-gpu-blocklist','--use-angle=d3d11','--disable-gpu-shader-disk-cache','--no-first-run','--no-default-browser-check','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--window-size=1920,1080','about:blank'],{stdio:'ignore'});
 return new Promise(r=>setTimeout(r,300));
}
// Kill the whole Chrome tree (GPU/renderer children survive a plain kill on Windows).
function stop(){if(!chrome)return;try{if(process.platform==='win32')execFileSync('taskkill',['/PID',String(chrome.pid),'/T','/F'],{stdio:'ignore'});else chrome.kill();}catch{}chrome=null;}
process.on('exit',stop);

async function json(path){for(let i=0;i<100;i++){try{const r=await fetch(`http://127.0.0.1:${PORT}${path}`);if(r.ok)return r.json();}catch{}await sleep(150);}throw Error('Chrome DevTools did not start');}
class CDP{
 constructor(ws){this.ws=ws;this.id=0;this.pending=new Map();this.handlers=[];ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&this.pending.has(m.id)){const {res,rej}=this.pending.get(m.id);this.pending.delete(m.id);m.error?rej(Error(m.error.message)):res(m.result);}else this.handlers.forEach(h=>h(m));};}
 static async open(url){const ws=new WebSocket(url);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});return new CDP(ws);}
 send(method,params={},sessionId){const id=++this.id;const msg={id,method,params};if(sessionId)msg.sessionId=sessionId;this.ws.send(JSON.stringify(msg));return new Promise((res,rej)=>this.pending.set(id,{res,rej}));}
}

// Injected before any page script. Wraps rAF so the app's frame callback is bracketed by a GPU timer query.
const PROBE=`(()=>{
 const P=window.__PERF__={frames:[],drawn:[],gpu:[],longtasks:[],gl:null,recording:false,drew:false};
 for(const m of ['drawArrays','drawElements']){const f=WebGL2RenderingContext.prototype[m];WebGL2RenderingContext.prototype[m]=function(...a){if(this===P.gl)P.drew=true;return f.apply(this,a);};}
 try{new PerformanceObserver(l=>{for(const e of l.getEntries())P.longtasks.push([e.startTime,e.duration]);}).observe({type:'longtask',buffered:true});}catch{}
 const getContext=HTMLCanvasElement.prototype.getContext;
 HTMLCanvasElement.prototype.getContext=function(type,...rest){const ctx=getContext.call(this,type,...rest);if(type==='webgl2'&&this.id==='scene'&&ctx&&!P.gl){P.gl=ctx;P.timer=ctx.getExtension('EXT_disjoint_timer_query_webgl2');const dbg=ctx.getExtension('WEBGL_debug_renderer_info');P.gpuName=dbg?ctx.getParameter(dbg.UNMASKED_RENDERER_WEBGL):'?';}return ctx;};
 const raf=window.requestAnimationFrame.bind(window);P.raf=raf;const pending=[];
 window.requestAnimationFrame=cb=>raf(t=>{
  const gl=P.gl,ext=P.timer;let q=null;
  if(P.recording&&gl&&ext&&!P.active){q=gl.createQuery();gl.beginQuery(ext.TIME_ELAPSED_EXT,q);P.active=true;}
  P.drew=false;try{cb(t);}finally{if(P.recording&&P.drew)P.drawn.push(t);if(q){gl.endQuery(ext.TIME_ELAPSED_EXT);P.active=false;pending.push({q,drew:P.drew});}
   if(gl&&ext)for(let i=pending.length-1;i>=0;i--){const {q:p,drew}=pending[i];if(gl.getQueryParameter(p,gl.QUERY_RESULT_AVAILABLE)){if(drew&&!gl.getParameter(ext.GPU_DISJOINT_EXT))P.gpu.push(gl.getQueryParameter(p,gl.QUERY_RESULT)/1e6);gl.deleteQuery(p);pending.splice(i,1);}}}
 });
 P.start=()=>{P.frames=[];P.drawn=[];P.gpu=[];P.recording=true;let last=0;const tick=t=>{if(!P.recording)return;if(last)P.frames.push(t-last);last=t;raf(tick);};raf(tick);};
 P.stop=()=>{P.recording=false;const d=P.drawn;return {ticks:P.frames.length,frames:d.slice(1).map((t,i)=>t-d[i]),gpu:P.gpu.slice()};};
})();`;

const pct=(a,p)=>{if(!a.length)return null;const s=[...a].sort((x,y)=>x-y);return s[Math.min(s.length-1,Math.floor(p*(s.length-1)))];};
const avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
const r1=x=>x==null?null:Math.round(x*10)/10;

const SCENARIOS=[
 {name:'desktop',width:1920,height:1080,dpr:1,mobile:false,cpu:1},
 {name:'mobile-4x',width:390,height:844,dpr:3,mobile:true,cpu:4},
 {name:'mobile-6x',width:390,height:844,dpr:3,mobile:true,cpu:6},
].filter(s=>!only||only.split(',').includes(s.name));

async function scenario(cdp,s){
 const {browserContextId}=await cdp.send('Target.createBrowserContext');
 const {targetId}=await cdp.send('Target.createTarget',{url:'about:blank',browserContextId});
 const {sessionId}=await cdp.send('Target.attachToTarget',{targetId,flatten:true});
 const send=(m,p)=>cdp.send(m,p,sessionId);
 await send('Page.enable');await send('Runtime.enable');await send('Performance.enable');
 await send('Emulation.setDeviceMetricsOverride',{width:s.width,height:s.height,deviceScaleFactor:s.dpr,mobile:s.mobile});
 if(s.mobile){await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});await send('Emulation.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Linux; Android 11; Moto G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',platform:'Linux armv8l'});
  // "Android simples": 8 slow cores, 3 GB RAM. The GPU stays the host GPU (CDP cannot throttle it).
  await send('Emulation.setHardwareConcurrencyOverride',{hardwareConcurrency:8}).catch(()=>{});
  await send('Page.addScriptToEvaluateOnNewDocument',{source:"Object.defineProperty(Navigator.prototype,'deviceMemory',{get:()=>3,configurable:true});"});}
 await send('Emulation.setCPUThrottlingRate',{rate:s.cpu});
 await send('Page.addScriptToEvaluateOnNewDocument',{source:PROBE});
 const evaluate=async expr=>(await send('Runtime.evaluate',{expression:expr,awaitPromise:true,returnByValue:true})).result.value;
 if(PROFILE){await send('Profiler.enable');await send('Profiler.setSamplingInterval',{interval:200});await send('Profiler.start');}
 const t0=Date.now();
 await send('Page.navigate',{url:URL_+(URL_.includes('?')?'&':'?')+'debug'});
 let ready=null;
 for(let i=0;i<600;i++){const v=await evaluate(`(()=>{const h=document.querySelector('.hero');return h&&h.classList.contains('is-ready')?performance.now():0})()`).catch(()=>0);if(v){ready=v;break;}await sleep(50);}
 // Let the start-up settle (8 s after navigation and at least 3 s after the scene is ready).
 await sleep(Math.max(0,8000-(Date.now()-t0)));await sleep(3000);
 const boot=await evaluate(`(()=>{const P=__PERF__;const lt=P.longtasks.filter(([s])=>s<8000);const nav=performance.getEntriesByType('navigation')[0];const fcp=performance.getEntriesByName('first-contentful-paint')[0];return {longTasks:lt.length,totalBlockingMs:lt.reduce((a,[,d])=>a+Math.max(0,d-50),0),longestTaskMs:lt.reduce((a,[,d])=>Math.max(a,d),0),topTasks:[...lt].sort((a,b)=>b[1]-a[1]).slice(0,4).map(([s,d])=>[Math.round(s),Math.round(d)]),domContentLoadedMs:nav?.domContentLoadedEventEnd,fcpMs:fcp?.startTime??null,gpuName:P.gpuName,timer:!!P.timer,engine:document.querySelector('.hero').dataset.engine,tier:window.__DEIMOX_DEBUG__?.inspect().renderer?.tier??null}})()`);
 if(PROFILE){const {profile}=await send('Profiler.stop');const self=new Map(),byId=new Map(profile.nodes.map(n=>[n.id,n]));const dt=profile.timeDeltas;
  profile.samples.forEach((id,i)=>{const n=byId.get(id),f=n.callFrame,k=`${f.functionName||'(anon)'} ${f.url.split('/').slice(-2).join('/')}:${f.lineNumber}`;self.set(k,(self.get(k)||0)+(dt[i]||0)/1000);});
  console.error([...self].sort((a,b)=>b[1]-a[1]).slice(0,18).map(([k,v])=>v.toFixed(0).padStart(6)+' ms  '+k).join(String.fromCharCode(10)));}
 const chapters=[];
 for(const [i,name] of ['hero','cube','process'].entries()){
  if(i>0){await evaluate(`document.querySelector('.main-nav [data-chapter="${i}"]')?.click()`);await sleep(2500);}
  const m0=await send('Performance.getMetrics');const w0=Date.now();
  if(PROFILE_CHAPTER===name){await send('Profiler.enable');await send('Profiler.setSamplingInterval',{interval:200});await send('Profiler.start');}
  let traceEvents=[],traceDone=null;
  if(TRACE_CHAPTER===name){cdp.handlers.push(m=>{if(m.method==='Tracing.dataCollected')traceEvents.push(...m.params.value);if(m.method==='Tracing.tracingComplete')traceDone?.();});await send('Tracing.start',{categories:'devtools.timeline,disabled-by-default-devtools.timeline',transferMode:'ReportEvents'});}
  await evaluate('__PERF__.start()');await sleep(5000);
  if(TRACE_CHAPTER===name){await new Promise(r=>{traceDone=r;send('Tracing.end');});const main=traceEvents.filter(e=>e.ph==='X'&&e.dur);const agg=new Map();for(const e of main)agg.set(e.name,(agg.get(e.name)||0)+e.dur/1000);
   console.error([...agg].sort((a,b)=>b[1]-a[1]).slice(0,16).map(([k,v])=>v.toFixed(0).padStart(7)+' ms  '+k).join(String.fromCharCode(10)));}
  if(PROFILE_CHAPTER===name){const {profile}=await send('Profiler.stop');const self=new Map(),byId=new Map(profile.nodes.map(n=>[n.id,n]));const dt=profile.timeDeltas;
   profile.samples.forEach((id,i)=>{const n=byId.get(id),f=n.callFrame,k=`${f.functionName||'(anon)'} ${f.url.split('/').slice(-2).join('/')}:${f.lineNumber}`;self.set(k,(self.get(k)||0)+(dt[i]||0)/1000);});
   console.error([...self].sort((a,b)=>b[1]-a[1]).slice(0,22).map(([k,v])=>v.toFixed(0).padStart(6)+' ms  '+k).join(String.fromCharCode(10)));}
  const res=await evaluate('__PERF__.stop()');const m1=await send('Performance.getMetrics');const wall=Date.now()-w0;
  const metric=(m,n)=>m.metrics.find(x=>x.name===n)?.value??0;
  const busyMs=(metric(m1,'TaskDuration')-metric(m0,'TaskDuration'))*1000,busy=busyMs/wall;
  const f=res.frames.filter(x=>x<1000);
  chapters.push({chapter:name,fps:r1(1000/avg(f)),frameP50:r1(pct(f,.5)),frameP95:r1(pct(f,.95)),jank33:r1(100*f.filter(x=>x>34).length/Math.max(1,f.length)),hitch50:r1(100*f.filter(x=>x>50).length/Math.max(1,f.length)),drawnFps:r1(1000/avg(f)),cpuBusyPct:r1(100*busy),cpuMsPerFrame:r1(busyMs/Math.max(1,res.frames.length)),gpuMsAvg:r1(avg(res.gpu)),gpuMsP95:r1(pct(res.gpu,.95))});
 }
 const dbg=await evaluate(`(()=>{const i=window.__DEIMOX_DEBUG__?.inspect();return i?{renderer:i.renderer,performance:i.performance??null}:null})()`),after=dbg?.renderer;const engineAfter=await evaluate(`document.querySelector('.hero').dataset.engine`);
 await cdp.send('Target.disposeBrowserContext',{browserContextId});
 return {scenario:s.name,viewport:`${s.width}x${s.height}@${s.dpr}x`,cpuThrottle:s.cpu,readyMs:r1(ready),boot:{...boot,totalBlockingMs:r1(boot.totalBlockingMs),longestTaskMs:r1(boot.longestTaskMs),domContentLoadedMs:r1(boot.domContentLoadedMs),fcpMs:r1(boot.fcpMs)},chapters,performance:dbg?.performance??null,engine:engineAfter,rendererAfter:after&&{width:after.width,height:after.height,dpr:after.dpr,msaa:after.msaa,profile:after.profile,tier:after.tier??null,adaptiveScale:after.adaptiveScale??null}};
}

// A fresh Chrome per run: every measurement is a first visit (no shader cache in memory or on disk).
const results=[];
for(const s of SCENARIOS)for(let run=0;run<RUNS;run++){
 let info=null;for(let attempt=0;attempt<3&&!info;attempt++){await launch();info=await json('/json/version').catch(()=>{stop();return null;});}
 if(!info)throw Error('Chrome DevTools did not start');
 const cdp=await CDP.open(info.webSocketDebuggerUrl);
 const r=await scenario(cdp,s);r.run=run+1;results.push(r);console.log(JSON.stringify(r));
 cdp.ws.close();stop();await sleep(800);
 if(OUT){mkdirSync(dirname(OUT),{recursive:true});writeFileSync(OUT,JSON.stringify({label:LABEL,url:URL_,date:new Date().toISOString(),results},null,2)+String.fromCharCode(10));}
}
const report={label:LABEL,url:URL_,date:new Date().toISOString(),results};
if(OUT){mkdirSync(dirname(OUT),{recursive:true});writeFileSync(OUT,JSON.stringify(report,null,2)+'\n');}
process.exit(0);
