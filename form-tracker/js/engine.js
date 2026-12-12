/* FormEngine: turns a stream of pose landmarks into reps, faults, cues and a set summary.
   Pure JS (no DOM, no MediaPipe import) so the exact same code is unit-tested in Node. */
import { CONFIG } from './config.js';
import { EXERCISES } from './exercises.js';
import { LM, SIDE, toPx, LandmarkSmoother, median } from './geometry.js';

export const SCHEMA = 'pantheon.formcheck.v1';
const r1 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r2 = x => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);

/* ---------------------------------------------------------------- rep counter (state machine)
   rest ──(signal passes `start`)──▶ out ──(rebounds by `reversal`)──▶ back ──(returns to `rest`)──▶ rest
   mode 'min': the interesting extreme is a MINIMUM (squat knee angle).  mode 'max': a MAXIMUM (bridge hip extension). */
export class RepCounter {
  /* Optional behaviours (default off, so existing exercises are unchanged):
       needsRestFirst — ignore everything until the signal has been at `rest` once (deadlift: don't treat "standing before setup" as a rep)
       settleSec      — after returning to `rest`, keep watching this long so the true end-position (e.g. bench lockout) can be measured */
  constructor({ mode, rest, start, count, reversal, minDurationSec = 0.7, needsRestFirst = false, settleSec = 0 }) {
    Object.assign(this, { mode, rest, start, count, reversal, minDurationSec, needsRestFirst, settleSec });
    this.reset();
  }
  reset() { this.state = 'rest'; this.extreme = null; this.tStart = this.tPeak = null; this.peakSent = false; this.newExtreme = false; this.armed = !this.needsRestFirst; this.tSettle = null; this.topReturn = null; }
  ahead(a, b) { return this.mode === 'min' ? a < b : a > b; }       // "a is further along the movement than b"
  backFrom(s, ex) { return this.mode === 'min' ? s > ex + this.reversal : s < ex - this.reversal; }
  atRest(s) { return this.mode === 'min' ? s >= this.rest : s <= this.rest; }

  update(s, t) {
    const ev = [];
    this.newExtreme = false;
    if (!this.armed) { if (this.atRest(s)) this.armed = true; return ev; }
    if (this.state === 'settle') {
      // best "return" position seen so far (min mode: highest value; max mode: lowest)
      this.topReturn = this.mode === 'min' ? Math.max(this.topReturn, s) : Math.min(this.topReturn, s);
      const descending = this.mode === 'min' ? s < this.topReturn - this.reversal : s > this.topReturn + this.reversal;
      if (t - this.tSettle >= this.settleSec || descending) {
        ev.push({ type: 'complete', t, tStart: this.tStart, tPeak: this.tPeak, extreme: this.extreme, returnExtreme: this.topReturn });
        this.state = 'rest'; this.extreme = null;   // fall through: a new rep may begin on this very frame
      } else return ev;
    }
    if (this.state === 'rest') {
      if (this.ahead(s, this.start)) {
        this.state = 'out'; this.extreme = s; this.tStart = t; this.tPeak = t; this.peakSent = false; this.newExtreme = true;
        ev.push({ type: 'start', t });
      }
    } else {
      if (this.ahead(s, this.extreme)) { this.extreme = s; this.tPeak = t; this.newExtreme = true; }
      if (this.state === 'out' && (this.backFrom(s, this.extreme) || this.atRest(s))) {
        this.state = 'back';
        this.peakSent = true;
        ev.push({ type: 'peak', t: this.tPeak, extreme: this.extreme, counts: this.ahead(this.extreme, this.count) });
      }
      if (this.state === 'back' && this.atRest(s)) {
        const dur = t - this.tStart;
        const counts = this.ahead(this.extreme, this.count);
        if (counts && dur >= this.minDurationSec && this.settleSec > 0) { this.state = 'settle'; this.tSettle = t; this.topReturn = s; return ev; }
        if (counts && dur >= this.minDurationSec) ev.push({ type: 'complete', t, tStart: this.tStart, tPeak: this.tPeak, extreme: this.extreme });
        else if (!counts) ev.push({ type: 'partial', t, tStart: this.tStart, tPeak: this.tPeak, extreme: this.extreme });
        else ev.push({ type: 'reject', t });
        this.state = 'rest'; this.extreme = null;
      }
    }
    return ev;
  }

  /** Called at end of set so a rep in progress is not silently lost. */
  finish(t) {
    if (this.state === 'rest') return [];
    const ev = [];
    if (this.state === 'settle') {
      const e = { type: 'complete', t, tStart: this.tStart, tPeak: this.tPeak, extreme: this.extreme, returnExtreme: this.topReturn };
      this.state = 'rest'; this.extreme = null;
      return [e];
    }
    if (this.state === 'out') ev.push({ type: 'peak', t: this.tPeak, extreme: this.extreme, counts: this.ahead(this.extreme, this.count) });
    const counts = this.ahead(this.extreme, this.count);
    ev.push(counts && t - this.tStart >= this.minDurationSec
      ? { type: 'complete', t, tStart: this.tStart, tPeak: this.tPeak, extreme: this.extreme, truncated: true }
      : { type: 'partial', t, tStart: this.tStart, tPeak: this.tPeak, extreme: this.extreme });
    this.state = 'rest'; this.extreme = null;
    return ev;
  }
}

/* ---------------------------------------------------------------- engine */
export class FormEngine {
  /**
   * @param {string} exerciseId  'goblet_squat' | 'split_squat' | 'glute_bridge'
   * @param {string} view        'side' | 'front' | 'auto' (auto is goblet only)
   * @param {object} config      defaults to CONFIG
   */
  constructor(exerciseId, view, config = CONFIG) {
    this.cfg = config;
    this.ex = EXERCISES[exerciseId];
    if (!this.ex) throw new Error('Unknown exercise: ' + exerciseId);
    this.requestedView = view || this.ex.defaultView;
    if (!this.ex.views.some(v => v.id === this.requestedView)) throw new Error(`View "${this.requestedView}" not supported for ${exerciseId}`);
    this.reset();
  }

  reset() {
    const g = this.cfg.general;
    this.smoother = new LandmarkSmoother(g.smoothingTauSec);
    this.st = this.ex.newState();
    this.view = this.requestedView === 'auto' ? 'side' : this.requestedView;
    this.viewRatios = [];
    this.side = 'L'; this.sideInit = false;
    this.counter = new RepCounter({ ...this.ex.counter(this.cfg, this.view), minDurationSec: g.minRepDurationSec });
    this.reps = []; this.partials = []; this.faults = [];
    this.pending = null;
    this.sustain = {};            // fault type -> {since, fired}
    this.frames = 0; this.firstT = null; this.lastT = null; this.lowVisFrames = 0; this.noPoseFrames = 0;
    this.badSince = null; this.badReason = null; this.framingAnnounced = false;
    this.lastPoints = null; this.lastMetrics = null;
    this.topReachedFired = false; this.lastTime = null; this.recent = [];
  }

  /* ---- internals ---- */
  _setView(view) {
    if (view === this.view) return;
    this.view = view;
    this.st = this.ex.newState();
    this.counter = new RepCounter({ ...this.ex.counter(this.cfg, view), minDurationSec: this.cfg.general.minRepDurationSec });
  }

  _pickSide(P) {
    const joints = this.ex.sideChain || ['shoulder', 'hip', 'knee', 'ankle'];
    const chain = k => joints.reduce((a, j) => a + P[SIDE[k][j]].v, 0) / joints.length;
    const l = chain('L'), r = chain('R');
    if (!this.sideInit) { this.side = l >= r ? 'L' : 'R'; this.sideInit = true; }
    else if (this.counter.state === 'rest') {
      if (this.side === 'L' && r > l + 0.1) this.side = 'R';
      else if (this.side === 'R' && l > r + 0.1) this.side = 'L';
    }
  }

  _framing(P) {
    const g = this.cfg.general, req = this.ex.required(this.view, this.side);
    const minVis = this.cfg[this.ex.cfgKey]?.minVisibility ?? g.minVisibility; // some lifts (bench) set a stricter guard
    const idxs = [...req.near, ...req.far];
    let xs = [], ys = [];
    for (const i of req.near) {
      const p = P[i];
      if (p.v < minVis || p.nx < g.frameMargin || p.nx > 1 - g.frameMargin || p.ny < g.frameMargin || p.ny > 1 - g.frameMargin) return { ok: false, reason: 'frame' };
    }
    for (const i of req.far) if (P[i].v < g.minVisibilityFar) return { ok: false, reason: 'frame' };
    for (const i of idxs) { xs.push(P[i].nx); ys.push(P[i].ny); }
    const ext = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    // only judge size while standing/lying at rest: mid-rep the joints legitimately bunch together (deep squat)
    if (this.counter.state === 'rest' && ext < g.minBodyExtent) return { ok: false, reason: 'small' };
    return { ok: true };
  }

  _resolveJoints(j) {
    if (!j) return [];
    const n = SIDE[this.side];
    const f = this.st.front ? SIDE[this.st.front] : n, r = this.st.front ? SIDE[this.st.front === 'L' ? 'R' : 'L'] : n;
    const one = x => ({ torso: [n.shoulder, n.hip], heel: [n.heel, n.foot], hips: [LM.L_HIP, LM.R_HIP], frontknee: [f.knee], rearknee: [r.knee],
      hip: [n.hip], knee: [n.knee], wrist: [n.wrist], elbow: [n.elbow], shoulder: [n.shoulder], ear: [n.ear, n.shoulder], hands: [n.wrist, n.elbow] }[x] ?? (typeof x === 'number' ? [x] : []));
    return Array.isArray(j) ? j.flatMap(one) : one(j);
  }

  _newRep(t) {
    // pre-roll: the last `preRollSec` of at-rest frames, so checks that compare against the starting position (deadlift "hips shoot up") see the whole movement
    this.pending = { startT: t, peakT: t, extremes: {}, atPeak: {}, faults: [], topHoldSec: 0, samples: this.recent.map(x => x) };
    this.sustain = {}; this.topReachedFired = false;
  }

  // the rep counter only "starts" a rep part-way into a slow pull; replay the pre-roll frames through the live checks so early-pull faults (bar drift) are not lost
  _replayPreRoll(out) {
    const g = this.cfg.general;
    for (const [t, , metrics] of this.pending.samples) {
      if (!metrics) continue;
      for (const c of this.ex.live({ metrics, view: this.view, cfg: this.cfg })) {
        const s = this.sustain[c.type] || (this.sustain[c.type] = { since: null, fired: false });
        if (c.active) { if (s.since == null) s.since = t; if (!s.fired && t - s.since >= g.faultSustainSec) { s.fired = true; this._fault(c, s.since, out); } }
        else s.since = null;
      }
    }
  }

  _track(metrics, t) {
    const rep = this.pending; if (!rep) return;
    for (const [k, v] of Object.entries(metrics)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      const e = rep.extremes[k] || (rep.extremes[k] = { min: v, max: v });
      if (v < e.min) e.min = v; if (v > e.max) e.max = v;
    }
    if (this.counter.newExtreme) { rep.atPeak = { ...metrics }; rep.peakT = t; }
    rep.samples.push([t, this._signal, metrics]);
  }

  _fault(f, tSec, out) {
    const rec = { type: f.type, cue: f.text, severity: f.severity, tSec: r2(tSec), rep: this.reps.length + 1 };
    if (this.pending) this.pending.faults.push(rec);
    out.events.push({ type: 'fault', fault: rec });
  }

  /* ---- main entry: call once per analysed video frame ---- */
  processFrame({ landmarks, width, height, t }) {
    const g = this.cfg.general;
    this.frames++;
    if (this.firstT == null) this.firstT = t;
    const out = { status: 'ok', events: [], metrics: null, highlight: [], activeFaults: [], phase: this.counter.state, reps: this.reps.length, view: this.view, side: this.side, framingMessage: null, points: null };

    if (!landmarks || landmarks.length < 33) { this.noPoseFrames++; return this._badFrame('no_pose', t, out); }
    const raw = landmarks.map(l => toPx(l, width, height));
    const P = this.smoother.apply(raw, t);
    this.lastPoints = P; out.points = P;

    if (this.requestedView === 'auto' && this.ex.viewRatio) {
      const v = P[LM.L_SHOULDER].v > 0.4 && P[LM.R_SHOULDER].v > 0.4 && P[LM.L_HIP].v > 0.4 && P[LM.R_HIP].v > 0.4;
      if (v) { this.viewRatios.push(this.ex.viewRatio(P)); if (this.viewRatios.length > 20) this.viewRatios.shift(); }
      if (this.counter.state === 'rest' && this.viewRatios.length >= 8) {
        this._setView(median(this.viewRatios) > g.autoViewFrontRatio ? 'front' : 'side');
        out.view = this.view;
      }
    }
    if (this.view === 'side') this._pickSide(P);
    out.side = this.side;

    const fr = this._framing(P);
    if (!fr.ok) { this.lowVisFrames++; return this._badFrame(fr.reason, t, out); }
    if (this.badSince != null) { this.badSince = null; this.badReason = null; this.framingAnnounced = false; }

    const phase = this.counter.state;
    const m = this.ex.measure({ P, view: this.view, side: this.side, cfg: this.cfg, st: this.st, phase });
    this._signal = m.signal; this.lastMetrics = m.metrics; out.metrics = m.metrics;
    this.topLevel = /* signal level at which the "squeeze at the top" tip appears (bridge only) */ this.ex.counter(this.cfg, this.view).topLevel;

    // ---- rep state machine
    const evs = this.counter.update(m.signal, t);
    const dispatch = ev => {
      if (ev.type === 'peak') this._onPeak(ev, out);
      else if (ev.type === 'complete') this._onComplete(ev, out);
      else if (ev.type === 'partial') this._onPartial(ev, out);
      else if (ev.type === 'reject') this.pending = null;
    };
    const si = evs.findIndex(e => e.type === 'start');
    if (si > 0) evs.slice(0, si).forEach(dispatch);          // a rep that finished on the same frame the next one began (bench settle)
    for (const ev of evs) if (ev.type === 'start') { this._newRep(ev.t); if (this.ex.replayPreRoll) this._replayPreRoll(out); }
    out.phase = this.counter.state;
    if (this.pending) this._track(m.metrics, t);
    (si > 0 ? evs.slice(si + 1) : evs.filter(e => e.type !== 'start')).forEach(dispatch);

    // keep a short history of at-rest frames (pre-roll for the next rep)
    if (this.counter.state === 'rest' && !this.pending) {
      this.recent.push([t, m.signal, m.metrics]);
      while (this.recent.length && t - this.recent[0][0] > this.cfg.general.preRollSec) this.recent.shift();
    } else if (this.counter.state !== 'rest') this.recent = [];

    // ---- live fault checks (only while a rep is in progress)
    const checks = this.ex.live({ metrics: m.metrics, view: this.view, cfg: this.cfg });
    for (const c of checks) {
      const s = this.sustain[c.type] || (this.sustain[c.type] = { since: null, fired: false });
      const inRep = this.counter.state !== 'rest' && this.pending;
      if (c.active && inRep) {
        out.highlight.push(...this._resolveJoints(c.joints));
        out.activeFaults.push({ type: c.type, text: c.text, severity: c.severity });
        if (s.since == null) s.since = t;
        if (!s.fired && t - s.since >= g.faultSustainSec) { s.fired = true; this._fault(c, s.since, out); }
      } else s.since = null;
    }
    // bridge: friendly reminder the instant the top is reached
    if (this.ex.topReachedTip && this.counter.state === 'out' && !this.topReachedFired && this.topLevel != null && this.counter.ahead(m.signal, this.topLevel)) {
      this.topReachedFired = true;
      out.events.push({ type: 'tip', text: this.ex.topReachedTip, severity: 'tip', tSec: r2(t) });
    }

    this.lastTime = t; this.lastT = t;
    return out;
  }

  _badFrame(reason, t, out) {
    const g = this.cfg.general;
    if (this.badSince == null) { this.badSince = t; this.badReason = reason; }
    out.status = reason === 'no_pose' ? 'no_pose' : 'framing';
    if (t - this.badSince >= g.framingDelaySec) {
      out.framingMessage = reason === 'small' ? 'Move closer so your body fills more of the frame'
        : reason === 'no_pose' ? 'I can’t see you — step into the frame'
        : 'Step back so your whole body is in frame';
      if (!this.framingAnnounced) { this.framingAnnounced = true; out.events.push({ type: 'framing', text: out.framingMessage, severity: 'warn', tSec: r2(t) }); }
    }
    // lost the client for a while mid-rep: abandon that rep rather than guess what happened
    if (this.counter.state !== 'rest' && t - this.badSince >= g.abortRepAfterSec) { this.counter.reset(); this.pending = null; this.sustain = {}; }
    this.lastTime = null; this.lastT = t;
    return out;
  }

  _onPeak(ev, out) {
    if (!this.pending) return;
    if (!ev.counts) return; // partial handled on 'partial'
    const rep = this.pending;
    const found = this.ex.peakChecks({ rep, view: this.view, cfg: this.cfg });
    for (const f of found) this._fault(f, f.tSec ?? ev.t, out);
  }

  _onComplete(ev, out) {
    const rep = this.pending; if (!rep) return;
    // time spent within `holdBandDeg` of the best point reached this rep (used for the bridge "squeeze at the top" tip)
    const band = this.cfg.general.holdBandDeg, ex = this.counter.mode === 'max' ? Math.max : Math.min;
    const best = ex(...rep.samples.map(x => x[1]));
    let hold = 0;
    for (let i = 1; i < rep.samples.length; i++) {
      const [t0, s0] = rep.samples[i - 1], [t1] = rep.samples[i];
      if (Math.abs(s0 - best) <= band) hold += t1 - t0;
    }
    rep.topHoldSec = hold; rep.returnExtreme = ev.returnExtreme ?? null; rep.peakT = ev.tPeak;
    for (const f of (this.ex.completeChecks ? this.ex.completeChecks({ rep, view: this.view, cfg: this.cfg }) : [])) this._fault(f, f.tSec ?? ev.t, out);
    const n = this.reps.length + 1;
    const rec = {
      n, startSec: r2(ev.tStart), bottomSec: r2(ev.tPeak), endSec: r2(ev.t),
      durationSec: r2(ev.t - ev.tStart), descentSec: r2(ev.tPeak - ev.tStart), ascentSec: r2(ev.t - ev.tPeak),
      metrics: this.ex.repSummary({ rep, view: this.view, cfg: this.cfg }),
      faults: rep.faults.filter(f => f.severity !== 'tip').map(f => ({ type: f.type, cue: f.cue, severity: f.severity, tSec: f.tSec })),
      tips: rep.faults.filter(f => f.severity === 'tip').map(f => ({ type: f.type, cue: f.cue, tSec: f.tSec })),
      truncated: !!ev.truncated || undefined,
    };
    this.reps.push(rec);
    for (const f of rep.faults) this.faults.push({ ...f, rep: n });
    this.pending = null; this.sustain = {};
    out.reps = this.reps.length;
    out.events.push({ type: 'rep', rep: rec, clean: rec.faults.length === 0 });
  }

  _onPartial(ev, out) {
    const rec = { tSec: r2(ev.tPeak), bestExtreme: r1(ev.extreme), cue: this.ex.partialCue };
    this.partials.push(rec);
    this.pending = null; this.sustain = {};
    out.events.push({ type: 'partial', text: this.ex.partialCue, severity: 'warn', partial: rec });
  }

  /** Call when the clip ends or the client taps "End set". */
  endSet(t) {
    const out = { events: [], reps: this.reps.length, metrics: null, highlight: [], activeFaults: [] };
    if (this.badSince != null) { this.counter.reset(); this.pending = null; } // clip ended while the client was out of frame: don't guess
    for (const ev of this.counter.finish(t ?? this.lastT ?? 0)) {
      if (ev.type === 'peak') this._onPeak(ev, out);
      else if (ev.type === 'complete') this._onComplete(ev, out);
      else if (ev.type === 'partial') this._onPartial(ev, out);
    }
    return out;
  }

  /** Coach-facing JSON. `meta` = {mode:'live'|'upload', fileName, durationSec, clipId, now} */
  getSummary(meta = {}) {
    const byType = {}, bySeverity = {};
    for (const f of this.faults) {
      if (f.severity === 'tip') continue;
      byType[f.type] = (byType[f.type] || 0) + 1;
      bySeverity[f.severity] = (bySeverity[f.severity] || 0) + 1;
    }
    const duration = this.lastT != null && this.firstT != null ? this.lastT - this.firstT : 0;
    const cfgKey = this.ex.cfgKey;
    const faultList = this.faults.filter(f => f.severity !== 'tip').map(f => ({ rep: f.rep, type: f.type, cue: f.cue, severity: f.severity, tSec: f.tSec }));
    const tipList = this.faults.filter(f => f.severity === 'tip').map(f => ({ rep: f.rep, type: f.type, cue: f.cue, tSec: f.tSec }));
    return {
      schema: SCHEMA,
      generatedAt: (meta.now ?? new Date()).toISOString?.() ?? String(meta.now),
      schemaMinor: 1,   // additive revisions of v1 (1 = adds back squat, deadlift, bench press); strict v1 consumers keep working
      tool: { name: 'Pantheon Form Forge', version: this.cfg.version, model: this.cfg.assets.modelName, processing: 'on-device (no video uploaded)' },
      context: { clipId: meta.clipId || null },
      source: {
        mode: meta.mode || 'unknown', fileName: meta.fileName || null,
        durationSec: r2(meta.durationSec ?? duration), framesAnalyzed: this.frames,
        avgAnalysisFps: duration > 0 ? r1(this.frames / duration) : null,
        timestampsAre: meta.mode === 'upload' ? 'seconds into the uploaded clip' : 'seconds since the set started',
      },
      exercise: { id: this.ex.id, name: this.ex.name, view: this.view, viewRequested: this.requestedView },
      totals: {
        reps: this.reps.length,
        partialAttempts: this.partials.length,
        faults: faultList.filter(f => f.severity !== 'info').length,
        mildNotes: faultList.filter(f => f.severity === 'info').length,
        tips: tipList.length,
        cleanReps: this.reps.filter(r => r.faults.filter(f => f.severity !== 'info').length === 0).length,
        faultsByType: byType,
      },
      reps: this.reps,
      partialAttempts: this.partials,
      faults: faultList,
      tips: tipList,
      framing: {
        lowVisibilityFrames: this.lowVisFrames, noPoseFrames: this.noPoseFrames,
        problemFramePct: this.frames ? r1((100 * (this.lowVisFrames + this.noPoseFrames)) / this.frames) : 0,
      },
      thresholdsUsed: { general: this.cfg.general, exercise: this.cfg[cfgKey] },
      disclaimer: 'Coaching aid only. Not medical advice. Automated 2D pose estimation can be wrong; a coach should review. No results are promised or implied.',
    };
  }
}
