import * as THREE from 'three';
import {MODELS, selectedModel} from './models.js';
import {createScene} from '../core/scene.js';
import {createFixedStep} from '../core/fixed-step.js';
import {applySkinTexture, readSkinSettings, SKIN_DEFAULTS} from './skin-texture.js';
import {createBody, loadBodySurfaceData} from './body.js';
import {createFabricStudio} from './studio.js';
import {attachUpperBody, useBakedHand} from './upper-body/upper-body.js';
import {decodeMesh} from '../core/mesh-format.js';
import {createJoints, JOINTS, MOTIONS} from './joints.js';
import {createHandContact} from './hand-contact.js';
import {createHandRig} from './hand-rig.js';
import {createHandMotionController} from './hand-motion.js';
import {createVideoRecorder} from './video-recorder.js';
import {
  BODY_PARAMETER_FIELDS, readBodyParameters, writeBodyParameters, resetBodyParameters,
  normalizeBodyParameters, bodyParameterSnapshot, applyBodyHeight
} from './body-parameters.js';
const $ = id => document.getElementById(id);
const app = createScene(THREE, {alpha: true});
const {scene, camera, renderer, controls, limbMat, bodyGroup} = app;

const startupOverlay = $('startup');
const startupTitle = $('startupTitle');
const startupDetail = $('startupDetail');
const startupProgress = $('startupProgress');
const startupPercent = $('startupPercent');
const startupTrack = $('startupTrack');
const startupMetrics = {
  startedAt: performance.now(),
  currentStage: null,
  currentStageStartedAt: performance.now(),
  stages: [],
  bodyReadyAt: null,
  bodyFrameRenderedAt: null,
  upperBodyReadyAt: null,
  readyAt: null,
  failed: null
};
window.__FABRIC_APP_READY__ = false;
window.__FABRIC_STARTUP__ = startupMetrics;

function setStartupStage(name, percent, detail = name) {
  const now = performance.now();
  if (startupMetrics.currentStage) {
    startupMetrics.stages.push({
      name: startupMetrics.currentStage,
      durationMs: Number((now - startupMetrics.currentStageStartedAt).toFixed(1)),
      // The part of it spent waiting for the browser to draw, not building.
      waitMs: Number(stageWaitMs.toFixed(1))
    });
  }
  startupMetrics.currentStage = name;
  startupMetrics.currentStageStartedAt = now;
  stageWaitMs = 0;
  startupTitle.textContent = name;
  startupDetail.textContent = detail;
  startupProgress.style.width = percent + '%';
  startupPercent.textContent = percent + '%';
  startupTrack.setAttribute('aria-valuenow', String(percent));
}
let stageWaitMs = 0;
async function yieldToBrowser() {
  const from = performance.now();
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  stageWaitMs += performance.now() - from;
}
function failStartup(error) {
  startupMetrics.failed = String(error?.message ?? error ?? 'Unknown startup error');
  startupTitle.textContent = 'Studio could not finish loading';
  startupDetail.textContent = startupMetrics.failed;
  startupPercent.textContent = '!';
  startupTrack.hidden = true;
  $('startupFootnote').textContent = 'Open the browser console for the technical details.';
  startupOverlay.classList.add('has-error');
}
window.addEventListener('error', event => { if (event.error) failStartup(event.error); });
window.addEventListener('unhandledrejection', event => failStartup(event.reason));

const materialPanel = $('materialPanel');
const materialsToggle = $('materials');
function setMaterialPanelOpen(open) {
  materialPanel.hidden = !open;
  materialsToggle.setAttribute('aria-expanded', String(open));
}
materialsToggle.addEventListener('click', () => {
  const opening = materialPanel.hidden;
  if (opening) closeStudioDialogs();
  setMaterialPanelOpen(opening);
});
$('panelClose').addEventListener('click', () => setMaterialPanelOpen(false));
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (!materialPanel.hidden) setMaterialPanelOpen(false);
  closeStudioDialogs();
});

renderer.domElement.id = 'scene';
renderer.domElement.tabIndex = 0;
renderer.domElement.setAttribute('aria-label', 'Interactive 3D fabric and hosiery scene');

scene.background = null;
renderer.setClearColor(0x000000, 0);
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
controls.enableRotate = true;
controls.enablePan = true;
controls.enableZoom = true;
controls.minZoom = 0.72;
controls.maxZoom = 2.7;

// Keep drawing while asynchronous data loads and between expensive construction stages.
let startupBodyDrawn = false;
renderer.setAnimationLoop(() => {
  controls.update();
  renderer.render(scene, camera);
  if (startupMetrics.bodyReadyAt !== null && !startupBodyDrawn) {
    startupBodyDrawn = true;
    startupMetrics.bodyFrameRenderedAt = Number((performance.now() - startupMetrics.startedAt).toFixed(1));
  }
});

setStartupStage('Loading the body profile', 8, 'Retrieving and validating the local body data…');
await yieldToBrowser();

const model = selectedModel(location.search);
const modelSelect = document.getElementById('bodyModel');
for (const {id, label} of MODELS) modelSelect.add(new Option(label, id, false, id === model.id));
modelSelect.addEventListener('change', () => {
  const url = new URL(location.href);
  url.searchParams.set('model', modelSelect.value);
  location.assign(url);
});
const bodyParameters = readBodyParameters();
const bodyData = await loadBodySurfaceData(new URL(model.data, import.meta.url));
setStartupStage('Generating the body geometry', 23, 'Building the fitted legs, feet, pelvis and torso surface…');
await yieldToBrowser();
const body = createBody({THREE, bodyGroup, material: limbMat, bodyData, bodyParameters});
const bodySource = 'parametric-surface';
applyBodyHeight(bodyGroup, bodyParameters);

// Body proportions are deliberately applied on rebuild, so garments, rig anchors,
// and soft-tissue rest shapes are created against the same geometry.
const bodyParameterDraft = {...bodyParameters};
const bodyParameterRoot = $('bodyParameterControls');
let activeParameterGroup = '';
for (const field of BODY_PARAMETER_FIELDS) {
  if (field.group !== activeParameterGroup) {
    activeParameterGroup = field.group;
    const heading = document.createElement('h3');
    heading.className = 'body-parameter-group-title';
    heading.textContent = activeParameterGroup;
    bodyParameterRoot.append(heading);
  }
  const label = document.createElement('label');
  label.className = 'range-field body-parameter-field';
  const caption = document.createElement('span');
  caption.textContent = field.label + ' ';
  const output = document.createElement('output');
  output.textContent = Math.round(bodyParameters[field.key] * 100) + '%';
  caption.append(output);
  const input = document.createElement('input');
  input.type = 'range';
  input.min = String(field.min);
  input.max = String(field.max);
  input.step = String(field.step);
  input.value = String(Math.round(bodyParameters[field.key] * 100));
  input.setAttribute('aria-label', field.label + ' percentage');
  input.addEventListener('input', () => {
    bodyParameterDraft[field.key] = Number(input.value) / 100;
    output.textContent = input.value + '%';
    $('bodyParameterStatus').textContent = 'Unapplied changes · select Apply & rebuild.';
  });
  label.append(caption, input);
  bodyParameterRoot.append(label);
}
$('bodyParametersApply').addEventListener('click', () => {
  try {
    const next = normalizeBodyParameters(bodyParameterDraft);
    if (!writeBodyParameters(next)) {
      $('bodyParameterStatus').textContent = 'Browser storage is unavailable; the shape was not saved.';
      return;
    }
    $('bodyParameterStatus').textContent = 'Saved · rebuilding body and fitted systems…';
    location.reload();
  } catch (error) {
    $('bodyParameterStatus').textContent = error.message;
  }
});
$('bodyParametersReset').addEventListener('click', () => {
  resetBodyParameters();
  location.reload();
});
$('bodyParametersExport').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(bodyParameterSnapshot(bodyParameterDraft), null, 2)], {
    type: 'application/json'
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'cloth-form-body-shape.json';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$('bodyParametersImportButton').addEventListener('click', () => $('bodyParametersImport').click());
$('bodyParametersImport').addEventListener('change', async ({target}) => {
  const [file] = target.files;
  if (!file) return;
  try {
    const imported = normalizeBodyParameters(JSON.parse(await file.text()));
    if (!writeBodyParameters(imported)) {
      $('bodyParameterStatus').textContent = 'Browser storage is unavailable; the imported shape was not saved.';
      return;
    }
    $('bodyParameterStatus').textContent = 'Shape imported · rebuilding fitted systems…';
    location.reload();
  } catch (error) {
    $('bodyParameterStatus').textContent = 'Invalid body shape file: ' + error.message;
  } finally {
    target.value = '';
  }
});

const rig = body.rig;
const pelvis = body.pelvis;

// Frame the first available geometry immediately; the regular frame control below
// takes over after the upper body and garment systems have been created.
function frameInitialBody() {
  bodyGroup.updateMatrixWorld(true);
  const pelvisWorld = new THREE.Vector3().setFromMatrixPosition(pelvis.matrixWorld);
  const target = pelvisWorld.clone().add(new THREE.Vector3(0, 0, -0.75));
  const halfHeight = 4.05;
  const aspect = Math.max(0.1, innerWidth / innerHeight);
  camera.left = -halfHeight * aspect;
  camera.right = halfHeight * aspect;
  camera.top = halfHeight;
  camera.bottom = -halfHeight;
  camera.near = 0.01;
  camera.far = 100;
  camera.up.set(0, 0, 1);
  camera.position.copy(target).add(new THREE.Vector3(0, 12, 0));
  camera.lookAt(target);
  camera.updateProjectionMatrix();
  controls.target.copy(target);
  controls.update();
}
frameInitialBody();
startupMetrics.bodyReadyAt = Number((performance.now() - startupMetrics.startedAt).toFixed(1));
setStartupStage('Body ready · adding the upper body', 43, 'Your body model is now being rendered while the remaining systems load.');
await yieldToBrowser();

// The hand never changes, so load it ready made. Without the file it is generated.
try {
  const response = await fetch(new URL('../../assets/sdf-hand.mesh', import.meta.url));
  if (response.ok) useBakedHand(decodeMesh(THREE, await response.arrayBuffer()).geometry);
} catch (error) {
  console.warn('Saved hand mesh not used:', error);
}

const upper = attachUpperBody({
  THREE,
  body,
  bodyGroup,
  material: limbMat,
  bodyParameters
});
startupMetrics.upperBodyReadyAt = Number((performance.now() - startupMetrics.startedAt).toFixed(1));
setStartupStage('Building hand articulation', 55, 'Creating the hand rig and finger motion controls…');
await yieldToBrowser();
const handRig = createHandRig({THREE, geometry: upper.mesh.geometry, hands: upper.hands});
const handMotion = createHandMotionController(handRig);

setStartupStage('Building garments and soft tissue', 68, 'Generating the skirt, hosiery and connected skin simulation…');
await yieldToBrowser();
const fabric = createFabricStudio({THREE, bodyGroup, rig, limbMaterial: limbMat, pelvis, body, extraSkin: upper.meshes});

setStartupStage('Preparing skin appearance', 76, 'Creating procedural skin materials and regional details…');
await yieldToBrowser();

const studioDialogs = [
  ['tissueOpen', 'tissueModal'],
  ['structuresOpen', 'structuresModal'],
  ['poseOpen', 'poseModal']
];
const structuresDialog = $('structuresModal');
const structureMetricIds = {
  fasciaLinks: 'fasciaLinksValue',
  ligamentLinks: 'ligamentLinksValue',
  internalNodes: 'internalNodesValue',
  internalLinks: 'internalLinksValue',
  activeInternalNodes: 'activeInternalNodesValue'
};
function syncStructureMetrics() {
  const metrics = fabric.softSkin?.structures;
  if (!metrics) return;
  for (const [key, id] of Object.entries(structureMetricIds)) {
    $(id).textContent = Math.round(metrics[key] ?? 0).toLocaleString();
  }
}
function closeStudioDialogs(except = null) {
  for (const [triggerId, otherId] of studioDialogs) {
    const other = $(otherId);
    if (other !== except && !other.hidden) {
      other.hidden = true;
      $(triggerId).setAttribute('aria-expanded', 'false');
    }
  }
}
for (const [triggerId, dialogId] of studioDialogs) {
  const trigger = $(triggerId), dialog = $(dialogId);
  trigger.addEventListener('click', () => {
    if (!dialog.hidden) {
      dialog.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      return;
    }
    setMaterialPanelOpen(false);
    closeStudioDialogs(dialog);
    dialog.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    if (dialog === structuresDialog) syncStructureMetrics();
  });
  dialog.querySelector('[data-dialog-close]').addEventListener('click', () => {
    dialog.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  });
}
$('tissueReset').addEventListener('click', () => {
  $('globalElasticity').value = '100';
  $('globalElasticity').dispatchEvent(new Event('input', {bubbles: true}));
  $('skinFirmness').value = '55';
  $('skinFirmness').dispatchEvent(new Event('input', {bubbles: true}));
});
setStartupStage('Preparing the skin renderer', 81, 'Applying the procedural skin shader and saved texture defaults…');
await yieldToBrowser();
const skin = applySkinTexture(THREE, limbMat, bodyGroup);
upper.face.addMakeup();
$('hairStyle').addEventListener('change', ({target}) => upper.face.hair.setStyle(target.value));
$('hairColour').addEventListener('input', ({target}) => upper.face.hair.setColour(target.value));
$('faceMakeup').addEventListener('input', ({target}) => {
  skin.setMakeup(Number(target.value));
  $('faceMakeupValue').textContent = Number(target.value).toFixed(2);
});
// Face controls. "Alive" adds blinking and small glances on top of the sliders.
const faceInput = id => Number(document.getElementById(id).value);
const faceAlive = document.getElementById('faceAlive');
let glance = [0, 0], nextGlance = 0, nextBlink = 2000;
(function animateFace(now = 0) {
  let blink = faceInput('faceBlink');
  if (faceAlive.checked) {
    if (now > nextGlance) {
      glance = [(Math.random() - 0.5) * 16, (Math.random() - 0.5) * 8];
      nextGlance = now + 900 + Math.random() * 2500;
    }
    const since = now - nextBlink;
    if (since > 180) nextBlink = now + 2000 + Math.random() * 4000;
    else if (since > 0) blink = Math.max(blink, Math.round(Math.sin(Math.PI * since / 180) * 10) / 10);
  } else glance = [0, 0];
  upper.face.update({yaw: faceInput('faceYaw') + glance[0], pitch: faceInput('facePitch') + glance[1],
    blink, open: faceInput('faceMouth')});
  requestAnimationFrame(animateFace);
})();
// The loaded image is kept while the generated skin is shown, to switch back.
let skinImage = null;
const skinSource = document.getElementById('skinSource');
const skinFile = document.getElementById('skinFile');
function showSkin() {
  skin.setImage(skinSource.value !== 'procedural' && skinImage ? skinImage.clone() : null, skinSource.value === 'full');
}
skinSource.addEventListener('change', () => {
  if (skinSource.value !== 'procedural' && !skinImage) skinFile.click();
  showSkin();
});
skinFile.addEventListener('change', async () => {
  const file = skinFile.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  try {
    skinImage = await new THREE.TextureLoader().loadAsync(url);
    if (skinSource.value === 'procedural') skinSource.value = 'full';
  } catch {
    skinSource.value = 'procedural';
    alert('Could not read that image.');
  } finally {
    URL.revokeObjectURL(url);
  }
  showSkin();
});
document.getElementById('skinTemplate').addEventListener('click', () => {
  const link = document.createElement('a');
  link.href = skin.template().toDataURL('image/png');
  link.download = 'skin-template.png';
  link.click();
});
$('paintMode').addEventListener('click', () => {
  painting = !painting;
  $('paintMode').textContent = 'Paint mode: ' + (painting ? 'on' : 'off');
  $('paintMode').setAttribute('aria-pressed', String(painting));
  if (!painting) return;
  skin.startPaint(skinSource.value === 'full' ? skinImage?.image : null);
  paintTexture = new THREE.CanvasTexture(skin.canvas());
  skin.setImage(paintTexture, true);
  // Keeps the painting when the texture choice is changed and changed back.
  skinImage = paintTexture;
  skinSource.value = 'full';
});
$('paintSave').addEventListener('click', () => {
  if (!skin.canvas()) return setStatus('Nothing painted yet');
  skin.canvas().toBlob(blob => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'skin-' + model.id + '.png';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
});
$('markMode').addEventListener('click', () => {
  marking = !marking;
  $('markMode').textContent = 'Mark mode: ' + (marking ? 'on' : 'off');
  $('markMode').setAttribute('aria-pressed', String(marking));
});
$('markUndo').addEventListener('click', () => skin.undoMark());
$('markClear').addEventListener('click', () => skin.clearMarks());
$('markSave').addEventListener('click', () => {
  const link = document.createElement('a');
  link.href = 'data:application/json,' + encodeURIComponent(JSON.stringify(skin.listMarks(), null, 2));
  link.download = 'skin-marks.json';
  link.click();
});
document.getElementById('skinScale').addEventListener('input', event => {
  const value = Number(event.target.value);
  skin.setScale(value);
  $('skinScaleValue').textContent = value.toFixed(2);
});
const skinInputs = {tone: 'skinTone', roughness: 'skinRoughness', redness: 'skinRedness',
  mottling: 'skinMottling', poreRelief: 'skinPoreRelief',
  veins: 'skinVeins', joints: 'skinJoints', palms: 'skinPalms', sunSpots: 'skinSunSpots', creases: 'skinCreases', nipples: 'skinNipples'};
function syncSkinReadout(name, value) {
  const output = $(skinInputs[name] + 'Value');
  if (output) output.textContent = Number(value).toFixed(2);
}
function showSkinSettings() {
  for (const [name, value] of Object.entries(skin.getSettings())) {
    $(skinInputs[name]).value = value;
    syncSkinReadout(name, value);
  }
}
for (const [name, id] of Object.entries(skinInputs)) {
  $(id).addEventListener('input', ({target}) => {
    const value = name === 'tone' ? target.value : Number(target.value);
    skin.setSettings({[name]: value});
    if (name !== 'tone') syncSkinReadout(name, value);
  });
}
$('skinSave').addEventListener('click', () => {
  const link = document.createElement('a');
  link.href = 'data:application/json,' + encodeURIComponent(JSON.stringify(skin.getSettings(), null, 2));
  link.download = 'skin.json';
  link.click();
});
$('skinLoad').addEventListener('change', async ({target}) => {
  const [file] = target.files;
  if (!file) return;
  try {
    skin.setSettings(readSkinSettings(JSON.parse(await file.text())));
    showSkinSettings();
    setStatus('Skin loaded');
  } catch {
    setStatus('That file is not a saved skin');
  }
  target.value = '';
});
$('skinReset').addEventListener('click', () => {
  skin.setSettings(SKIN_DEFAULTS);
  showSkinSettings();
});
showSkinSettings();
const volumeButtons = [...document.querySelectorAll('[data-volume]')];
const volumeAllButton = document.getElementById('volumeAll');
const isOn = button => button.getAttribute('aria-pressed') === 'true';
function syncVolumeAll() {
  const allOn = volumeButtons.length > 0 && volumeButtons.every(isOn);
  volumeAllButton.setAttribute('aria-pressed', String(allOn));
  volumeAllButton.textContent = `All volume: ${allOn ? 'on' : 'off'}`;
}
function setVolumePart(button, wanted) {
  const on = fabric.softSkin?.setVolumetric(wanted, button.dataset.volume) ?? false;
  button.setAttribute('aria-pressed', String(on));
  button.textContent = `${button.dataset.label}: ${on ? 'on' : 'off'}`;
  syncVolumeAll();
}
for (const button of volumeButtons) {
  button.addEventListener('click', () => setVolumePart(button, !isOn(button)));
}

// Turn every part on unless they are all already on; then turn every part off.
volumeAllButton.addEventListener('click', () => {
  const wanted = !volumeButtons.every(isOn);
  for (const button of volumeButtons) setVolumePart(button, wanted);
  syncVolumeAll();
});
// Draws every surface as its triangle edges. The same materials are used, so
// posing and soft tissue show on the lines too.
const meshLines = document.getElementById('meshLines');
meshLines.addEventListener('click', () => {
  const on = meshLines.getAttribute('aria-pressed') !== 'true';
  meshLines.setAttribute('aria-pressed', String(on));
  meshLines.textContent = `Mesh lines: ${on ? 'on' : 'off'}`;
  scene.traverse(object => {
    if (!object.isMesh) return;
    for (const material of [object.material].flat()) {
      if (on) material.userData.solidWireframe ??= material.wireframe;
      material.wireframe = on || (material.userData.solidWireframe ?? material.wireframe);
    }
  });
});

// Everything at its most faithful, whatever the frame rate: every volume part
// at high detail, and card posing that matches the processor where supported.
document.getElementById('realism').addEventListener('click', ({currentTarget}) => {
  const on = !isOn(currentTarget);
  fabric.softSkin?.setDetail(on);
  for (const button of volumeButtons) setVolumePart(button, on);
  syncVolumeAll();
  joints.gpu = on && joints.canUseGpu;
  syncGpuPoseButton();
  currentTarget.setAttribute('aria-pressed', String(on));
  currentTarget.textContent = `Realistic physics: ${on ? 'on' : 'off'}`;
});
// Breast volume sliders. The volume is rebuilt when a slider is let go.
for (const input of document.querySelectorAll('[data-breast]')) {
  const output = document.getElementById(`${input.id}Value`);
  input.addEventListener('input', () => { output.textContent = input.value; });
  input.addEventListener('change', () => {
    fabric.softSkin?.tuneBreast({[input.dataset.breast]: Number(input.value) * Number(input.dataset.scale ?? 1)});
  });
}

document.getElementById('bounceBody').addEventListener('click', () => startMotion('hop'));
for (const button of document.querySelectorAll('[data-motion]')) {
  button.addEventListener('click', () => startMotion(button.dataset.motion));
}
for (const leg of fabric.hosiery.legs) leg.skin.visible = false;

function frameFabric(view = 'front') {
  bodyGroup.updateMatrixWorld(true);
  const pelvisWorld = new THREE.Vector3().setFromMatrixPosition(pelvis.matrixWorld);
  const target = pelvisWorld.clone().add(new THREE.Vector3(0, 0, -0.75));
  const halfHeight = view === 'full' ? 3.95 : 4.05;
  const aspect = Math.max(0.1, innerWidth / innerHeight);
  camera.left = -halfHeight * aspect;
  camera.right = halfHeight * aspect;
  camera.top = halfHeight;
  camera.bottom = -halfHeight;
  camera.near = 0.01;
  camera.far = 100;
  camera.up.set(0, 0, 1);
  const direction = view === 'three-quarter'
    ? new THREE.Vector3(0.34, 1, 0.10).normalize()
    : new THREE.Vector3(0, 1, 0);
  camera.position.copy(target).addScaledVector(direction, 12);
  camera.lookAt(target);
  camera.updateProjectionMatrix();
  controls.target.copy(target);
  controls.update();
}
frameFabric();

let skirtVisible = true;
setStartupStage('Building the pose and skeleton systems', 86, 'Connecting joints, shoulders, finger chains and tissue anchors…');
await yieldToBrowser();
const joints = createJoints({THREE, bodyGroup, meshes: [...body.meshes, ...upper.meshes],
  garments: fabric.hosiery.legs.map(leg => leg.cloth), hands: upper.hands, handRig, head: upper.head});
startupMetrics.joints = joints.report().timings;
let skeletonShown = false;
// Off by default: compare it against processor posing with this switch.
joints.anchors = fabric.softSkin.anchors;
joints.softness = (mesh, i) => fabric.softSkin.meshes.includes(mesh) ? fabric.softSkin.tissueAt(mesh, i).elasticity : 0;
joints.renderer = renderer;
const gpuPoseButton = $('gpuPose');
function syncGpuPoseButton() {
  const requested = joints.gpu;
  const drawing = joints.usingGpu;
  const failure = joints.gpuError;
  gpuPoseButton.textContent = failure ? 'GPU pose: CPU fallback'
    : !requested ? 'GPU pose: off'
      : drawing ? 'GPU pose: ' + (requested === 'fast' ? 'fast' : 'smooth')
        : joints.contactNeedsVertices ? 'GPU pose: on · CPU contact'
        : joints.active && joints.needsVertices ? 'GPU pose: on · CPU edit'
          : 'GPU pose: on · waiting';
  gpuPoseButton.setAttribute('aria-pressed', String(Boolean(requested)));
  gpuPoseButton.title = failure
    ? 'GPU/CPU positional mismatch: max ' + failure.worst.toFixed(5)
      + ', mean ' + failure.mean.toFixed(5) + '. CPU posing is active.'
    : requested && !drawing
      ? joints.contactNeedsVertices
        ? 'Lying down and deep bends are posed on the processor so that contact can be resolved.'
        : joints.needsVertices
        ? 'GPU skinning is temporarily paused while an interaction needs every posed vertex.'
        : 'GPU skinning starts when a body pose is active.'
      : '';
}
gpuPoseButton.addEventListener('click', () => {
  // off, fast, smooth. Smooth needs float render targets.
  joints.gpu = !joints.gpu ? 'fast' : joints.gpu === 'fast' && joints.canUseGpu;
  syncGpuPoseButton();
});
syncGpuPoseButton();
// Off by default: the 3D hands only press the skin once this is switched on.
const handContact = createHandContact({softSkin: fabric.softSkin, handRig, hands: upper.hands,
  surfaces: () => joints.active ? joints.meshes : fabric.softSkin.meshes});
let handContactOn = false;
$('handContact').addEventListener('click', () => {
  handContactOn = !handContactOn;
  if (!handContactOn) handContact.release();
  $('handContact').textContent = handContactOn ? 'Hand contact: on' : 'Hand contact: off';
  $('handContact').setAttribute('aria-pressed', String(handContactOn));
});
$('contactToggle').addEventListener('click', () => {
  joints.contact = !joints.contact;
  $('contactToggle').textContent = joints.contact ? 'Body contact: on' : 'Body contact: off';
  $('contactToggle').setAttribute('aria-pressed', String(joints.contact));
});
$('skeletonToggle').addEventListener('click', () => joints.showSkeleton(skeletonShown = !skeletonShown));
let motion = null, motionTime = 0, posed = false;
const poseInputs = new Map();
for (const {name, label, min, max} of JOINTS) {
  const field = document.createElement('label');
  field.className = 'range-field';
  const input = Object.assign(document.createElement('input'), {type: 'range', min, max, value: 0});
  input.addEventListener('input', () => {
    motion = null;
    joints.setPose({...joints.pose, [name]: Number(input.value)});
  });
  field.append(label, input);
  $('jointSliders').append(field);
  poseInputs.set(name, input);
}
const syncPoseInputs = () => { for (const [name, input] of poseInputs) input.value = joints.pose[name]; };

const handSideInput = $('handSide');
const handGestureInput = $('handGesture');
const handFingerInputs = new Map();
for (const digit of handMotion.digits) {
  const field = document.createElement('label');
  field.className = 'range-field';
  const title = document.createElement('span');
  const value = document.createElement('output');
  title.textContent = digit[0].toUpperCase() + digit.slice(1) + ' curl';
  const input = Object.assign(document.createElement('input'), {
    type: 'range', min: -24, max: 136, step: 1, value: 0,
    'aria-label': digit + ' finger curl'
  });
  title.append(value);
  field.append(title, input);
  input.addEventListener('input', () => {
    handMotion.setFinger(handSideInput.value, digit, Number(input.value) / 100);
    value.textContent = (Number(input.value) / 100).toFixed(2) + ' rad';
  });
  $('handFingerSliders').append(field);
  handFingerInputs.set(digit, {input, value});
}

function syncHandControls() {
  const selected = handSideInput.value === 'left' ? 'left' : 'right';
  const snapshot = handMotion.snapshot(selected);
  for (const [digit, controls] of handFingerInputs) {
    const angle = snapshot.targets[digit][0];
    controls.input.value = Math.round(angle * 100);
    controls.value.textContent = angle.toFixed(2) + ' rad';
  }
  $('handWristRoll').value = Math.round(snapshot.targetWrist.roll * 100);
  $('handWristFlex').value = Math.round(snapshot.targetWrist.flex * 100);
  $('handWristRollValue').textContent = snapshot.targetWrist.roll.toFixed(2);
  $('handWristFlexValue').textContent = snapshot.targetWrist.flex.toFixed(2);
}

$('applyHandGesture').addEventListener('click', () => {
  handMotion.setGesture(handSideInput.value, handGestureInput.value);
  syncHandControls();
  setStatus(handGestureInput.selectedOptions[0].text + ' gesture applied');
});
$('relaxHands').addEventListener('click', () => {
  handMotion.relax(handSideInput.value);
  handMotion.setWrist(handSideInput.value);
  handGestureInput.value = 'relaxed';
  syncHandControls();
  setStatus('Hand relaxed');
});
handSideInput.addEventListener('change', syncHandControls);
$('handWristRoll').addEventListener('input', () => {
  handMotion.setWrist(handSideInput.value, {
    roll: Number($('handWristRoll').value) / 100,
    flex: Number($('handWristFlex').value) / 100
  });
  $('handWristRollValue').textContent = (Number($('handWristRoll').value) / 100).toFixed(2);
});
$('handWristFlex').addEventListener('input', () => {
  handMotion.setWrist(handSideInput.value, {
    roll: Number($('handWristRoll').value) / 100,
    flex: Number($('handWristFlex').value) / 100
  });
  $('handWristFlexValue').textContent = (Number($('handWristFlex').value) / 100).toFixed(2);
});
syncHandControls();
setStartupStage('Connecting studio interactions', 93, 'Wiring the viewport, garment tools and simulation controls…');
await yieldToBrowser();

function startMotion(name) {
  motion = MOTIONS[name];
  motionTime = 0;
  if (name === 'wave') {
    handMotion.setGesture('right', 'wave');
    handGestureInput.value = 'wave';
  } else {
    handMotion.setGesture('both', 'relaxed');
    handGestureInput.value = 'relaxed';
  }
  syncHandControls();
}
$('motionWalk').addEventListener('click', () => startMotion('walk'));
$('motionWave').addEventListener('click', () => startMotion('wave'));
$('poseReset').addEventListener('click', () => {
  motion = null;
  joints.setPose();
  handMotion.relax('both');
  handMotion.setWrist('both');
  syncHandControls();
  syncPoseInputs();
});
// A drag started in one pose does not carry into another.
function syncGarments() {
  const next = Object.values(joints.pose).some(angle => angle !== 0);
  if (next === posed) return;
  posed = next;
  releasePointer();
}
let legwearVisible = false;
fabric.setSkirtVisible(skirtVisible);
fabric.setLegwearVisible(false);
for (const leg of fabric.hosiery.legs) leg.skin.visible = false;
$('skirtToggle').textContent = 'Hide skirt';
$('skirtToggle').setAttribute('aria-pressed', 'true');
$('legwearToggle').textContent = 'Show legwear';
$('legwearToggle').setAttribute('aria-pressed', 'false');

let activeDrag = null;
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const dragPlane = new THREE.Plane();
const cameraDirection = new THREE.Vector3();
const dragWorld = new THREE.Vector3();
const skirtTarget = () => skirtVisible ? fabric.skirtMeshes() : [];
const legwearTarget = () => legwearVisible ? fabric.hosieryMeshes() : [];
// Bare skin is picked only when no garment sits in front of it.
const skinMeshes = () => {
  if (joints.active) {
    // GPU draws separate meshes. Refresh the CPU mirror before skin hit-tests,
    // so paint/mark operations use the exact pose currently visible on screen.
    joints.sync();
    return joints.meshes;
  }
  return fabric.softSkin?.meshes ?? [];
};
const skinNormalMatrix = new THREE.Matrix3();
const skinToBody = new THREE.Matrix4();
let skinPointer = null;

function skinLocalNormal(hit) {
  const geometry = hit.object.geometry;
  const normalAttribute = geometry.getAttribute('normal');
  const face = hit.face;
  skinToBody.copy(bodyGroup.matrixWorld).invert().multiply(hit.object.matrixWorld);
  skinNormalMatrix.getNormalMatrix(skinToBody);
  if (face && face.normal.lengthSq() > 1e-12) return face.normal.clone().applyMatrix3(skinNormalMatrix).normalize();
  // A degenerate triangle still has a usable stitched vertex normal.
  return new THREE.Vector3().fromBufferAttribute(normalAttribute, face ? face.a : 0)
    .applyMatrix3(skinNormalMatrix).normalize();
}

let statusTimeout = 0;
function setStatus(message) {
  const status = $('fabricStatus');
  status.textContent = message;
  status.classList.add('show');
  clearTimeout(statusTimeout);
  statusTimeout = window.setTimeout(() => status.classList.remove('show'), 2600);
}
function updatePointer(event) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
}
// Mark mode paints on the skin, including under garments, instead of pressing it.
let marking = false;
let lastMark = null;
let painting = false;
let paintTexture = null;
function paintAtPointer() {
  const found = raycaster.intersectObjects(skinMeshes(), false)[0];
  const hit = found && joints.toRestHit(found);
  if (!hit) return false;
  const part = found.object.geometry.getAttribute('skinPart').getX(found.face.c);
  skin.paintAt(bodyGroup.worldToLocal(hit.point.clone()), part, Number($('paintSize').value), $('paintColor').value);
  paintTexture.needsUpdate = true;
  return true;
}
function addMarkAtPointer() {
  const found = raycaster.intersectObjects(skinMeshes(), false)[0];
  const hit = found && joints.toRestHit(found);
  if (!hit) return false;
  const point = bodyGroup.worldToLocal(hit.point.clone());
  const radius = Number($('markSize').value);
  if (lastMark && point.distanceTo(lastMark) < radius * 0.7) return true;
  if (!skin.addMark(point, radius, $('markColor').value)) setStatus('No marks left · clear or undo some');
  lastMark = point;
  return true;
}
function beginPointer(event) {
  if (event.button !== 0 || activeDrag) return;
  updatePointer(event);
  if (painting) {
    if (paintAtPointer()) {
      activeDrag = {kind: 'paint'};
      controls.enabled = false;
      event.preventDefault();
    }
    return;
  }
  if (marking) {
    lastMark = null;
    if (addMarkAtPointer()) {
      activeDrag = {kind: 'mark'};
      controls.enabled = false;
      event.preventDefault();
    }
    return;
  }
  joints.sync();
  const hits = raycaster.intersectObjects([...skirtTarget(), ...legwearTarget(), ...skinMeshes()], false);
  if (!hits.length) return;
  const hit = joints.toRestHit(hits[0]);
  camera.getWorldDirection(cameraDirection);
  dragPlane.setFromNormalAndCoplanarPoint(cameraDirection, hits[0].point);
  const garmentDrape = hit.object.name.startsWith('Skirt cloth') ? fabric.getDrape() : null;
  if (garmentDrape) {
    const local = hit.object.worldToLocal(hit.point.clone());
    if (garmentDrape.begin(local)) {
      activeDrag = {kind: 'drape', object: hit.object, drape: garmentDrape};
      controls.enabled = false;
      setStatus('Skirt pinned · drag the hem to move the pleats');
      event.preventDefault();
    }
    return;
  }
  const leg = fabric.hosiery.legs.find(item => item.cloth === hit.object);
  if (leg && hit.uv) {
    const local = bodyGroup.worldToLocal(hit.point.clone());
    if (leg.begin(hit.uv, local)) {
      activeDrag = {kind: 'hosiery', leg};
      controls.enabled = false;
      setStatus('Hosiery pinned · pull gently to stretch the knit');
      event.preventDefault();
      return;
    }
  }
  const softSkin = fabric.softSkin;
  if (softSkin && softSkin.meshes.includes(hit.object)) {
    const local = bodyGroup.worldToLocal(hit.point.clone());
    const press = softSkin.beginPress(local, skinLocalNormal(hit),
      {hand: document.getElementById('touchTool').value === 'hand'});
    if (press >= 0) {
      activeDrag = {kind: 'skin', press};
      controls.enabled = false;
      setStatus('Skin pressed · drag to knead the soft tissue');
      event.preventDefault();
    }
  }
}
function movePointer(event) {
  if (!activeDrag) return;
  if (activeDrag.kind === 'skin') {
    // Resolved once per frame in the animation loop, below.
    skinPointer = event;
    return;
  }
  updatePointer(event);
  if (activeDrag.kind === 'paint') {
    paintAtPointer();
    return;
  }
  if (activeDrag.kind === 'mark') {
    addMarkAtPointer();
    return;
  }
  if (!raycaster.ray.intersectPlane(dragPlane, dragWorld)) return;
  if (activeDrag.kind === 'drape') {
    activeDrag.drape.move(activeDrag.object.worldToLocal(dragWorld.clone()));
  } else {
    fabric.hosiery.legs.find(item => item === activeDrag.leg)?.move(bodyGroup.worldToLocal(dragWorld.clone()));
  }
}
function releasePointer() {
  if (!activeDrag) return;
  if (activeDrag.kind === 'mark' || activeDrag.kind === 'paint') {
    activeDrag = null;
    controls.enabled = true;
    return;
  }
  if (activeDrag.kind === 'drape') activeDrag.drape.release();
  else if (activeDrag.kind === 'skin') {
    fabric.softSkin.endPress(activeDrag.press);
    setStatus('Skin released · the tissue is recovering');
  } else activeDrag.leg.release();
  activeDrag = null;
  skinPointer = null;
  controls.enabled = true;
  if (!statusTimeout) setStatus('Fabric released · the material is settling');
}

renderer.domElement.addEventListener('pointerdown', beginPointer);
renderer.domElement.addEventListener('pointermove', movePointer);
renderer.domElement.addEventListener('pointerup', releasePointer);
renderer.domElement.addEventListener('pointercancel', releasePointer);
renderer.domElement.addEventListener('lostpointercapture', releasePointer);

$('skirtToggle').addEventListener('click', () => {
  skirtVisible = !skirtVisible;
  fabric.setSkirtVisible(skirtVisible);
  $('skirtToggle').textContent = skirtVisible ? 'Hide skirt' : 'Show skirt';
  $('skirtToggle').setAttribute('aria-pressed', String(skirtVisible));
});
$('legwearToggle').addEventListener('click', () => {
  legwearVisible = !legwearVisible;
  fabric.setLegwearVisible(legwearVisible);
  for (const leg of fabric.hosiery.legs) leg.skin.visible = false;
  $('legwearToggle').textContent = legwearVisible ? 'Hide legwear' : 'Show legwear';
  $('legwearToggle').setAttribute('aria-pressed', String(legwearVisible));
});
$('skirtCut').addEventListener('change', event => {
  fabric.setSkirtCut(event.target.value);
  fabric.setSkirtVisible(skirtVisible);
  setStatus('Garment cut changed · drape profile rebuilt');
});
$('skirtMaterial').addEventListener('change', event => {
  fabric.setSkirtMaterial(event.target.value);
  setStatus('Skirt material changed to ' + event.target.selectedOptions[0].text);
});
$('wind').addEventListener('input', event => {
  const wind = Number(event.target.value) / 100;
  fabric.setWind(wind);
});
$('denier').addEventListener('input', event => fabric.hosiery.setDenier(Number(event.target.value)));
$('elasticity').addEventListener('input', event => fabric.hosiery.setElasticity(Number(event.target.value)));
$('skinFirmness').addEventListener('input', event => fabric.setSkinFirmness(Number(event.target.value)));
$('globalElasticity').addEventListener('input', event => {
  const applied = fabric.softSkin?.setElasticityMultiplier(Number(event.target.value) / 100) ?? 1;
  $('globalElasticityValue').textContent = Math.round(applied * 100) + '%';
});
$('repair').addEventListener('click', () => {
  fabric.repair();
  setStatus('Legwear repaired');
});
$('undo').addEventListener('click', () => {
  setStatus(fabric.undo() ? 'Last tear undone' : 'There is no tear to undo');
});
$('resetFabric').addEventListener('click', () => {
  releasePointer();
  fabric.reset();
  setStatus('Fabric simulation reset');
});
$('viewFront').addEventListener('click', () => frameFabric('front'));
$('viewThreeQuarter').addEventListener('click', () => frameFabric('three-quarter'));
$('viewFull').addEventListener('click', () => frameFabric('full'));
$('exportScene').addEventListener('click', () => {
  const json = JSON.stringify(scene.toJSON());
  const blob = new Blob([json], {type: 'application/json'});
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'fabric-lab-scene.json';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  setStatus('Runtime-generated scene exported as JSON');
});

addEventListener('resize', () => {
  const aspect = Math.max(0.1, innerWidth / innerHeight);
  const half = (camera.top - camera.bottom) * 0.5;
  camera.left = -half * aspect;
  camera.right = half * aspect;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

window.__FABRIC_APP__ = {
  scene, camera, renderer, controls, bodyGroup, body, bodySource, bodyMesh: body.bodyMesh, rig, fabric, handRig, handMotion,
  bodyParameters,
  startup: startupMetrics,
  get skirtMesh() { return fabric.skirt.mesh; },
  get hosieryMeshes() { return fabric.hosieryMeshes(); },
  get softSkin() { return fabric.softSkin; },
  joints,
  handContact,
  exportScene: () => scene.toJSON()
};

// Frames drawn per second, averaged over half a second.
let fpsFrames = 0, fpsSince = 0;
function countFrame(time) {
  fpsFrames++;
  const elapsed = time - fpsSince;
  if (elapsed < 500) return;
  $('fps').textContent = Math.round(fpsFrames * 1000 / elapsed) + ' FPS';
  fpsFrames = 0;
  fpsSince = time;
}

// The pose and every simulation advance in steps of one size, whatever the frame
// rate, so the physics never sees a jump in the motion.
const simClock = createFixedStep();
let previousTime = 0, simTime = 0, structureUiFrames = 0;

/** Move the pose and the simulation on by one fixed step. */
function simulate(dt) {
  simTime += dt;
  if (motion) {
    joints.setPose(motion(motionTime));
    // A motion with a duration plays once; walk and wave loop.
    if (motionTime > motion.duration) motion = null;
    motionTime += dt;
    syncPoseInputs();
  }
  handMotion.step(dt);
  joints.update(simTime);
  if (handContactOn) handContact.update();
  fabric.softSkin.drive(joints.motion, dt);
  fabric.setPose(joints.posedBody);
  fabric.step(dt);
}

/** Run the given number of steps, then draw once. */
function advance(steps) {
  controls.update();
  bodyGroup.updateMatrixWorld(true);
  if (activeDrag?.kind === 'skin' && skinPointer) {
    // The press follows the surface under the cursor once per frame, however
    // many pointer events arrived; sliding off the body leaves it where it was.
    updatePointer(skinPointer);
    skinPointer = null;
    const found = raycaster.intersectObjects(skinMeshes(), false)[0];
    const hit = found && joints.toRestHit(found);
    if (hit) fabric.softSkin.movePress(activeDrag.press, bodyGroup.worldToLocal(hit.point.clone()), skinLocalNormal(hit));
  }
  syncGarments();
  // Dragging on the skin and hand contact read every posed vertex.
  joints.needsVertices = activeDrag?.kind === 'skin' || handContactOn;
  for (let i = 0; i < steps; i++) simulate(simClock.step);
  syncGpuPoseButton();
  if (!structuresDialog.hidden && ++structureUiFrames % 30 === 0) syncStructureMetrics();
  renderer.render(scene, camera);
}

// Recording steps the simulation by exactly one video frame each time, so a
// slow computer makes the recording take longer but not the video play slower.
const VIDEO_FPS = 30;
const recordButton = $('recordVideo');
let recording = null, recordStarting = false;

async function startRecording() {
  if (recordStarting) return;
  recordStarting = true;
  try {
    const seconds = Math.min(60, Math.max(1, Number($('recordSeconds').value) || 8));
    const recorder = await createVideoRecorder({canvas: renderer.domElement, fps: VIDEO_FPS, background: '#d9d6d2'});
    recording = {recorder, total: Math.round(seconds * VIDEO_FPS)};
    // A motion already running is filmed from its start.
    motionTime = 0;
    recordButton.setAttribute('aria-pressed', 'true');
    recordButton.textContent = 'Stop and save video';
  } catch (error) {
    setStatus('Cannot record: ' + error.message);
  } finally {
    recordStarting = false;
  }
}

async function stopRecording() {
  const {recorder} = recording;
  recording = null;
  recordButton.disabled = true;
  recordButton.textContent = 'Saving video…';
  try {
    const video = await recorder.finish();
    if (video) {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(video);
      link.download = 'studio-recording.webm';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
      setStatus('Video saved');
    }
  } catch (error) {
    setStatus('Recording failed: ' + error.message);
  }
  recordButton.disabled = false;
  recordButton.setAttribute('aria-pressed', 'false');
  recordButton.textContent = 'Record video';
}
recordButton.addEventListener('click', () => recording ? stopRecording() : startRecording());

function recordFrame() {
  const {recorder, total} = recording;
  if (recorder.busy) return;
  advance(Math.round(1 / (VIDEO_FPS * simClock.step)));
  try {
    recorder.add();
  } catch (error) {
    setStatus('Recording failed: ' + error.message);
    stopRecording();
    return;
  }
  recordButton.textContent = `Stop and save · frame ${recorder.count}/${total}`;
  if (recorder.count >= total) {
    stopRecording();
  }
}

renderer.setAnimationLoop(time => {
  countFrame(time);
  const elapsed = previousTime ? (time - previousTime) / 1000 : simClock.step;
  previousTime = time;
  if (recording) recordFrame();
  else advance(simClock.take(elapsed));
});
setStartupStage('Studio ready', 100, 'The model, garment tools and simulation are ready.');
startupMetrics.readyAt = Number((performance.now() - startupMetrics.startedAt).toFixed(1));
startupMetrics.ready = true;
window.__FABRIC_APP_READY__ = true;
startupOverlay.classList.add('is-complete');
window.setTimeout(() => { startupOverlay.hidden = true; }, 280);
