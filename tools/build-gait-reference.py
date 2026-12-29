#!/usr/bin/env python3
"""Build DDD gait curves from Vielemeyer et al. (Scientific Data, 2026).

Data DOI: 10.6084/m9.figshare.29300888.v2 (the Figshare API resolves the
latest version for article 29300888). Curves are 101-point gait-cycle samples.
"""
from __future__ import annotations
import io, json, math, subprocess, tempfile, urllib.request, zipfile
from collections import defaultdict
from pathlib import Path
import numpy as np

ARTICLE_ID = 29300888
API = "https://api.figshare.com/v2"
OUTPUT = Path("src/fabric/gait-reference.js")
SAMPLES = 101
# Processed files contain normalized phase, not original stride duration.
# This is an explicitly documented playback tempo, not a measured cohort value.
STRIDE_SECONDS = 1.05
REQUIRED = ("hipAx", "hipAx_contra", "kneeAx", "kneeAx_contra",
            "ankleAx", "ankleAx_contra", "shoulderAx", "shoulderAx_contra",
            "elbowAx", "elbowAx_contra", "headAx", "thoraxAx")

def get_bytes(url):
    request = urllib.request.Request(url, headers={"User-Agent": "DDD-gait-reference-builder/1.0"})
    with urllib.request.urlopen(request, timeout=180) as response:
        return response.read()

def get_json(url):
    return json.loads(get_bytes(url).decode("utf-8"))

def scalar_text(value):
    item = np.asarray(value).reshape(-1)[0]
    if isinstance(item, bytes):
        return item.decode("utf-8", errors="replace").strip()
    return str(item).strip()

def resample(values):
    values = np.asarray(values, dtype=float).reshape(-1)
    valid = np.isfinite(values)
    if valid.sum() < 8:
        raise ValueError("too few finite samples")
    source_x = np.linspace(0.0, 1.0, values.size)
    return np.interp(np.linspace(0.0, 1.0, SAMPLES), source_x[valid], values[valid])

def record_npz(payload, member_path, groups, speeds):
    try:
        data = np.load(io.BytesIO(payload), allow_pickle=False)
    except Exception as error:
        print("Skipping unreadable NPZ:", member_path, str(error))
        return False
    with data:
        keys = set(data.files)
        if not set(REQUIRED).issubset(keys):
            return False
        parts = member_path.lower().replace("\\", "/").split("/")
        folder = scalar_text(data["folder"]) if "folder" in keys else ""
        condition = next((part for part in parts if part in ("level_up", "level_down")), "")
        if not condition and folder in ("level_up", "level_down"):
            condition = folder
        if condition not in ("level_up", "level_down"):
            return False
        subject = scalar_text(data["prob"]) if "prob" in keys else ""
        if not subject:
            subject = next((part for part in parts if part.startswith("ref")), "unknown")
        trial = {}
        for key in REQUIRED:
            try:
                trial[key] = resample(data[key])
            except Exception as error:
                print("Skipping invalid gait field:", key, member_path, str(error))
                return False
        groups[subject][condition].append(trial)
        if "gait_speed" in keys:
            try:
                speed = float(np.asarray(data["gait_speed"], dtype=float).reshape(-1)[0])
                if math.isfinite(speed) and speed > 0:
                    speeds.append(speed)
            except Exception:
                pass
        return True

def collect_figshare(groups, speeds):
    metadata = get_json(f"{API}/articles/{ARTICLE_ID}")
    files = metadata.get("files") or get_json(f"{API}/articles/{ARTICLE_ID}/files")
    if not files:
        raise RuntimeError("Figshare returned no files")
    names = [(item, item.get("name", "").lower()) for item in files]
    candidates = [item for item, name in names
                  if "level_2" in name or "level2" in name or name.endswith(".npz")]
    if not candidates:
        candidates = [item for item, name in names if name.endswith(".zip")
                      and "level_0" not in name and "level0" not in name
                      and "level_1" not in name and "level1" not in name
                      and "c3d" not in name]
    if not candidates:
        raise RuntimeError("No processed Level 2 archive in Figshare: " +
                           repr([item.get("name") for item in files]))
    accepted = 0
    for item in candidates:
        name, url = item.get("name", "unnamed"), item.get("download_url")
        if not url:
            continue
        print("Downloading Figshare file:", name, "size:", item.get("size"))
        content = get_bytes(url)
        if name.lower().endswith(".npz"):
            accepted += int(record_npz(content, name, groups, speeds))
            continue
        try:
            zipped = zipfile.ZipFile(io.BytesIO(content))
        except zipfile.BadZipFile:
            print("Skipping non-ZIP file:", name)
            continue
        with zipped:
            for member in zipped.namelist():
                if member.lower().endswith(".npz"):
                    accepted += int(record_npz(zipped.read(member), member, groups, speeds))
        print("Accepted processed trials:", accepted)
    return accepted, metadata.get("doi") or "10.6084/m9.figshare.29300888"

def collect_repository_sample(groups, speeds):
    """Fallback is explicitly recorded as the one-subject Ref01 example."""
    with tempfile.TemporaryDirectory(prefix="ddd-gait-sample-") as temporary:
        checkout = Path(temporary) / "human-ramp-walking"
        subprocess.run(["git", "clone", "--depth", "1",
                        "https://github.com/jvielemeyer/human-ramp-walking.git",
                        str(checkout)], check=True)
        accepted = 0
        for path in (checkout / "Data_Level_2").rglob("*.npz"):
            if "level_up" in path.parts or "level_down" in path.parts:
                accepted += int(record_npz(path.read_bytes(), str(path), groups, speeds))
        return accepted

def mean_curves(values):
    return np.nanmean(np.vstack(values), axis=0)

def centered(values):
    return values - float(np.mean(values))

def build_curves(groups):
    participants = []
    for subject, conditions in sorted(groups.items()):
        condition_means = []
        for condition in ("level_up", "level_down"):
            trials = conditions.get(condition, [])
            if not trials:
                continue
            common = set.intersection(*(set(trial) for trial in trials))
            condition_means.append({key: mean_curves([trial[key] for trial in trials])
                                    for key in common})
        if condition_means:
            common = set.intersection(*(set(record) for record in condition_means))
            participants.append({key: mean_curves([record[key] for record in condition_means])
                                 for key in common})
    if not participants:
        raise RuntimeError("No level-walking trials found")
    common = set.intersection(*(set(record) for record in participants))
    cohort = {key: mean_curves([record[key] for record in participants]) for key in common}

    # The source describes positive sagittal joint angles as flexion.
    # DDD uses the same sign for hip/knee/ankle/elbow/shoulder; head pitch
    # is mirrored because DDD's +Y is forward and +Z is upward.
    values = {
        "leftHip": centered(cohort["hipAx"]),
        "rightHip": centered(cohort["hipAx_contra"]),
        "leftKnee": np.clip(cohort["kneeAx"] - float(np.nanmin(cohort["kneeAx"])), 0, 120),
        "rightKnee": np.clip(cohort["kneeAx_contra"] - float(np.nanmin(cohort["kneeAx_contra"])), 0, 120),
        "leftAnkle": np.clip(centered(cohort["ankleAx"]), -30, 30),
        "rightAnkle": np.clip(centered(cohort["ankleAx_contra"]), -30, 30),
        "leftShoulderSwing": np.clip(centered(cohort["shoulderAx"]), -40, 40),
        "rightShoulderSwing": np.clip(centered(cohort["shoulderAx_contra"]), -40, 40),
        "leftElbow": np.clip(cohort["elbowAx"] - float(np.nanmin(cohort["elbowAx"])), 0, 45),
        "rightElbow": np.clip(cohort["elbowAx_contra"] - float(np.nanmin(cohort["elbowAx_contra"])), 0, 45),
    }
    # Head and thorax segment angles share a global frame. Their difference is
    # neck-relative pitch; convert anterior-positive into DDD's local X axis.
    thorax = centered(cohort["thoraxAx"])
    head_relative = centered(cohort["headAx"]) - thorax
    values["headPitch"] = np.clip(-head_relative, -15, 15)
    curves = {key: [round(float(v), 4) for v in curve] for key, curve in values.items()}
    return curves, len(participants)

def main():
    groups, speeds = defaultdict(lambda: defaultdict(list)), []
    accepted, doi = 0, "10.6084/m9.figshare.29300888"
    try:
        accepted, doi = collect_figshare(groups, speeds)
        if accepted == 0:
            raise RuntimeError("Figshare archive had no processed level-walking NPZ files")
        source = "Figshare processed cohort data"
    except Exception as error:
        print("Figshare import failed:", repr(error))
        groups.clear()
        speeds.clear()
        accepted = collect_repository_sample(groups, speeds)
        doi = "10.6084/m9.figshare.29300888"
        source = "GitHub companion repository Ref01 example only (single participant)"
    curves, participant_count = build_curves(groups)
    payload = {
        "available": True,
        "source": source,
        "doi": doi,
        "participants": participant_count,
        "trials": accepted,
        "meanWalkingSpeedMps": round(float(np.mean(speeds)), 4) if speeds else None,
        "strideSeconds": STRIDE_SECONDS,
        "cycleSamples": SAMPLES,
        "phaseOrigin": "ipsilateral heel strike",
        "laterality": "left = ipsilateral phase reference; right = contralateral",
        "samples": curves,
    }
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(
        "// Generated by tools/build-gait-reference.py. Do not edit by hand.\n"
        "export const GAIT_REFERENCE = "
        + json.dumps(payload, indent=2, separators=(",", ": "))
        + ";\n",
        encoding="utf-8",
    )
    print("Wrote", OUTPUT, "from", participant_count, "participants and", accepted, "trials.")
    print("Mean walking speed (m/s):", payload["meanWalkingSpeedMps"])

if __name__ == "__main__":
    main()
