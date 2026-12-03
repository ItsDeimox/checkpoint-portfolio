# Performance stage (performance-r1)

Goal: the 3D showcase must stay fluid on any device, including simple Android phones, without changing the approved look on capable desktops.

## What changed

All changes are applied by `release/performance.mjs` on top of the approved release (same checked template-patch technique as `process-stage4.mjs` / `modal-material.mjs`). The pure logic lives in `src/core/performance.js` and is covered by `tests/performance.test.mjs`.

| Area | Before | After |
| --- | --- | --- |
| Shader start-up | 18 programs compiled and checked synchronously: on a first visit (no shader cache) the main thread froze for 2–4.7 s | `KHR_parallel_shader_compile`: every compile starts at once, textures upload meanwhile, and one poller checks the completion flag every 24 ms, so the main thread stays free. Without the extension, behaviour is unchanged |
| First paint | Black screen + "PREPARANDO A EXPERIÊNCIA" until WebGL is ready | The existing fallback art is the poster from the first paint and cross-fades under the 3D (1 s). The WebGL context is created after the first paint |
| Device tier | One profile for everybody (desktop/mobile only by viewport) | `high` / `medium` / `low` from `hardwareConcurrency`, `deviceMemory`, Save-Data, touch, GPU string. `high` = original settings |
| Light tier (`low`) | — | DPR cap 1.0, no MSAA, skips the two widest bloom passes (atmosphere/veil) |
| Frame governor | `adaptiveScale` existed but was never changed; DPR floor 0.8 | Median frame interval and main-thread work over 40 frames (first 90 frames ignored). GPU-bound and above 21 ms: render scale ×0.82 (two steps if > 42 ms), floor 0.5. CPU-bound (work > 70 % of the budget) or at the floor: stable 30 fps lock (same image, half the work). Resolution / 60 fps restored when the device recovers, with back-off against oscillation |
| MODO COMPATÍVEL | Only when WebGL2 failed or `?no-webgl` | Also automatic for software rasterizers (SwiftShader/llvmpipe) and, as a last resort, when frames stay > 55 ms at the minimum scale with the 30 fps lock. One click on the button brings the 3D back in the light profile |
| Per-frame DOM work | Process cards wrote styles then read `getBoundingClientRect()` per card on every frame (forced synchronous layout, even on the first chapter: ~1 s of CPU in 8 s at 6× throttling); glass buttons likewise | Nothing while the chapter is hidden and at rest; writes batched before reads and skipped when unchanged |
| Pauses | Hidden tab, open sheet | Unchanged (the hero is `position:fixed`, so it never leaves the viewport) |
| Reduced motion | Scene static, still 60+ fps | Rendered at 30 fps |

Manual overrides for testing: `?tier=low|medium|high`, `?quality=low|high|compat`, `?force-webgl` (skip software-GPU check), `?debug` (exposes `__DEIMOX_DEBUG__.inspect().performance`: tier, reasons, scale, fps cap, governor history).

## Measuring

```sh
npm run build
node tools/server.mjs --dir dist --port 5173
node perf/measure.mjs --url http://127.0.0.1:5173/ --label after --out perf/results/after.json
```

`perf/measure.mjs` launches a separate headless Chrome (GPU on, shader disk cache off so every run is a first visit) and records for desktop 1920×1080 and an emulated simple Android (390×844 @3x, 8 cores, 3 GB, CPU throttled 4× and 6×): time to ready, long tasks / total blocking time during the first 8 s, and per chapter (hero, cube, process; 5 s each, measured 3 s after the scene is ready) the distribution of intervals between frames the app actually drew, main-thread CPU and GPU time per frame (`EXT_disjoint_timer_query_webgl2`). `node perf/compare.mjs perf/results/before.json perf/results/after.json` prints the median table. `--profile`, `--profile-chapter <name>` and `--trace-chapter <name>` print CPU-profile / trace breakdowns.

Limitation: CDP throttles the CPU only. The emulated phone still renders with the host GPU, so GPU-bound gains on a real phone show up here as fewer shaded pixels / lower GPU ms, not as FPS. Headless Chrome is not vsync-capped (≈180 fps), so compare ms per frame rather than raw FPS.

Cold-start note: in every run Chrome is freshly launched, so `getContext('webgl2')` also pays for GPU-process start-up (≈1.3–2 s on desktop, before and after). In normal browsing that process already exists.

## Results (median of 3 cold runs, RTX 2060 host)

| Métrica | Antes | Depois | Δ |
|---|---|---|---|
| **desktop** (1920x1080@1x, CPU 1×) | antes | depois | Δ |
| 3D pronto (ms) | 4020.7 | 3612.7 | -10% |
| Maior tarefa travando a página (ms) | 2159 | 1643 | -24% |
| Total Blocking Time, 8 s (ms) | 3153 | 1603 | -49% |
| Primeira pintura (ms) | 1656 | 1896 | +14% |
| Canvas / MSAA | 1910×1080 / 4x | 1910×1080 / 4x (tier high) | |
| hero: quadro p95 (ms) | 5.7 | 5.7 | 0% |
| hero: FPS desenhado (mediana) | 180 | 179.8 | 0% |
| hero: quadro mediano (ms) | 5.6 | 5.6 | 0% |
| hero: quadros > 33 ms (%) | 0 | 0 |  |
| hero: travadas > 50 ms (%) | 0 | 0 |  |
| hero: CPU main thread por quadro (ms) | 1.3 | 1.3 | 0% |
| hero: GPU por quadro (ms) | 2.8 | 2.8 | 0% |
| cube: quadro p95 (ms) | 5.8 | 5.7 | -2% |
| cube: FPS desenhado (mediana) | 173.9 | 166 | -5% |
| cube: quadro mediano (ms) | 5.6 | 5.6 | 0% |
| cube: quadros > 33 ms (%) | 0 | 0 |  |
| cube: travadas > 50 ms (%) | 0 | 0 |  |
| cube: CPU main thread por quadro (ms) | 3.6 | 3.5 | -3% |
| cube: GPU por quadro (ms) | 3.9 | 4.5 | +15% |
| process: quadro p95 (ms) | 5.7 | 5.7 | 0% |
| process: FPS desenhado (mediana) | 180 | 179.8 | 0% |
| process: quadro mediano (ms) | 5.6 | 5.6 | 0% |
| process: quadros > 33 ms (%) | 0 | 0 |  |
| process: travadas > 50 ms (%) | 0 | 0 |  |
| process: CPU main thread por quadro (ms) | 1.8 | 1.6 | -11% |
| process: GPU por quadro (ms) | 3.9 | 3.7 | -5% |
| **mobile-4x** (390x844@3x, CPU 4×) | antes | depois | Δ |
| 3D pronto (ms) | 6448.7 | 4495.9 | -30% |
| Maior tarefa travando a página (ms) | 1999 | 790 | -60% |
| Total Blocking Time, 8 s (ms) | 3754 | 2419 | -36% |
| Primeira pintura (ms) | 1268 | 1160 | -9% |
| Canvas / MSAA | 527×1139 / 2x | 390×844 / 0x (tier low) | |
| hero: quadro p95 (ms) | 22.3 | 22.3 | 0% |
| hero: FPS desenhado (mediana) | 100.5 | 90.5 | -10% |
| hero: quadro mediano (ms) | 5.6 | 11 | +96% |
| hero: quadros > 33 ms (%) | 1 | 0.9 | -10% |
| hero: travadas > 50 ms (%) | 0.4 | 0 | -100% |
| hero: CPU main thread por quadro (ms) | 9.2 | 10.4 | +13% |
| hero: GPU por quadro (ms) | 0.7 | 0.4 | -43% |
| cube: quadro p95 (ms) | 27.8 | 27.8 | 0% |
| cube: FPS desenhado (mediana) | 81.3 | 87 | +7% |
| cube: quadro mediano (ms) | 11.1 | 11.1 | 0% |
| cube: quadros > 33 ms (%) | 2.2 | 0.9 | -59% |
| cube: travadas > 50 ms (%) | 0.7 | 0.2 | -71% |
| cube: CPU main thread por quadro (ms) | 11.8 | 10.5 | -11% |
| cube: GPU por quadro (ms) | 3.5 | 3.7 | +6% |
| process: quadro p95 (ms) | 22.3 | 16.6 | -26% |
| process: FPS desenhado (mediana) | 88.4 | 129.4 | +46% |
| process: quadro mediano (ms) | 11 | 5.6 | -49% |
| process: quadros > 33 ms (%) | 2.5 | 0.5 | -80% |
| process: travadas > 50 ms (%) | 0.7 | 0 | -100% |
| process: CPU main thread por quadro (ms) | 10.7 | 6.8 | -36% |
| process: GPU por quadro (ms) | 0.8 | 0.6 | -25% |
| **mobile-6x** (390x844@3x, CPU 6×) | antes | depois | Δ |
| 3D pronto (ms) | 8508.4 | 5536.7 | -35% |
| Maior tarefa travando a página (ms) | 2450 | 1172 | -52% |
| Total Blocking Time, 8 s (ms) | 4304 | 3128 | -27% |
| Primeira pintura (ms) | 2196 | 1720 | -22% |
| Canvas / MSAA | 527×1139 / 2x | 390×844 / 0x (tier low) | |
| hero: quadro p95 (ms) | 50 | 27.7 | -45% |
| hero: FPS desenhado (mediana) | 54.6 | 88.4 | +62% |
| hero: quadro mediano (ms) | 11.2 | 11.1 | -1% |
| hero: quadros > 33 ms (%) | 9.9 | 1.8 | -82% |
| hero: travadas > 50 ms (%) | 5.1 | 0 | -100% |
| hero: CPU main thread por quadro (ms) | 17.5 | 10.7 | -39% |
| hero: GPU por quadro (ms) | 0.6 | 0.4 | -33% |
| cube: quadro p95 (ms) | 55.7 | 16.8 | -70% |
| cube: FPS desenhado (mediana) | 40.7 | 83.9 | +106% |
| cube: quadro mediano (ms) | 16.8 | 11.1 | -34% |
| cube: quadros > 33 ms (%) | 23.8 | 0 | -100% |
| cube: travadas > 50 ms (%) | 10.4 | 0 | -100% |
| cube: CPU main thread por quadro (ms) | 23.6 | 11.6 | -51% |
| cube: GPU por quadro (ms) | 4.3 | 3.6 | -16% |
| process: quadro p95 (ms) | 39 | 16.7 | -57% |
| process: FPS desenhado (mediana) | 62.5 | 90.8 | +45% |
| process: quadro mediano (ms) | 11.1 | 11.1 | 0% |
| process: quadros > 33 ms (%) | 7.7 | 0.2 | -97% |
| process: travadas > 50 ms (%) | 2 | 0.2 | -90% |
| process: CPU main thread por quadro (ms) | 14.9 | 10.7 | -28% |
| process: GPU por quadro (ms) | 1.1 | 0.3 | -73% |
