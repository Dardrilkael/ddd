# Shoulder reaching kinematics

This note records the evidence and implementation assumptions for the shoulder
reach controls in Cloth & Form Studio. The rig is a deterministic character
animation model, not a clinical measurement tool or a patient-specific
biomechanical simulation.

## Controls

Each side exposes four independent controls:

- `Shoulder`: existing arm elevation/abduction (0–90°).
- `ShoulderSwing`: existing sagittal forward/backward swing.
- `ShoulderReach`: cross-body reach / humeral plane adjustment (−65° to +105°).
- `ShoulderRotation`: external-to-internal humeral axial rotation (−55° to +79°).

The two new control bounds are taken from the minimum joint ranges reported for
eight upper-limb activities of daily living (ADLs), not from passive maximum
range measurements. Gates et al. report a humeral plane angle of −65° to +105°,
humeral elevation of 0°–108°, and humeral rotation of −55° to +79° for the
tested task set. These values are task requirements in a sample of 15 healthy
right-handed participants; they are not universal limits for every person or
every shoulder.

Reference:
- Gates DH, Walters LS, Cowley J, Wilken JM, Resnik L. *Range of Motion
  Requirements for Upper-Limb Activities of Daily Living*. American Journal
  of Occupational Therapy. 2016;70(1):7001350010p1–10.
  DOI: https://doi.org/10.5014/ajot.2016.015487
  PMID: https://pubmed.ncbi.nlm.nih.gov/26709433/

## Rotation model

The rig uses the studio coordinate convention documented in the source:
Z up, +Y anterior, and ±X lateral. The inward-reach control is mirrored by side
so a positive value moves either hand toward the body midline after forward
swing. Humeral rotation is applied around the per-side resting humerus long
axis, not around a fixed world axis. The elbow hinge follows the rotated upper
arm, keeping elbow position stable during pure axial rotation.

The shoulder is treated as a linked complex rather than a single hinge. Existing
elevation-driven clavicle/scapula motion remains in place. Internal rotation
adds a small scapular anterior-tilt component when the arm is elevated.

Koishi et al. used 3-D MRI with the humerus held at 90° abduction. They measured
a 12.5% scapulothoracic contribution during long-axis shoulder rotation and
16.5° mean scapular anterior tilt at 90° internal rotation; anterior tilt
increased markedly above 60° internal rotation. The rig interpolates that
measured end condition with a quadratic response and scales it by arm elevation.
The interpolation is intentionally an animation approximation: the study
measured a specific abducted posture and does not establish a universal
scapular response at every arm elevation.

Reference:
- Koishi H, Goto A, Tanaka M, Omori Y, Futai K, Yoshikawa H, Sugamoto K.
  *In vivo three-dimensional motion analysis of the shoulder joint during
  internal and external rotation*. International Orthopaedics.
  2011;35:1503–1509.
  DOI: https://doi.org/10.1007/s00264-011-1219-5
  PMID: https://pubmed.ncbi.nlm.nih.gov/21674293/
  Full text: https://pmc.ncbi.nlm.nih.gov/articles/PMC3174294/

## Validation expectations

The regression tests check that:

- left and right reach controls move their wrists medially in mirrored directions;
- axial humeral rotation leaves the elbow centre fixed but changes the bent
  forearm/wrist pose;
- scapular anterior tilt couples to internal rotation only when the arm is
  elevated;
- existing shoulder elevation, hand/wrist attachment, hand articulation and
  neutral-pose recovery continue to work.

The tests validate rig behavior and continuity; they do not claim clinical
accuracy or prove that every belly/chest contact target is reachable on every
body mesh. Final reach/contact quality must also be visually checked on the
actual character model with the hand-contact feature enabled.
