# Walking motion reference

The walk cycle uses processed level-walking curves from Vielemeyer et al., *A Full-Body Motion Capture Gait Dataset of Healthy Young Adults Walking Ramps Up and Down*, Scientific Data (2026), DOI 10.1038/s41597-025-06535-y. The dataset contains motion-capture kinematics from 13 healthy young adults and is distributed through Figshare (article 29300888); the companion processing code is jvielemeyer/human-ramp-walking.

The generator averages each participant's level-up and level-down trials, then takes an unweighted mean across participants. It samples the sagittal joint-angle curves for hip, knee, ankle, shoulder, elbow, head and thorax. Each curve is interpolated to 101 samples over one same-foot heel-strike-to-heel-strike gait cycle. The processed arrays label the two legs as ipsilateral and contralateral relative to the recorded reference foot; DDD maps those phase roles to left and right respectively. This is a playback convention, not a claim about participant anatomical laterality.

The generated head pitch is head angle minus thorax angle, so it is neck-relative. The separate head mesh inherits the same torso-root transform and applies that pitch around the neck pivot. It therefore follows body translation/rotation while retaining the measured head-versus-thorax motion.

The processed data is normalized to gait-cycle percentage and does not preserve original stride duration. The 1.05-second strideSeconds value is a playback tempo, not a measured cohort average.

Run the generator with Python and NumPy:

    python -m pip install numpy
    python tools/build-gait-reference.py

The GitHub workflow regenerates the compact JavaScript curves on the integration branch. If Figshare cannot be reached, the generator falls back to the companion repository's Ref01 example and records that it is single-participant data in gait-reference.js.
