/* Exercise definitions: what to measure each frame, how reps are counted, and which faults to flag.
   All thresholds come from CONFIG (config.js). No DOM in here, so it is unit-testable in Node. */
import { LM, SIDE, dist, mid, angleDeg, leanFromVertical, signedLean, hipExtensionSigned, median } from './geometry.js';

const round = (x, d = 1) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const vis = (P, i, min) => P[i] && P[i].v >= min;

/* ------------------------------------------------------------------ GOBLET SQUAT */
const goblet = {
  id: 'goblet_squat',
  cfgKey: 'goblet',
  name: 'Goblet Squat',
  views: [
    { id: 'auto', label: 'Auto-detect' },
    { id: 'side', label: 'Side view' },
    { id: 'front', label: 'Front view' },
  ],
  defaultView: 'auto',
  setup: {
    side: 'Camera 6–8 ft away at hip height, filming your SIDE. Whole body in frame, feet included. Checks: depth, chest-up (torso lean), heels down.',
    front: 'Camera 6–8 ft away at hip height, facing you. Whole body in frame. Checks: depth and knees-out (knee cave). Torso lean and heels need the side view.',
    auto: 'Auto-detect picks side or front from your shoulder width. For best results choose the view yourself.',
  },
  partialCue: 'Go lower to count the rep',
  supportsAuto: true,

  counter(cfg, view) {
    if (view === 'front') {
      const c = cfg.goblet.front;
      return { mode: 'min', rest: c.restPct, start: c.startPct, count: c.countPct, reversal: c.reversalPct };
    }
    const c = cfg.goblet.side;
    return { mode: 'min', rest: c.restKnee, start: c.startKnee, count: c.countKnee, reversal: c.reversalDeg };
  },

  required(view, side) {
    if (view === 'front') {
      return { near: [LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP, LM.L_KNEE, LM.R_KNEE, LM.L_ANKLE, LM.R_ANKLE], far: [] };
    }
    const s = SIDE[side];
    return { near: [s.shoulder, s.hip, s.knee, s.ankle], far: [] };
  },

  newState: () => ({ ref: null, heelBase: null }),

  measure({ P, view, side, cfg, st, phase }) {
    if (view === 'front') {
      const c = cfg.goblet.front;
      const hipM = mid(P[LM.L_HIP], P[LM.R_HIP]);
      const ankM = mid(P[LM.L_ANKLE], P[LM.R_ANKLE]);
      const d = dist(hipM, ankM);
      if (st.ref == null) st.ref = d;
      let pct = (100 * d) / st.ref;
      if (phase === 'rest' && pct >= 97) { st.ref += 0.05 * (d - st.ref); pct = (100 * d) / st.ref; } // follow slow camera/stance changes while standing
      const shoulderW = Math.abs(P[LM.L_SHOULDER].x - P[LM.R_SHOULDER].x);
      const ankleW = Math.abs(P[LM.L_ANKLE].x - P[LM.R_ANKLE].x);
      const kneeW = Math.abs(P[LM.L_KNEE].x - P[LM.R_KNEE].x);
      const ankleOk = ankleW >= c.minAnkleWidthFrac * shoulderW && ankleW > 1;
      const ratio = ankleOk ? kneeW / ankleW : null;
      const deep = pct < c.deepGatePct;
      return {
        signal: pct,
        metrics: { hipHeightPct: pct, kneeAnkleRatio: ratio, kneeAnkleRatioDeep: deep ? ratio : null },
      };
    }
    const c = cfg.goblet.side, s = SIDE[side];
    const hip = P[s.hip], knee = P[s.knee], ankle = P[s.ankle], sho = P[s.shoulder];
    const kneeAngle = angleDeg(hip, knee, ankle);
    const lean = leanFromVertical(hip, sho);
    const thigh = dist(hip, knee) || 1, shin = dist(knee, ankle) || 1;
    const deep = kneeAngle < c.deepGateKnee;
    let heelRise = null;
    if (vis(P, s.heel, 0.5) && vis(P, s.foot, 0.5)) {
      const dy = P[s.foot].y - P[s.heel].y; // >0 when heel is above toes in the image
      if (phase === 'rest') st.heelBase = st.heelBase == null ? dy : st.heelBase + 0.1 * (dy - st.heelBase);
      if (st.heelBase != null && deep) heelRise = (dy - st.heelBase) / shin;
    }
    return {
      signal: kneeAngle,
      metrics: {
        kneeAngle, torsoLean: lean, torsoLeanDeep: deep ? lean : null,
        hipBelowKnee: (hip.y - knee.y) / thigh, // >= 0 means hip crease at/below knee level (side view)
        heelRise,
      },
    };
  },

  live({ metrics: m, view, cfg }) {
    if (view === 'front') {
      const c = cfg.goblet.front;
      return [{ type: 'knee_valgus', text: 'Knees out', severity: 'warn', joints: [LM.L_KNEE, LM.R_KNEE],
        active: m.kneeAnkleRatioDeep != null && m.kneeAnkleRatioDeep < c.valgusKneeAnkleRatio }];
    }
    const c = cfg.goblet.side;
    return [
      { type: 'torso_lean', text: 'Chest up', severity: 'warn', joints: 'torso', active: m.torsoLeanDeep != null && m.torsoLeanDeep > c.maxTorsoLeanDeg },
      { type: 'heels_lifting', text: 'Heels down', severity: 'warn', joints: 'heel', active: m.heelRise != null && m.heelRise > c.heelRiseShinFrac },
    ];
  },

  peakChecks({ rep, view, cfg }) {
    const out = [];
    if (view === 'front') {
      const lo = rep.extremes.hipHeightPct?.min;
      if (lo != null && lo > cfg.goblet.front.depthPct) out.push({ type: 'depth', text: 'Sit deeper', severity: 'warn', joints: 'hips' });
    } else {
      const lo = rep.extremes.kneeAngle?.min;
      if (lo != null && lo > cfg.goblet.side.depthKnee) out.push({ type: 'depth', text: 'Sit deeper', severity: 'warn', joints: 'hips' });
    }
    return out;
  },

  repSummary({ rep, view }) {
    const e = rep.extremes;
    if (view === 'front') {
      return {
        bottomHipHeightPct: round(e.hipHeightPct?.min),
        minKneeToAnkleWidthRatio: round(e.kneeAnkleRatioDeep?.min, 2),
      };
    }
    return {
      bottomKneeAngleDeg: round(e.kneeAngle?.min),
      peakTorsoLeanDeg: round(e.torsoLeanDeep?.max),
      hipBelowKneeAtBottom: rep.atPeak.hipBelowKnee == null ? null : rep.atPeak.hipBelowKnee >= 0,
      maxHeelRiseShinFrac: round(e.heelRise?.max, 3),
    };
  },

  hud(m, view) {
    if (view === 'front') {
      return [
        { label: 'Hip height', value: round(m.hipHeightPct, 0), unit: '%' },
        { label: 'Knee/ankle width', value: round(m.kneeAnkleRatio, 2), unit: '×' },
      ];
    }
    return [
      { label: 'Knee angle', value: round(m.kneeAngle, 0), unit: '°' },
      { label: 'Torso lean', value: round(m.torsoLean, 0), unit: '°' },
    ];
  },

  /** Goblet "Auto" view: ratio of shoulder width to torso length (big = facing the camera). */
  viewRatio(P) {
    const sw = Math.abs(P[LM.L_SHOULDER].x - P[LM.R_SHOULDER].x);
    const torso = dist(mid(P[LM.L_SHOULDER], P[LM.R_SHOULDER]), mid(P[LM.L_HIP], P[LM.R_HIP])) || 1;
    return sw / torso;
  },
};

/* ------------------------------------------------------------------ SPLIT SQUAT */
const split = {
  id: 'split_squat',
  cfgKey: 'split',
  name: 'Split Squat',
  views: [{ id: 'side', label: 'Side view' }],
  defaultView: 'side',
  setup: {
    side: 'Camera 6–8 ft away at hip height, filming your SIDE, both legs and feet in frame. Checks: front-knee depth (~90°), rear-knee depth, upright torso, and a mild flag if the front knee travels far past the toes.',
  },
  partialCue: 'Go a little lower to count the rep',

  counter(cfg) {
    const c = cfg.split;
    return { mode: 'min', rest: c.restKnee, start: c.startKnee, count: c.countKnee, reversal: c.reversalDeg };
  },

  required(view, side) {
    const s = SIDE[side];
    return { near: [s.shoulder, s.hip, s.knee, s.ankle], far: [LM.L_HIP, LM.R_HIP, LM.L_KNEE, LM.R_KNEE, LM.L_ANKLE, LM.R_ANKLE] };
  },

  newState: () => ({ front: null, dir: 1, dirHist: [] }),

  /** Which leg is in front is decided while the client is at the top (rest) and then frozen for the rep. */
  measure({ P, side, cfg, st, phase }) {
    const c = cfg.split;
    // facing direction from toe-vs-heel on both feet (fallback: nose vs hips)
    const dxs = [];
    for (const [h, f] of [[LM.L_HEEL, LM.L_FOOT], [LM.R_HEEL, LM.R_FOOT]]) if (vis(P, h, 0.4) && vis(P, f, 0.4)) dxs.push(P[f].x - P[h].x);
    let dir = dxs.length ? Math.sign(dxs.reduce((a, b) => a + b, 0)) : Math.sign(P[LM.NOSE].x - mid(P[LM.L_HIP], P[LM.R_HIP]).x);
    if (phase === 'rest' || st.front == null) {
      if (dir) { st.dirHist.push(dir); if (st.dirHist.length > 15) st.dirHist.shift(); st.dir = Math.sign(st.dirHist.reduce((a, b) => a + b, 0)) || st.dir; }
      const L = P[LM.L_ANKLE].x * st.dir, R = P[LM.R_ANKLE].x * st.dir;
      const thigh = dist(P[LM.L_HIP], P[LM.L_KNEE]) || 1;
      if (st.front == null || Math.abs(L - R) > 0.15 * thigh) st.front = L > R ? 'L' : 'R';
    }
    const f = SIDE[st.front], r = SIDE[st.front === 'L' ? 'R' : 'L'], n = SIDE[side];
    const frontKnee = angleDeg(P[f.hip], P[f.knee], P[f.ankle]);
    const rearKnee = angleDeg(P[r.hip], P[r.knee], P[r.ankle]);
    const lean = leanFromVertical(P[n.hip], P[n.shoulder]);
    const shin = dist(P[f.knee], P[f.ankle]) || 1;
    const deep = frontKnee < c.deepGateKnee;
    let overToe = null;
    if (deep && vis(P, f.foot, 0.4)) overToe = ((P[f.knee].x - P[f.foot].x) * st.dir) / shin; // >0: knee beyond toes
    return {
      signal: frontKnee,
      metrics: { frontKneeAngle: frontKnee, rearKneeAngle: rearKnee, torsoLean: lean, torsoLeanDeep: deep ? lean : null, kneeOverToe: overToe, frontLeg: st.front },
    };
  },

  live({ metrics: m, cfg }) {
    const c = cfg.split;
    return [
      { type: 'torso_lean', text: 'Stay tall', severity: 'warn', joints: 'torso', active: m.torsoLeanDeep != null && m.torsoLeanDeep > c.maxTorsoLeanDeg },
      { type: 'knee_over_toe', text: 'Sit back a touch — knee well past toes', severity: 'info', joints: 'frontknee',
        active: m.kneeOverToe != null && m.kneeOverToe > c.kneeOverToeShinFrac },
    ];
  },

  peakChecks({ rep, cfg }) {
    const c = cfg.split, out = [];
    const fk = rep.extremes.frontKneeAngle?.min, rk = rep.extremes.rearKneeAngle?.min;
    if (fk != null && fk > c.frontKneeMax) out.push({ type: 'depth', text: 'Sink lower — aim for a 90° front knee', severity: 'warn', joints: 'frontknee' });
    if (rk != null && rk > c.rearKneeMax) out.push({ type: 'rear_knee', text: 'Drop your back knee', severity: 'warn', joints: 'rearknee' });
    return out;
  },

  repSummary({ rep }) {
    const e = rep.extremes;
    return {
      frontLeg: rep.atPeak.frontLeg ?? null,
      bottomFrontKneeAngleDeg: round(e.frontKneeAngle?.min),
      bottomRearKneeAngleDeg: round(e.rearKneeAngle?.min),
      peakTorsoLeanDeg: round(e.torsoLeanDeep?.max),
      maxKneeOverToeShinFrac: round(e.kneeOverToe?.max, 2),
    };
  },

  hud(m) {
    return [
      { label: 'Front knee', value: round(m.frontKneeAngle, 0), unit: '°' },
      { label: 'Rear knee', value: round(m.rearKneeAngle, 0), unit: '°' },
      { label: 'Torso lean', value: round(m.torsoLean, 0), unit: '°' },
    ];
  },
};

/* ------------------------------------------------------------------ GLUTE BRIDGE */
const bridge = {
  id: 'glute_bridge',
  cfgKey: 'bridge',
  name: 'Glute Bridge',
  views: [{ id: 'side', label: 'Side view' }],
  defaultView: 'side',
  setup: {
    side: 'Lie on your back, camera 5–7 ft away at floor level filming your SIDE (shoulders to feet in frame, head toward one edge). Checks: hip height at the top, over-arching, foot position (~90° knee), and a squeeze-at-the-top reminder.',
  },
  partialCue: 'Lift your hips higher to count the rep',

  counter(cfg) {
    const c = cfg.bridge;
    return { mode: 'max', rest: c.restHip, start: c.startHip, count: c.countHip, reversal: c.reversalDeg, topLevel: c.topHip - 5 };
  },

  required(view, side) {
    const s = SIDE[side];
    return { near: [s.shoulder, s.hip, s.knee, s.ankle], far: [] };
  },

  newState: () => ({}),

  measure({ P, side }) {
    const s = SIDE[side];
    const ext = hipExtensionSigned(P[s.shoulder], P[s.hip], P[s.knee]);
    const knee = angleDeg(P[s.hip], P[s.knee], P[s.ankle]);
    return { signal: ext, metrics: { hipExtension: ext, kneeAngle: knee } };
  },

  live({ metrics: m, cfg }) {
    return [{ type: 'lumbar_overextension', text: 'Ribs down — don’t over-arch', severity: 'warn', joints: ['hip'], active: m.hipExtension > cfg.bridge.overExtHip }];
  },

  peakChecks({ rep, cfg }) {
    const c = cfg.bridge, out = [];
    const top = rep.extremes.hipExtension?.max, kneeAtTop = rep.atPeak.kneeAngle;
    if (top != null && top < c.topHip) out.push({ type: 'hip_height', text: 'Drive your hips higher', severity: 'warn', joints: ['hip'] });
    if (kneeAtTop != null && kneeAtTop > c.kneeAngleMax) out.push({ type: 'foot_position', text: 'Pull your feet in closer', severity: 'warn', joints: ['knee'] });
    if (kneeAtTop != null && kneeAtTop < c.kneeAngleMin) out.push({ type: 'foot_position', text: 'Slide your feet out a little', severity: 'warn', joints: ['knee'] });
    return out;
  },

  /** Runs when a counted rep finishes: tips are coaching reminders, not faults. */
  completeChecks({ rep, cfg }) {
    const out = [];
    if (rep.topHoldSec < cfg.bridge.topHoldMinSec && (rep.extremes.hipExtension?.max ?? 0) >= cfg.bridge.topHip) {
      out.push({ type: 'squeeze_tip', text: 'Squeeze glutes at the top — pause 1 second', severity: 'tip', joints: [] });
    }
    return out;
  },

  /** Shown live the moment the client reaches the top. */
  topReachedTip: 'Squeeze glutes at the top',

  repSummary({ rep }) {
    const e = rep.extremes;
    return {
      peakHipExtensionDeg: round(e.hipExtension?.max),
      kneeAngleAtTopDeg: round(rep.atPeak.kneeAngle),
      topHoldSec: round(rep.topHoldSec, 2),
    };
  },

  hud(m) {
    return [
      { label: 'Hip extension', value: round(m.hipExtension, 0), unit: '°' },
      { label: 'Knee angle', value: round(m.kneeAngle, 0), unit: '°' },
    ];
  },
};

/* ------------------------------------------------------------------ BARBELL BACK SQUAT */
/** Torso lean at the bottom vs. ~40 % of the way up: a lean that INCREASES while rising = hips rising faster than shoulders ("good-morning"). */
function goodMorning(rep, c) {
  const S = rep.samples; if (!S || S.length < 6) return null;
  let i0 = 0; for (let i = 1; i < S.length; i++) if (S[i][1] < S[i0][1]) i0 = i;        // bottom = lowest knee angle
  const bottom = S[i0][1], span = c.restKnee - bottom; if (span < 20) return null;
  const lean0 = S[i0][2].torsoLean;
  for (let j = i0 + 1; j < S.length; j++) {
    if ((S[j][1] - bottom) / span >= c.goodMorningCheckpoint) return { delta: S[j][2].torsoLean - lean0, t: S[j][0] };
  }
  return null;
}

const backSquat = {
  id: 'back_squat',
  cfgKey: 'backSquat',
  name: 'Barbell Back Squat',
  views: [{ id: 'side', label: 'Side view (primary)' }, { id: 'front', label: 'Front view (optional)' }],
  defaultView: 'side',
  setup: {
    side: 'Camera 8–10 ft away at hip height, filming your SIDE (true 90° to the bar), whole body and bar in frame, feet included. Checks: depth (hip at/below knee), torso lean, "good-morning" (hips rising faster than shoulders), heels. Leave the near side of your body unobstructed by the rack.',
    front: 'Camera 8–10 ft away at hip height, facing you, whole body in frame. Checks: depth and knees-out (knee cave), plus a mild even-hips note. Torso lean, good-morning and heels need the side view.',
  },
  partialCue: 'Go lower to count the rep',

  counter(cfg, view) {
    if (view === 'front') { const c = cfg.backSquat.front; return { mode: 'min', rest: c.restPct, start: c.startPct, count: c.countPct, reversal: c.reversalPct }; }
    const c = cfg.backSquat.side;
    return { mode: 'min', rest: c.restKnee, start: c.startKnee, count: c.countKnee, reversal: c.reversalDeg };
  },

  required(view, side) {
    if (view === 'front') return { near: [LM.L_SHOULDER, LM.R_SHOULDER, LM.L_HIP, LM.R_HIP, LM.L_KNEE, LM.R_KNEE, LM.L_ANKLE, LM.R_ANKLE], far: [] };
    const s = SIDE[side];
    return { near: [s.shoulder, s.hip, s.knee, s.ankle], far: [] };
  },

  newState: () => ({ ref: null, heelBase: null, shiftBase: null }),

  measure({ P, view, side, cfg, st, phase }) {
    if (view === 'front') {
      const c = cfg.backSquat.front;
      const hipM = mid(P[LM.L_HIP], P[LM.R_HIP]), ankM = mid(P[LM.L_ANKLE], P[LM.R_ANKLE]);
      const d = dist(hipM, ankM);
      if (st.ref == null) st.ref = d;
      let pct = (100 * d) / st.ref;
      const offset = hipM.x - ankM.x;
      if (phase === 'rest' && pct >= 97) {
        st.ref += 0.05 * (d - st.ref); pct = (100 * d) / st.ref;
        st.shiftBase = st.shiftBase == null ? offset : st.shiftBase + 0.1 * (offset - st.shiftBase);
      }
      const shoulderW = Math.abs(P[LM.L_SHOULDER].x - P[LM.R_SHOULDER].x) || 1;
      const ankleW = Math.abs(P[LM.L_ANKLE].x - P[LM.R_ANKLE].x), kneeW = Math.abs(P[LM.L_KNEE].x - P[LM.R_KNEE].x);
      const ratio = ankleW >= c.minAnkleWidthFrac * shoulderW && ankleW > 1 ? kneeW / ankleW : null;
      const deep = pct < c.deepGatePct;
      const shift = st.shiftBase == null ? null : Math.abs(offset - st.shiftBase) / shoulderW;
      const tilt = (Math.atan2(Math.abs(P[LM.L_HIP].y - P[LM.R_HIP].y), Math.abs(P[LM.L_HIP].x - P[LM.R_HIP].x) || 1) * 180) / Math.PI;
      return { signal: pct, metrics: {
        hipHeightPct: pct, kneeAnkleRatio: ratio, kneeAnkleRatioDeep: deep ? ratio : null,
        hipShiftDeep: deep ? shift : null, hipTiltDeep: deep ? tilt : null } };
    }
    const c = cfg.backSquat.side, s = SIDE[side];
    const hip = P[s.hip], knee = P[s.knee], ankle = P[s.ankle], sho = P[s.shoulder];
    const kneeAngle = angleDeg(hip, knee, ankle);
    const lean = leanFromVertical(hip, sho);
    const thigh = dist(hip, knee) || 1, shin = dist(knee, ankle) || 1;
    const deep = kneeAngle < c.deepGateKnee;
    let heelRise = null;
    if (vis(P, s.heel, 0.5) && vis(P, s.foot, 0.5)) {
      const dy = P[s.foot].y - P[s.heel].y;
      if (phase === 'rest') st.heelBase = st.heelBase == null ? dy : st.heelBase + 0.1 * (dy - st.heelBase);
      if (st.heelBase != null && deep) heelRise = (dy - st.heelBase) / shin;
    }
    return { signal: kneeAngle, metrics: {
      kneeAngle, torsoLean: lean, torsoLeanDeep: deep ? lean : null,
      hipRelKnee: (hip.y - knee.y) / thigh,   // ≥ 0 = hip joint at/below knee height; slightly negative still counts as depth (see depthHipAboveKneeFrac)
      heelRise } };
  },

  live({ metrics: m, view, cfg }) {
    if (view === 'front') {
      const c = cfg.backSquat.front;
      return [
        { type: 'knee_valgus', text: 'Knees out', severity: 'warn', joints: [LM.L_KNEE, LM.R_KNEE], active: m.kneeAnkleRatioDeep != null && m.kneeAnkleRatioDeep < c.valgusKneeAnkleRatio },
        { type: 'uneven_hips', text: 'Stay even', severity: 'info', joints: 'hips',
          active: (m.hipShiftDeep != null && m.hipShiftDeep > c.hipShiftShoulderWidths) || (m.hipTiltDeep != null && m.hipTiltDeep > c.hipTiltDeg) },
      ];
    }
    const c = cfg.backSquat.side;
    return [
      { type: 'torso_lean', text: 'Chest up, drive your back into the bar', severity: 'warn', joints: 'torso', active: m.torsoLeanDeep != null && m.torsoLeanDeep > c.maxTorsoLeanDeg },
      { type: 'heels_lifting', text: 'Heels down', severity: 'warn', joints: 'heel', active: m.heelRise != null && m.heelRise > c.heelRiseShinFrac },
    ];
  },

  peakChecks({ rep, view, cfg }) {
    const out = [];
    if (view === 'front') {
      const lo = rep.extremes.hipHeightPct?.min;
      if (lo != null && lo > cfg.backSquat.front.depthPct) out.push({ type: 'depth', text: 'Hit depth', severity: 'warn', joints: 'hips' });
    } else {
      const best = rep.extremes.hipRelKnee?.max;
      if (best != null && best < -cfg.backSquat.side.depthHipAboveKneeFrac) out.push({ type: 'depth', text: 'Hit depth', severity: 'warn', joints: 'hips' });
    }
    return out;
  },

  completeChecks({ rep, view, cfg }) {
    if (view === 'front') return [];
    const g = goodMorning(rep, cfg.backSquat.side);
    return g && g.delta > cfg.backSquat.side.goodMorningLeanIncreaseDeg
      ? [{ type: 'good_morning', text: 'Chest up, drive your back into the bar', severity: 'warn', joints: 'torso', tSec: g.t }] : [];
  },

  repSummary({ rep, view, cfg }) {
    const e = rep.extremes;
    if (view === 'front') return {
      bottomHipHeightPct: round(e.hipHeightPct?.min), minKneeToAnkleWidthRatio: round(e.kneeAnkleRatioDeep?.min, 2),
      maxHipShiftShoulderWidths: round(e.hipShiftDeep?.max, 2), maxHipTiltDeg: round(e.hipTiltDeep?.max),
    };
    const g = goodMorning(rep, cfg.backSquat.side);
    return {
      bottomKneeAngleDeg: round(e.kneeAngle?.min), hipRelKneeAtBottom: round(e.hipRelKnee?.max, 2),
      peakTorsoLeanDeg: round(e.torsoLeanDeep?.max), ascentLeanChangeDeg: round(g?.delta), maxHeelRiseShinFrac: round(e.heelRise?.max, 3),
    };
  },

  hud(m, view) {
    if (view === 'front') return [{ label: 'Hip height', value: round(m.hipHeightPct, 0), unit: '%' }, { label: 'Knee/ankle width', value: round(m.kneeAnkleRatio, 2), unit: '×' }];
    return [{ label: 'Knee angle', value: round(m.kneeAngle, 0), unit: '°' }, { label: 'Torso lean', value: round(m.torsoLean, 0), unit: '°' }, { label: 'Hip vs knee', value: round(m.hipRelKnee, 2), unit: '' }];
  },
};

/* ------------------------------------------------------------------ CONVENTIONAL DEADLIFT */
const deadlift = {
  id: 'deadlift',
  cfgKey: 'deadlift',
  name: 'Conventional Deadlift',
  views: [{ id: 'side', label: 'Side view' }],
  defaultView: 'side',
  setup: {
    side: 'Camera 8–10 ft away at hip height, filming your SIDE (90° to the bar), whole body and bar in frame, feet included. Start the set with the bar on the floor (setup position). Checks: hips shooting up first, bar drifting away, lockout, leaning back at lockout, and a rough proxy for back position change (review the video; it cannot see your spine).',
  },
  partialCue: 'Pull to full lockout to count the rep',

  counter(cfg) {
    const c = cfg.deadlift;
    return { mode: 'max', rest: c.restHip, start: c.startHip, count: c.countHip, reversal: c.reversalDeg, needsRestFirst: true };
  },

  required(view, side) { const s = SIDE[side]; return { near: [s.shoulder, s.hip, s.knee, s.ankle], far: [] }; },

  replayPreRoll: true,
  newState: () => ({ dir: 1, dirHist: [], barBase: null, curveBase: null, floorHip: null }),

  measure({ P, side, cfg, st, phase }) {
    const c = cfg.deadlift, s = SIDE[side];
    const sho = P[s.shoulder], hip = P[s.hip], knee = P[s.knee], ankle = P[s.ankle];
    const hipAngle = angleDeg(sho, hip, knee), kneeAngle = angleDeg(hip, knee, ankle);
    const atFloor = hipAngle <= c.restHip;
    // Facing direction: toes vs heel (any time at rest) plus, at the floor, shoulders & knees are always AHEAD of the hips. Frozen during a rep.
    if (phase === 'rest') {
      let vote = vis(P, s.heel, 0.4) && vis(P, s.foot, 0.4) ? Math.sign(P[s.foot].x - P[s.heel].x) : 0;
      if (atFloor) vote += 2 * Math.sign(sho.x - hip.x) + Math.sign(knee.x - hip.x);
      if (vote) { st.dirHist.push(Math.sign(vote)); if (st.dirHist.length > 25) st.dirHist.shift(); st.dir = Math.sign(st.dirHist.reduce((a, b) => a + b, 0)) || st.dir; }
    }
    const lean = signedLean(hip, sho, st.dir);               // + forward, − leaning back
    const shin = dist(knee, ankle) || 1;
    const pulling = hipAngle < c.pullGateHip;
    // floor baselines may only be learned while the lifter is SETTLED at the floor (not during the first part of the pull, which is still "rest" for the counter)
    if (phase === 'rest') st.floorHip = st.floorHip == null ? hipAngle : Math.min(st.floorHip + 0.05, hipAngle);
    const settled = phase === 'rest' && atFloor && hipAngle <= st.floorHip + 6;
    // bar position proxy = wrist x relative to ankle x (arms hang straight down from the shoulders onto the bar)
    let barDrift = null;
    if (vis(P, s.wrist, 0.4)) {
      const bx = ((P[s.wrist].x - ankle.x) * st.dir) / shin;
      if (settled) st.barBase = st.barBase == null ? bx : st.barBase + 0.1 * (bx - st.barBase);
      if (st.barBase != null && pulling) barDrift = bx - st.barBase;
    }
    // back-rounding PROXY = change of the hip–shoulder–ear angle vs. the floor position
    let backRoundDelta = null;
    if (vis(P, s.ear, 0.4)) {
      const curve = angleDeg(hip, sho, P[s.ear]);
      if (settled) st.curveBase = st.curveBase == null ? curve : st.curveBase + 0.1 * (curve - st.curveBase);
      if (st.curveBase != null && pulling) backRoundDelta = Math.abs(curve - st.curveBase);
    }
    return { signal: hipAngle, metrics: {
      hipAngle, kneeAngle, torsoLean: Math.abs(lean),
      leanBackTop: hipAngle > c.lockoutGateHip ? Math.max(0, -lean) : null,
      barDrift, backRoundDelta } };
  },

  live({ metrics: m, cfg }) {
    const c = cfg.deadlift;
    return [
      { type: 'bar_drift', text: 'Keep the bar close', severity: 'warn', joints: 'hands', active: m.barDrift != null && m.barDrift > c.barDriftShinFrac },
      { type: 'back_rounding_proxy', text: 'Possible back position change, review video', severity: c.backRoundSeverity, joints: 'ear', active: m.backRoundDelta != null && m.backRoundDelta > c.backRoundDeltaDeg },
    ];
  },

  peakChecks({ rep, cfg }) {
    const c = cfg.deadlift, e = rep.extremes, out = [];
    if ((e.hipAngle?.max ?? 999) < c.lockoutHip || (e.kneeAngle?.max ?? 999) < c.lockoutKnee) out.push({ type: 'incomplete_lockout', text: 'Finish your hips', severity: 'warn', joints: ['hip', 'knee'] });
    if ((e.leanBackTop?.max ?? 0) > c.overLeanBackDeg) out.push({ type: 'lean_back', text: 'Stand tall, don’t lean back', severity: 'warn', joints: 'torso' });
    const hs = hipsShoot(rep, c);
    if (hs && hs.kneeFrac < c.hipsShootKneeFrac) out.push({ type: 'hips_shoot_up', text: 'Chest up, push the floor', severity: 'warn', joints: ['hip'], tSec: hs.t });
    return out;
  },

  repSummary({ rep, cfg }) {
    const e = rep.extremes, hs = hipsShoot(rep, cfg.deadlift);
    return {
      peakHipAngleDeg: round(e.hipAngle?.max), peakKneeAngleDeg: round(e.kneeAngle?.max), leanBackAtTopDeg: round(e.leanBackTop?.max),
      kneeOpenedAtHipCheck: round(hs?.kneeFrac, 2), maxBarDriftShin: round(e.barDrift?.max, 2), maxBackRoundDeltaDeg: round(e.backRoundDelta?.max),
    };
  },

  hud(m) {
    return [{ label: 'Hip angle', value: round(m.hipAngle, 0), unit: '°' }, { label: 'Knee angle', value: round(m.kneeAngle, 0), unit: '°' }, { label: 'Torso lean', value: round(m.torsoLean, 0), unit: '°' }];
  },
};

/** When the hips have opened `hipsShootCheckpoint` of their range, how far have the knees opened? (small = hips shot up, knees stayed bent) */
function hipsShoot(rep, c) {
  const S = rep.samples, e = rep.extremes;
  if (!S || S.length < 6 || !e.hipAngle || !e.kneeAngle) return null;
  let iPk = 0; for (let i = 1; i < S.length; i++) if (S[i][1] > S[iPk][1]) iPk = i;
  let i0 = 0; for (let i = 1; i <= iPk; i++) if (S[i][1] < S[i0][1]) i0 = i;          // the floor position (lowest hip angle before the peak)
  const hip0 = S[i0][1], knee0 = S[i0][2].kneeAngle, hipSpan = e.hipAngle.max - hip0, kneeSpan = e.kneeAngle.max - knee0;
  if (hipSpan < 20 || kneeSpan < 15) return null;     // too little movement to judge
  for (let j = i0 + 1; j <= iPk; j++) {
    if ((S[j][1] - hip0) / hipSpan >= c.hipsShootCheckpoint) return { kneeFrac: (S[j][2].kneeAngle - knee0) / kneeSpan, t: S[j][0] };
  }
  return null;
}

/* ------------------------------------------------------------------ BARBELL BENCH PRESS */
const bench = {
  id: 'bench_press',
  cfgKey: 'bench',
  name: 'Barbell Bench Press',
  views: [{ id: 'side', label: 'Side view' }],
  defaultView: 'side',
  sideChain: ['shoulder', 'elbow', 'wrist', 'hip'],
  setup: {
    side: 'Lifter on the bench, camera 6–8 ft away at BENCH HEIGHT, exactly side-on (90° to the bar), head toward one edge, shoulder, elbow, wrist and hip all visible. Checks: depth to the chest, lockout, forearms vertical at the bottom, hips staying down. Not checked (needs a head-end/foot-end view): elbow flare, left/right uneven lockout.',
  },
  partialCue: 'Lower the bar to your chest to count the rep',

  counter(cfg) {
    const c = cfg.bench;
    return { mode: 'min', rest: c.restRise, start: c.startRise, count: c.countRise, reversal: c.reversalRise, settleSec: c.settleSec };
  },

  required(view, side) { const s = SIDE[side]; return { near: [s.shoulder, s.elbow, s.wrist, s.hip], far: [] }; },

  newState: () => ({ hipBase: null }),

  measure({ P, side, st, phase }) {
    const s = SIDE[side], sho = P[s.shoulder], elb = P[s.elbow], wri = P[s.wrist], hip = P[s.hip];
    const torso = dist(sho, hip) || 1;
    const wristRise = (sho.y - wri.y) / torso;                           // wrist height above the shoulder line, in torso lengths (arms extended ≈ 1.0–1.3)
    const elbowAngle = angleDeg(sho, elb, wri);
    const forearmTilt = (Math.atan2(Math.abs(wri.x - elb.x), elb.y - wri.y) * 180) / Math.PI; // 0 = forearm vertical
    const hipOffset = (hip.y - sho.y) / torso;
    // hip height relative to the shoulder line, versus where it rested before the rep (butt lifting off the bench raises it)
    if (phase === 'rest') st.hipBase = st.hipBase == null ? hipOffset : st.hipBase + 0.1 * (hipOffset - st.hipBase);
    const hipRise = st.hipBase == null ? null : st.hipBase - hipOffset;
    return { signal: wristRise, metrics: { wristRise, elbowAngle, forearmTilt, hipRise } };
  },

  live({ metrics: m, cfg }) {
    return [{ type: 'hips_up', text: 'Keep your hips down', severity: 'warn', joints: 'hip', active: m.hipRise != null && m.hipRise > cfg.bench.hipRiseTorsoFrac }];
  },
  peakChecks({ rep, cfg }) {
    const c = cfg.bench, out = [];
    const lo = rep.extremes.wristRise?.min;   // (side-on elbow angle is recorded in the summary but NOT used to judge depth: flared elbows foreshorten it)
    if (lo != null && lo > c.touchRise) out.push({ type: 'no_chest_touch', text: 'Touch your chest', severity: 'warn', joints: 'hands' });
    if (rep.atPeak.forearmTilt != null && rep.atPeak.forearmTilt > c.forearmTiltDeg) out.push({ type: 'wrists_not_stacked', text: 'Stack wrists over elbows', severity: 'warn', joints: ['wrist', 'elbow'] });
    return out;
  },
  completeChecks({ rep, cfg }) {
    const lock = lockoutElbow(rep);
    return lock != null && lock < cfg.bench.lockoutElbowDeg ? [{ type: 'incomplete_lockout', text: 'Lock it out', severity: 'warn', joints: ['elbow'] }] : [];
  },
  repSummary({ rep }) {
    const e = rep.extremes;
    return {
      bottomWristRiseTorso: round(e.wristRise?.min, 2), bottomElbowAngleDeg: round(rep.atPeak.elbowAngle), bottomForearmTiltDeg: round(rep.atPeak.forearmTilt),
      lockoutElbowDeg: round(lockoutElbow(rep)), maxHipRiseTorso: round(e.hipRise?.max, 2),
    };
  },
  hud(m) {
    return [{ label: 'Bar height', value: round(m.wristRise, 2), unit: '×torso' }, { label: 'Elbow', value: round(m.elbowAngle, 0), unit: '°' }, { label: 'Forearm tilt', value: round(m.forearmTilt, 0), unit: '°' }];
  },
};
/** best elbow extension reached AFTER the bottom of the rep (includes the settle window) */
function lockoutElbow(rep) {
  let best = null;
  for (const [t, , m] of rep.samples || []) if (t >= rep.peakT && (best == null || m.elbowAngle > best)) best = m.elbowAngle;
  return best;
}

export const EXERCISES = { goblet_squat: goblet, split_squat: split, glute_bridge: bridge, back_squat: backSquat, deadlift, bench_press: bench };
export { median };
