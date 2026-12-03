/**
 * Device tiering and a frame-time governor. Pure logic: no DOM access, so it is
 * unit-testable and safe inside the portable single-file bundle.
 *
 * Tiers only choose the starting point (pixel ratio cap, MSAA, optional bloom
 * passes). The governor then follows the real frame time on the device and
 * lowers / restores the render resolution; the static compatibility mode is the
 * last resort when even the lightest 3D configuration cannot stay usable.
 */
export const PERF_TIERS = Object.freeze({
 high:  {label:'ALTA', dprDesktop:1.65, dprMobile:1.35, msaa:true,  atmosphere:true},
 medium:{label:'MÉDIA',dprDesktop:1.25, dprMobile:1.25, msaa:true,  atmosphere:true},
 low:   {label:'LEVE', dprDesktop:1,    dprMobile:1,    msaa:false, atmosphere:false},
});

const SOFTWARE_GPU=/swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/i;
const WEAK_MOBILE_GPU=/mali-(4\d\d|t[6-8]\d\d|g(31|51|52|57))\b|adreno[^0-9]*(3\d\d|4\d\d|50\d|51\d|60\d|61\d)\b|powervr|sgx|videocore/i;
const INTEGRATED_GPU=/intel.*(hd|uhd) graphics|intel\(r\) (hd|uhd)/i;

/** Classify the device from cheap, synchronous signals. Missing signals never downgrade. */
export function detectPerformanceTier(env={}){
 const reasons=[];const cores=env.cores||0,memory=env.memory||0,gpu=String(env.gpu||'');
 if(gpu&&SOFTWARE_GPU.test(gpu))return {tier:'low',software:true,reasons:['software-gpu']};
 let tier='high';
 const lower=(t,why)=>{if(t==='low'||(t==='medium'&&tier==='high'))tier=t;reasons.push(why);};
 if(env.saveData)lower('low','save-data');
 if(memory&&memory<=3)lower('low','memory<=3GB');
 else if(memory&&memory<=4)lower('medium','memory<=4GB');
 if(cores&&cores<=2)lower('low','cores<=2');
 else if(cores&&cores<=4)lower('medium','cores<=4');
 if(gpu&&WEAK_MOBILE_GPU.test(gpu))lower('low','weak-mobile-gpu');
 else if(gpu&&INTEGRATED_GPU.test(gpu))lower('medium','integrated-gpu');
 if(env.touch&&env.mobile)lower('medium','touch-device');
 return {tier,software:false,reasons};
}

const percentile=(values,p)=>{const s=[...values].sort((a,b)=>a-b);return s[Math.min(s.length-1,Math.floor(p*(s.length-1)))];};

/**
 * Watches frame intervals (and the main-thread work inside each frame) and
 * proposes changes, cheapest-for-the-look first:
 * - GPU-bound (little work per frame, long intervals): render scale ×`step`
 *   per decision (two steps if very slow) down to `floor`.
 * - CPU-bound (work close to the budget) or already at the floor: lock to
 *   `lowCap` fps (stable 30 fps; same image, half the work).
 * Acting needs `slowWindows` consecutive slow windows; the caller also skips
 * frames during chapter transitions, so transient hitches never lock quality.
 * - Still unusable at 30 fps (median > `compatBudget` ms for `compatWindows`
 *   windows): recommend the static compatibility mode.
 * Recovers resolution after `upgradeWindows` fast windows (and unlocks the
 * frame cap when the work per frame is small), with exponential back-off
 * whenever a recovery had to be undone. The first `warmup` frames after start
 * (shader warm-up, texture uploads) are ignored.
 */
export class FrameGovernor{
 constructor({budget=21,fast=17.6,step=.82,floor=.5,window=40,cooldown=24,warmup=90,upgradeWindows=5,compatBudget=55,compatWindows=4,cpuShare=.7,lowCap=30,slowWindows=2,unlockShare=.6}={}){
  Object.assign(this,{budget,fast,step,floor,window,cooldown,upgradeWindows,compatBudget,compatWindows,cpuShare,lowCap,slowWindows,unlockShare});
  this.scale=1;this.cap=0;this.samples=[];this.work=[];this.skip=warmup;this.fastStreak=0;this.slowStreak=0;this.slowAtFloor=0;this.lastChange=null;this.changes=0;this.history=[];
 }
 /** Feed one frame: interval since the previous frame and main-thread work of this frame (ms). */
 sample(ms,work=0){
  if(!Number.isFinite(ms)||ms<=0||ms>250)return null;
  if(this.skip>0){this.skip--;return null;}
  this.samples.push(ms);this.work.push(Number.isFinite(work)?work:0);if(this.samples.length<this.window)return null;
  const median=percentile(this.samples,.5),p90=percentile(this.samples,.9),workMedian=percentile(this.work,.5),workP90=percentile(this.work,.9);this.samples=[];this.work=[];
  const budget=this.cap?1000/this.cap+5:this.budget,cpuBound=workMedian>this.cpuShare*this.budget;
  if(median>budget){
   this.fastStreak=0;
   // A single slow window (chapter change, GC, input burst) is not a trend.
   if(++this.slowStreak<this.slowWindows)return null;
   if(this.lastChange==='up')this.upgradeWindows=Math.min(40,this.upgradeWindows*2);
   if(!cpuBound&&this.scale>this.floor+1e-3){
    const factor=median>budget*2?this.step*this.step:this.step;
    return this.apply({scale:Math.max(this.floor,this.scale*factor)},'down',median);
   }
   if(!this.cap)return this.apply({cap:this.lowCap},'down',median);
   if(median>this.compatBudget&&++this.slowAtFloor>=this.compatWindows){this.history.push({compat:true,median});return {compat:true,median};}
   return null;
  }
  this.slowAtFloor=0;this.slowStreak=0;
  if(this.cap){
   // Unlock only when one frame of work fits comfortably in a 60 fps budget.
   if(workP90<this.budget*this.unlockShare){if(++this.fastStreak>=this.upgradeWindows*2){this.fastStreak=0;return this.apply({cap:0},'up',median);}}
   else this.fastStreak=0;
   return null;
  }
  if(p90<=this.fast&&this.scale<1){if(++this.fastStreak>=this.upgradeWindows){this.fastStreak=0;return this.apply({scale:Math.min(1,this.scale/this.step)},'up',median);}}
  else this.fastStreak=0;
  return null;
 }
 apply(change,direction,median){
  if('scale' in change)this.scale=change.scale=Math.round(change.scale*1000)/1000;
  if('cap' in change)this.cap=change.cap;
  this.lastChange=direction;this.changes++;this.skip=this.cooldown;this.samples=[];this.work=[];this.slowStreak=0;
  this.history.push({...change,direction,median:Math.round(median*10)/10});if(this.history.length>20)this.history.shift();
  return change;
 }
}
