/* Geometry helpers. Everything works in PIXEL space (landmark x*width, y*height)
   so angles are not distorted by non-square video frames. Pure functions: no DOM. */

// MediaPipe Pose landmark indices (33-point model)
export const LM = {
  NOSE: 0, L_EAR: 7, R_EAR: 8,
  L_SHOULDER: 11, R_SHOULDER: 12, L_ELBOW: 13, R_ELBOW: 14, L_WRIST: 15, R_WRIST: 16,
  L_HIP: 23, R_HIP: 24, L_KNEE: 25, R_KNEE: 26, L_ANKLE: 27, R_ANKLE: 28,
  L_HEEL: 29, R_HEEL: 30, L_FOOT: 31, R_FOOT: 32,
};

export const SIDE = {
  L: { shoulder: LM.L_SHOULDER, elbow: LM.L_ELBOW, wrist: LM.L_WRIST, ear: LM.L_EAR, hip: LM.L_HIP, knee: LM.L_KNEE, ankle: LM.L_ANKLE, heel: LM.L_HEEL, foot: LM.L_FOOT },
  R: { shoulder: LM.R_SHOULDER, elbow: LM.R_ELBOW, wrist: LM.R_WRIST, ear: LM.R_EAR, hip: LM.R_HIP, knee: LM.R_KNEE, ankle: LM.R_ANKLE, heel: LM.R_HEEL, foot: LM.R_FOOT },
};

export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, v: Math.min(a.v, b.v) });
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Interior angle at b (degrees, 0–180) formed by a–b–c. */
export function angleDeg(a, b, c) {
  const v1x = a.x - b.x, v1y = a.y - b.y, v2x = c.x - b.x, v2y = c.y - b.y;
  const cross = Math.abs(v1x * v2y - v1y * v2x);
  const dot = v1x * v2x + v1y * v2y;
  return (Math.atan2(cross, dot) * 180) / Math.PI;
}

/** Degrees the segment hip→shoulder leans away from straight up (image up = -y). 0 = upright. */
export function leanFromVertical(hip, shoulder) {
  const dx = shoulder.x - hip.x, dy = shoulder.y - hip.y;
  return (Math.atan2(Math.abs(dx), -dy) * 180) / Math.PI;
}

/** Signed trunk lean in degrees: + = shoulders AHEAD of the hips in the facing direction (dir = +1 facing image-right, -1 facing left), − = leaning back. */
export function signedLean(hip, shoulder, dir) {
  return (Math.atan2((shoulder.x - hip.x) * dir, hip.y - shoulder.y) * 180) / Math.PI;
}

/**
 * Hip extension for the glute bridge: the angle at the hip measured on the FRONT of the body
 * (the side facing the ceiling). ~125° with hips down, 180° when shoulder–hip–knee are collinear,
 * >180° when the pelvis is pushed ABOVE the shoulder–knee line (over-arching proxy).
 * Assumes the camera is upright and the client is lying with the front of the body facing up.
 */
export function hipExtensionSigned(shoulder, hip, knee) {
  const unsigned = angleDeg(shoulder, hip, knee);
  const dx = knee.x - shoulder.x, dy = knee.y - shoulder.y;
  const len = Math.hypot(dx, dy) || 1;
  let nx = dy, ny = -dx;                 // a normal to the shoulder→knee line
  if (ny > 0) { nx = -nx; ny = -ny; }    // make it point toward image-up
  const offset = ((hip.x - shoulder.x) * nx + (hip.y - shoulder.y) * ny) / len; // >0 = hip above the line
  return offset > 0 ? 360 - unsigned : unsigned;
}

/** Convert one normalized landmark to pixel space. */
export function toPx(lm, w, h) {
  return { x: lm.x * w, y: lm.y * h, v: lm.visibility ?? 1, nx: lm.x, ny: lm.y };
}

/** Time-constant EMA smoothing of the 33 landmarks (in pixel space). */
export class LandmarkSmoother {
  constructor(tauSec) { this.tau = tauSec; this.prev = null; this.prevT = null; }
  reset() { this.prev = null; this.prevT = null; }
  apply(points, t) {
    if (!this.prev || this.tau <= 0 || this.prevT == null || t < this.prevT || t - this.prevT > 0.5) {
      this.prev = points.map(p => ({ ...p })); this.prevT = t; return this.prev;
    }
    const a = 1 - Math.exp(-(t - this.prevT) / this.tau);
    this.prev = points.map((p, i) => {
      const q = this.prev[i];
      return { x: q.x + a * (p.x - q.x), y: q.y + a * (p.y - q.y), v: p.v, nx: q.nx + a * (p.nx - q.nx), ny: q.ny + a * (p.ny - q.ny) };
    });
    this.prevT = t;
    return this.prev;
  }
}

export const median = arr => {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
