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
  version: '0.2.0',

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
    preRollSec: 1.0,           // how much at-rest history is kept in front of each rep (used by checks that compare against the starting position)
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

  /* =======================================================================
     BARBELL BACK SQUAT  (side view primary, front view optional)
     ======================================================================= */
  backSquat: {
    side: {
      restKnee: 160, startKnee: 150, countKnee: 140, reversalDeg: 8,   // rep counting on knee angle (same idea as goblet squat)
      depthHipAboveKneeFrac: 0.08, // FAULT "Hit depth" if the hip joint never gets within this × thigh length of knee height
                                   // (hip joint centre ≈ crease level; 0.08 forgives ~3 cm of landmark noise). 0 = hip exactly level with knee.
      deepGateKnee: 130,           // lean / heel checks only run below this knee angle
      maxTorsoLeanDeg: 65,         // FAULT "Chest up…" if trunk leans more than this from vertical at depth (low-bar squats legitimately lean 45–55°)
      goodMorningLeanIncreaseDeg: 12, // FAULT "Chest up…" (good-morning) if the trunk leans FORWARD by this many more degrees
                                      // by 40 % of the way up than it did at the bottom (hips rising faster than shoulders)
      goodMorningCheckpoint: 0.4,  // fraction of the way from the bottom knee angle back to `restKnee` at which the lean is re-measured
      heelRiseShinFrac: 0.08,      // FAULT "Heels down" (noisy; 99 disables)
    },
    front: {
      restPct: 94, startPct: 90, countPct: 82, reversalPct: 4,
      depthPct: 66,                // FAULT "Hit depth" if hips never get below this % of standing hip height (parallel ≈ 50–55 %)
      deepGatePct: 85,
      valgusKneeAnkleRatio: 0.80, minAnkleWidthFrac: 0.40,            // FAULT "Knees out" (same definition as goblet front)
      hipShiftShoulderWidths: 0.25, // MILD NOTE "Stay even" if hips drift sideways this many shoulder-widths from their standing position at depth
      hipTiltDeg: 9,               // MILD NOTE "Stay even" if the hip line tilts more than this from horizontal at depth
    },
  },

  /* =======================================================================
     CONVENTIONAL DEADLIFT  (side view, camera ~hip height, ~8 ft away)
     rep = floor → lockout → floor, counted on hip angle (shoulder–hip–knee)
     ======================================================================= */
  deadlift: {
    restHip: 125,        // hip angle ≤ this = bar at/near the floor (rep finished, ready for the next). The set must START at the floor
                         // (standing-before-setup frames are ignored until the lifter has been at the floor once).
    startHip: 135,       // > this = the pull has started
    countHip: 155,       // peak must exceed this to count as a rep (else a "partial")
    reversalDeg: 8,
    lockoutHip: 168,     // FAULT "Finish your hips" if peak hip angle is below this (180 = fully extended)
    lockoutKnee: 165,    // …or if the knee never gets past this
    overLeanBackDeg: 10, // FAULT "Stand tall, don't lean back" if the trunk leans BACK more than this at lockout (hip angle > 150°)
    lockoutGateHip: 150,
    hipsShootCheckpoint: 0.35, // when the hip angle has opened this fraction of its total range…
    hipsShootKneeFrac: 0.10,   // …FAULT "Chest up, push the floor" if the knee has opened less than this fraction of ITS range (hips shot up, knees stayed bent)
    barDriftShinFrac: 0.45,    // FAULT "Keep the bar close" if the wrist drifts forward of its floor position by more than this × shin length (pull phase)
    pullGateHip: 150,          // bar-drift / back-round checks only run while hip angle is below this
    backRoundDeltaDeg: 25,     // PROXY: hip–shoulder–ear angle changes by more than this from its floor-position value during the pull
    backRoundSeverity: 'info', // 'info' = mild note (default: this is only a proxy) or 'warn' = counted as a fault
  },

  /* =======================================================================
     BARBELL BENCH PRESS  (side view, lifter lying on bench, camera at bench height)
     rep = lockout → chest → lockout, counted on WRIST HEIGHT above the shoulder line, in torso lengths
     (side-on elbow angles are unreliable when elbows flare toward/away from the camera; wrist height is not)
     ======================================================================= */
  bench: {
    minVisibility: 0.6,     // stricter than other lifts: pose tracking while lying down is weaker, so we refuse to guess
    restRise: 0.90,         // wrist ≥ this × torso length above the shoulder = arms (nearly) extended: rep finished / at lockout
    startRise: 0.80,        // < this = the bar has started down
    countRise: 0.70,        // bottom must get below this to count (else partial "Lower the bar to your chest")
    touchRise: 0.50,        // FAULT "Touch your chest" if the bottom stays ABOVE this (≈ bar 6–8 cm off the chest; a touch is ≈ 0.3). Must stay < countRise.
    reversalRise: 0.06,
    settleSec: 0.4,         // after the bar returns to the top, keep measuring this long to see the real lockout
    lockoutElbowDeg: 160,   // FAULT "Lock it out" if the elbow angle never exceeds this after the bottom
    forearmTiltDeg: 22,     // FAULT "Stack wrists over elbows" if at the bottom the forearm is tilted more than this from vertical
    hipRiseTorsoFrac: 0.12, // FAULT "Keep your hips down" if the hip rises more than this × torso length relative to the shoulder line vs. its resting position
  },
};
