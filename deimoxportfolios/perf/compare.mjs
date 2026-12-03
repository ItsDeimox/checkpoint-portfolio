/** Median of runs per scenario: node perf/compare.mjs perf/results/before.json perf/results/after.json */
import {readFileSync} from 'node:fs';
const [a,b]=process.argv.slice(2).map(p=>JSON.parse(readFileSync(p,'utf8')));
const med=v=>{v=v.filter(x=>x!=null).sort((x,y)=>x-y);return v.length?v[Math.floor((v.length-1)/2)]:null;};
const group=r=>{const m={};for(const x of r.results)(m[x.scenario]??=[]).push(x);return m;};
const ga=group(a),gb=group(b);const f=x=>x==null?'—':String(Math.round(x*10)/10);
const rows=[];const row=(label,x,y,lowerBetter=true)=>{const d=x&&y!=null?Math.round((y-x)/x*100):null;rows.push(`| ${label} | ${f(x)} | ${f(y)} | ${d==null?'':(d>0?'+':'')+d+'%'} |`);};
for(const s of Object.keys(ga)){
 const A=ga[s],B=gb[s];if(!B)continue;rows.push(`| **${s}** (${A[0].viewport}, CPU ${A[0].cpuThrottle}×) | antes | depois | Δ |`);
 const fa=a=>A.map(a),fb=b=>B.map(b);
 row('3D pronto (ms)',med(fa(x=>x.readyMs)),med(fb(x=>x.readyMs)));
 row('Maior tarefa travando a página (ms)',med(fa(x=>x.boot.longestTaskMs)),med(fb(x=>x.boot.longestTaskMs)));
 row('Total Blocking Time, 8 s (ms)',med(fa(x=>x.boot.totalBlockingMs)),med(fb(x=>x.boot.totalBlockingMs)));
 row('Primeira pintura (ms)',med(fa(x=>x.boot.fcpMs)),med(fb(x=>x.boot.fcpMs)));
 rows.push(`| Canvas / MSAA | ${A[0].rendererAfter.width}×${A[0].rendererAfter.height} / ${A[0].rendererAfter.msaa}x | ${B[0].rendererAfter.width}×${B[0].rendererAfter.height} / ${B[0].rendererAfter.msaa}x (tier ${B[0].rendererAfter.tier}) | |`);
 for(const c of ['hero','cube','process']){
  const ca=A.map(x=>x.chapters.find(y=>y.chapter===c)),cb=B.map(x=>x.chapters.find(y=>y.chapter===c));
  row(`${c}: quadro p95 (ms)`,med(ca.map(x=>x.frameP95)),med(cb.map(x=>x.frameP95)));
  row(`${c}: FPS desenhado (mediana)`,med(ca.map(x=>x.drawnFps??x.fps)),med(cb.map(x=>x.drawnFps??x.fps)));
  row(`${c}: quadro mediano (ms)`,med(ca.map(x=>x.frameP50)),med(cb.map(x=>x.frameP50)));
  row(`${c}: quadros > 33 ms (%)`,med(ca.map(x=>x.jank33)),med(cb.map(x=>x.jank33)));
  row(`${c}: travadas > 50 ms (%)`,med(ca.map(x=>x.hitch50)),med(cb.map(x=>x.hitch50)));
  row(`${c}: CPU main thread por quadro (ms)`,med(ca.map(x=>x.cpuMsPerFrame)),med(cb.map(x=>x.cpuMsPerFrame)));
  row(`${c}: GPU por quadro (ms)`,med(ca.map(x=>x.gpuMsAvg)),med(cb.map(x=>x.gpuMsAvg)));
 }
}
console.log('| Métrica | Antes | Depois | Δ |\n|---|---|---|---|\n'+rows.join('\n'));
