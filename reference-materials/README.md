# Shoulder reference asset

## Primary reference

<escape>Binary asset status: the README, measurements and verification script are committed; the 4.5 MB GLB itself is not yet in the repository. Use the local upload script below to add the exact file.</escape>

Place the uploaded source file at:

`reference-materials/female-base-mesh-base_female.glb`

This is the actual rigged female base mesh used by the current `profiles.js` measurement source. It is the correct shoulder reference; the symmetric-average STL used for the lower-body work does not contain the shoulder region.

### Verified file identity

- Original filename: `female-base-mesh-base_female.glb`
- Size: 4,497,424 bytes
- SHA-256: `7e45ef5ef58d4e6a3aa17ef4078cb5ffb02c3964cef67c393973a6d4c0a8cbf8`
- GLB version: 2.0
- Main skinned primitive: 63,750 vertices / 96,224 triangles
- Rig: 163 joints, including `clavicle.L/R`, `shoulder01.L/R`, `upperarm01.L/R` and the corresponding forearm and hand chains
- Other mesh data: six primitives under `base` and one `high-poly` primitive

The embedded asset copyright says it was authored by Innerscene Corp and dedicated under CC0 1.0 Universal:
https://creativecommons.org/publicdomain/zero/1.0/

## Measurements extracted for the shoulder-root profile

The shoulder-root cross sections are perpendicular to the measured upper-arm axis. These stations were measured from this GLB and normalized by the reference stature. They extend the existing DDD arm profile toward the glenohumeral joint:

| Upper-arm station | Half-width | Half-depth | Superellipse |
|---:|---:|---:|---:|
| 8% | 0.03048 H | 0.04339 H | 2.19624 |
| 12% | 0.03195 H | 0.04174 H | 2.34058 |
| 16% | 0.03116 H | 0.03456 H | 2.97730 |
| 20% | 0.02790 H | 0.03057 H | 2.34425 |

The new rows are in `src/fabric/upper-body/profiles.js`. They prevent the proximal shoulder ring from clamping to the 20% arm section.

## Add the binary to this branch

The repository integration can commit text files, but this binary upload must be performed from the local checkout. After pulling this branch, run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\add-shoulder-reference.ps1 -ReferenceSource "C:\path\to\female-base-mesh-base_female.glb"
```

The script validates the GLB header and SHA-256 before copying and pushing the exact file. It refuses to commit unrelated staged changes.

## Regenerate the measurements

To inspect regenerated measurements without overwriting the main profile file:

```powershell
node .\tools\measure-reference.mjs .\reference-materials\female-base-mesh-base_female.glb .\reference-materials\profiles-from-female-base.generated.js
```

Review the printed proximal shoulder samples before replacing the committed profile table. The GLB is reference material; it is not a runtime dependency.
