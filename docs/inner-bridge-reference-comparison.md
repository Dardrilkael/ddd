# Lower-body surface comparison

This workflow compares the generated lower-body surface against a bilateral reference mesh. The exporter records the production torso, leg, and connecting surface parts with their draw ranges; the comparator samples triangle interiors and evaluates alignment and profile residuals.

## Workflow

1. Export the current production surface with `npm run export:inner-bridge-reference`.
2. Install the Python requirements listed in `tools/requirements-inner-bridge-reference.txt`.
3. Run `tools/compare-inner-bridge-reference.py` with the reference STL and exported point CSV.

The generated report includes the fitted depth offset, profile errors by height and lateral band, nearest-reference distances, part-level profile coverage, symmetry residuals, and a CSV of the compared profiles.

## Interpretation

The reference is a geometric surface, not a semantic segmentation. Its cross-section envelopes constrain the location and size of visible surface features but do not establish a biological label for any feature. Feature measurements are evaluated only on their intended mesh parts and within the active portion of each displacement field.

The connecting surface is evaluated separately from the paired leg surfaces. This makes it possible to identify which production mesh contributes to each region of the anterior envelope and to diagnose discontinuities at their shared boundaries.

Any residual shape differences should be reviewed in the browser and re-measured after changing the profile tables. A single fitted depth translation must not be interpreted as proof that the surfaces are otherwise equivalent.
