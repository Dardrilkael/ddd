# Inner-bridge comparison against the bilateral-average scan

This workflow compares the production the anterior torso/pelvic shell, left/right leg shells and `createParametricBody().bridgeMesh` against the bilateral-average STL. It keeps the original scan untouched.

## Files

- Reference input: `224629-FSAN-1-surface-symmetric-average.stl` (download separately; do not commit the 28 MB STL unless explicitly intended).
- Body data input: `body-surface-data.json`.
- Exporter: `tools/export-inner-bridge-reference.mjs` (exports the anterior torso/pelvic shell, both leg shells and the bridge, with their production draw ranges).
- Comparator: `tools/compare-inner-bridge-reference.py`.

The STL axes are X=height, Y=left/right, Z=depth (+Z anterior). Its bilateral symmetry plane is Y=0.98 cm. The application axes are converted by the exporter, with the model's `navelHeight` as the vertical anchor. Depth translation is solved from overlapping anterior cross-section profiles by the comparator.

## Run in the existing checkout

From the existing `ddd` folder in PowerShell:

```powershell
git switch feature/inner-bridge-anatomical-landmarks
git pull --ff-only origin feature/inner-bridge-anatomical-landmarks
npm install

# Export the anterior torso/pelvic shell, both leg shells, the bridge, and all per-vertex diagnostics.
npm run export:inner-bridge-reference -- --body-data body-surface-data.json --out-dir render-output/inner-bridge-reference

# Install the small Python comparison dependencies (once).
py -m pip install -r tools\requirements-inner-bridge-reference.txt

# Put the downloaded averaged STL at reference\224629-FSAN-1-surface-symmetric-average.stl
py tools\compare-inner-bridge-reference.py --reference-stl reference\224629-FSAN-1-surface-symmetric-average.stl --model-csv render-output\inner-bridge-reference\inner-bridge-current-model-points.csv --out-dir render-output\inner-bridge-reference
```

The exporter writes `lower-body-pelvic-current-model-reference-frame.stl` in the scan's axis order, a per-vertex CSV containing all three mesh parts, and a transform report. The comparator writes:

- `inner-bridge-reference-comparison.json`: fitted depth offset, per-band profile errors, nearest-reference-vertex distances, fold displacement values and symmetry residuals.
- `inner-bridge-reference-profile-comparison.csv`: combined reference/model front-depth profiles at matching height/lateral bins.
- `inner-bridge-reference-profile-by-part.csv`: separate profiles for the torso-pelvic shell, left leg, right leg, and bridge, aligned using the same global depth translation. This isolates which production mesh contributes the front surface in each cell.

The comparator samples the interiors of STL triangles using a barycentric lattice instead of estimating profiles from sparse vertices. It reads the generated sibling STL and `inner-bridge-current-model-export.json`; pass `--model-stl` only when the STL is stored elsewhere.

## Interpretation

The p95 cross-section envelopes are geometric measurements, not semantic segmentation. The current scan can constrain where a ridge or recess lies, but it does not prove that a specific feature is a labium, vestibule, or clitoral structure. Feature distance masks retain only the central 25% of each feature's displacement peak so Gaussian tails do not masquerade as active folds. The narrow medial inner-ridge diagnostic remains on the bridge. The outer ridge and neighbouring recessed sulcus are now measured on the paired front-medial leg skins, because the bridge does not span the required 0.5–2.6 cm lateral bands.

The averaged scan is symmetric by construction. The comparator checks per-feature symmetry on the bridge grid and whole-pelvic-surface symmetry by reflecting the exported point cloud.

## Per-mesh diagnosis of the medial band

The per-part profile CSV isolated the medial discrepancy to the inner bridge. At height −21.25 cm (just above the crotch fork) the cells at 0.125–0.625 cm lateral are covered only by the bridge and sit 2.7–2.8 cm behind the reference, while the leg-only cells from 1.375 cm outward remain within ±0.6 cm. The bridge is the sole occupant of 42 profile cells and is 1.0–2.8 cm behind the reference in all of them; its signed residual only converges with the leg shells' medial level (about −0.55 cm) above −18.75 cm. The torso/pelvic shell contributes no anterior surface in this ROI. The reference keeps a nearly flat anterior surface across the fork, whereas the plain chord-plus-bulge bridge hangs behind its own attachment edges; overlapping cells pool the bridge's dense samples into the combined p95, which is why the combined medial band inherits the bridge error.

## Commissure carry

`COMMISSURE_CARRY_PROFILE_CM` in `src/fabric/parametric-body.js` digitizes the measured anterior carry: columns are height above the model's crotch fork (cm) and anterior carry (cm), taken from the inner-bridge profile residuals after subtracting the ~0.55 cm medial-band deficit the leg shells share, so the carried bridge meets the legs' own medial level instead of stepping past their junction. The carry is applied only along the bridge's anterior strip (front wedge rows and front under-arc, fading through the fork pole into the perineal rear), vanishes at both attachment edges so the seam vertices stay on the legs, and is recorded per vertex in the `commissureCarryOffset` diagnostic attribute (exported in the model CSV and reported by the comparator as the `commissure_carry` feature). The outer ridge and sulcus on the paired leg skins are untouched.

After the carry, the expected per-part outcome is an inner-bridge residual of about −0.55 cm across the −21.25 to −18.75 cm band (level with the leg shells' medial edge) instead of −1.0 to −2.8 cm, which should also pull the medial 0–0.5 cm and inner 0.5–1.5 cm bands' maxima down from 2.7–2.8 cm toward the legs' medial-band level. Re-run the export and comparator to confirm; the carry table is the single knob to refit if the measured residuals land above or below that level.

## Perineal detail

The per-part reference profiles measure only the anterior surface, so the perineum (the rear band from the fork pole through the anal transition) had no measurement to correct it against: it rendered as the plain chord-plus-bulge strip, with every landmark — perineal body, flanking hollows, ischioanal recesses, posterior raphe — absent. `PERINEAL_DETAIL_CM` adds them as anatomy-derived soft-tissue relief. All windows are physical, not row-based: `arc` is the rearward distance (cm) from the fork pole along the strip's section centres (exposed per section as `sectionRearArcCm` in the bridge refinement metadata), and `lateral` is the signed distance (cm) from the midline, so the placement survives leg-opening refits:

- perineal body mound — +3.0 mm at 1.4 cm behind the pole, ±0.9 cm wide;
- perineal hollows — −1.3 mm flanking at ±1.5 cm;
- ischioanal recesses — −1.6 mm at ±1.6 cm around the anal transition;
- anal-transition dip — −1.4 mm midline at the corner where the under-arc turns onto the rear wall;
- posterior raphe line — +0.45 mm, ±0.22 cm wide, running from behind the mound into the dip.

The relief displaces along the five-section average of the bulge directions rather than the raw per-section perpendicular: the raw direction flips where the under-arc turns onto the rear wall, and relief riding that flip kinks the surface across two sections (on the synthetic body this alone caused ~150 marginal creases at the turn; the averaged direction cuts the new sharp-edge count to ~40, all ≤ 47°). Each window is [1 4 6 4 1]-blurred across sections, masked to be exactly zero through the pole onto the anterior strip and past the anal transition, multiplied by the transverse edge envelope and the near-pole taper so the seams and collapsed apex rows are untouched, and recorded per vertex in the `perinealOffset` diagnostic attribute (exported in the model CSV and reported by the comparator as the `perineal_body` feature). The placement is bilaterally symmetric by construction (`|u − 0.5|` lateral distance).

Because these amplitudes are anatomical rather than scan-derived, they are the refit knobs if a real run of the comparator (or a posterior profile comparison, which the current CSV does not provide) suggests different depths; the arc/lateral anchors are likewise adjustable in one place. The `perineal-detail` console report from `tools/test-inner-bridge.mjs` prints the measured mound peak, hollow depth, dome/dip arc positions and raphe prominence on every run.
