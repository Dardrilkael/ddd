/**
 * Normalized circumferential anchors that distribute folds in the solver grid.
 * Each value is a coordinate in [0, 1); the final seam is implicit.
 */
export const FOLD_PROFILE_ANCHORS = Object.freeze([
  0, 0.065, 0.14, 0.24, 0.3, 0.4, 0.5, 0.67, 0.86
]);
export const FOLD_PROFILE_SUBDIVISIONS = 18;
