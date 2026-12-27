# Inner-bridge comparison against the bilateral-average scan

This workflow compares the production `createParametricBody().bridgeMesh` output against the bilateral-average STL. It keeps the original scan untouched.

## Files

- Reference input: `224629-FSAN-1-surface-symmetric-average.stl` (download separately; do not commit the 28 MB STL unless explicitly intended).
- Body data input: `body-surface-data.json`.
- Exporter: `tools/export-inner-bridge-reference.mjs`.
- Comparator: `tools/compare-inner-bridge-reference.py`.

The STL axes are X=height, Y=left/right, Z=depth (+Z anterior). Its bilateral symmetry plane is Y=0.98 cm. The application axes are converted by the exporter, with the model's `navelHeight` as the vertical anchor. Depth translation is solved from overlapping anterior cross-section profiles by the comparator.

## Run in the existing checkout

From the existing `ddd` folder in PowerShell:

```powershell
git switch feature/inner-bridge-anatomical-landmarks
git pull --ff-only origin feature/inner-bridge-anatomical-landmarks
npm install

# Export the exact bridge mesh and all per-vertex diagnostics.
npm run export:inner-bridge-reference -- --body-data body-surface-data.json --out-dir render-output/inner-bridge-reference

# Install the small Python comparison dependencies (once).
py -m pip install -r tools\requirements-inner-bridge-reference.txt

# Put the downloaded averaged STL at reference\224629-FSAN-1-surface-symmetric-average.stl
py tools\compare-inner-bridge-reference.py --reference-stl reference\224629-FSAN-1-surface-symmetric-average.stl --model-csv render-output\inner-bridge-reference\inner-bridge-current-model-points.csv --out-dir render-output\inner-bridge-reference
```

The exporter writes an STL in the scan's axis order, a per-vertex CSV, and a transform report. The comparator writes:

- `inner-bridge-reference-comparison.json`: fitted depth offset, per-band profile errors, nearest-reference-vertex distances, fold displacement values and symmetry residuals.
- `inner-bridge-reference-profile-comparison.csv`: reference and generated front-depth profiles at matching height/lateral bins.

## Interpretation

The p95 cross-section envelopes are geometric measurements, not semantic segmentation. The current scan can constrain where a ridge or recess lies, but it does not prove that a specific feature is a labium, vestibule, or clitoral structure. The nearest-neighbour metric is point-to-reference-vertex distance, not exact point-to-triangle distance; use the profile residuals as the primary comparison.

The averaged scan is symmetric by construction. The generated bridge reports its own per-feature and coordinate symmetry residuals so remaining asymmetry can be found instead of silently baked into the fit.
