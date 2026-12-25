import {
  icosphere,
  buildEdges,
  buildLaplacian,
  buildCorners,
  faceGeom,
  signedClearance,
  enforceClearance,
  fitMeshInSphere,
} from './geometry.js';
import { FaceIndex } from './face-index.js';
import { parseSTL, exportBinarySTL, downloadBlob } from './stl.js';
import { MeshEnergy } from './mesh-energy.js';
import { OptimizerAdam } from './optimizer-adam.js';
import { OptimizerLbfgs } from './optimizer-lbfgs.js';
import { OptimizerQQN } from './optimizer-qqn.js';
import { TrustRadii } from './trust.js';
import { pointTriangleStaticTOI, sweptAABB, aabbOverlap } from './ccd.js';
import { projectPointToPlane } from './resolve.js';
import { retriangulate } from './retriangulate.js';
import { add, sub, scale, norm } from './vec.js';
import { createExperimentConfig } from '../../../js/experiment-config.js';

// ---- weight sliders -----------------------------------------------------
const W_SPEC = [
  ['area', 'λ area', 0, 2, 0.6],
  ['vol', 'λ vol', 0, 2, 0.0],
  ['fit', 'λ fit', 0, 2, 0.0],
  ['len', 'λ len (−H)', 0, 2, 0.0],
  ['ang', 'λ ang', 0, 1, 0.05],
  ['smooth', 'λ smooth', 0, 2, 0.15],
];
const weightsDiv = document.getElementById('weights');
const wInputs = {};
for (const [k, lab, lo, hi, def] of W_SPEC) {
  const l = document.createElement('label');
  l.className = 'exp-field exp-slider-row';
  l.innerHTML = `<span class="exp-field-label">${lab}</span><input type="range" min="${lo}" max="${hi}" step="0.01" value="${def}" data-default="${def}"><output class="exp-value val"></output>`;
  const inp = l.querySelector('input'),
    span = l.querySelector('.val');
  const upd = () => {
    span.textContent = (+inp.value).toFixed(2);
    if (energy) energy.setWeights(currentWeights());
    if (expConfig) expConfig.notifyChange();
  };
  inp.addEventListener('input', upd);
  weightsDiv.appendChild(l);
  wInputs[k] = { inp, upd, def };
}
function currentWeights() {
  const w = {};
  for (const k in wInputs) w[k] = +wInputs[k].inp.value;
  return w;
}

const dsafeInp = document.getElementById('dsafe');
const dsafeV = document.getElementById('dsafeV');
dsafeInp.addEventListener('input', () => {
  dsafeV.textContent = (+dsafeInp.value).toFixed(3);
  if (expConfig) expConfig.notifyChange();
});

// ---- STL I/O DOM --------------------------------------------------------
const fileInp = document.getElementById('stlFile');
const fitRInp = document.getElementById('fitR');
const autoCenterInp = document.getElementById('autoCenter');
const kinfo = document.getElementById('kinfo');

// ---- lab state ----------------------------------------------------------
let M, K, Kfaces, Kindex, Kedges, Medges, energy, P, opt, trust, topo;
let expConfig = null;
let importedK = null; // raw (unscaled) STL mesh: { P, F, name }
let kFit = { scale: 1, center: [0, 0, 0] }; // p_fit = (p_src - center) * scale
let stepCount = 0,
  rejects = 0,
  contacts = 0;
let running = false;

function makeOptimizer() {
  const lr = +document.getElementById('lr').value;
  const kind = document.getElementById('opt').value;
  if (kind === 'lbfgs') return new OptimizerLbfgs(lr);
  if (kind === 'qqn') return new OptimizerQQN(lr);
  return new OptimizerAdam(lr);
}

function updateKInfo(note) {
  if (!kinfo) return;
  const src = importedK ? importedK.name : 'icosphere (built-in)';
  const fit = importedK ? ` · ×${kFit.scale.toPrecision(3)} auto-fit` : '';
  kinfo.textContent =
    (note ? note + ' — ' : '') +
    `K: ${src} · ${K ? K.F.length : 0} tris / ${K ? K.P.length : 0} verts${fit}`;
}

function initLab() {
  if (energy) energy.dispose();
  if (P) P.dispose();

  // inner keep-out region radius (imported meshes are fitted to it)
  const fitR = Math.min(2.0, Math.max(0.05, +fitRInp.value || 0.95));
  fitRInp.value = fitR;
  const outerR = Math.max(2.2, fitR * 2.3);

  M = icosphere(2, outerR); // moving outer mesh
  if (importedK) {
    // auto-center + isotropic scale so the STL fits the initial inner region
    const fit = fitMeshInSphere(importedK, fitR, { center: autoCenterInp.checked });
    K = { P: fit.P, F: fit.F };
    kFit = { scale: fit.scale, center: fit.center };
  } else {
    K = icosphere(1, fitR); // static keep-out volume
    kFit = { scale: 1, center: [0, 0, 0] };
  }
  Kfaces = faceGeom(K.P, K.F);
  Kindex = new FaceIndex(Kfaces);
  Kedges = buildEdges(K.F);

  const V = M.P.length;
  const edges = buildEdges(M.F);
  const corners = buildCorners(M.F);
  const Lmatrix = buildLaplacian(M.F, V);
  topo = { faces: M.F, edges, corners, Lmatrix, V };
  Medges = edges;

  // entropy KDE constants from initial edge-length sample
  const lens = edges.map(([i, j]) => norm(sub(M.P[i], M.P[j])));
  const lo = Math.min(...lens),
    hi = Math.max(...lens);
  const B = 24;
  const centers = Array.from(
    { length: B },
    (_, k) => lo * 0.8 + (k / (B - 1)) * (hi * 1.2 - lo * 0.8)
  );
  const h = Math.max((hi - lo) / B, 1e-3) * 1.5;

  // signed volume for the target default
  let vol0 = 0;
  for (const [a, b, c] of M.F) {
    const A = M.P[a],
      Bp = M.P[b],
      C = M.P[c];
    vol0 +=
      (A[0] * (Bp[1] * C[2] - Bp[2] * C[1]) +
        A[1] * (Bp[2] * C[0] - Bp[0] * C[2]) +
        A[2] * (Bp[0] * C[1] - Bp[1] * C[0])) /
      6;
  }
  document.getElementById('vstar').value = vol0.toFixed(2);

  energy = new MeshEnergy(topo, {
    weights: currentWeights(),
    entropy: { centers, h },
    Vstar: vol0,
    targets: M.P.map((p) => p.slice()),
    fidWeights: M.P.map(() => 1),
  });

  P = tf.variable(tf.tensor2d(M.P), true, 'P');
  opt = makeOptimizer();
  trust = new TrustRadii(V, { r0: 0.08, rMin: 1e-3, rMax: 0.4 });
  stepCount = 0;
  rejects = 0;
  contacts = 0;
  updateKInfo();
  updateMetrics();
}

// ---- one optimization step (idea.md §5) ---------------------------------
function step() {
  const deltaSafe = +dsafeInp.value;
  energy.setVstar(+document.getElementById('vstar').value);

  const lossFn = () => energy.energy(P);
  const { value, grads } = opt.computeGradients(lossFn);

  const P0 = P.arraySync();
  opt.applyGradients(grads, lossFn); // mutates P (extra arg ignored by Adam/L-BFGS)
  const P1 = P.arraySync();
  if (value) value.dispose();
  tf.dispose(grads);

  const V = P0.length;
  const Pf = new Array(V);
  const truncated = new Set();

  // swept AABB per vertex, narrowed by the K grid broad phase (§3.1)
  for (let i = 0; i < V; i++) {
    const p0 = P0[i];
    const dp = trust.clampStep(i, sub(P1[i], p0)); // trust clamp (§5)
    const sw = sweptAABB([p0], [dp], deltaSafe + 0.02);

    // C1 keep-out vs static K
    let bestT = null,
      bestFace = null;
    const cand = Kindex.queryAABB(sw.lo, sw.hi);
    for (let m = 0; m < cand.length; m++) {
      const fi = cand[m];
      if (!aabbOverlap(sw, Kindex.aabbs[fi])) continue;
      const f = Kfaces[fi];
      const t = pointTriangleStaticTOI(p0, dp, f.a, f.b, f.c, deltaSafe);
      if (t !== null && (bestT === null || t < bestT)) {
        bestT = t;
        bestFace = f;
      }
    }

    if (bestT !== null) {
      truncated.add(i);
      let pc = add(p0, scale(dp, bestT));
      pc = projectPointToPlane(pc, bestFace.n, bestFace.a, deltaSafe); // §4.1 slide
      Pf[i] = pc;
    } else {
      Pf[i] = add(p0, dp);
    }
    // Hard keep-out guarantee: never allow intrusion into K (notes.md).
    const safe = enforceClearance(Pf[i], Kindex, deltaSafe);
    if (safe !== Pf[i]) {
      truncated.add(i);
      Pf[i] = safe;
    }
  }

  // C2 (approx): point vs. current-target self faces, treated static at P1.
  if (document.getElementById('selfcc').checked) {
    const sf = faceGeom(Pf, M.F);
    for (let i = 0; i < V; i++) {
      if (truncated.has(i)) continue;
      const p0 = P0[i];
      const dp = sub(Pf[i], p0);
      for (const f of sf) {
        if (f.ia === i || f.ib === i || f.ic === i) continue;
        const t = pointTriangleStaticTOI(p0, dp, f.a, f.b, f.c, deltaSafe * 0.5);
        if (t !== null) {
          truncated.add(i);
          Pf[i] = add(p0, scale(dp, 0.9 * t));
          break;
        }
      }
    }
  }

  // commit
  tf.tidy(() => {
    const t = tf.tensor2d(Pf);
    P.assign(t);
  });

  // trust radius bookkeeping (§5 ratio test proxy)
  for (let i = 0; i < V; i++) {
    if (truncated.has(i)) trust.onTruncated(i);
    else trust.onCleanStep(i, 1.0);
  }

  // stateful-optimizer reset across the projection discontinuity (§6)
  if (truncated.size > 0 && document.getElementById('resetOpt').checked) {
    opt.setLearningRate(+document.getElementById('lr').value);
  }

  contacts = truncated.size;
  stepCount++;
  updateMetrics();
}

// ---- metrics ------------------------------------------------------------
function updateMetrics() {
  const rep = energy.report(P);
  const Parr = P.arraySync();
  let minClear = Infinity;
  for (const p of Parr) minClear = Math.min(minClear, signedClearance(p, Kindex));
  const rows = [
    ['Surface area', rep.area.toFixed(4)],
    ['Volume', rep.volume.toFixed(4)],
    ['Entropy H', `${rep.entropy.toFixed(4)} / ${rep.entropyMax.toFixed(3)}`],
    ['Angular', rep.angular.toFixed(4)],
    ['Laplacian', rep.laplacian.toFixed(4)],
    ['Min clearance', minClear.toFixed(4)],
    ['Contacts', contacts],
    ['Step / rejects', `${stepCount} / ${rejects}`],
    ['Max trust r', trust.maxRadius().toFixed(4)],
  ];
  document.getElementById('metrics').innerHTML = rows
    .map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`)
    .join('');

  const telemetry = document.getElementById('telemetry');
  if (telemetry) {
    telemetry.textContent = `step ${stepCount} · A ${rep.area.toFixed(2)} · clr ${minClear.toFixed(3)}`;
  }
}

// ---- rendering (hand-rolled wireframe projection) -----------------------
const canvas = document.getElementById('c');
const stage = document.getElementById('view');
const ctx = canvas.getContext('2d');
let rotY = 0.6,
  rotX = -0.3,
  zoom = 1;

// Theme-aware wireframe palette (updates on themechange)
let wireColorK = '#e0653b';
let wireColorM = '#6cd0ff';
function syncWireColors() {
  const cs = getComputedStyle(document.documentElement);
  const w = cs.getPropertyValue('--color-warning').trim();
  const b = cs.getPropertyValue('--color-brand').trim();
  if (w) wireColorK = w;
  if (b) wireColorM = b;
}
syncWireColors();
document.addEventListener('themechange', syncWireColors);

// Unified Pointer Events: 1-finger orbit + 2-finger pinch zoom
const pointers = new Map();
let pinchDist = null;

function pointerDistance() {
  const pts = [...pointers.values()];
  if (pts.length < 2) return null;
  const dx = pts[0].x - pts[1].x;
  const dy = pts[0].y - pts[1].y;
  return Math.hypot(dx, dy);
}

canvas.addEventListener('pointerdown', (e) => {
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  canvas.classList.add('is-orbiting');
  try {
    canvas.setPointerCapture(e.pointerId);
  } catch {
    /* ignore */
  }
  if (pointers.size === 2) pinchDist = pointerDistance();
});

canvas.addEventListener('pointermove', (e) => {
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  const dx = e.clientX - prev.x;
  const dy = e.clientY - prev.y;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (pointers.size === 1) {
    rotY += dx * 0.01;
    rotX += dy * 0.01;
  } else if (pointers.size === 2) {
    const dist = pointerDistance();
    if (pinchDist && dist) {
      zoom = Math.max(0.2, Math.min(6, zoom * (dist / pinchDist)));
    }
    pinchDist = dist;
  }
});

function releasePointer(e) {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinchDist = null;
  if (pointers.size === 0) {
    canvas.classList.remove('is-orbiting');
    if (expConfig) expConfig.notifyChange();
  }
}
canvas.addEventListener('pointerup', releasePointer);
canvas.addEventListener('pointercancel', releasePointer);

canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    zoom *= Math.exp(-e.deltaY * 0.001);
    zoom = Math.max(0.2, Math.min(6, zoom));
  },
  { passive: false }
);

function resize() {
  const r = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(r.width * dpr));
  canvas.height = Math.max(1, Math.round(r.height * dpr));
}
if (typeof ResizeObserver === 'function' && stage) {
  new ResizeObserver(resize).observe(stage);
}
window.addEventListener('resize', resize);

function project(p) {
  const cy = Math.cos(rotY),
    sy = Math.sin(rotY);
  const cx = Math.cos(rotX),
    sx = Math.sin(rotX);
  let x = p[0] * cy - p[2] * sy;
  let z = p[0] * sy + p[2] * cy;
  let y = p[1] * cx - z * sx;
  z = p[1] * sx + z * cx;
  const d = 8,
    f = (canvas.height * 0.35 * zoom) / (z + d);
  return [canvas.width / 2 + x * f, canvas.height / 2 - y * f];
}

// Precomputed edge lists keep imported (dense) STLs drawable; very large
// wire counts are subsampled rather than dropped.
function drawEdges(P3, edges, color, width, maxEdges = 24000) {
  if (!edges || !edges.length) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = width * devicePixelRatio;
  const stride = Math.max(1, Math.ceil(edges.length / maxEdges));
  ctx.beginPath();
  for (let e = 0; e < edges.length; e += stride) {
    const [i, j] = edges[e];
    const p = project(P3[i]),
      q = project(P3[j]);
    ctx.moveTo(p[0], p[1]);
    ctx.lineTo(q[0], q[1]);
  }
  ctx.stroke();
}

function render() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (K && P) {
    drawEdges(K.P, Kedges, wireColorK, 1); // constraint K
    drawEdges(P.arraySync(), Medges, wireColorM, 1); // moving mesh M
  }
  requestAnimationFrame(render);
}

function loop() {
  if (running && P && energy) {
    const n = Math.max(1, +document.getElementById('spf').value);
    for (let k = 0; k < n; k++) step();
  }
  requestAnimationFrame(loop);
}

// ---- controls -----------------------------------------------------------
const runBtn = document.getElementById('run');
function syncRunBtn() {
  runBtn.innerHTML = running
    ? '⏸ <span class="exp-hide-mobile">Pause</span>'
    : '▶ <span class="exp-hide-mobile">Run</span>';
}

function stopRun() {
  running = false;
  syncRunBtn();
}

function toggleRun() {
  running = !running;
  syncRunBtn();
}

runBtn.addEventListener('click', toggleRun);
document.addEventListener('keydown', (e) => {
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.code === 'Space') {
    e.preventDefault();
    toggleRun();
  }
});

const resetCamBtn = document.getElementById('btn-reset-camera');
if (resetCamBtn) {
  resetCamBtn.addEventListener('click', () => {
    rotY = 0.6;
    rotX = -0.3;
    zoom = 1;
    window.ExperimentUI?.toast('Camera reset');
  });
}

const resetDefaultsBtn = document.getElementById('btn-reset-defaults');
if (resetDefaultsBtn) {
  resetDefaultsBtn.addEventListener('click', () => {
    if (expConfig) expConfig.resetDefaults({ push: true });
  });
}

document.getElementById('stepBtn').addEventListener('click', () => step());
document.getElementById('reset').addEventListener('click', () => {
  stopRun();
  initLab();
});
document.getElementById('opt').addEventListener('change', () => {
  opt = makeOptimizer();
  if (expConfig) expConfig.notifyChange();
});
document.getElementById('lr').addEventListener('change', () => {
  opt.setLearningRate(+document.getElementById('lr').value);
  if (expConfig) expConfig.notifyChange();
});
document.getElementById('spf').addEventListener('change', () => expConfig?.notifyChange());
document.getElementById('vstar').addEventListener('change', () => expConfig?.notifyChange());
document.getElementById('selfcc').addEventListener('change', () => expConfig?.notifyChange());
document.getElementById('resetOpt').addEventListener('change', () => expConfig?.notifyChange());

// ---- STL import / export ------------------------------------------------
document.getElementById('importK').addEventListener('click', () => fileInp.click());

fileInp.addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = ''; // allow re-importing the same file
  if (!file) return;
  try {
    updateKInfo(`loading ${file.name}…`);
    const buf = await file.arrayBuffer();
    const mesh = parseSTL(buf); // welded + outward-oriented
    importedK = { P: mesh.P, F: mesh.F, name: file.name };
    stopRun();
    initLab(); // auto-centers + scales to the fit radius
  } catch (err) {
    importedK = null;
    if (kinfo) kinfo.textContent = `Import failed: ${err.message}`;
    console.error(err);
  }
});

document.getElementById('useDefaultK').addEventListener('click', () => {
  if (!importedK) return;
  importedK = null;
  stopRun();
  initLab();
});

fitRInp.addEventListener('change', () => {
  stopRun();
  initLab();
  if (expConfig) expConfig.notifyChange();
});
autoCenterInp.addEventListener('change', () => {
  if (!importedK) return;
  stopRun();
  initLab();
});

document.getElementById('exportM').addEventListener('click', () => {
  if (!P) return;
  let P3 = P.arraySync();
  const src = document.getElementById('srcUnits');
  if (src && src.checked && kFit.scale !== 1) {
    // invert the import fit:  p_src = p_fit / scale + center
    const s = 1 / kFit.scale,
      c = kFit.center;
    P3 = P3.map((p) => [p[0] * s + c[0], p[1] * s + c[1], p[2] * s + c[2]]);
  }
  const base = importedK ? importedK.name.replace(/\.stl$/i, '') : 'icosphere';
  const blob = exportBinarySTL(P3, M.F, `enclosure of ${base}`);
  downloadBlob(blob, `${base}-enclosure.stl`);
});

document.getElementById('retri').addEventListener('click', () => {
  const P3 = P.arraySync();
  const deltaSafe = +dsafeInp.value;
  const keepOut = (i) => signedClearance(P3[i], Kindex) < deltaSafe + 0.05; // §8 locality
  const res = retriangulate(P3, M.F, { keepOut, maxFlips: 20 });
  if (res.flips > 0) {
    M.F = res.F;
    // rebuild topology-dependent energy + reset touched optimizer state
    const V = P3.length;
    topo = {
      faces: M.F,
      edges: buildEdges(M.F),
      corners: buildCorners(M.F),
      Lmatrix: buildLaplacian(M.F, V),
      V,
    };
    Medges = topo.edges;
    const oldW = energy.w,
      oldV = energy.Vstar;
    const centers = energy.centers.arraySync(),
      h = energy.h;
    energy.dispose();
    energy = new MeshEnergy(topo, {
      weights: oldW,
      Vstar: oldV,
      entropy: { centers, h },
      targets: P3.map((p) => p.slice()),
      fidWeights: P3.map(() => 1),
    });
    opt.setLearningRate(+document.getElementById('lr').value); // reset (touched)
    updateMetrics();
  }
});

// ---- config-centric schema, presets & URL/favorites lifecycle -----------
const CONFIG_SCHEMA = {
  optimizer: { type: 'enum', options: ['adam', 'lbfgs', 'qqn'], default: 'adam', urlKey: 'opt' },
  lr: { type: 'float', min: 0.0001, max: 1, precision: 4, default: 0.02 },
  spf: { type: 'int', min: 1, max: 60, default: 1 },
  wArea: { type: 'float', min: 0, max: 2, precision: 2, default: 0.6, urlKey: 'wa' },
  wVol: { type: 'float', min: 0, max: 2, precision: 2, default: 0.0, urlKey: 'wv' },
  wFit: { type: 'float', min: 0, max: 2, precision: 2, default: 0.0, urlKey: 'wf' },
  wLen: { type: 'float', min: 0, max: 2, precision: 2, default: 0.0, urlKey: 'wl' },
  wAng: { type: 'float', min: 0, max: 1, precision: 2, default: 0.05, urlKey: 'wang' },
  wSmooth: { type: 'float', min: 0, max: 2, precision: 2, default: 0.15, urlKey: 'ws' },
  vstar: { type: 'float', min: 0, max: 500, precision: 2, default: 0 },
  dsafe: { type: 'float', min: 0, max: 0.2, precision: 3, default: 0.05 },
  selfcc: { type: 'bool', default: false },
  resetOpt: { type: 'bool', default: true, urlKey: 'ropt' },
  fitR: { type: 'float', min: 0.05, max: 2, precision: 2, default: 0.95, structural: true },
  camera: {
    type: 'json',
    category: 'camera',
    default: { rotY: 0.6, rotX: -0.3, zoom: 1 },
  },
};

const PRESETS = {
  default: {
    label: 'Default Wrap',
    description: 'Balanced surface-area shrink with mild Laplacian smoothing.',
    params: {},
  },
  'tight-wrap': {
    label: 'Tight Minimal',
    description: 'Strong area minimization with small safety margin using L-BFGS.',
    params: { optimizer: 'lbfgs', lr: 0.03, wArea: 1.4, wSmooth: 0.05, dsafe: 0.02 },
  },
  'smooth-shell': {
    label: 'Smooth Shell',
    description: 'High Laplacian smoothness and angular regularity around a generous margin.',
    params: { optimizer: 'adam', lr: 0.02, wArea: 0.5, wSmooth: 0.85, wAng: 0.35, dsafe: 0.1 },
  },
  'uniform-edges': {
    label: 'Uniform Edges',
    description: 'Edge-length entropy minimization driving equilateral triangulation.',
    params: { optimizer: 'qqn', lr: 0.015, wArea: 0.7, wLen: 0.9, wAng: 0.25, wSmooth: 0.1 },
  },
};

function readDomState() {
  const w = currentWeights();
  return {
    optimizer: document.getElementById('opt').value,
    lr: +document.getElementById('lr').value,
    spf: +document.getElementById('spf').value,
    wArea: w.area,
    wVol: w.vol,
    wFit: w.fit,
    wLen: w.len,
    wAng: w.ang,
    wSmooth: w.smooth,
    vstar: +document.getElementById('vstar').value,
    dsafe: +dsafeInp.value,
    selfcc: document.getElementById('selfcc').checked,
    resetOpt: document.getElementById('resetOpt').checked,
    fitR: +fitRInp.value,
    camera: {
      rotY: Math.round(rotY * 1000) / 1000,
      rotX: Math.round(rotX * 1000) / 1000,
      zoom: Math.round(zoom * 1000) / 1000,
    },
  };
}

function applyDomState(s, { structural }) {
  document.getElementById('opt').value = s.optimizer;
  document.getElementById('lr').value = String(s.lr);
  document.getElementById('spf').value = String(s.spf);
  fitRInp.value = String(s.fitR);
  dsafeInp.value = String(s.dsafe);
  dsafeV.textContent = (+s.dsafe).toFixed(3);
  document.getElementById('selfcc').checked = Boolean(s.selfcc);
  document.getElementById('resetOpt').checked = Boolean(s.resetOpt);

  const wMap = {
    area: s.wArea,
    vol: s.wVol,
    fit: s.wFit,
    len: s.wLen,
    ang: s.wAng,
    smooth: s.wSmooth,
  };
  for (const k in wInputs) {
    if (wMap[k] !== undefined) {
      wInputs[k].inp.value = String(wMap[k]);
      wInputs[k].upd();
    }
  }
  if (s.camera && typeof s.camera === 'object') {
    if (Number.isFinite(s.camera.rotY)) rotY = s.camera.rotY;
    if (Number.isFinite(s.camera.rotX)) rotX = s.camera.rotX;
    if (Number.isFinite(s.camera.zoom)) zoom = Math.max(0.2, Math.min(6, s.camera.zoom));
  }

  if (structural || !energy) {
    stopRun();
    initLab();
    if (s.vstar > 0) document.getElementById('vstar').value = String(s.vstar);
  } else {
    if (s.vstar > 0) document.getElementById('vstar').value = String(s.vstar);
    opt = makeOptimizer();
    energy.setWeights(currentWeights());
    updateMetrics();
  }
}

// sync weight labels + start
for (const k in wInputs) wInputs[k].upd();
dsafeV.textContent = (+dsafeInp.value).toFixed(3);
resize();

expConfig = createExperimentConfig({
  slug: 'mesh',
  version: 1,
  schema: CONFIG_SCHEMA,
  presets: PRESETS,
  getState: readDomState,
  applyState: applyDomState,
  isRunning: () => running,
  onVisibilityPause: () => stopRun(),
  onVisibilityResume: () => {
    running = true;
    syncRunBtn();
  },
  onLaunchFlags: ({ autoplay, warmup }) => {
    if (warmup > 0) {
      const steps = Math.min(warmup, 500);
      for (let i = 0; i < steps; i++) step();
    }
    if (autoplay === true) {
      running = true;
      syncRunBtn();
    } else if (autoplay === false) {
      stopRun();
    }
  },
});

render();
loop();
