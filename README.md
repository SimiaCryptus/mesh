# Constrained Mesh Enclosure Lab

> **Watch a deformable 3D surface shrink-wrap itself around a keep-out volume it is never allowed to touch — where soft geometric energies meet an exact continuous collision wall.**

The **Constrained Mesh Enclosure Lab** turns shrink-wrapping into a live, interactive optimization experiment in your browser. A closed triangulated outer mesh $M$ flows downhill on a customizable combination of geometric energies (surface area, target volume, vertex fidelity, edge-length entropy, triangle regularity, and Laplacian smoothness) while a hard **Continuous Collision Detection (CCD)** pipeline and per-vertex trust radii guarantee it never intrudes into an inner keep-out shape $K$. Because the obstacle is enforced as an exact geometric wall rather than a soft penalty spring, you can freely tune energies, import custom STL objects, and compare how **Adam**, **L-BFGS**, and **QQN** navigate the same constrained landscape.

---

## What You're Seeing (Quick Visual Guide)

- **Inner warm orange/amber wireframe (`K`):** The static keep-out volume (a built-in 80-triangle icosphere of radius `0.95`, or any custom `.stl` you import). It never moves.
- **Outer cool cyan/blue wireframe (`M`):** The deformable 320-triangle enclosure mesh (162 vertices, 480 edges) that flows downhill each step.
- **Visible clearance gap ($\delta_{\text{safe}}$):** Even at full shrink-wrap contact, $M$ stops cleanly outside $K$ by the safety margin $\delta_{\text{safe}}$ (default `0.050`).
- **Top-right HUD telemetry:** Live readout of `step`, total surface area `A`, and minimum signed clearance `clr` (which never drops below $\delta_{\text{safe}}$).
- **Live Metrics (`⚙ Settings → Analysis`):** Real-time breakdown of Surface area, Volume, Edge-length entropy $H / H_{\max}$, Angular and Laplacian energies, Min clearance, active Contacts, Step / rejects, and Max trust radius $r$.

Drag to orbit the 3D wireframe, scroll or pinch to zoom, press `Space` to run/pause, and press `S` (or `,`) to open **⚙ Settings**.

---

## Try These First (3 Signature Recipes)

Open **⚙ Settings → Simulation** and try these three starting points:

| Recipe | Settings | What to Watch For |
| --- | --- | --- |
| **1. Tight Minimal Shrink-Wrap** | Preset **Tight Minimal** (`L-BFGS`, `lr = 0.03`, $\lambda_{\text{area}} = 1.40$, $\lambda_{\text{smooth}} = 0.05$, $\delta_{\text{safe}} = 0.020$) | Rapid inward collapse that arrests cleanly at `clr = 0.020` with all 162 vertices resting on the offset shell; compare with **Reset optimizer on truncation** unchecked to see stale curvature jitter. |
| **2. Inflate / Deflate to Spec** | `Adam`, `lr = 0.02`, $\lambda_{\text{area}} = 0.20$, $\lambda_{\text{vol}} = 1.20$, $\lambda_{\text{smooth}} = 0.20$, **Target Vol** = `65` (then `10`) | At `Target Vol = 65` the shell inflates smoothly; dropping **Target Vol** to `10` deflates it until the hard CCD wall overrides the infeasible volume target at $\delta_{\text{safe}}$. |
| **3. Optimizer Fingerprinting** | Preset **Uniform Edges** ($\lambda_{\text{area}} = 0.70$, $\lambda_{\text{len}} = 0.90$, $\lambda_{\text{ang}} = 0.25$, $\lambda_{\text{smooth}} = 0.10$), compare `QQN` vs. `Adam` vs. `L-BFGS` | From the identical starting mesh and energy weights, each optimizer takes a distinct trajectory through the degenerate edge-length entropy basin and multi-contact boundary. |

---

## How It Works (Intuition & Core Math)

Every optimization step cleanly separates **differentiable geometric preferences** from **hard non-penetration geometry**:

1. **Soft Energy & Autodiff (`js/mesh-energy.js`):** TensorFlow.js computes exact reverse-mode gradients of the weighted energy functional over the vertex matrix $P \in \mathbb{R}^{V \times 3}$:
   $$
   E(P) = \lambda_{\text{area}} A(P) + \lambda_{\text{vol}}\sqrt{\bigl(V(P) - V^*\bigr)^2 + 10^{-8}} + \lambda_{\text{fit}}\Phi(P) + \lambda_{\text{len}}\bigl(-H_{\text{len}}(P)\bigr) + \lambda_{\text{ang}}\Theta(P) + \lambda_{\text{smooth}}\|LP\|_F^2.
   $$
   All norms are softened by $\sqrt{\|\cdot\|^2 + 10^{-12}}$ so gradients stay bounded near collapsed triangles.

2. **Trust Clamping & Exact Static CCD (`js/trust.js`, `js/face-index.js`, `js/ccd.js`, `js/resolve.js`):** Each vertex's proposed step $\Delta p_i$ from Adam, L-BFGS, or QQN is clamped to its per-vertex trust radius ($\|\Delta p_i\|_2 \le r_i$). A uniform 3D grid (`FaceIndex`) narrows candidate faces of $K$ overlapping the vertex's swept AABB, and exact affine point–plane CCD computes the earliest fractional time of impact $t^* \in [0, 1]$ crossing the $\delta_{\text{safe}}$ shell:
   $$
   t^* = \frac{d_0 - \delta_{\text{safe}}}{d_0 - d_1}, \qquad d(t) = n \cdot (p_0 + t\,\Delta p - a),
   $$
   confirmed by barycentric triangle containment. Impacted vertices snap to the offset plane, and a nearest-feature clearance projection (`enforceClearance()`) guarantees $\text{clearance}(p_i, K) \ge \delta_{\text{safe}}$ for every vertex. Truncated vertices halve their trust radius, and stateful optimizers optionally reset curvature memory across the projection discontinuity.

For an intuition-first walkthrough with hands-on labs, see [Background & Guided Exploration](./docs/education/01-background.md). For full equations, symbol tables, `step()` pseudocode, and a code-vs.-design audit, see [Algorithm & Mathematical Specification](./docs/algorithm-and-math.md).

---

## Documentation & Exploration Map

### Curated Documentation & Interactive Guides

| Resource | Audience | Description |
| --- | --- | --- |
| [Background & Guided Exploration](./docs/education/01-background.md) | Newcomers & learners | Differentiable shrink-wrap mental model, visual & control-panel decoder, gentle math, and 5 Predict → Observe → Explain browser labs |
| [Algorithm & Mathematical Specification](./docs/algorithm-and-math.md) | Engineers & researchers | Code-grounded derivations, complete parameter/default table, `step()` pseudocode, complexity notes, and Discrepancy Audit |
| [Narrated Demo Video Series](./demo/series/index.html) | Visual learners | 5-episode Playwright-recorded walkthrough covering shrink-wrap CCD, optimizer fingerprinting, energy weights, clearance/retriangulation, and STL I/O |
| [Mathematical Glossary](../../glossary/index.html) | All readers | Site-wide reference for gradients, Shannon entropy, Laplacian operators, quasi-Newton methods, and collision geometry |

### Preserved Design Scratchpads (Historical Provenance)

These original design notes are preserved for historical context and design rationale; see the [Discrepancy Audit](./docs/algorithm-and-math.md#9-discrepancy-audit-code-vs-design-scratchpads) for where the live implementation simplified or diverged from them:

| Scratchpad | Contents |
| --- | --- |
| [`idea.md`](./idea.md) | Original problem framing, relationship to sibling geometric-attractor labs, and planned architecture |
| [`math_outline.md`](./math_outline.md) | Early mathematical problem specification, root-isolation notes, and tolerance coupling checklist |
| [`novelty_utility.md`](./novelty_utility.md) | Candid assessment of system-level novelty, prior art landscape, and research/teaching utility |
| [`use_cases.md`](./use_cases.md) | Motivating energy configurations (decal pinning, faceting, volume specs, shrink-wrap, fingerprinting) |
| [`notes.md`](./notes.md) | Brief early development checklist |

---

## Running Locally

Because the lab uses ES modules (`<script type="module">`), serve the `Math/` root over HTTP rather than opening `index.html` via `file://`:

```bash
cd Math
npx http-server -p 8080
# Open http://localhost:8080/experiments/mesh/index.html
```

To run the headless Playwright demo/verification suite (from `Math/experiments/mesh/e2e/`):

```bash
cd Math/experiments/mesh/e2e
npm install
npx playwright test
```

---

## License

Part of the Mathematical Explorations collection. See the repository root for license details.
