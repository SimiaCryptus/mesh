# Background & Guided Exploration — Constrained Mesh Enclosure Lab

> **Prerequisites:** Basic comfort with 3D vectors and the idea of "rolling downhill" to minimize a number. Everything else — surface energy, continuous collision detection, trust radii, and quasi-Newton optimizers — is introduced below with plain-language analogies. For unfamiliar terms, see the site-wide [Mathematical Glossary](../../../../glossary/index.html).

---

## 1. The Mental Model: A Differentiable Shrink-Wrap

Imagine you have a rigid inner sculpture — call it the **keep-out volume** $K$ — sitting inside a loose, stretchy triangular mesh $M$ (like a wire geodesic dome). Now imagine giving the outer mesh a list of geometric preferences:

- *"Be as small as possible"* (minimize **surface area**),
- *"Enclose a specific amount of space"* (match a **target volume**),
- *"Keep your triangles well-proportioned"* (**angular regularity**),
- *"Stay smooth and wrinkle-free"* (**Laplacian smoothness**), or
- *"Spread your edge lengths across many scales"* (**edge-length entropy**).

At every iteration, the lab computes the exact [gradient](../../../../glossary/index.html) of this combined energy with respect to every vertex of $M$ and nudges the vertices downhill.

### The Core Twist: A Hard Wall, Not a Soft Spring

Most optimization demos enforce obstacles by adding a *penalty spring* — a steep energy hill that pushes the mesh back only *after* it starts poking into $K$. Penalty springs are finicky: make the spring too weak and the mesh intrudes; make it too stiff and the optimizer bounces wildly.

This lab separates **soft preferences** from **hard geometry**:

1. Every proposed vertex step is clamped to a per-vertex **trust radius** $r_i$ so no vertex leaps blindly across space.
2. Each vertex's straight-line travel segment from its old position $p_i^0$ to its proposed position $p_i^0 + \Delta p_i$ is tested with **Continuous Collision Detection (CCD)** against the static faces of $K$. If the segment crosses the safety shell at clearance $\delta_{\text{safe}}$, the step is stopped at the exact fractional **time of impact** $t^* \in [0, 1]$ and snapped onto the offset surface.
3. A final nearest-surface projection guarantees that no vertex ever ends a step closer than $\delta_{\text{safe}}$ to $K$.

Because collision detection is a hard wall, you can dial the energy weights freely without ever worrying about the outer mesh piercing the inner object. And when an energy landscape has many equally good solutions (or tight corners where multiple contacts fire), **switching the optimizer** (Adam vs. L-BFGS vs. QQN) changes the path the mesh takes — leaving visibly different converged shapes that score nearly identically.

---

## 2. Visual Vocabulary ("What Am I Looking At?")

| Visual Element | Meaning | What Changes to Watch For |
| --- | --- | --- |
| **Warm orange/amber inner wireframe** (`K`) | Static keep-out volume (default: 80-triangle icosphere of radius `0.95`, or your imported STL) | Never moves during optimization; defines the forbidden interior |
| **Cool cyan/blue outer wireframe** (`M`) | Deformable 320-triangle enclosure mesh (162 vertices, 480 edges) | Shrinks, inflates, smooths, or conforms tightly to `K` while maintaining a visible gap of $\delta_{\text{safe}}$ |
| **Top-right HUD telemetry** (`step N · A … · clr …`) | Live step count, total surface area $A(P)$, and minimum signed clearance to `K` | Watch `A` decrease during shrink-wrapping while `clr` stops right at your $\delta_{\text{safe}}$ floor (never negative) |
| **Live Metrics (`Analysis` tab)** | Detailed scalar breakdown: Surface area, Volume, Entropy $H / H_{\max}$, Angular, Laplacian, Min clearance, Contacts, Step / rejects, Max trust $r$ | **Contacts** jumps when vertices reach the $\delta_{\text{safe}}$ shell; **Max trust $r$** grows in free space (up to `0.4000`) and shrinks near active contacts |

---

## 3. Control Panel Decoder

Open **⚙ Settings** (or press `S` / `,`) to access the five tabs of the settings popup. Here is what each control does in plain language:

### Tab 1 — `Simulation`

- **Presets:** Four one-click starting configurations:
  - *Default Wrap* — Balanced shrink-wrap (`Adam`, $\lambda_{\text{area}} = 0.60$, $\lambda_{\text{smooth}} = 0.15$, $\lambda_{\text{ang}} = 0.05$, $\delta_{\text{safe}} = 0.050$).
  - *Tight Minimal* — Aggressive area minimization (`L-BFGS`, `lr = 0.03`, $\lambda_{\text{area}} = 1.40$, $\lambda_{\text{smooth}} = 0.05$, $\delta_{\text{safe}} = 0.020$).
  - *Smooth Shell* — Rounded, wrinkle-free envelope (`Adam`, $\lambda_{\text{area}} = 0.50$, $\lambda_{\text{smooth}} = 0.85$, $\lambda_{\text{ang}} = 0.35$, $\delta_{\text{safe}} = 0.100$).
  - *Uniform Edges* — High edge-length entropy term (`QQN`, `lr = 0.015`, $\lambda_{\text{area}} = 0.70$, $\lambda_{\text{len}} = 0.90$, $\lambda_{\text{ang}} = 0.25$, $\lambda_{\text{smooth}} = 0.10$).
- **Optimizer**
  - **Algorithm (`Adam`, `L-BFGS`, `QQN`):** *Adam* takes smooth, momentum-averaged per-coordinate steps; *L-BFGS* estimates local curvature from the last 10 steps for bolder strides; *QQN* blends steepest descent and L-BFGS along a curved quadratic path using golden-section search.
  - **Learn rate (`0.02`):** Low values (`0.005`) give slow, cautious creeping; high values (`0.05–0.1`) accelerate collapse until clamped by the trust radius.
  - **Steps / frame (`1`):** Increase to `3–5` to fast-forward convergence on slower optimizers.
- **Energy Weights**
  - **λ area (`0.60`):** Pulls the mesh inward like a soap film. Low = loose; high = tight shrink-wrap.
  - **λ vol (`0.00`) & Target Vol:** Pulls enclosed volume toward `Target Vol`. Set `Target Vol` larger than the current volume to inflate the shell, or smaller to deflate it.
  - **λ fit (`0.00`):** Elastic tethers pulling every vertex back toward its initial position (or its post-retriangulation position). High values freeze the mesh near its starting shape.
  - **λ len (−H) (`0.00`):** Maximizes the [Shannon entropy](../../../../glossary/index.html) of the edge-length distribution across 24 fixed bins (bounded by $\ln 24 \approx 3.178$). Raising it creates a degenerate landscape where many distinct edge-length arrangements tie.
  - **λ ang (`0.05`):** Penalizes triangle corners that drift away from $60^\circ$. High values keep facets equilateral and resist sliver triangles.
  - **λ smooth (`0.15`):** Pulls each vertex toward the average of its neighbors ([Laplacian](../../../../glossary/index.html) fairing). Low = crisp conformity to sharp inner corners; high = rounded, balloon-like shell.
- **Constraints & Topology**
  - **δ_safe (`0.050`):** Minimum gap kept outside $K$. Push to `0.000` for skin-tight contact, or up to `0.200` for a generous protective cushion.
  - **Self-collision (approx) (`off`):** When checked, also checks each moving vertex against non-adjacent faces of $M$ itself (at half clearance $\delta_{\text{safe}}/2$) and retracts colliding steps by $0.9\,t^*$.
  - **Reset optimizer on truncation (`on`):** Clears stale optimizer momentum/curvature memory whenever a collision truncates a step. Turning it *off* lets you observe how stale curvature estimates cause jitter or overshoot against the contact wall.
  - **Retriangulate (edge flips):** Runs up to 20 conservative edge flips strictly outside the $\delta_{\text{safe}} + 0.05$ buffer zone wherever flipping an interior diagonal improves the local minimum triangle angle.

### Tab 2 — `Geometry`

- **Geometry I/O:** **Import inner STL** loads any binary or ASCII `.stl` file as the new keep-out shape $K$; **Export outer STL** downloads the current outer mesh $M$ as a binary `.stl`; **Use default sphere** restores the built-in icosphere.
- **Import & Export Options:** **Fit radius (`0.95`)** sets the bounding sphere radius to which $K$ is scaled (the outer mesh starts at $\max(2.2,\, 2.3 \cdot \text{Fit radius})$); **Auto-center import (`on`)** shifts the imported STL's bounding-box center to the origin; **Export in source units (`off`)** inverts the import normalization so the exported enclosure matches the original CAD scale.

### Tab 3 — `Analysis`

- **Live Metrics:** Real-time readout of Surface area, Volume, Entropy $H / H_{\max}$, Angular energy, Laplacian energy, Min clearance, active Contacts, Step / rejects, and Max trust radius $r$.

### Tab 4 — `Visuals`

- **Camera → Reset Camera View:** Restores default orbit angles and zoom.
- **Color Theme:** Switches the site theme; the inner (`K`) and outer (`M`) wireframe colors automatically adapt to the theme's warning and brand tokens.

---

## 4. Gentle Math Behind the Curtain

You only need two equations to understand 90% of what happens on screen:

1. **The Soft Energy.** Every step tries to lower a weighted score of the vertex positions $P$:
   $$
   E(P) = \lambda_{\text{area}} A(P) + \lambda_{\text{vol}}\sqrt{(V(P)-V^*)^2 + 10^{-8}} + \lambda_{\text{fit}}\Phi(P) - \lambda_{\text{len}} H_{\text{len}}(P) + \lambda_{\text{ang}}\Theta(P) + \lambda_{\text{smooth}}\|LP\|_F^2.
   $$
   TensorFlow.js computes the exact gradient $\nabla E(P)$ automatically, telling each vertex which way to move to reduce $E$.

2. **The Hard Collision Wall.** For any vertex moving along $p(t) = p_0 + t\,\Delta p$ ($t \in [0, 1]$) toward a face of $K$ with outward normal $n$, its signed height above that face changes linearly from $d_0$ to $d_1$. If it would cross the safety margin $\delta_{\text{safe}}$, the exact fractional impact time is
   $$
   t^* = \frac{d_0 - \delta_{\text{safe}}}{d_0 - d_1} \in [0, 1].
   $$
   The vertex stops at $t^*$, snaps onto the offset surface, and shrinks its trust radius $r_i \leftarrow \max(0.5\,r_i,\, 10^{-3})$ so it creeps cautiously along the boundary.

For the full derivations, numerical guards, and code-level audit, see [Algorithm & Mathematical Specification](../algorithm-and-math.md).

---

## 5. Hands-On Browser Labs (Predict → Observe → Explain)

### Lab 1 — Watching the Hard Wall Hold (Shrink-Wrap Baseline)

1. **Setup:** Click **Reset**, open **⚙ Settings → Simulation**, and select the **Default Wrap** preset (`Adam`, $\lambda_{\text{area}} = 0.60$, $\delta_{\text{safe}} = 0.050$). Open the **Analysis** tab (or dock the panel with `◧`) so you can watch **Min clearance** and **Contacts**.
2. **Predict:** As the outer cyan mesh collapses onto the inner orange sphere, will **Min clearance** dip slightly below `0.050` before bouncing back, or will it stop cleanly at `0.050`?
3. **Observe:** Press **Run** (`Space`) and let it run for ~120 steps. Zoom in with the scroll wheel and orbit around the mesh.
4. **Explain:** **Min clearance** decreases smoothly from `~1.25` and arrests right at `0.0500` while **Contacts** climbs toward `162` (all vertices resting on the offset shell). Because CCD + nearest-feature projection is a hard wall rather than a penalty spring, there is zero penetration overshoot.
5. **Go Further:** While paused at contact, drag **δ_safe** up to `0.150` and click **Step** once — watch the entire shell pop outward to the new safety cushion in a single projection pass.

### Lab 2 — Tight Shrink-Wrap vs. Smooth Shell

1. **Setup:** Click **Reset**, choose **Tight Minimal** (`L-BFGS`, $\lambda_{\text{area}} = 1.40$, $\lambda_{\text{smooth}} = 0.05$, $\delta_{\text{safe}} = 0.020`), and run ~100 steps. Note the final **Surface area** and **Laplacian** energy in the **Analysis** tab.
2. **Predict:** If you switch to **Smooth Shell** ($\lambda_{\text{smooth}} = 0.85$, $\lambda_{\text{ang}} = 0.35$, $\delta_{\text{safe}} = 0.100$) and reset, how will the mesh silhouette and **Angular** energy compare?
3. **Observe:** Select **Smooth Shell**, click **Reset**, and run ~100 steps.
4. **Explain:** High $\lambda_{\text{smooth}}$ acts like surface tension averaging each vertex with its neighbors, while $\lambda_{\text{ang}}$ pulls every triangle corner toward $60^\circ$. Together they trade a slightly larger surface area for dramatically lower **Laplacian** and **Angular** energies.

### Lab 3 — Why Curvature Memory Breaks at a Hard Wall

1. **Setup:** Click **Reset**. Select **Tight Minimal** (`L-BFGS`), then under **Constraints & Topology** uncheck **Reset optimizer on truncation**.
2. **Predict:** When vertices slam into the $\delta_{\text{safe}}$ wall and get truncated, L-BFGS still remembers secant pairs $(s_k, y_k)$ measured across the discontinuous wall projection. What will happen to the mesh motion once contacts begin?
3. **Observe:** Press **Run** and watch the outer mesh and **Surface area** / **Max trust r** after `Contacts > 0`. Then pause, re-check **Reset optimizer on truncation**, **Reset**, and repeat.
4. **Explain:** L-BFGS assumes the objective is smooth along each step. A hard collision projection breaks that smoothness, feeding corrupted curvature differences $y_k$ into the two-loop recursion. Resetting the optimizer on truncation discards stale curvature so the next step starts cleanly along the true local gradient.

### Lab 4 — Inflating & Deflating to a Target Volume

1. **Setup:** Click **Reset**. In **Simulation → Energy Weights**, set `λ area = 0.20`, `λ vol = 1.20`, `λ smooth = 0.20`, and set **Target Vol** to `65` (larger than the initial `~42.19`).
2. **Predict:** Which way will the mesh move, and what happens if you then drop **Target Vol** to `10` (smaller than the inner keep-out sphere's offset volume)?
3. **Observe:** Run ~80 steps with `Target Vol = 65` and watch **Volume** climb toward `65`. Pause, change **Target Vol** to `10`, and resume.
4. **Explain:** The smooth volume term $\sqrt{(V - V^*)^2 + 10^{-8}}$ pushes vertices outward when $V < V^*$ and inward when $V > V^*$. When $V^* = 10$ is unreachable without piercing $K$, the mesh deflates until arrested at **Min clearance** $= \delta_{\text{safe}}$ — demonstrating that the hard constraint always overrides an infeasible soft goal.

### Lab 5 — Optimizer Fingerprinting on the Entropy Landscape

1. **Setup:** Click **Reset** and choose the **Uniform Edges** preset (`QQN`, `lr = 0.015`, $\lambda_{\text{area}} = 0.70$, $\lambda_{\text{len}} = 0.90$, $\lambda_{\text{ang}} = 0.25$, $\lambda_{\text{smooth}} = 0.10$).
2. **Predict:** The edge-length entropy term rewards spreading edge lengths across the 24 KDE bins (driving $H$ toward $H_{\max} = \ln 24 \approx 3.178$), which many different mesh shapes can satisfy equally well. Will **Adam**, **L-BFGS**, and **QQN** follow the same trajectory and reach the same final **Entropy H** and **Surface area**?
3. **Observe:** Run `QQN` for 100 steps (use **Steps / frame** = `2` if desired) and record **Surface area**, **Entropy H**, and **Angular** energy. Then switch **Algorithm** to `Adam`, click **Reset**, and run 100 steps. Repeat with `L-BFGS`.
4. **Explain:** Even from the identical starting icosphere and identical energy weights, the three optimizers navigate the multi-contact boundary and degenerate entropy basin differently — Adam's per-coordinate momentum, L-BFGS's raw secant strides, and QQN's golden-section curved path each leave a distinct geometric fingerprint on the resulting mesh.
