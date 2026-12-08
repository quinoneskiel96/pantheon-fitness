'use strict';
// Optional: self-host MediaPipe for Form Forge so the coach's browser makes no third-party request.
//   npm run form-tracker:vendor   (downloads ~16 MB into form-tracker/vendor, which is git-ignored)
// The app switches to these files automatically when they exist. Without them it uses the pinned jsDelivr / Google Storage URLs in form-tracker/js/config.js.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..', 'form-tracker', 'vendor');
const V = '0.10.21';
const cdn = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${V}/`;
const files = [
  ['vision_bundle.mjs', cdn + 'vision_bundle.mjs'],
  ['wasm/vision_wasm_internal.js', cdn + 'wasm/vision_wasm_internal.js'],
  ['wasm/vision_wasm_internal.wasm', cdn + 'wasm/vision_wasm_internal.wasm'],
  ['wasm/vision_wasm_nosimd_internal.js', cdn + 'wasm/vision_wasm_nosimd_internal.js'],
  ['wasm/vision_wasm_nosimd_internal.wasm', cdn + 'wasm/vision_wasm_nosimd_internal.wasm'],
  ['pose_landmarker_lite.task', 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task'],
];
(async () => {
  for (const [name, url] of files) {
    const dest = path.join(root, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url} -> ${r.status}`);
    fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
    console.log('saved', name);
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
