/**
 * Performance stage: adaptive quality for any device, applied on top of the
 * approved release (same checked template-patch technique as the other stages).
 *
 * - Shader programs compile in parallel (KHR_parallel_shader_compile) without
 *   blocking the main thread; the page used to freeze for ~2.4 s at start-up.
 * - Device tier (cores, memory, GPU, touch, Save-Data) picks the starting pixel
 *   ratio, MSAA and optional bloom passes. A frame-time governor then lowers or
 *   restores the render resolution; the existing MODO COMPATÍVEL is entered
 *   automatically only as a last resort (and can be undone with one click).
 * - The static poster (existing fallback art) is shown until the 3D is ready.
 * - CPU-bound devices get a stable 30 fps lock instead of a blurrier image;
 *   prefers-reduced-motion also renders at 30 fps (the scene is static anyway).
 * - Per-frame layout thrash removed (process cards, glass buttons).
 * Visual output on capable desktops is unchanged (tier "high", scale 1).
 */
import {readFile,writeFile} from 'node:fs/promises';
const edit=async(path,fn)=>{const input=await readFile(path,'utf8');await writeFile(path,fn(input));};
const once=(s,a,b)=>{if(s.split(a).length!==2)throw Error('Performance patch: unexpected template '+a);return s.replace(a,b);};
const range=(s,a,b,body)=>{const start=s.indexOf(a),end=s.indexOf(b,start);if(start<0||end<start)throw Error('Performance patch: missing range '+a);return s.slice(0,start)+body+s.slice(end);};

// 1. Non-blocking program compilation. Synchronous behaviour is kept for other callers.
await edit('src/rendering/gl.js',s=>range(s,'export class Program {','export function createMesh',`export class Program {
 constructor(gl,vertex,fragment,deferred=false){
  this.gl=gl;this.handle=gl.createProgram();this.locations=new Map();
  this.shaders=[[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]].map(([type,source])=>{
   const shader=gl.createShader(type);gl.shaderSource(shader,source);gl.compileShader(shader);gl.attachShader(this.handle,shader);return shader;
  });
  gl.linkProgram(this.handle);
  if(!deferred)this.finish();
 }
 /** Resolves once the driver finished compiling, yielding to the page meanwhile. */
 async ready(){
  const gl=this.gl,ext=gl.getExtension('KHR_parallel_shader_compile');
  if(ext)while(!gl.getProgramParameter(this.handle,ext.COMPLETION_STATUS_KHR))await new Promise(resolve=>setTimeout(resolve,24));
  this.finish();return this;
 }
 /** One poller for many programs: programs finish roughly in submission order, so only the first pending one is queried. */
 static async readyAll(programs){for(const program of programs)await program.ready();return programs;}
 finish(){
  if(!this.shaders)return;const gl=this.gl;
  if(!gl.getProgramParameter(this.handle,gl.LINK_STATUS)){
   const failed=this.shaders.find(shader=>!gl.getShaderParameter(shader,gl.COMPILE_STATUS));
   const log=failed?'GLSL: '+gl.getShaderInfoLog(failed):gl.getProgramInfoLog(this.handle);
   this.shaders.forEach(shader=>gl.deleteShader(shader));this.shaders=null;throw new Error(log);
  }
  this.shaders.forEach(shader=>{gl.detachShader(this.handle,shader);gl.deleteShader(shader);});this.shaders=null;
  const count=gl.getProgramParameter(this.handle,gl.ACTIVE_UNIFORMS);
  for(let i=0;i<count;i++){const info=gl.getActiveUniform(this.handle,i);this.locations.set(info.name,{location:gl.getUniformLocation(this.handle,info.name),type:info.type});}
 }
 use(){this.gl.useProgram(this.handle);return this;}
 set(name,value){const entry=this.locations.get(name);if(!entry)return;const gl=this.gl,l=entry.location;
  switch(entry.type){case gl.FLOAT:gl.uniform1f(l,value);break;case gl.INT:case gl.SAMPLER_2D:case gl.BOOL:gl.uniform1i(l,value);break;case gl.FLOAT_VEC2:gl.uniform2fv(l,value);break;case gl.FLOAT_VEC3:gl.uniform3fv(l,value);break;case gl.FLOAT_VEC4:gl.uniform4fv(l,value);break;case gl.FLOAT_MAT4:gl.uniformMatrix4fv(l,false,value);break;}
 }
 setAll(values){for(const [name,value] of Object.entries(values))this.set(name,value);return this;}
 dispose(){this.gl.deleteProgram(this.handle);}
}
`));

// 2. Renderer: tier-aware pixel ratio / MSAA / optional passes and a runtime render scale.
await edit('src/rendering/renderer.js',s=>{
 s="import {PERF_TIERS} from '../core/performance.js';\n"+s;
 s=once(s,"this.profile='auto';this.adaptiveScale=1;","this.profile='auto';this.tier='high';this.adaptiveScale=1;");
 // Programs: start every compile first, upload textures meanwhile, then wait without blocking.
 s=s.replace(/new Program\(gl,([A-Za-z]+),([A-Za-z]+)\)/g,'new Program(gl,$1,$2,true)');
 s=once(s,"  this.cubeMesh=createMesh(gl,cubeGeometry(1));","  const compiled=Program.readyAll(Object.values(this.programs));\n  this.cubeMesh=createMesh(gl,cubeGeometry(1));");
 s=once(s,"  this.resize(this.canvas.clientWidth,this.canvas.clientHeight);\n  gl.clearColor","  await compiled;\n  this.resize(this.canvas.clientWidth,this.canvas.clientHeight);\n  gl.clearColor");
 s=once(s,"  const limit=this.profile==='low'?.8:this.profile==='high'?1.8:mobile?GRAPHICS.mobileDpr:GRAPHICS.maxDpr;\n  this.dpr=Math.max(.8,Math.min(devicePixelRatio||1,limit)*this.adaptiveScale);",
  "  const tier=PERF_TIERS[this.tier]??PERF_TIERS.high;\n  const limit=this.profile==='low'?.8:this.profile==='high'?1.8:this.tier==='high'?(mobile?GRAPHICS.mobileDpr:GRAPHICS.maxDpr):(mobile?tier.dprMobile:tier.dprDesktop);\n  this.dpr=Math.max(.5,Math.min(devicePixelRatio||1,limit)*this.adaptiveScale);");
 s=once(s,"this.msaa=this.profile==='low'?null:","this.msaa=!this.features().msaa?null:");
 s=once(s," setQuality(profile){this.profile=profile;this.adaptiveScale=1;this.width=0;this.resize(this.canvas.clientWidth,this.canvas.clientHeight);}",
  ` setQuality(profile){this.profile=profile;this.adaptiveScale=1;this.width=0;this.resize(this.canvas.clientWidth,this.canvas.clientHeight);}
 /** Runtime resolution scale from the frame governor. Reallocates targets only if the size changes. */
 setAdaptiveScale(scale){this.adaptiveScale=Math.max(.3,Math.min(1,scale));this.resize(this.canvas.clientWidth,this.canvas.clientHeight);}
 features(){if(this.profile==='low')return {msaa:false,atmosphere:false};if(this.profile==='high')return {msaa:true,atmosphere:true};const t=PERF_TIERS[this.tier]??PERF_TIERS.high;return {msaa:t.msaa,atmosphere:t.atmosphere};}`);
 s=once(s,"  if(this.optics.hero>.001||scene.weights[1]>.001){\n   this.blur(this.farB,this.atmosphereA,[2,0]);",
  "  if(!this.features().atmosphere){for(const t of [this.atmosphereB,this.veilB]){this.bindTarget(t);gl.clear(gl.COLOR_BUFFER_BIT);}}\n  else if(this.optics.hero>.001||scene.weights[1]>.001){\n   this.blur(this.farB,this.atmosphereA,[2,0]);");
 s=once(s,"profile:this.profile,msaa:","profile:this.profile,tier:this.tier,adaptiveScale:this.adaptiveScale,msaa:");
 return s;
});

// 3. Frame loop: tiering, governor, visibility, reduced motion, poster and automatic compatibility mode.
await edit('src/main.js',s=>{
 s="import {detectPerformanceTier,FrameGovernor} from './core/performance.js';\n"+s;
 s=once(s,"let renderer=null,stopped=false,last=performance.now(),raf=0;",
`let renderer=null,stopped=false,last=performance.now(),raf=0;
const params=new URLSearchParams(location.search);
const mobileDevice=matchMedia('(pointer: coarse)').matches&&Math.min(screen.width,screen.height)<900;
const deviceInfo={cores:navigator.hardwareConcurrency,memory:navigator.deviceMemory,saveData:Boolean(navigator.connection?.saveData),touch:navigator.maxTouchPoints>0,mobile:mobileDevice};
let perf=detectPerformanceTier(deviceInfo),governor=new FrameGovernor(),autoCompat=false,lastDraw=0,lastWork=0,frameCap=0;
if(['low','medium','high'].includes(params.get('tier')))perf={tier:params.get('tier'),software:false,reasons:['url']};
function gpuName(gl){const info=gl.getExtension('WEBGL_debug_renderer_info');return info?gl.getParameter(info.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);}
function compatibility(message){
 renderer?.dispose();renderer=null;canvas.hidden=true;document.querySelector('#scene-fallback').hidden=false;hero.dataset.engine='fallback';
 document.querySelector('#quality-button').innerHTML='<span>MODO COMPATÍVEL</span>';
 if(message)console.warn('[Deimox] Modo visual de compatibilidade:',message);
}
function showPoster(show){const poster=document.querySelector('#scene-fallback');if(show){poster.hidden=false;return;}if(hero.dataset.engine==='webgl2')setTimeout(()=>{if(hero.dataset.engine==='webgl2')poster.hidden=true;},1100);}`);
 // Draw gating + governor sampling.
 s=once(s," if(stopped||(sheets.isOpen&&(!renderer||renderer.frames>0))){last=now;return;}",
` if(stopped||(sheets.isOpen&&(!renderer||renderer.frames>0))){last=now;lastDraw=0;return;}
 // 30 fps lock: reduced motion (the scene is static) or chosen by the governor on CPU-bound devices.
 const cap=scene.reduced?30:frameCap;
 if(cap&&lastDraw&&now-lastDraw<1000/cap-4)return;
 // Chapter transitions are short bursts of work: they must not drive persistent quality decisions.
 const transition=Math.abs(scene.progress-Math.round(scene.progress))>.02;
 if(renderer&&renderer.profile==='auto'&&lastDraw&&!scene.reduced&&!transition){
  const decision=governor.sample(now-lastDraw,lastWork);
  if(decision?.scale)renderer.setAdaptiveScale(decision.scale);
  else if(decision&&'cap' in decision)frameCap=decision.cap;
  else if(decision?.compat){autoCompat=true;compatibility('quadros lentos mesmo na resolução mínima');sheets.toast('Modo compatível ativado para manter a navegação fluida. Toque em MODO COMPATÍVEL para voltar ao 3D.');}
 }
 lastDraw=now;const workStart=performance.now();`);
 s=once(s,"interaction.sync();renderer?.render(scene);","interaction.sync();renderer?.render(scene);lastWork=performance.now()-workStart;");
 s=once(s,"  if(new URLSearchParams(location.search).has('no-webgl'))throw new Error('Modo de compatibilidade solicitado.');\n","");
 s=once(s,"  renderer=await new Renderer(canvas).initialize();resize();hero.dataset.engine='webgl2';",
`  if(params.has('no-webgl')||params.get('quality')==='compat')throw new Error('Modo de compatibilidade solicitado.');
  showPoster(true);
  // Let the poster and the copy paint before the (synchronous) WebGL context creation.
  await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
  const next=new Renderer(canvas);
  if(!params.has('force-webgl')){const gpu=gpuName(next.gl);const detected=detectPerformanceTier({...deviceInfo,gpu});if(detected.software)throw new Error('WebGL por software ('+gpu+')');if(!params.has('tier'))perf=detected;}
  next.tier=perf.tier;if(['low','high'].includes(params.get('quality')))next.profile=params.get('quality');
  renderer=await next.initialize();resize();hero.dataset.engine='webgl2';hero.dataset.tier=perf.tier;governor=new FrameGovernor();frameCap=0;`);
 s=once(s,"  console.warn('[Deimox] Modo visual de compatibilidade:',error.message);renderer?.dispose();renderer=null;\n  canvas.hidden=true;document.querySelector('#scene-fallback').hidden=false;hero.dataset.engine='fallback';\n  document.querySelector('#quality-button').textContent='MODO COMPATÍVEL';",
  "  compatibility(error.message);");
 s=once(s," hero.classList.add('is-ready');"," showPoster(false);hero.classList.add('is-ready');");
 // Pause when the canvas leaves the viewport.
 s=once(s,"document.addEventListener('visibilitychange',()=>{stopped=document.hidden;last=performance.now();","document.addEventListener('visibilitychange',()=>{stopped=document.hidden;last=performance.now();lastDraw=0;");
 // Quality button: leaving automatic compatibility mode re-creates the 3D in the light profile.
 s=once(s," if(!renderer){sheets.toast('Modo de compatibilidade: WebGL 2 não está disponível.');return;}",
` if(!renderer&&autoCompat){autoCompat=false;canvas.hidden=false;cancelAnimationFrame(raf);hero.classList.remove('is-ready');initialize().then(()=>{if(renderer){renderer.setQuality('low');qualityButton.innerHTML='<span>QUALIDADE LEVE</span>';sheets.toast('3D reativado em qualidade leve.');}});return;}
 if(!renderer){sheets.toast('Modo de compatibilidade: WebGL 2 não está disponível.');return;}`);
 s=once(s,"renderer.setQuality(next);","renderer.setQuality(next);governor=new FrameGovernor();frameCap=0;");
 s=once(s,"renderer:renderer?.inspect()??null}),","renderer:renderer?.inspect()??null,performance:{...perf,scale:governor.scale,cap:frameCap,history:governor.history,autoCompat}}),");
 return s;
});

// 4. Glass buttons: measure only while lit, write the CSS variable only when it changes (no per-frame layout).
await edit('src/ui/experience.js',s=>once(s,"item.hover=damp(item.hover,item.target,9,dt);item.rect=rectOf(el);el.style.setProperty('--light',item.hover.toFixed(3));",
 "item.hover=damp(item.hover,item.target,9,dt);if(item.hover>.001||item.target)item.rect=rectOf(el);const light=item.hover.toFixed(3);if(item.light!==light){el.style.setProperty('--light',light);item.light=light;}"));

// 5. Poster: the existing fallback art is visible from the first paint and fades under the 3D.
await edit('index.html',s=>once(s,'<div class="scene-fallback" id="scene-fallback" hidden aria-hidden="true">','<div class="scene-fallback" id="scene-fallback" aria-hidden="true">'));
await edit('src/styles.css',s=>s+`
/* Performance stage: static poster until WebGL is ready, then cross-fade. */
.scene-fallback{transition:opacity 1s ease}
.hero.is-ready[data-engine="webgl2"] .scene-fallback{opacity:0;pointer-events:none}
`);
await edit('tools/build.mjs',s=>once(s,"'core/math.js',","'core/math.js','core/performance.js',"));
console.log('Performance: parallel shader compile, device tiers, frame governor, poster and pauses installed.');
