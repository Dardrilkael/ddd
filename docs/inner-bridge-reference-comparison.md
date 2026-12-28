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

The p95 cross-section envelopes are geometric measurements, not semantic segmentation. The current scan can constrain where a ridge or recess lies, but it does not prove that a specific feature is a labium, vestibule, or clitoral structure. The nearest-neighbour metric is point-to-reference-vertex distance, not exact point-to-triangle distance; use the profile residuals as the primary comparison. Feature distance masks retain only the central 25% of each feature's displacement peak so Gaussian tails do not masquerade as active folds. The narrow medial inner-ridge diagnostic remains on the bridge. The outer ridge and neighbouring recessed sulcus are now measured on the paired front-medial leg skins, because the bridge does not span the required 0.5–2.6 cm lateral bands.

The averaged scan is symmetric by construction. The comparator checks per-feature symmetry on the bridge grid and whole-pelvic-surface symmetry by reflecting the exported point cloud.
