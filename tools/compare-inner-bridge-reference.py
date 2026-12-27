#!/usr/bin/env python3
"""Compare the runtime-exported inner bridge against a bilateral-average STL.

Requires numpy and scipy. The generated model CSV is written by
tools/export-inner-bridge-reference.mjs. Reference and model axes are:
X=height, Y=lateral, Z=depth (positive toward the anterior surface).
A robust constant Z offset is fitted from overlapping front-surface profiles.
Nearest-neighbour results are point-to-reference-vertex distances, not exact
point-to-triangle distances; profile residuals are the primary shape metric.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import struct
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

REFERENCE_MIDLINE_Y_CM = 0.98
HEIGHT_MIN_CM = -26.0
HEIGHT_MAX_CM = -12.0
HEIGHT_STEP_CM = 0.5
LATERAL_MAX_CM = 8.0
LATERAL_STEP_CM = 0.25
REFERENCE_CM_SCENE = 0.04824121


def read_binary_stl_vertices(path: Path) -> np.ndarray:
    data = path.read_bytes()
    if len(data) < 84:
        raise ValueError(f"STL is too short: {path}")
    count = struct.unpack_from("<I", data, 80)[0]
    expected = 84 + count * 50
    if len(data) != expected:
        raise ValueError(
            f"Expected binary STL ({expected} bytes for {count} faces), "
            f"got {len(data)} bytes. Convert ASCII STL to binary first."
        )
    # Each triangle record is 50 bytes; its 3 vertices begin 12 bytes after
    # the record start (after the facet normal).
    triangles = np.ndarray(
        shape=(count, 3, 3),
        dtype="<f4",
        buffer=data,
        offset=96,
        strides=(50, 12, 4),
    )
    return np.asarray(triangles.reshape(-1, 3), dtype=np.float64)


def load_model_csv(path: Path) -> dict[str, np.ndarray]:
    required = {
        "vertex", "row", "column",
        "stl_height_X_cm", "stl_lateral_Y_cm", "stl_depth_Z_local_cm",
        "outerLabiaOffset", "innerLabiaOffset", "interlabialSulcusOffset",
    }
    with path.open("r", newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        missing = required - set(reader.fieldnames or [])
        if missing:
            raise ValueError("Model CSV missing columns: " + ", ".join(sorted(missing)))
        columns = {name: [] for name in reader.fieldnames or []}
        for row in reader:
            for name in columns:
                value = row[name]
                columns[name].append(float(value) if value != "" else math.nan)
    return {name: np.asarray(values, dtype=np.float64) for name, values in columns.items()}


def front_profile(points: np.ndarray, height_edges: np.ndarray, lateral_edges: np.ndarray,
                  midline_y: float) -> tuple[np.ndarray, np.ndarray]:
    """Return p95 anterior Z for each (height, absolute-lateral) cell."""
    n_h = len(height_edges) - 1
    n_l = len(lateral_edges) - 1
    result = np.full((n_h, n_l), np.nan, dtype=np.float64)
    count = np.zeros((n_h, n_l), dtype=np.int32)
    if len(points) == 0:
        return result, count

    lateral = np.abs(points[:, 1] - midline_y)
    hi = np.searchsorted(height_edges, points[:, 0], side="right") - 1
    li = np.searchsorted(lateral_edges, lateral, side="right") - 1
    valid = (
        np.isfinite(points).all(axis=1)
        & (hi >= 0) & (hi < n_h)
        & (li >= 0) & (li < n_l)
    )
    keys = hi[valid] * n_l + li[valid]
    depths = points[valid, 2]
    if len(keys) == 0:
        return result, count
    order = np.argsort(keys, kind="mergesort")
    keys = keys[order]
    depths = depths[order]
    starts = np.r_[0, np.flatnonzero(np.diff(keys)) + 1]
    ends = np.r_[starts[1:], len(keys)]
    flat = result.ravel()
    flat_count = count.ravel()
    for start, end in zip(starts, ends):
        key = int(keys[start])
        samples = depths[start:end]
        flat_count[key] = len(samples)
        if len(samples) >= 4:
            flat[key] = float(np.quantile(samples, 0.95))
    return result, count


def metric_summary(values: np.ndarray) -> dict[str, float | int | None]:
    values = np.asarray(values, dtype=np.float64)
    values = values[np.isfinite(values)]
    if len(values) == 0:
        return {"count": 0, "median": None, "mean": None, "p90": None, "p95": None, "max": None}
    return {
        "count": int(len(values)),
        "median": float(np.median(values)),
        "mean": float(np.mean(values)),
        "p90": float(np.quantile(values, 0.90)),
        "p95": float(np.quantile(values, 0.95)),
        "max": float(np.max(values)),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference-stl", required=True, type=Path,
                        help="224629-FSAN-1-surface-symmetric-average.stl")
    parser.add_argument("--model-csv", required=True, type=Path,
                        help="CSV exported by export-inner-bridge-reference.mjs")
    parser.add_argument("--out-dir", type=Path, default=Path("render-output/inner-bridge-reference"))
    parser.add_argument("--midline-y", type=float, default=REFERENCE_MIDLINE_Y_CM)
    args = parser.parse_args()

    reference_vertices = read_binary_stl_vertices(args.reference_stl)
    model = load_model_csv(args.model_csv)

    # Focus on the pelvic and proximal-thigh transition where the bridge and
    # the scan overlap. The model CSV stores depth before Z registration.
    ref_roi_mask = (
        (reference_vertices[:, 0] >= HEIGHT_MIN_CM)
        & (reference_vertices[:, 0] <= HEIGHT_MAX_CM)
        & (np.abs(reference_vertices[:, 1] - args.midline_y) <= LATERAL_MAX_CM)
    )
    ref_roi = reference_vertices[ref_roi_mask]

    model_points_local = np.column_stack((
        model["stl_height_X_cm"],
        model["stl_lateral_Y_cm"],
        model["stl_depth_Z_local_cm"],
    ))
    model_roi_mask = (
        (model_points_local[:, 0] >= HEIGHT_MIN_CM)
        & (model_points_local[:, 0] <= HEIGHT_MAX_CM)
        & (np.abs(model_points_local[:, 1] - args.midline_y) <= LATERAL_MAX_CM)
        & (model_points_local[:, 2] > 0.0)  # anterior-facing half of the bridge
    )
    model_roi_local = model_points_local[model_roi_mask]
    if len(ref_roi) < 100 or len(model_roi_local) < 100:
        raise RuntimeError(
            "Insufficient overlapping points in pelvic ROI: "
            f"reference={len(ref_roi)}, model={len(model_roi_local)}"
        )

    height_edges = np.arange(HEIGHT_MIN_CM, HEIGHT_MAX_CM + HEIGHT_STEP_CM, HEIGHT_STEP_CM)
    lateral_edges = np.arange(0.0, LATERAL_MAX_CM + LATERAL_STEP_CM, LATERAL_STEP_CM)
    ref_profile, ref_counts = front_profile(
        ref_roi, height_edges, lateral_edges, args.midline_y
    )
    model_profile_local, model_counts = front_profile(
        model_roi_local, height_edges, lateral_edges, args.midline_y
    )

    # Use cells with real support on both surfaces to solve only a constant
    # front/back registration offset. Keep X/Y fixed by the known body scale.
    overlap = np.isfinite(ref_profile) & np.isfinite(model_profile_local)
    lateral_centers = 0.5 * (lateral_edges[:-1] + lateral_edges[1:])
    height_centers = 0.5 * (height_edges[:-1] + height_edges[1:])
    eligible = overlap & (lateral_centers[None, :] >= 0.25) & (lateral_centers[None, :] <= 6.0)
    depth_deltas = ref_profile[eligible] - model_profile_local[eligible]
    if len(depth_deltas) < 12:
        raise RuntimeError(
            "Only "
            f"{len(depth_deltas)} overlapping profile cells; cannot safely fit depth translation. "
            "Check the model exporter, midline and vertical anchor."
        )
    depth_offset_cm = float(np.median(depth_deltas))
    profile_residual = (model_profile_local + depth_offset_cm) - ref_profile
    common_profile_residual = profile_residual[eligible]

    # Compare the generated front surface with a reference-vertex spatial index.
    # This is an approximate point-cloud metric; use profile residuals as the
    # primary shape metric because STL vertices are not evenly distributed.
    tree = cKDTree(ref_roi)
    model_points_aligned = model_roi_local.copy()
    model_points_aligned[:, 2] += depth_offset_cm
    nearest_distances, _ = tree.query(model_points_aligned, k=1, workers=-1)

    # Per-feature nearest distances use the same registered reference surface.
    feature_reports = {}
    feature_masks = {
        "outer_labia": model_roi_mask & (model["outerLabiaOffset"] > 0),
        "inner_labia": model_roi_mask & (model["innerLabiaOffset"] > 0),
        "interlabial_sulcus": model_roi_mask & (model["interlabialSulcusOffset"] < 0),
    }
    for name, full_mask in feature_masks.items():
        points = model_points_local[full_mask].copy()
        if len(points):
            points[:, 2] += depth_offset_cm
            distances, _ = tree.query(points, k=1, workers=-1)
            attr_name = {
                "outer_labia": "outerLabiaOffset",
                "inner_labia": "innerLabiaOffset",
                "interlabial_sulcus": "interlabialSulcusOffset",
            }[name]
            offsets_m = model[attr_name][full_mask] / (REFERENCE_CM_SCENE * 100.0)
            feature_reports[name] = {
                "nearest_reference_vertex_distance_cm": metric_summary(distances),
                "measured_displacement_m": metric_summary(np.abs(offsets_m)),
                "point_count": int(len(points)),
            }
        else:
            feature_reports[name] = {
                "nearest_reference_vertex_distance_cm": metric_summary(np.array([])),
                "measured_displacement_m": metric_summary(np.array([])),
                "point_count": 0,
            }

    # Profile errors grouped by broad anatomical bands. Bands are deliberately
    # descriptive rather than labels inferred from an unsegmented STL.
    bands = {
        "medial_0_to_0_5cm": (0.0, 0.5),
        "inner_and_sulcus_0_5_to_1_5cm": (0.5, 1.5),
        "outer_ridge_1_0_to_2_6cm": (1.0, 2.6),
        "lateral_bridge_2_6_to_6cm": (2.6, 6.0),
    }
    band_reports = {}
    for name, (lo, hi) in bands.items():
        mask = eligible & (lateral_centers[None, :] >= lo) & (lateral_centers[None, :] < hi)
        band_reports[name] = metric_summary(np.abs(profile_residual[mask]))

    # Check mirror symmetry of the generated diagnostics and positions within
    # each bridge row. The output geometry itself may retain small seam-driven
    # differences in the underlying leg attachments; feature offsets should
    # nevertheless be exactly bilateral.
    columns = int(np.nanmax(model["column"])) + 1
    rows = int(np.nanmax(model["row"])) + 1
    symmetry = {}
    for name in ("outerLabiaOffset", "innerLabiaOffset", "interlabialSulcusOffset"):
        values = model[name].reshape(rows, columns)
        symmetry[name] = float(np.nanmax(np.abs(values - values[:, ::-1])))
    x = model["stl_lateral_Y_cm"].reshape(rows, columns) - args.midline_y
    z = model["stl_depth_Z_local_cm"].reshape(rows, columns)
    height = model["stl_height_X_cm"].reshape(rows, columns)
    coordinate_symmetry = {
        "max_lateral_mirror_error_cm": float(np.nanmax(np.abs(x + x[:, ::-1]))),
        "max_depth_mirror_error_cm": float(np.nanmax(np.abs(z - z[:, ::-1]))),
        "max_height_mirror_error_cm": float(np.nanmax(np.abs(height - height[:, ::-1]))),
    }

    args.out_dir.mkdir(parents=True, exist_ok=True)
    profile_csv = args.out_dir / "inner-bridge-reference-profile-comparison.csv"
    with profile_csv.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow([
            "height_X_cm", "abs_lateral_cm", "reference_front_Z_p95_cm",
            "model_front_Z_local_p95_cm", "model_front_Z_aligned_p95_cm",
            "residual_model_minus_reference_cm", "reference_samples", "model_samples",
        ])
        for hi, height_cm in enumerate(height_centers):
            for li, lateral_cm in enumerate(lateral_centers):
                if not overlap[hi, li]:
                    continue
                writer.writerow([
                    height_cm, lateral_cm, ref_profile[hi, li],
                    model_profile_local[hi, li],
                    model_profile_local[hi, li] + depth_offset_cm,
                    profile_residual[hi, li],
                    int(ref_counts[hi, li]), int(model_counts[hi, li]),
                ])

    report = {
        "reference_stl": str(args.reference_stl.resolve()),
        "model_csv": str(args.model_csv.resolve()),
        "coordinate_system": {
            "STL_X": "height in cm",
            "STL_Y": "left/right in cm",
            "STL_Z": "depth in cm; positive anterior",
            "midline_Y_cm": args.midline_y,
            "height_roi_cm": [HEIGHT_MIN_CM, HEIGHT_MAX_CM],
            "lateral_roi_cm_from_midline": [0.0, LATERAL_MAX_CM],
        },
        "registration": {
            "lateral_and_height": "fixed from model exporter and body-data scale",
            "depth_translation_fitted_cm": depth_offset_cm,
            "fit_method": "median reference-minus-model difference across overlapping p95 anterior-profile cells, excluding first 0.25 cm medial band",
            "overlap_cells": int(np.count_nonzero(eligible)),
            "median_abs_profile_error_cm": float(np.median(np.abs(common_profile_residual))),
            "p90_abs_profile_error_cm": float(np.quantile(np.abs(common_profile_residual), 0.90)),
            "p95_abs_profile_error_cm": float(np.quantile(np.abs(common_profile_residual), 0.95)),
        },
        "profile_error_by_band_cm": band_reports,
        "nearest_reference_vertex_distance_cm": metric_summary(nearest_distances),
        "feature_comparison": feature_reports,
        "generated_geometry_symmetry": {
            "max_feature_offset_mirror_error_scene_units": symmetry,
            "coordinate_mirror_error_cm": coordinate_symmetry,
        },
        "point_counts": {
            "reference_vertices_in_roi": int(len(ref_roi)),
            "generated_anterior_bridge_vertices_in_roi": int(len(model_roi_local)),
        },
        "caveats": [
            "The STL is bilateral-averaged and not semantically segmented.",
            "The lateral bands are geometric comparison regions, not verified anatomical labels.",
            "Nearest-reference distances are nearest-vertex approximations, not exact point-to-triangle distances.",
            "The fitted depth translation is a single robust offset; any remaining profile error reflects shape or registration differences.",
        ],
        "profile_csv": str(profile_csv.resolve()),
    }
    report_path = args.out_dir / "inner-bridge-reference-comparison.json"
    report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
