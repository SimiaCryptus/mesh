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
  l.innerHTML = `${lab}<input type="range" min="${lo}" max="${hi}" step="0.01" value="${def}"><span class="val"></span>`;
  const inp = l.querySelector('input'),
    span = l.querySelector('.val');
  const upd = () => {
    span.textContent = (+inp.value).toFixed(2);
    if (energy) energy.setWeights(currentWeights());
  };
  inp.addEventListener('input', upd);
  weightsDiv.appendChild(l);
  wInputs[k] = { inp, upd };
}
function currentWeights() {
  const w = {};
  for (const k in wInputs) w[k] = +wInputs[k].inp.value;
  return w;
}

const dsafeInp = document.getElementById('dsafe');
const dsafeV = document.getElementById('dsafeV');
dsafeInp.addEventListener('input', () => (dsafeV.textContent = (+dsafeInp.value).toFixed(3)));

// ---- STL I/O DOM --------------------------------------------------------
const fileInp = document.getElementById('stlFile');
const fitRInp = document.getElementById('fitR');
const autoCenterInp = document.getElementById('autoCenter');
const kinfo = document.getElementById('kinfo');

// ---- lab state ----------------------------------------------------------
let M, K, Kfaces, Kindex, Kedges, Medges, energy, P, opt, trust, topo;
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
}

// ---- rendering (hand-rolled wireframe projection) -----------------------
const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
let rotY = 0.6,
  rotX = -0.3,
  dragging = false,
  lx = 0,
  ly = 0;
let zoom = 1;
canvas.addEventListener('mousedown', (e) => {
  dragging = true;
  lx = e.clientX;
  ly = e.clientY;
});
window.addEventListener('mouseup', () => (dragging = false));
window.addEventListener('mousemove', (e) => {
  if (!dragging) return;
  rotY += (e.clientX - lx) * 0.01;
  rotX += (e.clientY - ly) * 0.01;
  lx = e.clientX;
  ly = e.clientY;
});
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
  canvas.width = r.width * devicePixelRatio;
  canvas.height = r.height * devicePixelRatio;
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
  drawEdges(K.P, Kedges, '#e0653b', 1); // constraint K
  drawEdges(P.arraySync(), Medges, '#6cd0ff', 1); // moving mesh M
  requestAnimationFrame(render);
}

function loop() {
  if (running) {
    const n = Math.max(1, +document.getElementById('spf').value);
    for (let k = 0; k < n; k++) step();
  }
  requestAnimationFrame(loop);
}

// ---- controls -----------------------------------------------------------
function stopRun() {
  running = false;
  document.getElementById('run').textContent = '▶ Run';
}

document.getElementById('run').addEventListener('click', (e) => {
  running = !running;
  e.target.textContent = running ? '⏸ Pause' : '▶ Run';
});
document.getElementById('stepBtn').addEventListener('click', () => step());
document.getElementById('reset').addEventListener('click', () => {
  stopRun();
  initLab();
});
document.getElementById('opt').addEventListener('change', () => (opt = makeOptimizer()));
document
  .getElementById('lr')
  .addEventListener('change', () => opt.setLearningRate(+document.getElementById('lr').value));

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

// sync weight labels + start
for (const k in wInputs) wInputs[k].upd();
dsafeV.textContent = (+dsafeInp.value).toFixed(3);
resize();
initLab();
render();
loop();
