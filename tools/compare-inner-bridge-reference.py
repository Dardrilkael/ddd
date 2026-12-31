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


def read_binary_stl_triangles(path: Path) -> np.ndarray:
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
    return np.asarray(triangles, dtype=np.float64)


def sample_triangle_surface(
    triangles: np.ndarray,
    midline_y: float,
    subdivisions: int = 3,
) -> tuple[np.ndarray, int]:
    """Sample a triangular surface on a barycentric lattice inside the pelvic ROI."""
    if subdivisions < 1:
        raise ValueError("Triangle sampling subdivisions must be at least one")
    if len(triangles) == 0:
        return np.empty((0, 3), dtype=np.float64), 0

    tri_min = np.min(triangles, axis=1)
    tri_max = np.max(triangles, axis=1)
    candidate_mask = (
        (tri_max[:, 0] >= HEIGHT_MIN_CM)
        & (tri_min[:, 0] <= HEIGHT_MAX_CM)
        & (tri_max[:, 1] >= midline_y - LATERAL_MAX_CM)
        & (tri_min[:, 1] <= midline_y + LATERAL_MAX_CM)
    )
    candidates = triangles[candidate_mask]
    candidate_count = int(len(candidates))
    if candidate_count == 0:
        return np.empty((0, 3), dtype=np.float64), 0

    # A triangular lattice includes vertices, edge points and interior points.
    # Ten points per facet at the default three subdivisions provide a denser
    # profile than the source vertex cloud without changing the underlying mesh.
    barycentric = np.asarray([
        (a / subdivisions, b / subdivisions, c / subdivisions)
        for a in range(subdivisions + 1)
        for b in range(subdivisions + 1 - a)
        for c in (subdivisions - a - b,)
    ], dtype=np.float64)
    samples = np.einsum("sj,tjk->tsk", barycentric, candidates, optimize=True)
    samples = samples.reshape(-1, 3)
    inside_roi = (
        (samples[:, 0] >= HEIGHT_MIN_CM)
        & (samples[:, 0] <= HEIGHT_MAX_CM)
        & (np.abs(samples[:, 1] - midline_y) <= LATERAL_MAX_CM)
        & np.isfinite(samples).all(axis=1)
    )
    return samples[inside_roi], candidate_count


def load_model_csv(path: Path) -> tuple[dict[str, np.ndarray], np.ndarray]:
    required = {
        "mesh_part", "mesh_vertex", "row", "column",
        "stl_height_X_cm", "stl_lateral_Y_cm", "stl_depth_Z_local_cm",
        "outerMedialFoldOffset", "innerMedialFoldOffset", "medialGrooveOffset",
    }
    with path.open("r", newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        missing = required - set(reader.fieldnames or [])
        if missing:
            raise ValueError("Model CSV missing columns: " + ", ".join(sorted(missing)))
        part_names: list[str] = []
        columns = {name: [] for name in reader.fieldnames or [] if name != "mesh_part"}
        for row in reader:
            part_names.append(row["mesh_part"])
            for name in columns:
                value = row[name]
                columns[name].append(float(value) if value != "" else math.nan)
    arrays = {name: np.asarray(values, dtype=np.float64) for name, values in columns.items()}
    return arrays, np.asarray(part_names, dtype=object)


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
    parser.add_argument("--model-stl", type=Path, default=None,
                        help="Generated binary STL; defaults to the exporter's sibling STL")
    parser.add_argument("--out-dir", type=Path, default=Path("render-output/inner-bridge-reference"))
    parser.add_argument("--midline-y", type=float, default=REFERENCE_MIDLINE_Y_CM)
    args = parser.parse_args()

    model_stl_path = args.model_stl or args.model_csv.with_name(
        "lower-body-pelvic-current-model-reference-frame.stl"
    )
    if not model_stl_path.is_file():
        raise FileNotFoundError(
            f"Generated model STL not found: {model_stl_path}. "
            "Run export:inner-bridge-reference first or pass --model-stl."
        )
    model_report_path = model_stl_path.with_name("inner-bridge-current-model-export.json")
    if not model_report_path.is_file():
        raise FileNotFoundError(
            f"Generated model export report not found: {model_report_path}. "
            "Run export:inner-bridge-reference again to generate the part-order metadata."
        )
    model_export_report = json.loads(model_report_path.read_text(encoding="utf-8"))
    model_part_summaries = model_export_report.get("parts", [])
    if not model_part_summaries:
        raise RuntimeError("Model export report contains no mesh-part triangle metadata.")

    reference_triangles = read_binary_stl_triangles(args.reference_stl)
    model_triangles = read_binary_stl_triangles(model_stl_path)
    reported_triangle_total = sum(int(part["triangles"]) for part in model_part_summaries)
    if reported_triangle_total != len(model_triangles):
        raise RuntimeError(
            "Model STL triangle count does not match export report: "
            f"STL={len(model_triangles)}, report={reported_triangle_total}. "
            "Re-run export:inner-bridge-reference."
        )
    reference_vertices = reference_triangles.reshape(-1, 3)
    model, model_parts = load_model_csv(args.model_csv)

    # Focus on the pelvic and proximal-thigh transition where the bridge and
    # the scan overlap. The model CSV stores depth before Z registration.
    ref_roi_mask = (
        (reference_vertices[:, 0] >= HEIGHT_MIN_CM)
        & (reference_vertices[:, 0] <= HEIGHT_MAX_CM)
        & (np.abs(reference_vertices[:, 1] - args.midline_y) <= LATERAL_MAX_CM)
    )
    ref_roi = reference_vertices[ref_roi_mask]
    reference_profile_points, reference_candidate_triangles = sample_triangle_surface(
        reference_triangles, args.midline_y
    )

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
    model_profile_points, model_candidate_triangles = sample_triangle_surface(
        model_triangles, args.midline_y
    )
    model_profile_roi_local = model_profile_points[model_profile_points[:, 2] > 0.0]
    if len(ref_roi) < 100 or len(model_roi_local) < 100:
        raise RuntimeError(
            "Insufficient overlapping point-cloud data in pelvic ROI: "
            f"reference={len(ref_roi)}, model={len(model_roi_local)}"
        )
    if len(reference_profile_points) < 100 or len(model_profile_roi_local) < 100:
        raise RuntimeError(
            "Insufficient triangulated surface samples in pelvic ROI: "
            f"reference={len(reference_profile_points)}, "
            f"model={len(model_profile_roi_local)}"
        )

    height_edges = np.arange(HEIGHT_MIN_CM, HEIGHT_MAX_CM + HEIGHT_STEP_CM, HEIGHT_STEP_CM)
    lateral_edges = np.arange(0.0, LATERAL_MAX_CM + LATERAL_STEP_CM, LATERAL_STEP_CM)
    ref_profile, ref_counts = front_profile(
        reference_profile_points, height_edges, lateral_edges, args.midline_y
    )
    model_profile_local, model_counts = front_profile(
        model_profile_roi_local, height_edges, lateral_edges, args.midline_y
    )

    # Split the generated STL by its exporter-recorded part order. This reveals
    # which production mesh contributes the anterior envelope in each cell.
    part_profiles = {}
    triangle_cursor = 0
    for part in model_part_summaries:
        name = str(part["name"])
        triangle_count = int(part["triangles"])
        triangles = model_triangles[triangle_cursor:triangle_cursor + triangle_count]
        triangle_cursor += triangle_count
        samples, candidate_count = sample_triangle_surface(triangles, args.midline_y)
        anterior_samples = samples[samples[:, 2] > 0.0]
        profile, counts = front_profile(
            anterior_samples, height_edges, lateral_edges, args.midline_y
        )
        part_profiles[name] = {
            "profile": profile,
            "counts": counts,
            "candidate_triangles": candidate_count,
            "samples_in_roi": int(len(anterior_samples)),
            "triangle_count": triangle_count,
        }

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

    # Feature attributes are split by surface: the narrow inner ridge remains
    # on the bridge, while the outer ridge and adjacent recessed sulcus live on
    # the paired leg skins. Count only each feature's central 25% amplitude
    # region so Gaussian tails do not masquerade as active folds.
    feature_reports = {}
    feature_specs = {
        "outer_medial_fold": ("outerMedialFoldOffset", "positive",
                        ("left-pelvic-leg", "right-pelvic-leg")),
        "inner_medial_fold": ("innerMedialFoldOffset", "positive", ("inner-bridge",)),
        "medial_groove": ("medialGrooveOffset", "negative",
                               ("left-pelvic-leg", "right-pelvic-leg")),
        "frontCenterTransition_carry": ("frontCenterCarryOffset", "positive", ("inner-bridge",)),
        "rearPelvic_body": ("rearPelvicOffset", "positive", ("inner-bridge",)),
    }
    scene_units_per_meter = REFERENCE_CM_SCENE * 100.0
    for name, (attr_name, polarity, parts) in feature_specs.items():
        if attr_name not in model:
            # Older exports predate the attribute; skip instead of failing.
            continue
        values = model[attr_name]
        feature_part = np.isin(model_parts, parts)
        finite_values = values[feature_part & np.isfinite(values)]
        if len(finite_values) == 0:
            full_mask = np.zeros(len(values), dtype=bool)
            peak_magnitude = 0.0
        else:
            peak_magnitude = float(np.max(finite_values) if polarity == "positive"
                                   else abs(np.min(finite_values)))
            threshold = max(peak_magnitude * 0.25, 1e-12)
            if polarity == "positive":
                active = values >= threshold
            else:
                active = values <= -threshold
            full_mask = model_roi_mask & feature_part & active
        points = model_points_local[full_mask].copy()
        offsets_m = values[full_mask] / scene_units_per_meter
        if len(points):
            points[:, 2] += depth_offset_cm
            distances, _ = tree.query(points, k=1, workers=-1)
            lateral_cm = np.abs(points[:, 1] - args.midline_y)
            feature_reports[name] = {
                "nearest_reference_vertex_distance_cm": metric_summary(distances),
                "measured_displacement_m": metric_summary(np.abs(offsets_m)),
                "active_threshold_fraction_of_peak": 0.25,
                "active_threshold_m": threshold / scene_units_per_meter,
                "peak_displacement_m": peak_magnitude / scene_units_per_meter,
                "active_lateral_distance_cm": metric_summary(lateral_cm),
                "active_height_X_cm": metric_summary(points[:, 0]),
                "point_count": int(len(points)),
            }
        else:
            feature_reports[name] = {
                "nearest_reference_vertex_distance_cm": metric_summary(np.array([])),
                "measured_displacement_m": metric_summary(np.array([])),
                "active_threshold_fraction_of_peak": 0.25,
                "peak_displacement_m": peak_magnitude / scene_units_per_meter,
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

    # Feature offsets can be compared exactly on the regular bridge grid.
    bridge_rows = model_parts == "inner-bridge"
    bridge_columns = int(np.nanmax(model["column"][bridge_rows])) + 1
    bridge_row_count = int(np.nanmax(model["row"][bridge_rows])) + 1
    symmetry = {}
    for name in ("innerMedialFoldOffset",):
        grid = np.full((bridge_row_count, bridge_columns), np.nan, dtype=np.float64)
        grid[model["row"][bridge_rows].astype(int), model["column"][bridge_rows].astype(int)] = model[name][bridge_rows]
        symmetry[name] = float(np.nanmax(np.abs(grid - grid[:, ::-1])))

    # The outer ridge and sulcus are evaluated on the paired leg grids rather
    # than the bridge grid. Compare their measured peak magnitudes per side.
    for name in ("outerMedialFoldOffset", "medialGrooveOffset"):
        left = model[name][model_parts == "left-pelvic-leg"]
        right = model[name][model_parts == "right-pelvic-leg"]
        if name == "outerMedialFoldOffset":
            left_peak = float(np.nanmax(left)) if np.isfinite(left).any() else 0.0
            right_peak = float(np.nanmax(right)) if np.isfinite(right).any() else 0.0
        else:
            left_peak = float(abs(np.nanmin(left))) if np.isfinite(left).any() else 0.0
            right_peak = float(abs(np.nanmin(right))) if np.isfinite(right).any() else 0.0
        symmetry[name] = {
            "left_peak_displacement_m": left_peak / scene_units_per_meter,
            "right_peak_displacement_m": right_peak / scene_units_per_meter,
            "peak_difference_m": abs(left_peak - right_peak) / scene_units_per_meter,
        }

    # The pelvic shells have different triangulated grids, so compare the full
    # generated pelvic point cloud against its own reflected point cloud.
    model_roi_all = model_points_local[model_roi_mask]
    reflected = model_roi_all.copy()
    reflected[:, 1] = 2.0 * args.midline_y - reflected[:, 1]
    generated_tree = cKDTree(model_roi_all)
    mirror_distances, _ = generated_tree.query(reflected, k=1, workers=-1)
    coordinate_symmetry = {
        "reflected_surface_nearest_point_error_cm": metric_summary(mirror_distances),
    }

    args.out_dir.mkdir(parents=True, exist_ok=True)
    part_profile_csv = args.out_dir / "inner-bridge-reference-profile-by-part.csv"
    part_profile_metrics = {}
    with part_profile_csv.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow([
            "mesh_part", "height_X_cm", "abs_lateral_cm",
            "reference_front_Z_p95_cm", "part_front_Z_local_p95_cm",
            "part_front_Z_aligned_p95_cm", "residual_part_minus_reference_cm",
            "reference_surface_samples", "part_surface_samples",
            "eligible_for_global_fit",
        ])
        for name, part_data in part_profiles.items():
            profile = part_data["profile"]
            counts = part_data["counts"]
            part_overlap = np.isfinite(ref_profile) & np.isfinite(profile)
            part_eligible = (
                part_overlap
                & (lateral_centers[None, :] >= 0.25)
                & (lateral_centers[None, :] <= 6.0)
            )
            signed_residual = profile[part_eligible] + depth_offset_cm - ref_profile[part_eligible]
            part_profile_metrics[name] = {
                "triangles": part_data["triangle_count"],
                "candidate_triangles": part_data["candidate_triangles"],
                "anterior_samples_in_roi": part_data["samples_in_roi"],
                "overlap_cells": int(np.count_nonzero(part_overlap)),
                "eligible_cells": int(np.count_nonzero(part_eligible)),
                "signed_residual_cm": metric_summary(signed_residual),
                "absolute_residual_cm": metric_summary(np.abs(signed_residual)),
            }
            for hi, height_cm in enumerate(height_centers):
                for li, lateral_cm in enumerate(lateral_centers):
                    if not part_overlap[hi, li]:
                        continue
                    part_local = profile[hi, li]
                    part_aligned = part_local + depth_offset_cm
                    writer.writerow([
                        name, height_cm, lateral_cm, ref_profile[hi, li],
                        part_local, part_aligned, part_aligned - ref_profile[hi, li],
                        int(ref_counts[hi, li]), int(counts[hi, li]),
                        bool(part_eligible[hi, li]),
                    ])

    profile_csv = args.out_dir / "inner-bridge-reference-profile-comparison.csv"
    with profile_csv.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow([
            "height_X_cm", "abs_lateral_cm", "reference_front_Z_p95_cm",
            "model_front_Z_local_p95_cm", "model_front_Z_aligned_p95_cm",
            "residual_model_minus_reference_cm",
            "reference_surface_samples", "model_surface_samples",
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
        "model_stl": str(model_stl_path.resolve()),
        "model_csv": str(args.model_csv.resolve()),
        "surface_profile_sampling": {
            "method": "uniform barycentric lattice samples inside binary STL triangles",
            "subdivisions_per_edge": 3,
            "samples_per_triangle": 10,
            "reference_candidate_triangles": reference_candidate_triangles,
            "model_candidate_triangles": model_candidate_triangles,
            "reference_samples_in_roi": int(len(reference_profile_points)),
            "model_anterior_samples_in_roi": int(len(model_profile_roi_local)),
        },
        "mesh_part_profile_comparison": part_profile_metrics,
        "mesh_part_profile_csv": str(part_profile_csv.resolve()),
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
            "generated_anterior_surface_vertices_in_roi": int(len(model_roi_local)),
            "generated_mesh_parts": {
                str(name): int(np.count_nonzero(model_parts[model_roi_mask] == name))
                for name in np.unique(model_parts[model_roi_mask])
            },
        },
        "caveats": [
            "The STL is bilateral-averaged and not semantically segmented.",
            "The lateral bands are geometric comparison regions, not verified anatomical labels.",
            "Profile envelopes are estimated from barycentric samples inside STL facets, not exact posteriorytic surface intersections.",
            "Nearest-reference distances remain nearest-vertex approximations, not exact point-to-triangle distances.",
            "The fitted depth translation is a single robust offset; any remaining profile error reflects shape or registration differences.",
        ],
        "profile_csv": str(profile_csv.resolve()),
    }
    report_path = args.out_dir / "inner-bridge-reference-comparison.json"
    report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
