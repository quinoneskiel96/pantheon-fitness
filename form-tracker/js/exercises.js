/* Exercise definitions: what to measure each frame, how reps are counted, and which faults to flag.
   All thresholds come from CONFIG (config.js). No DOM in here, so it is unit-testable in Node. */
import { LM, SIDE, dist, mid, angleDeg, leanFromVertical, hipExtensionSigned, median } from './geometry.js';

const round = (x, d = 1) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const vis = (P, i, min) => P[i] && P[i].v >= min;

/* ------------------------------------------------------------------ GOBLET SQUAT */
const goblet = {
  id: 'goblet_squat',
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

export const EXERCISES = { goblet_squat: goblet, split_squat: split, glute_bridge: bridge };
export { median };
