/* ==========================================================================
   PANTHEON FORM FORGE — CONFIG
   Every threshold the tracker uses lives in this one object. Tune here.

   HOW TO READ THE NUMBERS
   - "Knee angle" = interior angle at the knee (hip–knee–ankle) in the 2D image.
       ~175° = leg straight, ~90° = thigh roughly parallel to the floor.
   - "Hip extension" = angle at the hip (shoulder–hip–knee) for the glute bridge.
       ~125° = hips on floor, 180° = shoulders-hips-knees in a straight line,
       >180° = pelvis pushed above that line (over-arching proxy).
   - "Torso lean" = degrees the trunk (hip→shoulder) leans from vertical.
   - Thresholds are CONSERVATIVE on purpose: a cue only fires when the fault is
     clear, because 2D pose estimation has a few degrees of noise.
   - Bigger "…Max" numbers = more forgiving. For "depth" style numbers
     (knee angle that must be reached) a BIGGER number is more forgiving too.
   ========================================================================== */

export const CONFIG = {
  version: '0.1.0',

  /* ---- Where MediaPipe comes from (loaded client-side; no video is uploaded) ---- */
  assets: {
    // Pin the version so a CDN update can't silently change behaviour.
    visionBundleUrl: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/vision_bundle.mjs',
    wasmBaseUrl: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm',
    // "lite" = fastest, good on phones. Swap "lite" for "full" or "heavy" for accuracy on laptops.
    modelUrl: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
    modelName: 'pose_landmarker_lite',
    // To self-host (recommended for production), copy those files into /vendor and point these at them.
  },

  model: {
    delegate: 'GPU',               // 'GPU' (falls back to 'CPU' automatically) or 'CPU'. URL ?delegate=cpu overrides.
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  },

  /* ---- Shared by every exercise ---- */
  general: {
    minVisibility: 0.5,        // required joints must be at least this visible (0–1) or we ask the client to re-frame
    minVisibilityFar: 0.3,     // relaxed limit for the far-side leg in side views (it is partly hidden by the near leg)
    frameMargin: 0.01,         // a required joint closer than this (fraction of frame) to the edge counts as "out of frame"
    minBodyExtent: 0.20,       // at rest, the tracked joints must span at least this fraction of the frame (width or height) — else "move closer"
    framingDelaySec: 0.8,      // framing problem must last this long before the cue shows (avoids flicker)
    abortRepAfterSec: 2.0,     // if the client is lost (framing problem) this long mid-rep, that rep is abandoned, not guessed
    smoothingTauSec: 0.06,     // landmark smoothing time-constant. Bigger = smoother but laggier. 0 = off.
    faultSustainSec: 0.25,     // a live fault must persist this long before it is called out and counted
    cueHoldSec: 2.5,           // how long a coaching cue stays on screen
    speechCooldownSec: 5,      // don't repeat the same spoken cue more often than this
    minRepDurationSec: 0.7,    // faster "reps" than this are treated as pose jitter, not reps
    holdBandDeg: 5,            // "time at the top" = time spent within this many degrees of the best point of the rep
    autoViewFrontRatio: 0.45,  // goblet "Auto" view: shoulder-width ÷ torso-length above this = front view
  },

  /* =======================================================================
     GOBLET SQUAT  (side OR front camera)
     ======================================================================= */
  goblet: {
    /* SIDE view — rep counting is driven by knee angle (degrees) */
    side: {
      restKnee: 160,        // knee angle ≥ this = standing / rep finished
      startKnee: 150,       // knee angle < this = a rep has started
      countKnee: 140,       // bottom must get below this to COUNT as a rep (else it is a "partial")
      depthKnee: 110,       // FAULT "Sit deeper" if bottom knee angle is still above this (≈ thighs a bit above parallel)
      reversalDeg: 8,       // how far the angle must rebound to decide the bottom was reached
      deepGateKnee: 130,    // torso-lean & heel checks only run once knee angle is below this (i.e. actually squatting)
      maxTorsoLeanDeg: 55,  // FAULT "Chest up" if trunk leans more than this from vertical in the deep part
      heelRiseShinFrac: 0.08, // FAULT "Heels down" if heel rises > this × shin length vs. its standing baseline (noisy; set 99 to disable)
    },
    /* FRONT view — knee angle is unreliable face-on, so we track how far the hips drop
       as a PERCENT of standing hip-to-ankle distance (auto-calibrated from the standing start). */
    front: {
      restPct: 94,          // hip height ≥ this % of standing = rep finished
      startPct: 90,         // < this % = rep started
      countPct: 82,         // bottom must get below this % to count
      depthPct: 68,         // FAULT "Sit deeper" if bottom is still above this % (parallel ≈ 50–55 %)
      reversalPct: 4,
      deepGatePct: 85,      // valgus check only runs once hips are below this %
      valgusKneeAnkleRatio: 0.80, // FAULT "Knees out" if knee-to-knee width < this × ankle-to-ankle width
      minAnkleWidthFrac: 0.40,    // ignore valgus check if ankles are closer than this × shoulder width (ratio becomes unstable)
    },
  },

  /* =======================================================================
     SPLIT SQUAT  (side camera)
     ======================================================================= */
  split: {
    restKnee: 150,          // FRONT knee angle ≥ this = top of rep
    startKnee: 140,
    countKnee: 125,         // front knee must bend below this to count
    frontKneeMax: 105,      // FAULT "Sink lower" if the front knee bottom angle stays above this (target ≈ 90°)
    rearKneeMax: 125,       // FAULT "Drop your back knee" if the rear knee never bends below this (target ≈ 90–110°)
    maxTorsoLeanDeg: 30,    // FAULT "Stay tall" if trunk leans more than this from vertical (slight forward lean is OK)
    kneeOverToeShinFrac: 0.35, // MILD note only: front knee beyond toes by more than this × shin length
    reversalDeg: 8,
    deepGateKnee: 130,      // lean / knee-over-toe checks only run below this front-knee angle
  },

  /* =======================================================================
     GLUTE BRIDGE  (side camera)
     ======================================================================= */
  bridge: {
    restHip: 140,           // hip extension ≤ this = hips down / rep finished
    startHip: 147,          // > this = rep started
    countHip: 155,          // top must exceed this to count
    topHip: 165,            // FAULT "Drive your hips higher" if the peak stays below this (180 = perfectly straight)
    overExtHip: 192,        // FAULT "Ribs down" (lumbar over-extension proxy) if hip extension exceeds this (>180 = arched)
    kneeAngleMin: 65,       // knee angle at the top below this → "Slide feet out a little"
    kneeAngleMax: 115,      // knee angle at the top above this → "Pull feet in closer" (target ≈ 90°)
    topHoldMinSec: 0.4,     // TIP (not a fault) if time spent near the top is shorter than this: "Squeeze glutes at top"
    reversalDeg: 6,
  },
};
