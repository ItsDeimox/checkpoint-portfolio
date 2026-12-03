import test from 'node:test';
import assert from 'node:assert/strict';
import {detectPerformanceTier,FrameGovernor,PERF_TIERS} from '../src/core/performance.js';

test('capable desktop stays on the high tier (visual unchanged)',()=>{
 const r=detectPerformanceTier({cores:16,memory:8,gpu:'ANGLE (NVIDIA GeForce RTX 2060 Direct3D11)',touch:false,mobile:false});
 assert.equal(r.tier,'high');assert.equal(r.software,false);
});
test('missing signals never downgrade',()=>assert.equal(detectPerformanceTier({}).tier,'high'));
test('simple Android phone is classified low',()=>{
 assert.equal(detectPerformanceTier({cores:8,memory:3,gpu:'Mali-G52',touch:true,mobile:true}).tier,'low');
 assert.equal(detectPerformanceTier({cores:8,memory:4,gpu:'Adreno (TM) 610',touch:true,mobile:true}).tier,'low');
});
test('mid phone and integrated laptop are medium',()=>{
 assert.equal(detectPerformanceTier({cores:8,memory:8,gpu:'Adreno (TM) 730',touch:true,mobile:true}).tier,'medium');
 assert.equal(detectPerformanceTier({cores:4,memory:8,gpu:'Intel(R) UHD Graphics 620'}).tier,'medium');
});
test('software rasterizer is flagged for compatibility mode',()=>{
 const r=detectPerformanceTier({gpu:'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))'});assert.ok(r.software);
});
test('Save-Data forces the light tier',()=>assert.equal(detectPerformanceTier({cores:16,memory:8,saveData:true}).tier,'low'));
test('tier table: light tier drops MSAA and atmosphere passes',()=>{assert.equal(PERF_TIERS.low.msaa,false);assert.equal(PERF_TIERS.low.atmosphere,false);assert.equal(PERF_TIERS.high.dprDesktop,1.65);});

const feed=(g,ms,n,work=2)=>{const out=[];for(let i=0;i<n;i++){const r=g.sample(ms,work);if(r)out.push(r);}return out;};
test('governor keeps full scale at 60 fps',()=>{const g=new FrameGovernor();assert.deepEqual(feed(g,16.7,2000),[]);assert.equal(g.scale,1);assert.equal(g.cap,0);});
test('governor ignores the warm-up frames after start',()=>{const g=new FrameGovernor();assert.deepEqual(feed(g,80,89),[]);assert.equal(g.scale,1);});
test('GPU-bound: resolution goes down first, then the 30 fps lock',()=>{
 const g=new FrameGovernor();const out=feed(g,30,3000,3);assert.ok(out[0].scale<1,'first step lowers resolution');assert.equal(g.scale,g.floor);
 assert.ok(out.some(r=>r.cap===30),'locks to 30 fps once at the floor');
});
test('CPU-bound: locks to 30 fps without blurring the image',()=>{
 const g=new FrameGovernor();const out=feed(g,26,1000,20);assert.deepEqual(out[0],{cap:30});assert.equal(g.scale,1);
});
test('compatibility only when even 30 fps at the floor is unusable',()=>{
 const g=new FrameGovernor();const out=feed(g,90,6000,10);assert.equal(g.scale,g.floor);assert.equal(g.cap,30);assert.ok(out.some(r=>r.compat));
 const h=new FrameGovernor();assert.ok(!feed(h,40,6000,10).some(r=>r.compat),'40 ms frames degrade but keep 3D');
});
test('governor restores resolution when the device recovers, with back-off on oscillation',()=>{
 const g=new FrameGovernor();feed(g,30,300,3);const low=g.scale;assert.ok(low<1);
 feed(g,16.7,3000);assert.ok(g.scale>low);
 const before=g.upgradeWindows;feed(g,30,200,3);assert.ok(g.upgradeWindows>=before);
});
test('30 fps lock is released when the work per frame becomes small',()=>{
 const g=new FrameGovernor();feed(g,26,400,20);assert.equal(g.cap,30);assert.ok(feed(g,33.3,3000,3).some(r=>r.cap===0));
});
test('governor ignores pauses and invalid samples',()=>{const g=new FrameGovernor();assert.deepEqual(feed(g,5000,500),[]);assert.equal(g.sample(NaN),null);assert.equal(g.scale,1);});
test('a single slow window (chapter change, GC) does not change quality',()=>{
 const g=new FrameGovernor();feed(g,16.7,90);assert.deepEqual(feed(g,45,40,20),[]);assert.deepEqual(feed(g,16.7,400),[]);assert.equal(g.scale,1);assert.equal(g.cap,0);
});
