/* cycle.js: the War Machine v3 production cycle, planned once and sampled by every renderer.

   One plan drives the shaded 3D viewer (viewer/anim.js), the line-art page (lineart/) and the video capture,
   so timings match frame for frame. Plain script: sets globalThis.WMCycle (browser) / module.exports (node).

   Kinematics  Rosie 1400 chain of the site's rosie-hlr-edges.bin (= amr-cad-work/kinematics.json): link frames
               axis-parallel at home, pivots in the parent frame, degrees, right-hand rule. Joint limits are the
               RosieOS rosie_1400_v3 URDF limits in this chain's convention (J5 = J5_urdf + 90, J6 = -J6_urdf),
               as in the site's cell-hlr.js.
   Speeds      Robot rapids (every move but the weld) are multiples of the RosieOS rosie_1400_v3 config.json
               `planning.joints` policy x PLAN_MARGIN 0.95 (42.75 / 85.5 deg/s, 5 / 10 rad/s2): welder 3.75x velocity
               (J1-J3 160 deg/s, inside the 3000 rpm rt-core drive cap of 180) and 9x peak acceleration; loader 1.5x
               velocity, 2.25x peak acceleration (assumptions; no torque data). Positioner J7-J9: the planning policy
               x 0.95 (45 deg/s, 2.5 rad/s2), trapezoidal.
   Moves       robot joint moves: synchronised S-curves (cycloidal ramps, so acceleration eases in and out; every
               joint inside its own v/a limits and minimum ramp time, all arrive together); Cartesian moves
               (approach, weld seam, retract, pick/place): straight TCP lines with an S-curve speed law, solved by
               damped-least-squares IK at 240 Hz, then time-scaled until every joint is inside its velocity and
               acceleration limits (checked by finite differences on the samples).
   Cell        cell world mm (STEP frame, z up, cell floor plate top z = 0, shop floor z = -203.2).
               Welder Rosie base (177.8, 685.8, 486.6). Loader Rosie on a pedestal outside the open load end,
               base (3350, 685.8, 486.6) yawed 180 deg. Turntable J9 about (1752.6, 685.8); bays at -/+500 mm,
               rotisserie axes along y at z 632.9 (J7 bay A about +y, J8 bay B about -y at J9 = 0).
   Loop        two cycles = J9 +180 then -180 (cable-friendly alternate), so the end state equals the start.
*/
(function (root, factory) {
  const M = factory();
  if (typeof module === 'object' && module.exports) module.exports = M;
  root.WMCycle = M;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const DEG = Math.PI / 180, RAD = 180 / Math.PI;

  /* ---------------------------------------------------------------- small linear algebra (R row-major 3x3) */
  const I3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const scl = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => Math.hypot(a[0], a[1], a[2]);
  const unit = (a) => { const l = norm(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const lerp = (a, b, u) => a + (b - a) * u;
  function rotAxis(k, ang) {
    const c = Math.cos(ang), s = Math.sin(ang), C = 1 - c, [x, y, z] = k;
    return [x * x * C + c, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, y * y * C + c, y * z * C - x * s,
      z * x * C - y * s, z * y * C + x * s, z * z * C + c];
  }
  function mulR(A, B) {
    const o = new Array(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
    return o;
  }
  const mulRv = (R, v) => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];
  const compose = (A, B) => ({ R: mulR(A.R, B.R), t: add(mulRv(A.R, B.t), A.t) });
  const apply = (T, p) => add(mulRv(T.R, p), T.t);
  const col = (R, j) => [R[j], R[3 + j], R[6 + j]];
  const fromCols = (x, y, z) => [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
  const inv = (T) => { const R = [T.R[0], T.R[3], T.R[6], T.R[1], T.R[4], T.R[7], T.R[2], T.R[5], T.R[8]]; return { R, t: scl(mulRv(R, T.t), -1) }; };
  const trans = (t) => ({ R: I3, t: t.slice() });
  const rotT = (k, deg) => ({ R: rotAxis(k, deg * DEG), t: [0, 0, 0] });
  /** {R,t} -> column-major 4x4 (WebGL / three.js Matrix4.fromArray) */
  const toM4 = (T) => [T.R[0], T.R[3], T.R[6], 0, T.R[1], T.R[4], T.R[7], 0, T.R[2], T.R[5], T.R[8], 0, T.t[0], T.t[1], T.t[2], 1];

  /* ---------------------------------------------------------------- Rosie 1400 */
  const KIN = [
    { name: 'base', par: -1, piv: [0, 0, 0], ax: null },
    { name: 'turret', par: 0, piv: [0, 0, 25.5], ax: [0, 0, 1] },
    { name: 'upper_arm', par: 1, piv: [160, -125.5, 124.5], ax: [0, 1, 0] },
    { name: 'elbow', par: 2, piv: [0, 0, 600], ax: [0, 1, 0] },
    { name: 'forearm', par: 3, piv: [159, 125.5, 105], ax: [1, 0, 0] },
    { name: 'wrist', par: 4, piv: [514.7, 0, 0], ax: [0, 1, 0] },
    { name: 'flange', par: 5, piv: [99.3, 0, 0], ax: [1, 0, 0] },
  ];
  // home position of every link origin (base frame), for link-local geometry: p_local = p_home - HOME[link]
  const HOME = (() => { const o = []; KIN.forEach((l, i) => { o[i] = l.par < 0 ? l.piv.slice() : add(o[l.par], l.piv); }); return o; })();
  const LIM = [[-180, 180], [-108.8, 108.8], [-89.9, 87.6], [-180, 180], [-103.1, 164.4], [-179.9, 120]];
  const PLAN_MARGIN = 0.95;
  const VMAX = [45, 45, 45, 90, 90, 90].map((v) => v * PLAN_MARGIN);                       // deg/s
  const AMAX = [5, 5, 5, 10, 10, 10].map((a) => a * RAD * PLAN_MARGIN);                    // deg/s^2
  const POS_V = 45 * PLAN_MARGIN, POS_A = 2.5 * RAD * PLAN_MARGIN;                          // J7-J9
  // Hardware ceiling, RosieOS rt-core/docs/robots/rosie_1400: A6M80-1000 (J1-J3) / A6M60-400 (J4-J6) servos, 3000 rpm
  // rated (= rt-core's drive_speed_limit_motor_rpm) / 6000 rpm max; reductions 100, 100, 100, 18, 27/2, 10.
  const DRIVE_CAP_RPM = 3000, MOTOR_MAX_RPM = 6000, GEAR = [100, 100, 100, 18, 13.5, 10];
  const HW_VMAX = GEAR.map((g) => MOTOR_MAX_RPM * 6 / g);                                  // 360 .. 3600 deg/s
  const CAP_VMAX = GEAR.map((g) => DRIVE_CAP_RPM * 6 / g);                                 // 180 .. 1800 deg/s
  // Robot rapids (every move but the weld): multiples of the planning policy above, S-curve ramps of at least `ramp` s.
  // `ka` scales the PEAK acceleration; an S-curve ramp averages half its peak. No torque or inertia data exists, so
  // the acceleration factors are an assumption. Welder: the smallest pair giving ~3x the original joint rapids with
  // ramps of >= 0.12 s (a 3x time-scale needs 9x average acceleration, so 3x velocity alone tops out near 2.6x);
  // 3.75x keeps J1-J3 at 160 deg/s, 0.89 of the drive cap. anim/tune-rapids.cjs sweeps the choice.
  const motion = (kv, ka, ramp) => ({ kv, ka, ramp, shape: 's', v: VMAX.map((v) => v * kv), a: AMAX.map((a) => a * ka) });
  const W_MOT = motion(3.75, 9, 0.12), L_MOT = motion(1.5, 2.25, 0.2);

  function fk(q) {
    const out = new Array(7);
    for (let i = 0; i < 7; i++) {
      const l = KIN[i];
      out[i] = l.par < 0 ? trans(l.piv) : compose(out[l.par], { R: l.ax ? rotAxis(l.ax, q[i - 1] * DEG) : I3, t: l.piv });
    }
    return out;
  }

  /* tools, in the J6 flange frame (origin on the flange face, +x out of the flange).
     a = approach axis, b = reference axis normal to it.
     Torch: the site's real MIG gun (assets/model/torch-mig.bin header.tool0): tool0 = base of the contact tip,
     a = electrode direction; the arc point is ARC_OFF further along a (contact-tip standoff). */
  const TORCH = { p: [398.383, 0, 4.683], a: [0.70711, 0, -0.70711], b: [0.70711, 0, 0.70711] };
  const ARC_OFF = 16;
  // Loader: parallel-jaw gripper (geometry in props()), TCP between the finger tips, jaws close along b (flange y)
  const GRIP = { p: [212, 0, 0], a: [1, 0, 0], b: [0, 1, 0], open: 46, closed: 10, fingerLen: 72 };

  function robot(base, yawDeg) { return { B: { R: rotAxis([0, 0, 1], yawDeg * DEG), t: base.slice() } }; }
  const WELDER = robot([177.8, 685.8, 486.6], 0);
  const LOADER = robot([3350, 685.8, 486.6], 180);

  function linkFrames(rb, q) { return fk(q).map((F) => compose(rb.B, F)); }
  function toolFrame(rb, q, tool) {
    const F = compose(rb.B, fk(q)[6]);
    const a = mulRv(F.R, tool.a), b = mulRv(F.R, tool.b);
    return { p: apply(F, tool.p), a, b, F };
  }

  // DLS IK on TCP position + (a, b) axes. Joint limits clamped every step.
  const W_ROT = 300;
  function solve6(A, b) {
    const n = 6, M = A.map((r, i) => r.concat([b[i]]));
    for (let c = 0; c < n; c++) {
      let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = c + 1; r < n; r++) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k]; x[r] = s / M[r][r]; }
    return x;
  }
  function ik(rb, tool, target, seed, iters = 80, tol = 1e-4) {
    let q = seed.slice();
    let err = 1e9, perr = 1e9, aerr = 1e9;
    for (let it = 0; it < iters; it++) {
      const Fs = linkFrames(rb, q), F6 = Fs[6];
      const p = apply(F6, tool.p), a = mulRv(F6.R, tool.a), b = mulRv(F6.R, tool.b);
      const ep = sub(target.p, p);
      const er = scl(add(cross(a, target.a), cross(b, target.b)), 0.5);
      perr = norm(ep); aerr = norm(er) * RAD;
      err = perr + aerr;
      if (perr < tol && aerr < tol) break;
      const e = [...ep, ...scl(er, W_ROT)];
      const J = [[], [], [], [], [], []];
      for (let j = 0; j < 6; j++) {
        const L = Fs[j + 1], w = mulRv(L.R, KIN[j + 1].ax), v = cross(w, sub(p, L.t));
        J[0][j] = v[0] * DEG; J[1][j] = v[1] * DEG; J[2][j] = v[2] * DEG;
        J[3][j] = w[0] * W_ROT * DEG; J[4][j] = w[1] * W_ROT * DEG; J[5][j] = w[2] * W_ROT * DEG;
      }
      const lam = 2.0 + Math.min(perr, 200) * 0.05;
      const A = [], rhs = [];
      for (let r = 0; r < 6; r++) {
        A[r] = []; rhs[r] = 0;
        for (let c = 0; c < 6; c++) { let s = 0; for (let k = 0; k < 6; k++) s += J[k][r] * J[k][c]; A[r][c] = s + (r === c ? lam * lam : 0); }
        for (let k = 0; k < 6; k++) rhs[r] += J[k][r] * e[k];
      }
      const dq = solve6(A, rhs);
      const step = Math.min(1, 20 / (Math.max(...dq.map(Math.abs)) || 1));
      for (let j = 0; j < 6; j++) q[j] = Math.min(LIM[j][1], Math.max(LIM[j][0], q[j] + dq[j] * step));
    }
    return { q, perr, aerr };
  }

  /* ---------------------------------------------------------------- cell + positioner */
  const CELL = {
    pivot: [1752.6, 685.8], rotZ: 632.9, bayDx: 500,
    floor: 0, shopFloor: -203.2,
    curtain: { x: 2895.6, y0: -381.0, y1: 1752.6, z0: -43.2, z1: 1736.8, pitch: 40 },
    infeed: [3205, 1535.8, 632.9], outfeed: [3205, -164.2, 632.9],     // part-frame origins on the stands
    standTop: 732.9,
  };
  /** part frame of a bay: origin on the rotisserie axis at the bay centre, y along the axis, z up at Jr = 0 */
  function bayFrame(bay, J9, Jr) {
    let T = compose(trans([CELL.pivot[0], CELL.pivot[1], 0]), rotT([0, 0, 1], J9));
    T = compose(T, trans([bay === 'A' ? -CELL.bayDx : CELL.bayDx, 0, CELL.rotZ]));
    if (bay === 'B') T = compose(T, rotT([0, 0, 1], 180));
    return compose(T, rotT([0, 1, 0], Jr));
  }
  /** frames the GLB / line-art rig groups follow (cell world): J9 turntable, J7/J8 rotisserie (geometry in cell world at home) */
  function rigFrames(J7, J8, J9) {
    const P = [CELL.pivot[0], CELL.pivot[1], 0];
    const T9 = compose(compose(trans(P), rotT([0, 0, 1], J9)), trans(scl(P, -1)));
    const ax = (bay) => [CELL.pivot[0] + (bay === 'A' ? -CELL.bayDx : CELL.bayDx), 0, CELL.rotZ];
    const T7 = compose(T9, compose(compose(trans(ax('A')), rotT([0, 1, 0], J7)), trans(scl(ax('A'), -1))));
    const T8 = compose(T9, compose(compose(trans(ax('B')), rotT([0, 1, 0], -J8)), trans(scl(ax('B'), -1))));
    return { J9: T9, J7: T7, J8: T8 };
  }
  function standFrame(which) {
    const c = CELL[which], r = unit([c[0] - LOADER.B.t[0], c[1] - LOADER.B.t[1], 0]);
    return { R: fromCols(r, cross([0, 0, 1], r), [0, 0, 1]), t: c.slice() };    // x_P radial from the loader
  }

  /* workpiece: tacked T-joint (two 10 mm plates), in the part frame. Fillet seams along y at the web root. */
  const PART = {
    plate: { x: [-130, 130], y: [-150, 150], z: [100, 110] },
    web: { x: [-5, 5], y: [-130, 130], z: [110, 230] },
    seamY: [-120, 120], leg: 6,
    grasp: { p: [0, 0, 195], a: [0, 0, -1], b: [1, 0, 0] },        // gripper TCP in the part frame
    massKg: 4.5 + 1.9,
  };
  // seam k: root line, bisector (opens away from the corner), and the rotisserie angle that makes it downhand
  const SEAMS = [
    { side: -1, Jr: 45, dir: +1 },       // -x face of the web: tilt +45 (bisector vertical), travel +y
    { side: +1, Jr: -45, dir: -1 },      // +x face: tilt -45, travel -y (starts near where seam 0 ended)
  ];
  function seamGeom(k) {
    const s = SEAMS[k], x = s.side * PART.web.x[1], z = PART.web.z[0];
    const y0 = s.dir > 0 ? PART.seamY[0] : PART.seamY[1], y1 = s.dir > 0 ? PART.seamY[1] : PART.seamY[0];
    return { p0: [x, y0, z], p1: [x, y1, z], bis: unit([s.side, 0, 1]), Jr: s.Jr, dir: s.dir, len: Math.abs(y1 - y0) };
  }

  /* ---------------------------------------------------------------- weld fixturing (part frame, the same kit on both bays)
     The bay's T28 fixture tube is 200 x 200: top face z = 100, side faces x = +-100, D28 holes on a 50 mm grid
     (top: x = -50 / 0 / +50, y = 50k; sides: z = -50 / 0 / +50, y = 50k). The tacked T-joint is located 3-2-1:
     plate underside on the tube top, plate edge x = -130 against two side stops, plate end y = -150 against the end
     stop square (whose pad also backs the web end, y = -130). Two pneumatic push clamps (web end toward -y, plate edge
     toward -x) register it against the stops, then four pneumatic hold-downs clamp the plate corners. Every clamp
     contact is at least 10 mm off the seam ends and outside the torch's 45 deg approach cone.
     Primitives: box (lo, hi), cyl (p0, p1, r); mat black (brushed-black fixture steel), red (clamp body), zinc (rods,
     spindles); clamp = the id of the clamp whose moving part this is (geometry drawn closed). */
  const FIXTURE = (() => {
    const E = [], CL = [];
    const box = (name, lo, hi, mat, clamp) => E.push({ name, kind: 'box', lo, hi, mat, clamp: clamp || null });
    const cyl = (name, p0, p1, r, mat, clamp) => E.push({ name, kind: 'cyl', p0, p1, r, mat, clamp: clamp || null });
    // side stops: L squares bolted to the -x face (holes y = -50 / +50, z = 0 / 50), lip 25 mm proud of the plate top
    [[1, -50], [2, 50]].forEach(([i, y]) => {
      box(`side-stop-${i}`, [-150, y - 25, -40], [-100, y + 25, 100], 'black');
      box(`side-stop-${i}-lip`, [-150, y - 25, 100], [-130, y + 25, 135], 'black');
      for (const z of [0, 50]) cyl(`side-stop-${i}-bolt-${z}`, [-150, y, z], [-162, y, z], 17, 'black');
    });
    // end stop square at -y (holes x = 0, y = -200 / -250): base stops the plate end, the pad arm backs the web end at
    // its top, 12 mm wide, where the torch (leaning back 10 deg along the seam) passes 100 mm outboard
    box('end-stop-base', [-20, -265, 100], [20, -150, 135], 'black');
    box('end-stop-upright', [-20, -265, 135], [20, -230, 230], 'black');
    box('end-stop-pad-arm', [-6, -230, 198], [6, -130, 226], 'black');
    cyl('end-stop-bolt', [0, -200, 135], [0, -200, 147], 15, 'black');
    // four hold-downs on side brackets (holes y = +-100 / +-150, z = 0), arms over the plate corners
    let n = 0;
    for (const sy of [-1, 1]) for (const sx of [-1, 1]) {
      const id = `hold-${++n}`, y0 = sy * 125, X = (a) => sx * a;
      box(`${id}-bracket`, [X(100), y0 - 35, -40], [X(140), y0 + 35, 40], 'black');
      box(`${id}-body`, [X(140), y0 - 20, -10], [X(190), y0 + 20, 118], 'red');
      box(`${id}-arm`, [X(110), y0 - 10, 120], [X(180), y0 + 10, 140], 'black', id);
      cyl(`${id}-spindle`, [X(118), y0, 120], [X(118), y0, 110], 8, 'zinc', id);
      CL.push({ id, group: 'hold', type: 'rot', pivot: [X(170), y0, 130], axis: [0, 1, 0], ang: sx * 105 });
    }
    // web push clamp at +y (pedestal on holes x = 0, y = 250 / 300): pad on the top of the web end face, stroke 40
    // toward +y; the body sits 75 mm beyond the web end, out of the torch's lean at the seam end
    box('push-web-pedestal', [-20, 225, 100], [20, 320, 186], 'black');
    box('push-web-body', [-20, 230, 186], [20, 320, 232], 'red');
    cyl('push-web-rod', [0, 150, 212], [0, 235, 212], 7, 'zinc', 'push-web');
    box('push-web-pad', [-6, 130, 198], [6, 150, 226], 'black', 'push-web');
    CL.push({ id: 'push-web', group: 'push', type: 'lin', dir: [0, 1, 0], stroke: 40 });
    // side push clamp on the +x face (holes y = 0, z = 0 / 50): pad on the plate edge, stroke 25 toward +x
    box('push-side-bracket', [100, -35, -40], [120, 35, 60], 'black');
    box('push-side-shelf', [120, -35, 50], [250, 35, 80], 'black');
    box('push-side-body', [160, -20, 80], [250, 20, 120], 'red');
    cyl('push-side-rod', [140, 0, 105], [165, 0, 105], 6, 'zinc', 'push-side');
    box('push-side-pad', [130, -15, 99], [142, 15, 112], 'black', 'push-side');
    CL.push({ id: 'push-side', group: 'push', type: 'lin', dir: [1, 0, 0], stroke: 25 });
    return { elements: E, clamps: CL };
  })();
  /** local (part-frame) motion of a clamp's moving parts at opening u (0 closed .. 1 open) */
  function clampLocal(c, u) {
    if (c.type === 'lin') return trans(scl(c.dir, c.stroke * u));
    return compose(compose(trans(c.pivot), rotT(c.axis, c.ang * u)), trans(scl(c.pivot, -1)));
  }
  /** cell-world transform for a clamp's moving geometry authored at the bay's home pose */
  function clampWorld(bay, id, u, rig) {
    const c = FIXTURE.clamps.find((k) => k.id === id), Hb = bayFrame(bay, 0, 0);
    return compose(rig[bay === 'A' ? 'J7' : 'J8'], compose(compose(Hb, clampLocal(c, u)), inv(Hb)));
  }

  /* ---------------------------------------------------------------- scanners (cell world) and the torch sensor (flange)
     Three structured-light heads on the enclosure frame aimed at the robot-side bay (part centre SCAN_TARGET): one on a
     bracket on each long-wall post beside the dividing screen (posts x 1193.8..1244.6, inner faces y = -381 / 1752.6),
     z 1700, above the screen top (1397) and its header, and one hanging from the roof cross-rail on the same line
     (x 1193.8..1244.6, underside z 1828.8), directly above the bay, looking straight down. */
  const SCAN_TARGET = [1252.6, 685.8, 632.9 + 170];
  const SCANNERS = (() => {
    const heads = [], E = [];
    const box = (name, lo, hi, mat) => E.push({ name, kind: 'box', lo, hi, mat });
    const obox = (name, c, h, R, mat) => E.push({ name, kind: 'obox', c, h, R, mat });
    for (const [side, yf] of [['neg-y', -381.0], ['pos-y', 1752.6]]) {
      const inw = side === 'neg-y' ? 1 : -1, y = (d) => yf + inw * d;
      box(`scanner-${side}-wall-plate`, [1199, y(0), 1615], [1240, y(10), 1785], 'black');
      box(`scanner-${side}-arm`, [1207, y(10), 1735], [1232, y(118), 1757], 'black');
      const c = [1219.4, y(150), 1700], d = unit(sub(SCAN_TARGET, c)), xa = unit(sub([1, 0, 0], scl(d, d[0]))), ya = cross(d, xa);
      const R = [xa[0], ya[0], d[0], xa[1], ya[1], d[1], xa[2], ya[2], d[2]];
      obox(`scanner-${side}-head`, c, [115, 43, 40], R, 'scanner');
      obox(`scanner-${side}-window`, add(c, scl(d, 41.5)), [100, 30, 1.5], R, 'glass');
      heads.push({ id: side, label: side === 'neg-y' ? 'left' : 'right', eye: add(c, scl(d, 42)), dir: d, xa, ya, fov: [38, 30] });
    }
    box('scanner-overhead-hanger', [1199, 650, 1819], [1290, 721, 1828.8], 'black');
    box('scanner-overhead-drop', [1240, 668, 1790], [1265, 703, 1819], 'black');
    box('scanner-overhead-head', [1207.6, 570.8, 1730], [1297.6, 800.8, 1790], 'scanner');
    box('scanner-overhead-window', [1215, 586, 1728], [1290, 786, 1730], 'glass');
    heads.push({ id: 'overhead', label: 'overhead', eye: [1252.6, 685.8, 1727], dir: [0, 0, -1], xa: [0, 1, 0], ya: [1, 0, 0], fov: [36, 28] });
    return { heads, elements: E };
  })();
  // welder end-effector, flange frame: a simplified MIG gun (CAD stand-in for the site's torch mesh, which the
  // animations draw instead) and the twin laser-line sensor head of the site's cell: windows over the neck at
  // y = +-46, reading the joint 30 mm ahead of the arc (seam tracking) and 30 mm behind it (bead inspection).
  const SEAM_SENSOR = (() => {
    const E = [], win = [], cyl = (name, p0, p1, r, mat) => E.push({ name, kind: 'cyl', p0, p1, r, mat });
    cyl('torch-mount', [0, 0, 0], [40, 0, 0], 35, 'torch');
    E.push({ name: 'torch-body', kind: 'box', lo: [40, -22, -23], hi: [140, 22, 60], mat: 'torch' });
    cyl('torch-neck-1', [120, 0, 20], [190, 0, 120], 18, 'torch');
    cyl('torch-neck-2', [190, 0, 120], [250, 0, 110], 12, 'torch');
    cyl('torch-neck-3', [250, 0, 110], [310, 0, 80], 12, 'torch');
    cyl('torch-neck-4', [310, 0, 80], [360, 0, 40], 13, 'torch');
    cyl('torch-nozzle', [370.1, 0, 33], [399.8, 0, 3.3], 9, 'torch');
    E.push({ name: 'sensor-bridge', kind: 'box', lo: [318, -52, 92], hi: [338, 52, 104], mat: 'black' });
    for (const s of [-1, 1]) {
      const w = [358.78, s * 46, 52.77], aim = [409.7, s * 30, -6.63], d = unit(sub(aim, w));
      const xa = unit(cross([0, 1, 0], d)), ya = cross(d, xa), R = [xa[0], ya[0], d[0], xa[1], ya[1], d[1], xa[2], ya[2], d[2]];
      E.push({ name: `sensor-head-${s < 0 ? 'a' : 'b'}`, kind: 'obox', c: sub(w, scl(d, 26)), h: [24, 13, 26], R, mat: 'scanner' });
      E.push({ name: `sensor-window-${s < 0 ? 'a' : 'b'}`, kind: 'obox', c: add(w, scl(d, 0.8)), h: [16, 9, 0.8], R, mat: 'glass' });
      win.push({ win: w, aim });
    }
    return { elements: E, heads: win, offset: 30 };
  })();

  /* ---------------------------------------------------------------- process + motion parameters */
  const PROC = {
    weldSpeed: 15.0,         // mm/s MIG fillet travel (per Angus, 2 Oct 2026; was 8.0)
    pushDeg: 10,             // torch push angle along travel
    approach: 60,            // mm along the electrode, approach/retract at the seam ends
    approachFar: 250,        // first approach from the clear pose: a shorter line leaves the joint move skimming the corner hold-down
    retractFar: 160,         // last retract before the joint move to the clear pose
    linSpeed: 1500, linAcc: 18000,   // mm/s, peak mm/s^2 for welder approach / retract lines (3.75x / 9x the original 400 / 2000)
    creep: 10, creepSpeed: 60,       // last mm of the approach into the seam, slowed to mm/s before the strike
    pickSpeed: 375, pickAcc: 2250,   // loader pick / place lines (1.5x / 2.25x the original 250 / 1000); joint limits scale both
    rollLead: 0.15,          // s after the seam-1 retract before the bay rolls to seam 2 (torch 60 mm off the joint)
    zoneR: 1016 + 150,       // mm: welder points beyond this radius from the J9 axis = clear of the swing (screen r 1016)
    strike: 0.35, crater: 0.5, postflow: 0.4,    // s; post-flow gas runs on through the retract
    gripClose: 0.45, gripOpen: 0.35,             // s
    indexTime: 3.0,          // s for the 180 deg J9 index, accel / cruise / decel thirds (ASSUMPTION: no AMR spec; 2-4 s typical)
    interlock: 0.3,                              // s: index request -> J9 moving (welder clear + curtain unmuted)
    settle: 0.3,                                 // s: J9 in position -> loader may enter / frame scan may start
    scanShot: 0.4,                               // s per structured-light capture (the three heads fire in turn)
    scanSolve: 0.5,                              // s: point cloud -> CAD registration + fit-up check (runs during the tilt)
    clampMove: 0.35,                             // s per pneumatic clamp stroke (valve + travel); close = push, then hold
    muteLead: 0.4, muteLag: 0.4,                 // s around the loader's time inside the curtain plane
    restock: 2.5, collect: 4.0, fade: 0.8,       // s: infeed restock / outfeed collect (operator) after a pick/place
  };
  const INDEX_F = 1 / 3;

  /* ---------------------------------------------------------------- trajectory building */
  const HZ = 240, DT = 1 / HZ;

  /* Two velocity shapes. 'trap': constant-acceleration ramps (positioner, index). 's': S-curve ramps for the robots,
     cycloidal velocity v(tau) = V (tau - sin(2 pi tau) / 2 pi), so acceleration rises from zero and falls back to zero
     (a = (2V/ta) sin^2(pi tau)). Over a ramp of length ta: peak acceleration 2V/ta, peak jerk 2 pi V/ta^2; a ramp still
     covers V ta / 2, as the trapezoid's does. Robot limits give a minimum ramp time `ramp`, i.e. jerk <= pi a / ramp. */
  const TAU = 2 * Math.PI;
  const rampS = (tau) => tau * tau / 2 + (Math.cos(TAU * tau) - 1) / (TAU * TAU);    // integral of the cycloid, 0..1/2
  function trapTime(d, v, a) { return d <= 0 ? 0 : (d < v * v / a ? 2 * Math.sqrt(d / a) : d / v + v / a); }
  /** synchronised profile over every joint: returns {T, f, shape} (accel fraction f of T) */
  function syncTrap(dq, vmax, amax, prof = {}) {
    const sc = prof.shape === 's';
    let best = { T: 0, f: 0.25, shape: prof.shape };
    if (dq.every((d) => Math.abs(d) < 1e-9)) return best;
    best.T = Infinity;
    for (let f = 0.04; f <= 0.5 + 1e-9; f += 0.005) {
      let T = 0;
      for (let i = 0; i < dq.length; i++) {
        const d = Math.abs(dq[i]); if (d < 1e-9) continue;
        T = Math.max(T, d / (vmax[i] * (1 - f)), Math.sqrt((sc ? 2 : 1) * d / (amax[i] * f * (1 - f))));
        if (sc && prof.ramp) T = Math.max(T, Math.cbrt(TAU * d * prof.ramp / (Math.PI * amax[i] * (1 - f) * f * f)));
      }
      if (T < best.T) best = { T, f, shape: prof.shape };
    }
    return best;
  }
  function trapS(u, f, shape) {    // normalised position 0..1 at normalised time u
    u = Math.min(1, Math.max(0, u));
    const v = 1 / (1 - f);
    if (shape === 's') {
      if (u < f) return v * f * rampS(u / f);
      if (u > 1 - f) return 1 - v * f * rampS((1 - u) / f);
      return 0.5 * v * f + v * (u - f);
    }
    if (u < f) return 0.5 * v * u * u / f;
    if (u > 1 - f) { const w = 1 - u; return 1 - 0.5 * v * w * w / f; }
    return 0.5 * v * f + v * (u - f);
  }
  function profile(L, v, a, prof = {}) {     // distance law s(t) for a straight line of length L
    if (prof.shape === 's') {
      // ramp length for a peak speed: acceleration and jerk bounds; shorten the peak speed until both ramps fit in L
      const ramp = (vp) => Math.max(2 * vp / a, prof.ramp ? Math.sqrt(TAU * vp * prof.ramp / (Math.PI * a)) : 0);
      let vp = v;
      if (vp * ramp(vp) > L) { let lo = 0, hi = v; for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (m * ramp(m) > L) hi = m; else lo = m; } vp = lo; }
      const ta = ramp(vp), T = L > 0 ? L / vp + ta : 0, half = vp * ta / 2;
      return { T, s: (t) => (t <= 0 ? 0 : t >= T ? L : t < ta ? vp * ta * rampS(t / ta) : t > T - ta ? L - vp * ta * rampS((T - t) / ta) : half + vp * (t - ta)) };
    }
    const T = trapTime(L, v, a);
    const ta = Math.min(v / a, T / 2), vp = a * ta;
    return { T, s: (t) => (t <= 0 ? 0 : t >= T ? L : t < ta ? 0.5 * a * t * t : t > T - ta ? L - 0.5 * a * (T - t) ** 2 : 0.5 * a * ta * ta + vp * (t - ta)) };
  }

  /** an actor's track: piecewise segments, sampled later at HZ */
  class Track {
    constructor(name, q0, dim) { this.name = name; this.t = 0; this.q = q0.slice(); this.dim = dim; this.segs = []; this.marks = []; }
    hold(dur, label) { if (dur > 0) { this.segs.push({ k: 'hold', t0: this.t, t1: this.t + dur, q: this.q.slice(), label }); this.t += dur; } return this; }
    until(t, label) { return this.hold(t - this.t, label); }
    mark(id, extra) { this.marks.push(Object.assign({ id, t: this.t }, extra)); return this; }
    ptp(q1, vmax, amax, label, prof) {
      const dq = q1.map((v, i) => v - this.q[i]), { T, f, shape } = syncTrap(dq, vmax, amax, prof);
      if (T > 0) this.segs.push({ k: 'ptp', t0: this.t, t1: this.t + T, q0: this.q.slice(), dq, f, shape, label });
      this.t += T; this.q = q1.slice(); return T;
    }
    samples(arr, label, extra) {   // arr: list of q at DT spacing, arr[0] ~ current q
      const T = (arr.length - 1) * DT;
      this.segs.push(Object.assign({ k: 'path', t0: this.t, t1: this.t + T, arr, label }, extra));
      this.t += T; this.q = arr[arr.length - 1].slice(); return T;
    }
    at(t) {
      const S = this.segs;
      if (!S.length || t <= S[0].t0) return (S.length ? (S[0].q || S[0].q0 || S[0].arr[0]) : this.q).slice();
      let lo = 0, hi = S.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (S[m].t0 <= t) lo = m; else hi = m - 1; }
      const s = S[lo];
      if (t >= s.t1) return lo === S.length - 1 ? this.q.slice() : endOf(s);
      return evalSeg(s, t);
    }
    labelAt(t) { for (const s of this.segs) if (t >= s.t0 && t < s.t1) return s.label; return null; }
  }
  function endOf(s) { return s.k === 'hold' ? s.q.slice() : s.k === 'ptp' ? s.q0.map((v, i) => v + s.dq[i]) : s.arr[s.arr.length - 1].slice(); }
  function evalSeg(s, t) {
    if (s.k === 'hold') return s.q.slice();
    if (s.k === 'ptp') { const u = trapS((t - s.t0) / (s.t1 - s.t0), s.f, s.shape); return s.q0.map((v, i) => v + s.dq[i] * u); }
    const x = (t - s.t0) / DT, i = Math.min(s.arr.length - 2, Math.floor(x)), u = x - i, A = s.arr[i], B = s.arr[i + 1];
    return A.map((v, j) => lerp(v, B[j], u));
  }

  /** Cartesian straight line for a robot: TCP p0 -> p1 with fixed or interpolated axes, then time-scaled into limits */
  function cartLine(rb, tool, q0, from, to, v, a, opts = {}) {
    const L = norm(sub(to.p, from.p)), mot = opts.mot || { v: VMAX, a: AMAX }, vlim = mot.v, alim = mot.a;
    let scale = 1, arr = null, info = null;
    for (let pass = 0; pass < 6; pass++) {
      const prof = profile(L, v / scale, a / (scale * scale), { shape: mot.shape, ramp: mot.ramp && mot.ramp * scale });
      const n = Math.max(2, Math.ceil(prof.T / DT) + 1);
      arr = []; let q = q0.slice(), worst = 0;
      for (let i = 0; i < n; i++) {
        const s = L > 0 ? prof.s(Math.min(i * DT, prof.T)) / L : 1;
        const tgt = { p: add(from.p, scl(sub(to.p, from.p), s)), a: unit(add(scl(from.a, 1 - s), scl(to.a, s))), b: unit(add(scl(from.b, 1 - s), scl(to.b, s))) };
        // tight tolerance: at 240 Hz a 0.001 deg sample-to-sample IK residual already reads as ~60 deg/s^2
        const r = ik(rb, tool, tgt, q, i === 0 ? 120 : 60, 1e-4);
        q = r.q; worst = Math.max(worst, r.perr); arr.push(q.slice());
      }
      info = limitRatio(arr, vlim, alim);
      info.ikErr = worst;
      // aim at 90 % of the limits: the per-sample IK and the track's resampling add a few % of acceleration noise
      if (info.r <= 0.9) break;
      scale *= Math.max(1.02, info.r / 0.9 * 1.02);
    }
    return { arr, info, scale };
  }
  function limitRatio(arr, vmax, amax) {
    let rv = 0, ra = 0;
    for (let i = 1; i < arr.length; i++) for (let j = 0; j < vmax.length; j++) {
      const v = Math.abs(arr[i][j] - arr[i - 1][j]) / DT; rv = Math.max(rv, v / vmax[j]);
      if (i > 1) { const acc = Math.abs(arr[i][j] - 2 * arr[i - 1][j] + arr[i - 2][j]) / (DT * DT); ra = Math.max(ra, acc / amax[j]); }
    }
    return { rv, ra, r: Math.max(rv, Math.sqrt(ra)) };
  }

  /* ---------------------------------------------------------------- poses */
  // welder: clear of the turntable swing (dividing screen r 1016 mm, H-frame r 1101 mm) and the roof; torch folded down
  // swung 50 deg toward the +y wall and folded low: >= 1270 mm from the J9 axis (screen r 1016), top of arm + torch
  // below z 1290 (roof purlin underside 1829), and a shorter move from the seam-2 retract and to the seam-1 approach
  const Q_WELD_CLEAR = [50, -25, 25, 0, 105, 0];
  // loader: wait pose outside the curtain plane, gripper over its own pedestal side
  // forearm leant toward the cell: the old upright pose (wrist z 1790) passed within 1 mm of the load-end lower header (underside z 1778)
  const Q_LOAD_WAIT = [0, -45, 0, 0, 110, 0];
  const SEED_WELD = [0, 30, 20, 0, 60, 0];
  const SEED_LOAD = [0, 25, 10, 0, 55, 0];

  function torchTarget(arcPoint, a, bHint) {
    const b = unit(sub(bHint, scl(a, dot(bHint, a))));
    return { p: sub(arcPoint, scl(a, ARC_OFF)), a, b };        // TCP = tool0, ARC_OFF behind the arc point
  }
  function partToWorld(Pf, p) { return apply(Pf, p); }
  function graspTarget(Pf, lift) {
    const g = PART.grasp, a = mulRv(Pf.R, g.a), b = mulRv(Pf.R, g.b);
    return { p: add(apply(Pf, g.p), [0, 0, lift || 0]), a, b };
  }

  /* ---------------------------------------------------------------- plan */
  function plan() {
    const t0 = Date.now();
    const notes = [];
    // ---------- welder (one cycle, on the robot-side bay; both cycles identical by symmetry) ----------
    const W = new Track('welder', Q_WELD_CLEAR, 6);
    const R = new Track('rot', [0], 1);          // robot-side rotisserie angle (J7 in even cycles, J8 in odd)
    const welds = [];
    // frame scan the moment the index settles: the three heads capture in turn with the part level; registration and the
    // fit-up check run while the bay tilts to the first seam, and must finish before the arc strikes
    const scan = { t0: PROC.settle, shots: SCANNERS.heads.map((h, i) => ({ id: h.id, t0: PROC.settle + i * PROC.scanShot, t1: PROC.settle + (i + 1) * PROC.scanShot })) };
    scan.t1 = scan.shots[scan.shots.length - 1].t1; scan.solved = scan.t1 + PROC.scanSolve;
    W.hold(PROC.settle, 'index settling'); W.hold(scan.t1 - W.t, 'frame scan (3 heads)');
    let qSeed = SEED_WELD.slice();
    let tRetracted = null;
    for (let k = 0; k < 2; k++) {
      const sg = seamGeom(k), Pf = bayFrame('A', 0, sg.Jr);
      // rotisserie to the downhand angle: after the scan, or (seam 2) once the torch is retracted along the electrode
      const rotStart = tRetracted != null ? tRetracted + PROC.rollLead : W.t;
      R.until(rotStart);
      const { T: Tr, f: fr } = syncTrap([sg.Jr - R.q[0]], [POS_V], [POS_A]);
      R.ptp([sg.Jr], [POS_V], [POS_A], k === 0 ? 'tilt bay to +45 (downhand)' : 'roll bay to -45 (downhand)');
      const travel = unit(mulRv(Pf.R, [0, sg.dir, 0]));
      const bis = mulRv(Pf.R, sg.bis);            // = +z when downhand
      const a = unit(add(scl(bis, -Math.cos(PROC.pushDeg * DEG)), scl(travel, Math.sin(PROC.pushDeg * DEG))));
      const pS = apply(Pf, sg.p0), pE = apply(Pf, sg.p1);
      const tS = torchTarget(pS, a, [1, 0, 0]), tE = torchTarget(pE, a, [1, 0, 0]);
      const pre = { p: sub(tS.p, scl(a, k === 0 ? PROC.approachFar : PROC.approach)), a: tS.a, b: tS.b };
      const post = { p: sub(tE.p, scl(a, k === 1 ? PROC.retractFar : PROC.approach)), a: tE.a, b: tE.b };
      const sPre = ik(WELDER, TORCH, pre, qSeed, 300); qSeed = sPre.q;
      if (sPre.perr > 0.1) notes.push(`welder pre-seam ${k} IK residual ${sPre.perr.toFixed(2)} mm`);
      // joint move to the approach point; it must not arrive before the rotisserie has settled
      const Tm = syncTrap(sPre.q.map((v, i) => v - W.q[i]), W_MOT.v, W_MOT.a, W_MOT).T;
      W.until(Math.max(W.t, R.t + 0.2 - Tm), 'wait for positioner');
      W.ptp(sPre.q, W_MOT.v, W_MOT.a, `approach seam ${k + 1}`, W_MOT);
      // linear approach along the electrode at rapid, then the last few mm at creep speed onto the strike point
      const near = { p: sub(tS.p, scl(a, PROC.creep)), a: tS.a, b: tS.b };
      let L = cartLine(WELDER, TORCH, W.q, pre, near, PROC.linSpeed, PROC.linAcc, { mot: W_MOT });
      W.samples(L.arr, `approach seam ${k + 1} (linear)`);
      L = cartLine(WELDER, TORCH, W.q, near, tS, PROC.creepSpeed, PROC.linAcc, { mot: W_MOT });
      W.samples(L.arr, `approach seam ${k + 1} (creep)`);
      W.until(Math.max(W.t, scan.solved), 'fit-up check');
      W.hold(PROC.strike, 'arc strike');
      const arcOn = W.t - PROC.strike;
      // weld travel at the process speed
      L = cartLine(WELDER, TORCH, W.q, tS, tE, PROC.weldSpeed, 400, { mot: W_MOT });
      const tTravel = W.t; W.samples(L.arr, `MIG fillet seam ${k + 1}`, { weld: k });
      if (L.scale > 1.001) notes.push(`seam ${k} travel slowed by ${L.scale.toFixed(3)} for joint limits`);
      const tTravelEnd = W.t;
      W.hold(PROC.crater, 'crater fill');
      const arcOff = W.t;
      L = cartLine(WELDER, TORCH, W.q, tE, post, PROC.linSpeed, PROC.linAcc, { mot: W_MOT }); W.samples(L.arr, `retract seam ${k + 1} (post-flow)`);
      tRetracted = W.t;
      welds.push({ k, arcOn, tTravel, tTravelEnd, arcOff, len: sg.len, Jr: sg.Jr, pS, pE, a, travel });
      // hover high over the bay so the part can roll under the torch
      if (k === 0) {
        const hov = { p: [CELL.pivot[0] - CELL.bayDx - 60, CELL.pivot[1], 1180], a: [0, 0, -1], b: [1, 0, 0] };
        const sH = ik(WELDER, TORCH, hov, W.q, 300);
        if (sH.perr > 0.1) notes.push(`welder hover IK residual ${sH.perr.toFixed(2)} mm`);
        W.ptp(sH.q, W_MOT.v, W_MOT.a, 'clear for the roll', W_MOT); qSeed = sH.q;
      }
    }
    // back to the clear pose; rotisserie back to 0 once the torch is above the part
    const tBack = W.t;
    W.ptp(Q_WELD_CLEAR, W_MOT.v, W_MOT.a, 'to clear pose for index', W_MOT);
    R.until(tBack + 0.3); R.ptp([0], [POS_V], [POS_A], 'roll bay level');
    // zone clear: the index may start once every welder link origin, the flange and the torch are outside the swing
    // radius (+ margin for the link envelopes), even though the arm is still travelling to its clear pose
    const outside = (q) => {
      const Fs = linkFrames(WELDER, q), pts = Fs.slice(2).map((F) => F.t);
      pts.push(toolFrame(WELDER, q, TORCH).p, apply(Fs[6], [200, 0, 110]));
      return pts.every((p) => Math.hypot(p[0] - CELL.pivot[0], p[1] - CELL.pivot[1]) > PROC.zoneR);
    };
    let zoneClear = W.t;
    for (let t = W.t; t >= tBack; t -= 0.02) { if (outside(W.at(t))) zoneClear = t; else break; }
    const welderDone = Math.max(zoneClear, R.t);

    // ---------- loader (one cycle on the load-side bay) ----------
    const Lt = new Track('loader', Q_LOAD_WAIT, 6);
    const G = new Track('grip', [1], 1);         // 1 open, 0 closed
    const bayP = bayFrame('B', 0, 0), inP = standFrame('infeed'), outP = standFrame('outfeed');
    const events = {};
    let qs = SEED_LOAD.slice();
    Lt.hold(PROC.settle, 'turntable settling');
    // load-side clamps: all open as the loader sets off; after the blank is released, push clamps then hold-downs close
    const clampT = { open: [Lt.t, Lt.t + PROC.clampMove] };
    const pick = (Pf, name, close, notBefore) => {
      const above = graspTarget(Pf, 160), at = graspTarget(Pf, 0);
      const loc = mulRv(inv(LOADER.B).R, sub(above.p, LOADER.B.t));
      const seed = SEED_LOAD.slice(); seed[0] = Math.atan2(loc[1], loc[0]) * RAD;
      const s = ik(LOADER, GRIP, above, seed, 400); qs = s.q;
      if (s.perr > 0.1) notes.push(`loader ${name} IK residual ${s.perr.toFixed(2)} mm`);
      Lt.ptp(s.q, L_MOT.v, L_MOT.a, `to ${name}`, L_MOT);
      if (notBefore != null) Lt.until(Math.max(Lt.t, notBefore), 'clamps opening');
      let L = cartLine(LOADER, GRIP, Lt.q, above, at, PROC.pickSpeed, PROC.pickAcc, { mot: L_MOT }); Lt.samples(L.arr, close ? `down to grip (${name})` : `place (${name})`);
      G.until(Lt.t);
      if (close) { G.ptp([0], [1 / PROC.gripClose * 1.5], [40], 'close'); } else { G.ptp([1], [1 / PROC.gripOpen * 1.5], [40], 'open'); }
      Lt.until(G.t, close ? 'gripping' : 'releasing');
      events[name] = Lt.t;
      if (name === 'load bay') { clampT.push = [Lt.t, Lt.t + PROC.clampMove]; clampT.hold = [Lt.t + PROC.clampMove, Lt.t + 2 * PROC.clampMove]; }
      const up = graspTarget(Pf, close ? 200 : 160);
      L = cartLine(LOADER, GRIP, Lt.q, at, up, PROC.pickSpeed, PROC.pickAcc, { mot: L_MOT }); Lt.samples(L.arr, close ? `lift (${name})` : `clear (${name})`);
      qs = Lt.q;
    };
    pick(bayP, 'unload bay', true, clampT.open[1]);
    pick(outP, 'outfeed', false);
    pick(inP, 'infeed', true);
    pick(bayP, 'load bay', false);
    Lt.ptp(Q_LOAD_WAIT, L_MOT.v, L_MOT.a, 'back to wait (outside the curtain)', L_MOT);
    G.until(Lt.t);
    const loaderDone = Lt.t;

    // ---------- mute window: any loader point inside the curtain plane (plus lead/lag) ----------
    const inside = [];
    let was = false, tIn = 0;
    for (let t = 0; t <= loaderDone + 1e-9; t += 0.02) {
      const xmin = loaderMinX(Lt.at(t));
      const now = xmin < CELL.curtain.x + 25;
      if (now && !was) tIn = t; if (!now && was) inside.push([tIn, t]); was = now;
    }
    if (was) inside.push([tIn, loaderDone]);
    // muting only while J9 is stopped: never before the cycle starts (the previous index has ended at t = 0)
    const mute = inside.map(([a, b]) => [Math.max(0.05, a - PROC.muteLead), b + PROC.muteLag]);

    // ---------- index ----------
    const tReady = Math.max(welderDone, mute.length ? mute[mute.length - 1][1] : loaderDone, loaderDone, clampT.hold[1]) + PROC.interlock;
    const idx = { T: PROC.indexTime, f: INDEX_F };
    const cycleT = Math.max(tReady + idx.T, W.t);
    W.until(cycleT, 'clear: index'); R.until(cycleT); Lt.until(cycleT, 'wait'); G.until(cycleT);

    const audit = auditTracks([[W, W_MOT.v, W_MOT.a], [Lt, L_MOT.v, L_MOT.a], [R, [POS_V], [POS_A]]], idx);
    const weldTime = welds.reduce((s, w) => s + (w.arcOff - w.arcOn), 0);
    const summary = {
      cycle: cycleT, loop: 2 * cycleT,
      arcOn: weldTime, travel: welds.reduce((s, w) => s + (w.tTravelEnd - w.tTravel), 0),
      welderBusy: welderDone, loaderBusy: loaderDone, index: idx.T, indexStart: tReady,
      loaderSlack: welderDone - loaderDone, loadInsideWeld: loaderDone <= welderDone,
      arcPct: 100 * weldTime / cycleT, loaderIdle: cycleT - loaderDone, interlock: PROC.interlock, settle: PROC.settle,
      scan: { start: scan.t0, captured: scan.t1, solved: scan.solved, shots: scan.shots },
      clamps: clampT, firstArc: welds[0].arcOn,
      indexPeak: { v: 180 / (idx.T * (1 - idx.f)), a: 180 / (idx.T * idx.T * idx.f * (1 - idx.f)) },
      mute, events, welds: welds.map((w) => ({ seam: w.k + 1, arcOn: w.arcOn, arcOff: w.arcOff, len: w.len, speed: PROC.weldSpeed })),
      notes, planMs: Date.now() - t0,
    };
    return { W, R, L: Lt, G, welds, mute, idx, tReady, cycleT, T: 2 * cycleT, events, audit, summary, scan, clampT };
  }

  function loaderMinX(q) {
    const Fs = linkFrames(LOADER, q); let m = Infinity;
    for (let i = 2; i < 7; i++) m = Math.min(m, Fs[i].t[0]);
    const tf = toolFrame(LOADER, q, GRIP);
    m = Math.min(m, tf.p[0] - 60, apply(tf.F, [GRIP.p[0] - 40, 0, 0])[0] - 60);
    return m;
  }

  /** max joint speed/accel over every track (finite differences at HZ), vs the planning limits */
  function auditTracks(list, idx) {
    const out = {};
    for (const [tr, vmax, amax] of list) {
      const n = Math.ceil(tr.t * HZ); let prev = tr.at(0), prev2 = null;
      const vm = new Array(tr.dim).fill(0), am = new Array(tr.dim).fill(0), lo = prev.slice(), hi = prev.slice();
      for (let i = 1; i <= n; i++) {
        const q = tr.at(i * DT);
        for (let j = 0; j < tr.dim; j++) {
          vm[j] = Math.max(vm[j], Math.abs(q[j] - prev[j]) * HZ);
          if (prev2) am[j] = Math.max(am[j], Math.abs(q[j] - 2 * prev[j] + prev2[j]) * HZ * HZ);
          lo[j] = Math.min(lo[j], q[j]); hi[j] = Math.max(hi[j], q[j]);
        }
        prev2 = prev; prev = q;
      }
      out[tr.name] = { vmax: vm, amax: am, vlim: vmax, alim: amax, range: lo.map((v, j) => [v, hi[j]]),
        vOk: vm.every((v, j) => v <= vmax[j] * 1.001), aOk: am.every((a, j) => a <= amax[j] * 1.02),
        limOk: tr.dim === 6 ? lo.every((v, j) => v >= LIM[j][0] - 1e-6 && hi[j] <= LIM[j][1] + 1e-6) : true };
    }
    // the index profile is set by PROC.indexTime (an assumption, reported as its own peak rate rather than a limit)
    const vI = 180 / (idx.T * (1 - idx.f)), aI = 180 / (idx.T * idx.T * idx.f * (1 - idx.f));
    out.index = { vmax: [vI], amax: [aI], vlim: [vI], alim: [aI], vOk: true, aOk: true };
    return out;
  }

  /* ---------------------------------------------------------------- state at time t (loop of two cycles) */
  function makeState(P) {
    const Tc = P.cycleT, T = P.T;
    const ev = P.events;
    // part n: picked from the infeed in cycle n, loaded on the load-side bay (B if n even), welded in cycle n+1,
    // unloaded in cycle n+2. Parts on the bays at t = 0: n = -1 (robot side, tacked) and n = -2 (load side, welded).
    function partState(n, t, ctx) {
      const S = (c) => c * Tc;
      const bay = ((n % 2) + 2) % 2 === 0 ? 'B' : 'A';
      const tAppear = S(n - 1) + ev.infeed + PROC.restock;
      const tPick = S(n) + ev.infeed, tPlace = S(n) + ev['load bay'];
      const tUnload = S(n + 2) + ev['unload bay'], tOut = S(n + 2) + ev.outfeed, tGone = tOut + PROC.collect;
      if (t < tAppear - PROC.fade || t > tGone + PROC.fade) return null;
      let where, alpha = 1;
      if (t < tPick) { where = 'infeed'; alpha = Math.min(1, (t - (tAppear - PROC.fade)) / PROC.fade); }
      else if (t < tPlace) where = 'grip';
      else if (t < tUnload) where = 'bay';
      else if (t < tOut) where = 'grip';
      else { where = 'outfeed'; alpha = Math.max(0, Math.min(1, 1 - (t - tGone) / PROC.fade)); }
      let F;
      if (where === 'infeed') F = standFrame('infeed');
      else if (where === 'outfeed') F = standFrame('outfeed');
      else if (where === 'grip') F = compose(toolFrameT(ctx.qL), inv(graspFrame()));
      else F = bayFrame(bay, ctx.J9, bay === 'A' ? ctx.J7 : ctx.J8);
      // beads: welded in cycle n+1
      const beads = P.welds.map((w) => {
        const tA = S(n + 1) + w.tTravel, tB = S(n + 1) + w.tTravelEnd;
        const u = t <= tA ? 0 : t >= tB ? 1 : (t - tA) / (tB - tA);
        return { u, hot: t >= tA && t <= S(n + 1) + w.arcOff, tEnd: tB, age: t - tB, len: w.len };
      });
      return { n, bay, where, alpha, F, M: toM4(F), beads, tacked: beads.every((b) => b.u === 0) };
    }
    function graspFrame() { const g = PART.grasp; return { R: fromCols(g.b, cross(g.a, g.b), g.a), t: g.p.slice() }; }
    function toolFrameT(q) { const tf = toolFrame(LOADER, q, GRIP); return { R: fromCols(tf.b, cross(tf.a, tf.b), tf.a), t: tf.p }; }

    return function state(tAbs) {
      const t = ((tAbs % T) + T) % T, c = Math.floor(t / Tc), tc = t - c * Tc;
      const qW = P.W.at(tc), qL = P.L.at(tc), grip = P.G.at(tc)[0], rot = P.R.at(tc)[0];
      const idxU = tc < P.tReady ? 0 : trapS((tc - P.tReady) / P.idx.T, P.idx.f);
      const J9 = c === 0 ? 180 * idxU : 180 * (1 - idxU);
      const robotBay = c === 0 ? 'A' : 'B';
      const J7 = robotBay === 'A' ? rot : 0, J8 = robotBay === 'B' ? rot : 0;
      const ctx = { qL, J7, J8, J9 };
      const parts = [];
      for (let n = -3; n <= 3; n++) { const s = partState(n, t, ctx); if (s) parts.push(s); }
      // arc
      let arc = null;
      for (const w of P.welds) if (tc >= w.arcOn && tc <= w.arcOff) {
        const u = tc < w.tTravel ? 0 : tc > w.tTravelEnd ? 1 : (tc - w.tTravel) / (w.tTravelEnd - w.tTravel);
        const tf = toolFrame(WELDER, qW, TORCH);
        arc = { seam: w.k + 1, u, travel: u * w.len, len: w.len, point: add(tf.p, scl(tf.a, ARC_OFF)), dir: tf.a, phase: tc < w.tTravel ? 'strike' : tc > w.tTravelEnd ? 'crater' : 'travel' };
      }
      const muted = P.mute.some(([a, b]) => tc >= a && tc <= b);
      const indexing = tc >= P.tReady;
      const welderLabel = P.W.labelAt(tc) || 'clear', loaderLabel = P.L.labelAt(tc) || 'wait';
      // TCP speeds (mm/s) by central difference
      const e = 1 / 120;
      const tW = (x) => toolFrame(WELDER, P.W.at(x), TORCH).p, tL = (x) => toolFrame(LOADER, P.L.at(x), GRIP).p;
      const vW = norm(sub(tW(Math.min(tc + e, Tc)), tW(Math.max(tc - e, 0)))) / (2 * e);
      const vL = norm(sub(tL(Math.min(tc + e, Tc)), tL(Math.max(tc - e, 0)))) / (2 * e);
      // clamps: the load-side bay opens, takes the swap, then closes (push clamps first); the robot side stays clamped
      const ck = P.clampT, sm = (iv) => { const u = Math.min(1, Math.max(0, (tc - iv[0]) / (iv[1] - iv[0]))); return u * u * (3 - 2 * u); };
      const op = sm(ck.open), loadBay = robotBay === 'A' ? 'B' : 'A';
      const clamps = { [robotBay]: { push: 0, hold: 0 }, [loadBay]: { push: op * (1 - sm(ck.push)), hold: op * (1 - sm(ck.hold)) } };
      // frame scan on the robot-side bay
      let scan = null;
      const sc = P.scan, tFade = sc.solved + 0.4;
      if (tc >= sc.t0 && tc < tFade) {
        const shot = sc.shots.findIndex((x) => tc >= x.t0 && tc < x.t1);
        scan = { shot, u: shot >= 0 ? (tc - sc.shots[shot].t0) / PROC.scanShot : 1, done: sc.shots.filter((x) => tc >= x.t1).length,
          solving: tc >= sc.t1 && tc < sc.solved, cloud: tc < sc.t1 ? 0.35 * sc.shots.filter((x) => tc >= x.t1).length / sc.shots.length : Math.max(0, 1 - (tc - sc.t1) / (tFade - sc.t1)) };
      }
      // torch sensor: laser lines 30 mm ahead of the arc (tracking) and 30 mm behind it (inspecting the fresh bead)
      let track = null;
      if (arc) {
        const w = P.welds[arc.seam - 1], sg = seamGeom(w.k), side = SEAMS[w.k].side, Pf = bayFrame(robotBay, J9, rot);
        const y0 = sg.p0[1], y = y0 + (sg.p1[1] - y0) * arc.u, lo = Math.min(sg.p0[1], sg.p1[1]) - 6, hi = Math.max(sg.p0[1], sg.p1[1]) + 6;
        const line = (yy, bead) => {
          const r = [side * PART.web.x[1], yy, PART.web.z[0]], L = PART.leg, pts = [[r[0] + side * 30, yy, r[2]]];
          if (bead) for (let j = 0; j <= 6; j++) { const f = j / 6, bump = 4 * f * (1 - f) * 1.4 / Math.SQRT2; pts.push([r[0] + side * (L * (1 - f) + bump), yy, r[2] + L * f + bump]); }
          else pts.push(r);
          pts.push([r[0], yy, r[2] + 30]);
          return pts.map((p) => apply(Pf, p));
        };
        const yl = y + sg.dir * SEAM_SENSOR.offset, yt = y - sg.dir * SEAM_SENSOR.offset;
        const Ff = linkFrames(WELDER, qW)[6], wins = SEAM_SENSOR.heads.map((h) => apply(Ff, h.win)), tr = mulRv(Pf.R, [0, sg.dir, 0]);
        const lead = dot(sub(wins[0], wins[1]), tr) > 0 ? 0 : 1;
        track = { lead: yl >= lo && yl <= hi ? line(yl, false) : null, trail: arc.phase !== 'strike' && yt >= lo && yt <= hi && (yt - y0) * sg.dir > 0 ? line(yt, true) : null,
          winLead: wins[lead], winTrail: wins[1 - lead] };
      }
      return {
        t, cycle: c, tc, Tc, T, qW, qL, J7, J8, J9, grip, gripMM: lerp(GRIP.closed, GRIP.open, grip),
        robotBay, arc, muted, indexing, idxU, parts, welderLabel, loaderLabel, vW, vL, clamps, scan, track,
        rig: rigFrames(J7, J8, J9),
      };
    };
  }

  /* ---------------------------------------------------------------- props (simple geometry shared by both renderers)
     boxes: { frame, c: centre [x,y,z], h: half sizes, R?: row-major 3x3 } in the frame's local mm
     frames: 'world' | 'loader:<link>' | 'welder:<link>' | 'part' (part frame) | 'finger+' / 'finger-' (gripper jaws) */
  function props() {
    const B = [];
    const box = (frame, c, h, tag) => B.push({ frame, c, h, tag });
    // loader pedestal: shop floor to the base plate underside (z 457.2), 400 x 400 column + foot plate
    const L0 = LOADER.B.t;
    box('world', [L0[0], L0[1], (CELL.shopFloor + 457.2) / 2], [150, 150, (457.2 - CELL.shopFloor) / 2], 'pedestal');
    box('world', [L0[0], L0[1], CELL.shopFloor + 12.5], [230, 230, 12.5], 'pedestal');
    box('world', [L0[0], L0[1], 457.2 - 10], [180, 180, 10], 'pedestal');
    // stands: 420 x 420 top, four 60 mm legs, mid rails, two locating stops
    for (const which of ['infeed', 'outfeed']) {
      const F = standFrame(which), top = CELL.standTop;
      const W = (p) => apply(F, [p[0], p[1], p[2] - F.t[2]]);
      const add3 = (c, h, tag) => B.push({ frame: 'world', c: W(c), h, R: F.R, tag });
      add3([0, 0, top - 10], [210, 210, 10], 'stand');
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) add3([sx * 175, sy * 175, (CELL.shopFloor + top - 20) / 2], [30, 30, (top - 20 - CELL.shopFloor) / 2], 'stand');
      for (const sx of [-1, 1]) add3([sx * 175, 0, CELL.shopFloor + 220], [20, 145, 20], 'stand');
      for (const sy of [-1, 1]) add3([0, sy * 175, CELL.shopFloor + 220], [145, 20, 20], 'stand');
      for (const sy of [-1, 1]) add3([0, sy * 165, top + 15], [60, 8, 15], 'stand');
      add3([0, 0, CELL.shopFloor + 6], [240, 240, 6], 'stand');
    }
    // gripper on the loader flange: adapter disc (as a box), body, two jaw carriages; fingers on their own frames
    box('loader:flange', [12, 0, 0], [12, 55, 55], 'gripper');
    box('loader:flange', [24 + 50, 0, 0], [50, 75, 45], 'gripper');
    box('loader:flange', [124 + 8, 0, 0], [8, 85, 30], 'gripper');
    for (const s of [1, -1]) {
      box('finger' + (s > 0 ? '+' : '-'), [GRIP.p[0] - GRIP.fingerLen / 2 + 6, 0, 0], [GRIP.fingerLen / 2 + 6, 7, 26], 'finger');
    }
    return B;
  }
  /** finger frames: flange frame translated along b by +-(opening/2 + finger half thickness) */
  function fingerOffset(gripMM) { return gripMM / 2 + 7; }

  /** workpiece boxes in the part frame + bead geometry along the seams */
  function partBoxes() {
    const b = [];
    for (const k of ['plate', 'web']) { const p = PART[k]; b.push({ c: [(p.x[0] + p.x[1]) / 2, (p.y[0] + p.y[1]) / 2, (p.z[0] + p.z[1]) / 2], h: [(p.x[1] - p.x[0]) / 2, (p.y[1] - p.y[0]) / 2, (p.z[1] - p.z[0]) / 2] }); }
    return b;
  }
  /** bead k as a triangular prism along its seam, from the seam start to fraction u: [{p0, p1, n0, n1}] corners in the part frame */
  function beadPrism(k, u) {
    const sg = seamGeom(k), leg = PART.leg, s = SEAMS[k].side;
    const pA = sg.p0, pB = add(sg.p0, scl(sub(sg.p1, sg.p0), u));
    const o = (p) => [[p[0], p[1], p[2]], [p[0] + s * leg, p[1], p[2]], [p[0], p[1], p[2] + leg]];
    return { a: o(pA), b: o(pB) };
  }

  return {
    DEG, KIN, HOME, LIM, VMAX, AMAX, POS_V, POS_A, PLAN_MARGIN,
    DRIVE_CAP_RPM, MOTOR_MAX_RPM, GEAR, HW_VMAX, CAP_VMAX, W_MOT, L_MOT, TORCH, ARC_OFF, GRIP, WELDER, LOADER, CELL, PART, SEAMS, PROC,
    Q_WELD_CLEAR, Q_LOAD_WAIT, HZ, FIXTURE, SCANNERS, SCAN_TARGET, SEAM_SENSOR, INDEX_F,
    fk, linkFrames, toolFrame, ik, bayFrame, rigFrames, standFrame, seamGeom, plan, makeState, props, partBoxes, beadPrism,
    fingerOffset, loaderMinX, clampLocal, clampWorld,
    M: { add, sub, scl, dot, cross, norm, unit, rotAxis, mulR, mulRv, compose, apply, inv, toM4, trans, rotT, fromCols, col },
  };
});
