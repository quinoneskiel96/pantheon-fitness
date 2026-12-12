/* Form Forge UI: camera / video upload → MediaPipe Pose Landmarker (in-browser) → FormEngine → overlay, cues, summary. */
import { CONFIG } from './config.js';
import { FormEngine } from './engine.js';
import { EXERCISES } from './exercises.js';

const $ = id => document.getElementById(id);
const qs = new URLSearchParams(location.search);
if (qs.get('embed') === '1') document.body.classList.add('embed');
$('ver').textContent = CONFIG.version;
/* Pantheon integration: when the host app has self-hosted MediaPipe it passes ?vendor=1 (files under /form-tracker/vendor/). */
if (qs.get('vendor') === '1') {
  CONFIG.assets.visionBundleUrl = '/form-tracker/vendor/vision_bundle.mjs';
  CONFIG.assets.wasmBaseUrl = '/form-tracker/vendor/wasm';
  CONFIG.assets.modelUrl = '/form-tracker/vendor/pose_landmarker_lite.task';
}

/* ------------------------------------------------------------------ state */
const S = {
  mode: 'live',            // 'live' | 'upload'
  landmarker: null, modelState: 'loading', delegateUsed: null,
  engine: null,
  stream: null, facing: 'environment',
  running: false,          // frame loop active
  setActive: false,        // counting a set
  analyzing: false,        // upload analysis in progress
  fileName: null, objectUrl: null,
  t0: 0, previewT0: 0, lastTs: 0,
  cue: { until: 0, timer: null },
  lastSpoken: new Map(),
  lastSummary: null,
  frameHandle: null,
};
const video = $('video'), canvas = $('overlay'), ctx2d = canvas.getContext('2d');

/* ------------------------------------------------------------------ small helpers */
const fmtT = s => { s = Math.max(0, s); const m = Math.floor(s / 60); return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`; };
const setStatus = txt => { $('statusLine').textContent = txt; };
function setModelChip(kind, txt) { const c = $('modelStatus'); c.className = 'chip chip-' + kind; c.textContent = txt; }
const LABELS = {
  bottomKneeAngleDeg: 'Bottom knee angle', peakTorsoLeanDeg: 'Peak torso lean', hipBelowKneeAtBottom: 'Hip below knee',
  maxHeelRiseShinFrac: 'Heel rise (× shin)', bottomHipHeightPct: 'Bottom hip height (% standing)', minKneeToAnkleWidthRatio: 'Knee÷ankle width (min)',
  frontLeg: 'Front leg', bottomFrontKneeAngleDeg: 'Front knee', bottomRearKneeAngleDeg: 'Rear knee', maxKneeOverToeShinFrac: 'Knee past toe (× shin)',
  peakHipExtensionDeg: 'Peak hip extension', kneeAngleAtTopDeg: 'Knee angle at top', topHoldSec: 'Hold at top (s)',
  hipRelKneeAtBottom: 'Hip vs knee (× thigh, + = below)', ascentLeanChangeDeg: 'Lean change on ascent', maxHipShiftShoulderWidths: 'Hip shift (× shoulder w.)', maxHipTiltDeg: 'Hip tilt (max)',
  peakHipAngleDeg: 'Lockout hip angle', peakKneeAngleDeg: 'Lockout knee angle', leanBackAtTopDeg: 'Lean back at lockout', kneeOpenedAtHipCheck: 'Knees opened when hips rose (frac)',
  maxBarDriftShin: 'Bar drift (× shin)', maxBackRoundDeltaDeg: 'Back position change (proxy)',
  bottomWristRiseTorso: 'Bar height at bottom (× torso)', bottomElbowAngleDeg: 'Elbow at bottom', bottomForearmTiltDeg: 'Forearm tilt at bottom', lockoutElbowDeg: 'Lockout elbow', maxHipRiseTorso: 'Hip rise (× torso)',
};
const UNITS = { Deg: '°' };
const fmtMetric = (k, v) => v === true ? 'yes' : v === false ? 'no' : v == null ? '—' : v + (k.endsWith('Deg') ? '°' : '');

/* ------------------------------------------------------------------ MediaPipe */
async function loadModel() {
  try {
    const { PoseLandmarker, FilesetResolver } = await import(CONFIG.assets.visionBundleUrl);
    const fileset = await FilesetResolver.forVisionTasks(CONFIG.assets.wasmBaseUrl);
    const want = (qs.get('delegate') || CONFIG.model.delegate).toUpperCase();
    const make = delegate => PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: CONFIG.assets.modelUrl, delegate },
      runningMode: 'VIDEO', numPoses: 1,
      minPoseDetectionConfidence: CONFIG.model.minPoseDetectionConfidence,
      minPosePresenceConfidence: CONFIG.model.minPosePresenceConfidence,
      minTrackingConfidence: CONFIG.model.minTrackingConfidence,
    });
    try { S.landmarker = await make(want); S.delegateUsed = want; }
    catch (e) { if (want === 'GPU') { console.warn('GPU delegate unavailable, using CPU', e); S.landmarker = await make('CPU'); S.delegateUsed = 'CPU'; } else throw e; }
    S.modelState = 'ready';
    setModelChip('ok', `Pose model ready (${S.delegateUsed})`);
  } catch (e) {
    console.error('Pose model failed to load', e);
    S.modelState = 'error';
    setModelChip('err', 'Pose model failed to load');
    setStatus('Could not load the pose model (needs internet access to the CDN, or self-hosted files — see README). ' + (e.message || ''));
  }
  refreshButtons();
}

/* ------------------------------------------------------------------ exercise / view selection */
function populateExercises() {
  $('exercise').innerHTML = Object.values(EXERCISES).map(e => `<option value="${e.id}">${e.name}</option>`).join('');
  onExerciseChange();
}
function onExerciseChange() {
  const ex = EXERCISES[$('exercise').value];
  $('view').innerHTML = ex.views.map(v => `<option value="${v.id}">${v.label}</option>`).join('');
  $('view').value = ex.defaultView;
  onViewChange();
}
function onViewChange() {
  const ex = EXERCISES[$('exercise').value], v = $('view').value;
  const key = v === 'auto' ? 'auto' : v;
  $('viewNote').innerHTML = `<strong>Camera angle:</strong> ${ex.setup[key] || ex.setup.side}`
    + (v === 'auto' ? `<br><small>Side view: ${ex.setup.side}</small><br><small>Front view: ${ex.setup.front}</small>` : '');
  $('cfgDump').textContent = JSON.stringify({ general: CONFIG.general, [ex.cfgKey]: CONFIG[ex.cfgKey] }, null, 2);
  S.engine = new FormEngine(ex.id, v);
  resetSetUI();
}
$('exercise').addEventListener('change', () => { if (guardChange()) onExerciseChange(); else $('exercise').value = S.engine.ex.id; });
$('view').addEventListener('change', () => { if (guardChange()) onViewChange(); else $('view').value = S.engine.requestedView; });
function guardChange() { if (S.setActive || S.analyzing) { setStatus('Finish or stop the current set before changing exercise or view.'); return false; } return true; }

/* ------------------------------------------------------------------ tabs */
function setMode(m) {
  if (S.setActive || S.analyzing) { setStatus('Finish or stop the current set first.'); return; }
  S.mode = m;
  $('tabLive').classList.toggle('active', m === 'live'); $('tabUpload').classList.toggle('active', m === 'upload');
  $('tabLive').setAttribute('aria-selected', m === 'live'); $('tabUpload').setAttribute('aria-selected', m === 'upload');
  $('panelLive').hidden = m !== 'live'; $('panelUpload').hidden = m !== 'upload';
  stopLoop();
  if (m === 'upload') { stopCamera(); if (S.objectUrl) showUploadedVideo(); else showEmpty(); }
  else { video.removeAttribute('src'); video.load(); showEmpty(); }
  resetSetUI();
  refreshButtons();
}
$('tabLive').onclick = () => setMode('live');
$('tabUpload').onclick = () => setMode('upload');

function showEmpty() { $('stage').classList.add('empty'); $('hud').hidden = true; clearCanvas(); }
function clearCanvas() { ctx2d.clearRect(0, 0, canvas.width, canvas.height); }

/* ------------------------------------------------------------------ camera (live) */
async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) { setStatus('Camera needs HTTPS (or localhost) and a browser that supports getUserMedia.'); return; }
  stopCamera();
  try {
    S.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: S.facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
  } catch (e) {
    setStatus(e.name === 'NotAllowedError' ? 'Camera permission was denied. Allow camera access in your browser settings and try again.'
      : e.name === 'NotFoundError' ? 'No camera found on this device.' : 'Could not start the camera: ' + e.message);
    return;
  }
  const track = S.stream.getVideoTracks()[0];
  const fm = track.getSettings().facingMode;
  // mirror only the selfie camera so left/right feels natural; analysis is unaffected
  $('stage').classList.toggle('mirror', (fm || S.facing) === 'user');
  video.srcObject = S.stream; video.muted = true;
  await video.play().catch(() => {});
  await whenVideoReady();
  sizeCanvas();
  $('stage').classList.remove('empty'); $('hud').hidden = false;
  S.previewT0 = performance.now();
  startLoop();
  setStatus('Camera on. Get your whole body in frame, then tap “Start set”.');
  refreshButtons();
}
function stopCamera() {
  if (S.stream) { S.stream.getTracks().forEach(t => t.stop()); S.stream = null; }
  if (video.srcObject) video.srcObject = null;
}
function whenVideoReady() {
  return new Promise(res => { if (video.videoWidth) return res(); video.addEventListener('loadedmetadata', () => res(), { once: true }); });
}
$('btnCamera').onclick = startCamera;
$('btnFlip').onclick = async () => { if (S.setActive) return; S.facing = S.facing === 'user' ? 'environment' : 'user'; if (S.stream) await startCamera(); };

/* live set control */
$('btnSetStart').onclick = async () => {
  if (!S.stream || S.setActive) return;
  $('btnSetStart').disabled = true;
  for (let n = 3; n >= 1; n--) { $('countdown').hidden = false; $('countdown').textContent = n; await new Promise(r => setTimeout(r, 1000)); }
  $('countdown').hidden = true;
  S.engine.reset(); resetSetUI(true);
  S.t0 = performance.now(); S.setActive = true;
  $('summarySection').hidden = true;
  setStatus('Set in progress… tap “End set” when you finish.');
  refreshButtons();
};
$('btnSetEnd').onclick = () => { if (S.setActive) finishSet(); };

/* ------------------------------------------------------------------ upload mode */
$('file').addEventListener('change', e => {
  const f = e.target.files?.[0]; if (!f) return;
  if (S.objectUrl) URL.revokeObjectURL(S.objectUrl);
  S.objectUrl = URL.createObjectURL(f); S.fileName = f.name;
  showUploadedVideo();
});
async function showUploadedVideo() {
  stopLoop();
  video.srcObject = null; video.src = S.objectUrl; video.muted = true; video.playsInline = true; video.loop = false;
  $('stage').classList.remove('mirror');
  try { await whenVideoReady(); } catch {}
  await new Promise(r => { if (video.readyState >= 2) r(); else video.addEventListener('loadeddata', () => r(), { once: true }); });
  video.currentTime = 0;
  sizeCanvas(); $('stage').classList.remove('empty'); $('hud').hidden = false; clearCanvas();
  resetSetUI();
  setStatus(`Loaded “${S.fileName}” (${video.duration.toFixed(1)} s). Press “Analyze clip”.`);
  refreshButtons();
}
$('btnAnalyze').onclick = async () => {
  if (!S.objectUrl || S.analyzing || S.modelState !== 'ready') return;
  S.engine.reset(); resetSetUI(true); $('summarySection').hidden = true;
  video.pause(); video.currentTime = 0;
  await new Promise(r => { if (video.currentTime === 0) r(); else video.addEventListener('seeked', () => r(), { once: true }); });
  video.playbackRate = parseFloat($('speed').value) || 1;
  S.analyzing = true; S.setActive = true;
  video.onended = () => { if (S.analyzing) finishSet(); };
  refreshButtons();
  setStatus('Analyzing…');
  try { await video.play(); } catch (e) { setStatus('Could not play the clip: ' + e.message); S.analyzing = false; S.setActive = false; refreshButtons(); return; }
  startLoop();
};
$('btnStopAnalyze').onclick = () => { if (S.analyzing) finishSet(); };

function sizeCanvas() {
  canvas.width = video.videoWidth || 640; canvas.height = video.videoHeight || 480;
  $('stage').style.aspectRatio = `${canvas.width} / ${canvas.height}`;
}

/* ------------------------------------------------------------------ frame loop */
function startLoop() {
  if (S.running) return;
  S.running = true;
  const useRVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
  let lastMedia = -1;
  const tick = (now, meta) => {
    if (!S.running) return;
    try { processVideoFrame(now, meta, lastMedia); lastMedia = video.currentTime; } catch (e) { console.error('frame error', e); }
    schedule();
  };
  const schedule = () => { S.frameHandle = useRVFC ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(t => tick(t, null)); };
  schedule();
}
function stopLoop() {
  S.running = false;
  if (S.frameHandle != null) { try { video.cancelVideoFrameCallback?.(S.frameHandle); cancelAnimationFrame(S.frameHandle); } catch {} S.frameHandle = null; }
}

function processVideoFrame(now, meta, lastMedia) {
  if (!S.landmarker || video.readyState < 2 || !video.videoWidth) return;
  if (!meta && video.currentTime === lastMedia && S.mode === 'upload') return;
  if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) sizeCanvas();
  const ts = Math.max(S.lastTs + 1, performance.now()); S.lastTs = ts;
  const res = S.landmarker.detectForVideo(video, ts);
  const lms = res.landmarks && res.landmarks[0];
  // engine clock: media time for uploads (so timestamps are seconds into the clip), seconds since set start for live
  const t = S.mode === 'upload' ? (meta?.mediaTime ?? video.currentTime)
    : S.setActive ? (performance.now() - S.t0) / 1000 : (performance.now() - S.previewT0) / 1000;
  if (window.__frameTap) window.__frameTap({ landmarks: lms || null, width: video.videoWidth, height: video.videoHeight, t }); // test hook: record landmarks
  const out = S.engine.processFrame({ landmarks: lms, width: video.videoWidth, height: video.videoHeight, t });
  draw(out);
  handleOutput(out);
}

/* ------------------------------------------------------------------ drawing */
const CONNECTIONS = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [27, 29], [29, 31], [27, 31], [28, 30], [30, 32], [28, 32]];
function draw(out) {
  clearCanvas();
  if (!$('optSkeleton').checked || !out.points) return;
  const P = out.points, hl = new Set(out.highlight || []);
  const lw = Math.max(3, canvas.width / 220);
  ctx2d.lineCap = 'round';
  for (const [a, b] of CONNECTIONS) {
    if (P[a].v < 0.3 || P[b].v < 0.3) continue;
    const bad = hl.has(a) && hl.has(b);
    ctx2d.strokeStyle = bad ? '#ef5b5b' : 'rgba(217,164,65,.9)'; ctx2d.lineWidth = bad ? lw * 1.6 : lw;
    ctx2d.beginPath(); ctx2d.moveTo(P[a].x, P[a].y); ctx2d.lineTo(P[b].x, P[b].y); ctx2d.stroke();
  }
  for (let i = 11; i <= 32; i++) {
    if (P[i].v < 0.3 || (i >= 17 && i <= 22)) continue;
    const bad = hl.has(i);
    ctx2d.fillStyle = bad ? '#ef5b5b' : '#f3efe6'; ctx2d.beginPath(); ctx2d.arc(P[i].x, P[i].y, bad ? lw * 1.9 : lw * 1.2, 0, 7); ctx2d.fill();
  }
}

/* ------------------------------------------------------------------ engine output → UI */
function handleOutput(out) {
  if ($('repCount').textContent !== String(out.reps)) $('repCount').textContent = out.reps;
  $('phase').textContent = out.status === 'ok' ? (S.setActive ? out.phase.replace('out', 'moving').replace('back', 'returning').replace('settle', 'locking out') : 'preview') : 'framing';
  // live measurements
  if (out.metrics) {
    const ex = S.engine.ex;
    $('metrics').innerHTML = ex.hud(out.metrics, out.view).filter(m => m.value != null).map(m => `<span class="metric">${m.label}<b>${m.value}${m.unit}</b></span>`).join('');
  }
  if (out.status !== 'ok') {
    if (out.framingMessage) showCue(out.framingMessage, 'warn', { sticky: true, speak: true });
    return;
  } else if (S.cue.sticky) { hideCue(); }

  if (!S.setActive) { // preview: framing help only — no counting UI noise
    return;
  }
  for (const ev of out.events) {
    if (ev.type === 'fault') {
      const f = ev.fault, sev = f.severity;
      addLog(f.tSec, `Rep ${f.rep}: ${f.cue}`, sev === 'tip' ? 'tip' : sev === 'info' ? 'info' : 'warn');
      showCue(f.cue, sev === 'tip' ? 'tip' : sev === 'info' ? 'info' : 'warn', { speak: sev === 'warn' });
    } else if (ev.type === 'rep') {
      if (ev.clean) { addLog(ev.rep.endSec, `Rep ${ev.rep.n}: good rep ✓`, 'good'); if (!S.cue.until || performance.now() > S.cue.until) showCue('Good rep ✓', 'good'); }
    } else if (ev.type === 'partial') {
      addLog(ev.partial.tSec, ev.text, 'warn'); showCue(ev.text, 'warn', { speak: true });
    } else if (ev.type === 'tip') {
      showCue(ev.text, 'tip');
    } else if (ev.type === 'framing') {
      addLog(ev.tSec, ev.text, 'warn');
    }
  }
}

function showCue(text, sev = 'warn', { sticky = false, speak = false } = {}) {
  const el = $('cue');
  el.textContent = text; el.className = 'cue ' + (sev === 'warn' ? '' : sev); el.hidden = false;
  clearTimeout(S.cue.timer); S.cue.sticky = sticky;
  S.cue.until = sticky ? 0 : performance.now() + CONFIG.general.cueHoldSec * 1000;
  if (!sticky) S.cue.timer = setTimeout(hideCue, CONFIG.general.cueHoldSec * 1000);
  if (speak && $('optVoice').checked) say(text);
}
function hideCue() { $('cue').hidden = true; S.cue.sticky = false; S.cue.until = 0; }
function say(text) {
  if (!('speechSynthesis' in window)) return;
  const now = performance.now(), last = S.lastSpoken.get(text) || 0;
  if (now - last < CONFIG.general.speechCooldownSec * 1000) return;
  S.lastSpoken.set(text, now);
  try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.rate = 1.05; speechSynthesis.speak(u); } catch {}
}
function addLog(t, text, kind) {
  const ol = $('faultLog');
  if (ol.querySelector('.muted')) ol.innerHTML = '';
  const li = document.createElement('li'); li.className = kind;
  li.innerHTML = `<time>${fmtT(t ?? 0)}</time><span></span>`; li.lastChild.textContent = text;
  ol.prepend(li);
}

function resetSetUI(running = false) {
  $('repCount').textContent = '0'; $('phase').textContent = running ? 'ready' : 'ready';
  $('faultLog').innerHTML = '<li class="muted">Cues and counted faults appear here during the set.</li>';
  $('metrics').innerHTML = ''; hideCue();
  if (!running) $('summarySection').hidden = true;
}

/* ------------------------------------------------------------------ finish + summary */
function finishSet() {
  const wasUpload = S.mode === 'upload';
  const tEnd = wasUpload ? video.currentTime : (performance.now() - S.t0) / 1000;
  const tail = S.engine.endSet(tEnd);
  for (const ev of tail.events) if (ev.type === 'fault') addLog(ev.fault.tSec, `Rep ${ev.fault.rep}: ${ev.fault.cue}`, ev.fault.severity === 'warn' ? 'warn' : 'info');
  S.setActive = false; S.analyzing = false;
  if (wasUpload) { video.pause(); stopLoop(); video.playbackRate = 1; }
  const summary = S.engine.getSummary({
    mode: S.mode, fileName: wasUpload ? S.fileName : null,
    durationSec: wasUpload ? video.duration : undefined, clipId: $('clipId').value.trim(),
  });
  S.lastSummary = summary;
  window.__lastSummary = summary;
  renderSummary(summary);
  hideCue();
  setStatus(`Set complete: ${summary.totals.reps} rep${summary.totals.reps === 1 ? '' : 's'}, ${summary.totals.faults} fault${summary.totals.faults === 1 ? '' : 's'}.`);
  refreshButtons();
  emitSummary(summary);
}

/** Integration hooks for the host app (see INTEGRATION.md). */
function emitSummary(summary) {
  document.dispatchEvent(new CustomEvent('pantheon:formcheck-summary', { detail: summary }));
  const origin = qs.get('parentOrigin');
  if (window.parent !== window && origin) window.parent.postMessage({ type: 'pantheon.formcheck.summary', summary }, origin);
}
/* Pantheon integration: the coach app (same origin, parentOrigin) can hand this page a clip to analyze.
   Only messages from parentOrigin are honoured; nothing is uploaded from here. */
const PARENT_ORIGIN = qs.get('parentOrigin');
if (window.parent !== window && PARENT_ORIGIN) {
  window.addEventListener('message', e => {
    if (e.origin !== PARENT_ORIGIN || e.source !== window.parent) return;
    const m = e.data || {};
    if (m.type !== 'pantheon.formcheck.loadClip' || !(m.blob instanceof Blob)) return;
    if (S.setActive || S.analyzing) return;
    if (m.exercise && EXERCISES[m.exercise]) { $('exercise').value = m.exercise; onExerciseChange(); }
    if (m.clipId) $('clipId').value = String(m.clipId).slice(0, 64);
    setMode('upload');
    if (S.objectUrl) URL.revokeObjectURL(S.objectUrl);
    S.objectUrl = URL.createObjectURL(m.blob); S.fileName = String(m.fileName || 'clip').slice(0, 120);
    showUploadedVideo();
  });
  window.parent.postMessage({ type: 'pantheon.formcheck.ready' }, PARENT_ORIGIN);
}
window.PantheonFormTracker = {
  getLastSummary: () => S.lastSummary,
  onSummary: cb => document.addEventListener('pantheon:formcheck-summary', e => cb(e.detail)),
};

function renderSummary(s) {
  $('summarySection').hidden = false;
  const t = s.totals;
  $('sumCards').innerHTML = [
    [t.reps, 'Reps'], [t.cleanReps, 'Clean reps'], [t.faults, 'Faults'], [t.partialAttempts, 'Partial attempts'], [t.mildNotes + t.tips, 'Notes & tips'],
    [s.source.durationSec != null ? s.source.durationSec.toFixed(1) + ' s' : '—', s.source.mode === 'upload' ? 'Clip length' : 'Set length'],
  ].map(([v, l]) => `<div class="sumcard"><b>${v}</b><span>${l}</span></div>`).join('');
  const metricKeys = [...new Set(s.reps.flatMap(r => Object.keys(r.metrics)))];
  $('repTable').innerHTML = `<thead><tr><th>Rep</th><th>Time (s)</th>${metricKeys.map(k => `<th>${LABELS[k] || k}</th>`).join('')}<th>Flags</th></tr></thead><tbody>`
    + (s.reps.length ? s.reps.map(r => `<tr><td>${r.n}</td><td>${fmtT(r.startSec)}–${fmtT(r.endSec)}</td>${metricKeys.map(k => `<td>${fmtMetric(k, r.metrics[k])}</td>`).join('')}<td>${
      r.faults.map(f => `<span class="tag ${f.severity === 'info' ? 'info' : ''}">${esc(f.cue)}</span>`).join('') + r.tips.map(f => `<span class="tag info">${esc(f.cue)}</span>`).join('') || '<span class="tag ok">clean</span>'}</td></tr>`).join('')
      : `<tr><td colspan="${metricKeys.length + 3}">No full reps were counted. ${s.framing.problemFramePct > 30 ? 'Much of the clip had framing problems — check the camera angle and that your whole body is visible.' : 'Check the camera angle and exercise selection.'}</td></tr>`) + '</tbody>';
  const items = [...s.faults.map(f => ({ ...f, kind: f.severity })), ...s.tips.map(f => ({ ...f, kind: 'info' })), ...s.partialAttempts.map(p => ({ tSec: p.tSec, cue: p.cue + ' (partial attempt)', kind: 'warn', rep: '–' }))].sort((a, b) => a.tSec - b.tSec);
  $('sumFaults').innerHTML = items.length ? items.map(f => `<li class="${f.kind === 'warn' ? '' : 'info'}"><time>${fmtT(f.tSec)}</time><span>Rep ${f.rep}: ${esc(f.cue)}</span></li>`).join('') : '<li class="info"><time>—</time><span>No faults flagged.</span></li>';
  $('jsonView').textContent = JSON.stringify(s, null, 2);
  $('summarySection').scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

$('btnDownload').onclick = () => {
  if (!S.lastSummary) return;
  const blob = new Blob([JSON.stringify(S.lastSummary, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `pantheon-formcheck-${S.lastSummary.exercise.id}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$('btnCopy').onclick = async () => {
  try { await navigator.clipboard.writeText(JSON.stringify(S.lastSummary, null, 2)); setStatus('Summary JSON copied to clipboard.'); }
  catch { setStatus('Copy failed — use “View JSON” and copy manually.'); }
};
$('btnNewSet').onclick = () => { S.engine.reset(); resetSetUI(); S.lastSummary = null; if (S.mode === 'upload' && S.objectUrl) { video.currentTime = 0; setStatus('Ready. Press “Analyze clip”.'); } else setStatus('Ready for the next set.'); refreshButtons(); };

/* ------------------------------------------------------------------ button state */
function refreshButtons() {
  const ready = S.modelState === 'ready';
  $('btnCamera').disabled = !ready || S.setActive;
  $('btnFlip').disabled = !S.stream || S.setActive;
  $('btnSetStart').disabled = !ready || !S.stream || S.setActive;
  $('btnSetEnd').disabled = !(S.setActive && S.mode === 'live');
  $('btnAnalyze').disabled = !ready || !S.objectUrl || S.analyzing;
  $('btnStopAnalyze').disabled = !S.analyzing;
  $('file').disabled = S.analyzing;
}

populateExercises();
refreshButtons();
loadModel();
