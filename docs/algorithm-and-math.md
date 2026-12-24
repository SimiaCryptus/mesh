# Algorithm & Mathematical Specification — Constrained Mesh Enclosure Lab

> **Scope:** This document is the code-grounded technical specification for `Math/experiments/mesh/`. Every equation, numerical guard, data structure, and default parameter below is verified directly against the live JavaScript implementation in `js/`. Where the implementation simplifies or diverges from the original design scratchpads (`idea.md`, `math_outline.md`), those differences are recorded in the [Discrepancy Audit](#9-discrepancy-audit-code-vs-design-scratchpads).

---

## 1. System Architecture & State Representation

The lab optimizes a closed, orientable, triangulated outer surface mesh $M = (P, F)$ around a static keep-out volume $K = (P_K, F_K)$ in $\mathbb{R}^3$.

- **Decision variable (`js/experiments-mesh-index.js` → `initLab()`):** $P \in \mathbb{R}^{V \times 3}$ stored as a trainable TensorFlow.js `tf.variable` (`name = 'P'`).
- **Default geometry (`js/geometry.js` → `icosphere()`):**
  - Inner keep-out mesh $K$: order-1 subdivided icosphere of radius `fitR` (default $0.95$), giving $|V_K| = 42$ vertices, $|E_K| = 120$ edges, and $|F_K| = 80$ triangles.
  - Outer deformable mesh $M$: order-2 subdivided icosphere of radius $R_{\text{outer}} = \max(2.2,\, 2.3 \cdot \text{fitR})$ (default $2.2$), giving $|V| = 162$ vertices, $|E| = 480$ edges, and $|F| = 320$ triangles (Euler characteristic $V - E + F = 2$).
- **Custom STL geometry (`js/stl.js` → `parseSTL()`, `js/geometry.js` → `fitMeshInSphere()`):** Binary or ASCII STLs are parsed, welded on exact coordinate equality, stripped of zero-area triangles ($\| (p_b - p_a) \times (p_c - p_a) \|^2 < 10^{-24}$), aligned to stored facet normals, and globally inverted if `signedVolume(P, F) < 0` so outward normals are consistent. When `Auto-center import` is enabled, coordinates are normalized via

$$
p_{\text{fit}} = (p_{\text{src}} - c) \cdot s, \qquad s = \frac{\text{fitR}}{\max_i \|p_{\text{src},i} - c\|_2},
$$

where $c$ is the axis-aligned bounding-box center (or $(0,0,0)$ if auto-centering is disabled). Binary STL export (`exportBinarySTL()`) optionally inverts this transform via $p_{\text{src}} = p_{\text{fit}} / s + c$.

```mermaid
flowchart LR
  P0["P (tf.variable)"] --> Grad["MeshEnergy.energy(P)<br/>TF.js Reverse Autodiff"]
  Grad --> Opt["Optimizer Step<br/>Adam / L-BFGS / QQN"]
  Opt --> Trust["TrustRadii.clampStep<br/>||Δp_i|| ≤ r_i"]
  Trust --> Broad["FaceIndex.queryAABB<br/>Swept AABB vs. K"]
  Broad --> Narrow["pointTriangleStaticTOI<br/>+ projectPointToPlane"]
  Narrow --> Hard["enforceClearance<br/>Nearest Feature ≥ δ_safe"]
  Hard --> Self{"selfcc?"}
  Self -- Yes --> SelfCCD["Static-Target Self-CCD<br/>δ_safe / 2, 0.9·t*"]
  Self -- No --> Commit["P.assign(Pf)"]
  SelfCCD --> Commit
  Commit --> Update["Trust Update &<br/>Optional Optimizer Reset"]
```

---

## 2. Energy Functional (`js/mesh-energy.js`)

The soft objective evaluated by `MeshEnergy.energy(P)` (calling `MeshEnergy._terms(P)`) is a weighted sum of six differentiable terms:

$$
E(P) = \lambda_{\text{area}} A(P) + \lambda_{\text{vol}} V_{\text{match}}(P) + \lambda_{\text{fit}} \Phi(P) + \lambda_{\text{len}}\bigl(-H_{\text{len}}(P)\bigr) + \lambda_{\text{ang}} \Theta(P) + \lambda_{\text{smooth}} S(P).
$$

To prevent $1/\|\cdot\|$ gradient singularities near collapsed edges or degenerate triangles, every Euclidean norm is softened with `EPS_LEN2 = 1e-12` ($\varepsilon_{\text{len}}^2 = 10^{-12}$, i.e., $\varepsilon_{\text{len}} = 10^{-6}$).

### 2.1 Surface Area $A(P)$

For each oriented triangle $f = (a, b, c) \in F$ with edge vectors $u_f = p_b - p_a$ and $v_f = p_c - p_a$:

$$
A(P) = \frac{1}{2} \sum_{f=(a,b,c) \in F} \sqrt{\|u_f \times v_f\|_2^2 + \varepsilon_{\text{len}}^2}.
$$

Implemented via `crossRows(u, v)` and `w.square().sum(1).add(EPS_LEN2).sqrt().sum().mul(0.5)`.

### 2.2 Signed Volume & Smooth Volume Matching $V(P),\, V_{\text{match}}(P)$

By the discrete divergence theorem on a closed, outward-oriented mesh:

$$
V(P) = \frac{1}{6} \sum_{f=(a,b,c) \in F} p_a \cdot (p_b \times p_c).
$$

To avoid the non-differentiable cusp of $|V(P) - V^*|$ at $V(P) = V^*$, `MeshEnergy._terms()` uses a smooth Charbonnier surrogate with $\varepsilon_{\text{vol}}^2 = 10^{-8}$:

$$
V_{\text{match}}(P) = \sqrt{\bigl(V(P) - V^*\bigr)^2 + 10^{-8}}.
$$

At initialization (`initLab()`), $V^*$ is set to the initial signed volume $V(P^{(0)})$ of $M$ (approximately $42.19$ for the default order-2 icosphere of radius $2.2$).

### 2.3 Vertex Fidelity $\Phi(P)$

$$
\Phi(P) = \sum_{i=0}^{V-1} w_i \|p_i - t_i\|_2^2.
$$

In `initLab()`, the targets $t_i$ are snapshotted from the initial vertices $M.P$ with uniform weights $w_i = 1$. After a manual retriangulation, $t_i$ is re-snapshotted from the current vertex positions `P3`.

### 2.4 Edge-Length KDE Entropy $H_{\text{len}}(P)$

Let $E$ be the set of undirected edges extracted by `geometry.js` → `buildEdges(F)`. Softened edge lengths are

$$
\ell_e(P) = \sqrt{\|p_j - p_i\|_2^2 + \varepsilon_{\text{len}}^2}, \qquad e = (i, j) \in E.
$$

At initialization, `initLab()` computes the initial length range $[\ell_{\min}, \ell_{\max}]$ and fixes a 1D Gaussian kernel density grid of $B = 24$ bin centers and constant bandwidth $h$:

$$
c_k = 0.8\,\ell_{\min} + \frac{k}{B - 1}\bigl(1.2\,\ell_{\max} - 0.8\,\ell_{\min}\bigr), \quad k \in \{0,\dots,B-1\},
$$

$$
h = 1.5 \cdot \max\!\left(\frac{\ell_{\max} - \ell_{\min}}{B},\; 10^{-3}\right).
$$

At each step, unnormalized bin densities $\rho_k$, normalized probabilities $p_k$, and Shannon entropy $H_{\text{len}}(P)$ are computed as

$$
\rho_k = 10^{-9} + \sum_{e \in E} \exp\!\left(-\frac{(\ell_e - c_k)^2}{2h^2}\right), \qquad p_k = \frac{\rho_k}{\sum_{j=0}^{B-1} \rho_j},
$$

$$
H_{\text{len}}(P) = -\sum_{k=0}^{B-1} p_k \ln(p_k + 10^{-12}).
$$

The maximum possible grid entropy is $H_{\max} = \ln B = \ln 24 \approx 3.178$ (`report.entropyMax`). Because the objective adds $\lambda_{\text{len}}(-H_{\text{len}}(P))$ with $\lambda_{\text{len}} \ge 0$, increasing $\lambda_{\text{len}}$ drives $H_{\text{len}}$ **upward** toward uniform mass across the $B$ bins.

### 2.5 Angular Regularity $\Theta(P)$

`geometry.js` → `buildCorners(F)` enumerates all $3|F|$ triangle corners $(a, l, r)$. For each corner $c$ with incident vectors $u_c = p_l - p_a$ and $v_c = p_r - p_a$:

$$
\cos\theta_c = \operatorname{clip}\!\left(\frac{u_c \cdot v_c}{\sqrt{\|u_c\|_2^2 + \varepsilon_{\text{len}}^2}\sqrt{\|v_c\|_2^2 + \varepsilon_{\text{len}}^2}},\; -1 + \varepsilon_{\text{sin}},\; 1 - \varepsilon_{\text{sin}}\right),
$$

with `EPS_SIN = 1e-4` to bound the derivative of $\arccos(\cdot)$ near $0$ and $\pi$. The angular energy penalizes squared deviation from an equilateral $60^\circ$ ($\pi/3$) corner:

$$
\Theta(P) = \sum_{c=1}^{3|F|} \left(\arccos(\cos\theta_c) - \frac{\pi}{3}\right)^2.
$$

### 2.6 Uniform (Umbrella) Laplacian Smoothness $S(P)$

`geometry.js` → `buildLaplacian(F, V)` constructs the dense $V \times V$ random-walk graph Laplacian $L = I - D^{-1}A$, where row $i$ has $L_{ii} = 1$ and $L_{ij} = -1/|\mathcal{N}(i)|$ for each 1-ring neighbor $j \in \mathcal{N}(i)$. The smoothness energy is the squared Frobenius norm:

$$
S(P) = \|LP\|_F^2 = \sum_{i=0}^{V-1} \left\|p_i - \frac{1}{|\mathcal{N}(i)|}\sum_{j \in \mathcal{N}(i)} p_j\right\|_2^2.
$$

---

## 3. Optimizers (`js/optimizer-*.js`)

All three optimizers share the interface `computeGradients(lossFn)`, `applyGradients(grads, lossFn)`, and `setLearningRate(lr)`. Calling `setLearningRate(lr)` clears all accumulated optimizer state.

### 3.1 Adam (`js/optimizer-adam.js` → `OptimizerAdam`)

Wraps TensorFlow.js `tf.train.adam(learningRate)` (default hyperparameters $\beta_1 = 0.9$, $\beta_2 = 0.999$, $\varepsilon = 10^{-8}$). `setLearningRate(lr)` re-instantiates `tf.train.adam(lr)`, resetting first and second moment buffers globally.

### 3.2 L-BFGS (`js/optimizer-lbfgs.js` → `OptimizerLbfgs`)

Implements standard limited-memory BFGS two-loop recursion with history size $m = 10$ over flattened parameter vectors $x \in \mathbb{R}^{3V}$ and gradients $g = \nabla E(x)$:

1. **Secant update:** Given previous $(x_{\text{last}}, g_{\text{last}})$, form $s = x - x_{\text{last}}$ and $y = g - g_{\text{last}}$. If $y^\top s > 10^{-8}$, push $(s, y, \rho = 1/(y^\top s))$ to the ring buffer of size $m = 10$.
2. **Two-loop recursion:** Computes $r = H_k g$ with initial inverse-Hessian scale $\gamma = (s^\top y)/(y^\top y)$ from the newest pair.
3. **Update:** Applies a fixed learning-rate step $x_{\text{new}} = x - \alpha\,r$ (no line search).

### 3.3 QQN — Quasi-Newton Quadratic (`js/optimizer-qqn.js` → `OptimizerQQN`)

Combines the L-BFGS direction $d_{\text{lbfgs}} = -\alpha\,r$ ($m = 10$, curvature guard $y^\top s > 10^{-8}$) with the steepest-descent direction $d_{\text{sd}} = -\alpha\,g$ along a curved quadratic path parameterized by $t \in [0, 1]$:

$$
\Delta(t) = t(1 - t)\,d_{\text{sd}} + t^2\,d_{\text{lbfgs}}.
$$

At $t \to 0^+$, the path is tangent to steepest descent $d_{\text{sd}}$; at $t = 1$, it reaches the full quasi-Newton step $d_{\text{lbfgs}}$. `OptimizerQQN.applyGradients()` chooses $t^* \in [0, 1]$ by running **10 iterations of golden-section search** ($g_r = (\sqrt{5}-1)/2$) on $E(x + \Delta(t))$ via `lossFunction()`, then commits $x_{\text{new}} = x + \Delta(t^*)$.

---

## 4. Trust Radii (`js/trust.js`)

`TrustRadii` maintains a `Float64Array` of per-vertex radii $r_i \in [r_{\min}, r_{\max}]$, instantiated in `initLab()` with $r_0 = 0.08$, $r_{\min} = 10^{-3}$, $r_{\max} = 0.4$, $\text{grow} = 2$, $\text{shrink} = 0.5$, $\text{hi} = 0.75$, and $\text{lo} = 0.25$.

- **Displacement clamp (`clampStep(i, dp)`):**

$$
\Delta p_i \leftarrow \begin{cases}
\Delta p_i \cdot \dfrac{r_i}{\|\Delta p_i\|_2}, & \|\Delta p_i\|_2 > r_i, \\[6pt]
\Delta p_i, & \text{otherwise.}
\end{cases}
$$

- **Post-step adaptation:**
  - If vertex $i$ was truncated or projected by collision handling: `onTruncated(i)` sets $r_i \leftarrow \max(0.5\,r_i,\, r_{\min})$.
  - If vertex $i$ moved cleanly: `step()` calls `onCleanStep(i, 1.0)`, which since $1.0 \ge 0.75$ sets $r_i \leftarrow \min(2\,r_i,\, r_{\max})$.

---

## 5. Continuous Collision Detection & Resolution (`js/face-index.js`, `js/ccd.js`, `js/resolve.js`, `js/geometry.js`)

### 5.1 Uniform-Grid Broad Phase (`js/face-index.js` → `FaceIndex`)

`FaceIndex` indexes the static keep-out faces `Kfaces` once at `initLab()` into a uniform 3D grid with `maxDim = 96`, `perCell = 2`, and `bigSpan = 1024`. The cell edge length is

$$
c = \max\!\left(\sqrt[3]{\frac{\operatorname{ext}_x \operatorname{ext}_y \operatorname{ext}_z \cdot 2}{\max(|F_K|, 1)}},\; \frac{\max(\operatorname{ext}_x, \operatorname{ext}_y, \operatorname{ext}_z)}{96}\right).
$$

Faces whose AABB spans more than $1024$ cells are stored in `this.big` and always tested.

- **Swept AABB query (`ccd.js` → `sweptAABB()`, `FaceIndex.queryAABB()`):** For vertex $i$ moving from $p_i^0$ to $p_i^0 + \Delta p_i$, the bounding box of $\{p_i^0,\, p_i^0 + \Delta p_i\}$ is inflated by $\text{pad} = \delta_{\text{safe}} + 0.02$. `queryAABB()` collects deduplicated face indices from overlapping cells (using an `Int32Array` timestamp `_seen` to avoid per-query allocations), and `step()` filters each candidate with `aabbOverlap()`.
- **Exact nearest-feature search (`FaceIndex.nearest(p)`):** Iterates over expanding Chebyshev shells $r = 0, 1, \dots$ around the unclamped grid cell of $p$, evaluating Ericson's Voronoi-region closest point `pointTriInfo(p, a, b, c)` and terminating early as soon as $(r - 1)c \ge d_{\text{best}}$.

### 5.2 Exact Static Point–Triangle CCD (`js/ccd.js` → `pointTriangleStaticTOI()`)

For a vertex moving linearly along $p(t) = p_0 + t\,\Delta p$, $t \in [0, 1]$, against a static triangle $(a, b, c)$ with unit outward normal $n = \text{triNormal}(a, b, c)$, the signed plane distance is affine in $t$:

$$
d(t) = n \cdot (p(t) - a) = d_0 + t\,(d_1 - d_0), \qquad d_0 = n\cdot(p_0 - a),\quad d_1 = n\cdot(p_0 + \Delta p - a).
$$

`pointPlaneTOI()` detects an entering crossing of the offset plane $d(t) = \delta_{\text{safe}}$ when $d_0 > \delta_{\text{safe}}$, $d_1 \le \delta_{\text{safe}}$, and $|d_0 - d_1| \ge 10^{-14}$:

$$
t^* = \frac{d_0 - \delta_{\text{safe}}}{d_0 - d_1} \in [0, 1].
$$

`pointTriangleStaticTOI()` then projects the impact point onto the triangle plane, $p_{\text{proj}} = p_0 + t^*\Delta p - \delta_{\text{safe}} n$, computes barycentric coordinates $(u, v, w)$ via `barycentric()`, and confirms contact iff $u, v, w \in [-\varepsilon_{\text{bary}},\, 1 + \varepsilon_{\text{bary}}]$ with $\varepsilon_{\text{bary}} = 10^{-6}$ (rejecting degenerate triangles with Gram determinant $< 10^{-20}$).

### 5.3 Contact Resolution & Hard Keep-Out Projection (`js/resolve.js`, `js/geometry.js`)

For each vertex $i$, let $t^*$ be the minimum confirmed TOI across all candidate faces of $K$:

1. **CCD impact snap (`resolve.js` → `projectPointToPlane()`):** If $t^* \neq \text{null}$, mark vertex $i$ truncated, advance to $p_c = p_0 + t^*\Delta p$, and project to the offset plane:
   $$
   p_c \leftarrow p_c - \bigl(n \cdot (p_c - a) - \delta_{\text{safe}}\bigr) n.
   $$
   Otherwise set $p_c = p_0 + \Delta p$.
2. **Hard clearance guarantee (`geometry.js` → `enforceClearance()`):** Compute the exact nearest surface feature `(dist, sign, close)` of $K$ via `Kindex.nearest(p_c)`. If $\text{sign}\cdot\text{dist} < \delta_{\text{safe}}$, mark vertex $i$ truncated and push it outward to clearance $\delta_{\text{safe}}$:
   $$
   \hat{d} = \begin{cases}
   \dfrac{p_c - \text{close}}{\|p_c - \text{close}\|_2}, & \|p_c - \text{close}\|_2 \ge 10^{-9}, \\[8pt]
   \dfrac{p_c}{\|p_c\|_2}, & \|p_c - \text{close}\|_2 < 10^{-9},
   \end{cases}
   \qquad
   p_c \leftarrow \text{close} + \delta_{\text{safe}} \cdot \bigl(\text{sign} < 0 \text{ ? } -\hat{d} : \hat{d}\bigr).
   $$
3. **Optional approximate self-collision (`selfcc`):** When enabled, `step()` builds `faceGeom(Pf, M.F)` (treating `M`'s other faces as static at their target positions `Pf`) and tests each non-truncated vertex $i$ against all non-incident faces using `pointTriangleStaticTOI(p0, dp, f.a, f.b, f.c, 0.5 * deltaSafe)`. On the first hit $t^*$, vertex $i$ is marked truncated and retracted to $p_0 + 0.9\,t^*\,\Delta p$.

---

## 6. Conservative Local Retriangulation (`js/retriangulate.js`)

Triggered manually via the **Retriangulate (edge flips)** button (`#retri`), `retriangulate(P, F, { keepOut, maxFlips: 20 })` performs orientation-preserving Delaunay-style edge flips:

For each interior undirected edge $\{u, v\}$ shared by exactly two unlocked faces $f_a = (u, v, w_1)$ and $f_b = (v, u, w_2)$:

1. **Manifold guard:** Reject if edge $\{w_1, w_2\}$ already exists or $w_1 = w_2$.
2. **Keep-out locality guard:** Reject if any of $\{u, v, w_1, w_2\}$ satisfies `signedClearance(p, Kindex) < deltaSafe + 0.05`.
3. **Min-angle quality predicate:** Accept the flip iff
   $$
   \min\bigl(\theta_{\min}(u, w_2, w_1),\; \theta_{\min}(v, w_1, w_2)\bigr) > \min\bigl(\theta_{\min}(u, v, w_1),\; \theta_{\min}(v, u, w_2)\bigr) + 10^{-6}.
   $$
4. **Orientation-preserving replacement:** Replace $f_a \leftarrow (u, w_2, w_1)$ and $f_b \leftarrow (v, w_1, w_2)$, lock both faces for the remainder of the pass, and stop after at most `maxFlips = 20` flips.

When at least one flip occurs, `experiments-mesh-index.js` rebuilds `edges`, `corners`, and `Lmatrix`, recreates `MeshEnergy` (re-snapshotting `targets = P3` while preserving weights, $V^*$, and KDE `centers`/`h`), and resets the optimizer via `opt.setLearningRate(lr)`.

---

## 7. Pseudocode for `step()` & Complexity Analysis

### 7.1 `step()` Pseudocode (`js/experiments-mesh-index.js`)

```text
function step():
  deltaSafe ← UI.#dsafe
  energy.setVstar(UI.#vstar)

  // 1. Autodiff gradient & proposed unconstrained update
  (value, grads) ← opt.computeGradients(() => energy.energy(P))
  P0 ← P.arraySync()
  opt.applyGradients(grads, () => energy.energy(P))   // mutates P in place
  P1 ← P.arraySync()
  dispose(value, grads)

  // 2. Trust clamp + static keep-out CCD + hard clearance projection
  truncated ← empty Set
  for i in 0 .. V - 1:
    dp ← trust.clampStep(i, P1[i] - P0[i])
    sw ← sweptAABB([P0[i]], [dp], pad = deltaSafe + 0.02)
    bestT ← null; bestFace ← null
    for fi in Kindex.queryAABB(sw.lo, sw.hi):
      if aabbOverlap(sw, Kindex.aabbs[fi]):
        t ← pointTriangleStaticTOI(P0[i], dp, Kfaces[fi], offset = deltaSafe)
        if t != null and (bestT == null or t < bestT):
          bestT ← t; bestFace ← Kfaces[fi]
    if bestT != null:
      truncated.add(i)
      pc ← P0[i] + bestT * dp
      Pf[i] ← projectPointToPlane(pc, bestFace.n, bestFace.a, deltaSafe)
    else:
      Pf[i] ← P0[i] + dp
    safe ← enforceClearance(Pf[i], Kindex, deltaSafe)
    if safe !== Pf[i]:
      truncated.add(i)
      Pf[i] ← safe

  // 3. Optional approximate self-collision (static target faces)
  if UI.#selfcc is checked:
    sf ← faceGeom(Pf, M.F)
    for i in 0 .. V - 1:
      if i in truncated: continue
      dp ← Pf[i] - P0[i]
      for f in sf (skipping faces incident to i):
        t ← pointTriangleStaticTOI(P0[i], dp, f, offset = 0.5 * deltaSafe)
        if t != null:
          truncated.add(i)
          Pf[i] ← P0[i] + 0.9 * t * dp
          break

  // 4. Commit, trust update, and stateful optimizer reset
  P.assign(tf.tensor2d(Pf))
  for i in 0 .. V - 1:
    if i in truncated: trust.onTruncated(i)
    else:              trust.onCleanStep(i, 1.0)
  if truncated.size > 0 and UI.#resetOpt is checked:
    opt.setLearningRate(UI.#lr)

  contacts ← truncated.size
  stepCount ← stepCount + 1
  updateMetrics()
```

### 7.2 Complexity & Determinism Notes

- **Energy & gradient evaluation:** $O(|F| + |E|B + V^2)$ per evaluation (the dense $V \times V$ matrix multiply `Lmat.matMul(P)` dominates for large $V$; for the default $V = 162, |F| = 320, |E| = 480, B = 24$, this is negligible). QQN executes 12 extra forward evaluations per step (2 initial + 10 golden-section probes).
- **Keep-out CCD & clearance:** $O(V \cdot k_{\text{local}})$ expected with `FaceIndex`, where $k_{\text{local}}$ is the number of faces of $K$ in nearby grid cells (worst-case $O(V|F_K|)$ for degenerate bounding boxes).
- **Optional self-collision (`selfcc`):** $O(V|F|)$ brute-force face scan per step (no spatial index over `M`).
- **Determinism:** The optimization pipeline uses **no** `Math.random()` calls; given identical initial geometry, parameters, and TF.js backend precision, trajectories are deterministic.

---

## 8. Symbol & Parameter Reference Table

| Symbol | Code Variable / Config Key | UI Tab → Section → Label | Default | Valid Range | Meaning |
| --- | --- | --- | --- | --- | --- |
| — | `optimizer` (`#opt`) | Simulation → Optimizer → **Algorithm** | `adam` | `adam`, `lbfgs`, `qqn` | Gradient descent / quasi-Newton update rule |
| $\alpha$ | `lr` (`#lr`) | Simulation → Optimizer → **Learn rate** | `0.02` | `[0.0001, 1]` (schema) | Step size passed to active optimizer |
| — | `spf` (`#spf`) | Simulation → Optimizer → **Steps / frame** | `1` | `[1, 60]` (schema) | Optimization iterations per animation frame |
| $\lambda_{\text{area}}$ | `wArea` / `energy.w.area` | Simulation → Energy Weights → **λ area** | `0.60` | `[0, 2]` (step `0.01`) | Surface area weight |
| $\lambda_{\text{vol}}$ | `wVol` / `energy.w.vol` | Simulation → Energy Weights → **λ vol** | `0.00` | `[0, 2]` (step `0.01`) | Smooth volume-matching weight |
| $\lambda_{\text{fit}}$ | `wFit` / `energy.w.fit` | Simulation → Energy Weights → **λ fit** | `0.00` | `[0, 2]` (step `0.01`) | Vertex-fidelity weight (to initial/post-flip targets) |
| $\lambda_{\text{len}}$ | `wLen` / `energy.w.len` | Simulation → Energy Weights → **λ len (−H)** | `0.00` | `[0, 2]` (step `0.01`) | Negative edge-length KDE entropy weight |
| $\lambda_{\text{ang}}$ | `wAng` / `energy.w.ang` | Simulation → Energy Weights → **λ ang** | `0.05` | `[0, 1]` (step `0.01`) | Equilateral corner-angle regularity weight |
| $\lambda_{\text{smooth}}$ | `wSmooth` / `energy.w.smooth` | Simulation → Energy Weights → **λ smooth** | `0.15` | `[0, 2]` (step `0.01`) | Uniform Laplacian smoothness weight |
| $V^*$ | `vstar` (`#vstar`) | Simulation → Energy Weights → **Target Vol** | `vol0` ($\approx 42.19$; schema `0`) | `[0, 500]` (step `0.5`) | Target enclosed signed volume |
| $\delta_{\text{safe}}$ | `dsafe` (`#dsafe`) | Simulation → Constraints & Topology → **δ_safe** | `0.050` | `[0, 0.2]` (step `0.005`) | Minimum clearance outside keep-out volume $K$ |
| — | `selfcc` (`#selfcc`) | Simulation → Constraints & Topology → **Self-collision (approx)** | `false` | boolean | Enable static-target self-collision retraction |
| — | `resetOpt` (`#resetOpt`) | Simulation → Constraints & Topology → **Reset optimizer on truncation** | `true` | boolean | Reset optimizer state when any vertex is truncated |
| $R_{\text{fit}}$ | `fitR` (`#fitR`) | Geometry → Import & Export Options → **Fit radius** | `0.95` | `[0.05, 2]` (step `0.05`) | Normalization sphere radius for $K$ (structural) |
| — | `#autoCenter` | Geometry → Import & Export Options → **Auto-center import** | `true` | boolean | Center imported STL bounding box at origin |
| — | `#srcUnits` | Geometry → Import & Export Options → **Export in source units** | `false` | boolean | Invert normalization transform on STL export |
| $r_0, r_{\min}, r_{\max}$ | `TrustRadii` (`initLab()`) | Internal (`Analysis` shows `Max trust r`) | `0.08`, `1e-3`, `0.4` | $(0, \infty)$ | Per-vertex displacement clamp bounds |
| $B, h$ | `energy.B`, `energy.h` | Internal | $24$, $1.5\max(\Delta\ell/24, 10^{-3})$ | Fixed at `initLab()` | Edge-length KDE bin count and bandwidth |
| $\varepsilon_{\text{len}}^2, \varepsilon_{\text{sin}}$ | `EPS_LEN2`, `EPS_SIN` | Internal (`js/mesh-energy.js`) | `1e-12`, `1e-4` | Constants | Norm softening and `arccos` derivative clamp |
| $\varepsilon_{\text{bary}}$ | `epsBary` (`js/ccd.js`) | Internal | `1e-6` | Constant | Barycentric containment slack in static CCD |

---

## 9. Discrepancy Audit (Code vs. Design Scratchpads)

The following differences exist between the live implementation (`js/`) and the original design notes in `idea.md`, `math_outline.md`, and `use_cases.md`:

1. **Edge–edge CCD and moving-triangle cubic CCD are implemented as library helpers but not called in `step()`.**
   `js/ccd.js` provides `movingPointTriangleTOI()`, `segSegDist2()`, `edgeEdgeTOI()`, and `rootsInUnit()`, and `js/resolve.js` provides `scaleEdgeEdgeDeltas()`, `combineScaleFactors()`, `resolveByEarliestTOI()`, and `hasResidualPenetration()`. However, `experiments-mesh-index.js` → `step()` only invokes `pointTriangleStaticTOI()` (against static $K$, and against static target faces `Pf` when `selfcc` is checked) plus `enforceClearance()`. Constraint C3 (edge–edge crossing) is therefore not enforced in the live browser loop.
2. **Global vs. per-vertex optimizer reset.**
   `idea.md §5` and `math_outline.md §6` propose resetting optimizer state only for truncated vertices. In `step()`, when `truncated.size > 0` and `resetOpt` is checked, `opt.setLearningRate(lr)` resets the **entire** optimizer state globally (all Adam moments or the full L-BFGS/QQN history).
3. **Trust-radius ratio test is a constant proxy, and steps are never rejected.**
   `math_outline.md §5` specifies a quadratic-model ratio test $\rho = (E(P) - E(P+\Delta))/(E(P) - q(P+\Delta))$ and full-step rejection after $R \approx 3\text{--}4$ unresolved collision rounds. In `step()`, untruncated vertices always receive `trust.onCleanStep(i, 1.0)` (unconditional $2\times$ growth up to $r_{\max} = 0.4$), truncated vertices shrink by $0.5\times$, and `rejects` is never incremented (`0`).
4. **Impact truncation vs. single-step tangential sliding.**
   `idea.md §4.1` describes projecting the full proposed endpoint $p_0 + \Delta p$ onto the offset plane so tangential motion survives within the same step. In `step()`, a vertex hitting $K$ at $t^*$ is first truncated to $p_c = p_0 + t^*\Delta p$ and then passed to `projectPointToPlane()`, which removes only floating-point drift at impact; tangential creeping occurs across subsequent iterations via the energy gradient and `enforceClearance()`.
5. **Edge-length entropy sign vs. prose descriptions.**
   `MeshEnergy.energy()` minimizes $\lambda_{\text{len}}(-H_{\text{len}})$, which **maximizes** Shannon entropy $H_{\text{len}} \to \ln 24 \approx 3.178$ (spreading edge lengths uniformly across the 24 KDE bins). By contrast, `PRESETS['uniform-edges'].description` and `use_cases.md §2` describe this term as driving uniform or equilateral edge lengths (which would correspond to *minimizing* entropy / collapsing the length distribution to a single mode).
6. **Pinned energy-term variants.**
   Where `math_outline.md` left design options open, `mesh-energy.js` fixes: (a) smooth volume surrogate $\sqrt{(V-V^*)^2 + 10^{-8}}$ rather than $|V-V^*|$; (b) equilateral angular penalty $(\theta - \pi/3)^2$ rather than $-\log\sin\theta$; (c) uniform umbrella Laplacian $L = I - D^{-1}A$ rather than cotangent weights; and (d) fixed initial KDE grid $(c_k, h)$ rather than adaptive bandwidth.
7. **Manual edge-flip retriangulation and unimplemented diagnostics.**
   Retriangulation (`js/retriangulate.js`) performs only edge flips (no splits or collapses), runs only on manual button click (`maxFlips = 20`), and omits the periodic Möller triangle–triangle validity audit (`math_outline.md §7`). Discrete angle deficit $\kappa_i$, dihedral angles $\phi_e$ (`math_outline.md §2`), and dihedral L1 faceting loss (`use_cases.md §3`) are not implemented in `js/`.
