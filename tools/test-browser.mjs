#!/usr/bin/env node
/**
 * Browser smoke test for the separate Fabric Lab page.
 * The test uses the same static-file and software-WebGL setup as render.mjs.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bodyDataPath = path.join(root, 'body-surface-data.json');
if (!fs.existsSync(bodyDataPath)) {
  console.log('Browser smoke test skipped: add body-surface-data.json to run the parametric body scene.');
  process.exit(0);
}

const outputDir = path.join(root, 'render-output', 'diagnostics');
fs.mkdirSync(outputDir, {recursive: true});

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.glb': 'model/gltf-binary',
  '.svg': 'image/svg+xml'
};

const server = http.createServer((request, response) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  } catch {
    response.writeHead(400).end('Bad request');
    return;
  }
  const target = path.resolve(root, '.' + pathname);
  if (target !== root && !target.startsWith(root + path.sep)) {
    response.writeHead(403).end('Forbidden');
    return;
  }
  const actual = fs.existsSync(target) && fs.statSync(target).isDirectory()
    ? path.join(target, 'index.html') : target;
  fs.readFile(actual, (error, data) => {
    if (error) {
      response.writeHead(404).end('Not found');
      return;
    }
    response.writeHead(200, {'content-type': mime[path.extname(actual)] || 'application/octet-stream'});
    response.end(data);
  });
});

let browser;
let exitCode = 0;
const errors = [];
try {
  const {chromium} = await import('playwright');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--enable-webgl',
      '--ignore-gpu-blocklist',
      '--use-gl=angle',
      '--use-angle=swiftshader'
    ]
  });
  const page = await browser.newPage({viewport: {width: 1200, height: 900}, deviceScaleFactor: 1});
  page.on('pageerror', error => errors.push('PAGE ERROR: ' + error.message));
  page.on('requestfailed', request => {
    errors.push('REQUEST FAILED: ' + request.url() + ' :: ' + request.failure()?.errorText);
  });

  const response = await page.goto('http://127.0.0.1:' + server.address().port + '/', {
    waitUntil: 'domcontentloaded',
    timeout: 45000
  });
  assert.ok(response && response.status() < 400, 'Fabric Lab page should load successfully');
  await page.waitForFunction(() => Boolean(window.__FABRIC_STARTUP__ && window.__FABRIC_STARTUP__.bodyFrameRenderedAt !== null),
    null, {timeout: 45000});
  await page.waitForFunction(() => window.__FABRIC_APP_READY__ === true, null, {timeout: 45000});

  const startup = await page.evaluate(() => ({...window.__FABRIC_STARTUP__}));
  assert.equal(startup.failed, null, 'Startup should complete without a loader error');
  assert.ok(startup.bodyReadyAt !== null, 'Body geometry completion should be measured');
  assert.ok(startup.bodyFrameRenderedAt !== null, 'Renderer should draw the body during initialization');
  assert.ok(startup.upperBodyReadyAt > startup.bodyReadyAt,
    'Upper-body construction should happen after the first body stage');
  assert.ok(startup.readyAt > startup.bodyFrameRenderedAt,
    'The body must be drawn before the full studio reports ready');
  assert.ok(startup.stages.some(stage => stage.name === 'Generating the body geometry'),
    'Startup should report body geometry timing');
  await page.waitForFunction(() => document.querySelector('#startup').hidden, null, {timeout: 3000});

  const metrics = await page.evaluate(() => {
    const app = window.__FABRIC_APP__;
    const skirt = app.skirtMesh;
    const legwear = app.hosieryMeshes;
    const box = new app.body.bodyMesh.geometry.boundingBox.constructor();
    for (const mesh of app.body.meshes) {
      mesh.geometry.computeBoundingBox();
      box.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
    }
    const position = app.body.bodyMesh.geometry.getAttribute('position');
    const normal = app.body.bodyMesh.geometry.getAttribute('normal');
    let nonFinitePositions = 0, nonFiniteNormals = 0;
    for (let i = 0; i < position.count; i++) {
      if (!Number.isFinite(position.getX(i)) || !Number.isFinite(position.getY(i)) || !Number.isFinite(position.getZ(i))) nonFinitePositions++;
      if (!Number.isFinite(normal.getX(i)) || !Number.isFinite(normal.getY(i)) || !Number.isFinite(normal.getZ(i))) nonFiniteNormals++;
    }
    return {
      bodyMeshes: (() => { let count = 0; app.bodyGroup.traverse(o => { if (o.isMesh) count++; }); return count; })(),
      bodyVertices: position.count,
      bodyTriangles: app.body.bodyMesh.geometry.index.count / 3,
      bodyGrid: app.body.bodyMesh.geometry.userData.grid,
      bodyBounds: {min: box.min.toArray(), max: box.max.toArray(), size: box.getSize(new (app.camera.position.constructor)()).toArray()},
      nonFinitePositions,
      nonFiniteNormals,
      skirtVertices: skirt.geometry.attributes.position.count,
      skirtIndices: skirt.geometry.index.count,
      drapeParticles: app.fabric.getDrape().particleCount,
      drapeConstraints: app.fabric.getDrape().constraintCount,
      legwearCount: legwear.length,
      legwearVertices: legwear.map(mesh => mesh.geometry.attributes.position.count),
      softSkin: app.softSkin ? {...app.softSkin.metrics} : null,
      renderer: app.renderer.getContext().getParameter(app.renderer.getContext().VERSION)
    };
  });

  assert.ok(metrics.bodyMeshes > 0, 'Procedural body should be present');
  const bodySource = await page.evaluate(() => window.__FABRIC_APP__.bodySource);
  assert.equal(bodySource, 'parametric-surface');
  console.log('Body source: ' + bodySource);
  assert.ok(metrics.bodyVertices > 1000, 'Body surface should have sufficient geometric resolution');
  assert.ok(metrics.bodyTriangles > 1000, 'Body surface should contain a dense indexed triangle surface');
  assert.ok(metrics.bodyGrid.step <= 0.0451, 'Body field sampling should retain the high-resolution reconstruction grid');
  assert.deepEqual(metrics.nonFinitePositions, 0, 'Body positions must be finite');
  assert.deepEqual(metrics.nonFiniteNormals, 0, 'Body normals must be finite');
  assert.ok(metrics.bodyBounds.size.every(value => Number.isFinite(value) && value > 0), 'Body bounds must be finite and non-degenerate');
  assert.equal(metrics.skirtVertices, 577 * 37, 'Skirt should use the 576 × 36 high-resolution render grid');
  assert.equal(metrics.drapeParticles, 162 * 19, 'Skirt should use the fold-profile-driven 162 × 19 fold-aware drape lattice');
  assert.equal(metrics.drapeConstraints, 20736, 'Skirt should use 20,736 constraints in its fold-profile-driven drape solver');
  assert.equal(metrics.legwearCount, 2, 'Both independent legwear panels should be present');
  assert.deepEqual(metrics.legwearVertices, [129 * 185, 129 * 185]);
  assert.ok(metrics.drapeConstraints > 10000);
  assert.ok(metrics.softSkin, 'The fitting surface should carry a soft-body skin');
  assert.equal(metrics.softSkin.firmness, 55, 'Skin firmness should start at its default');
  assert.ok(metrics.softSkin.vertexCount >= metrics.bodyVertices, 'Soft skin should cover every body vertex');
  assert.ok(metrics.softSkin.linkCount > metrics.softSkin.vertexCount, 'Soft skin should couple neighbouring vertices');

  assert.ok(await page.locator('#materialPanel').isHidden(), 'Material panel should start closed');
  for (const id of ['tissueModal', 'structuresModal', 'poseModal']) {
    assert.ok(await page.locator('#' + id).isHidden(), id + ' should start closed');
  }

  await page.locator('#tissueOpen').click();
  assert.ok(await page.locator('#tissueModal').isVisible(), 'Tissue control opens its side panel');
  const tissuePanelBox = await page.locator('#tissueModal').evaluate(panel => ({
    role: panel.getAttribute('role'),
    ariaModal: panel.getAttribute('aria-modal'),
    hidden: panel.hidden,
    left: panel.getBoundingClientRect().left,
    right: panel.getBoundingClientRect().right
  }));
  assert.equal(tissuePanelBox.role, 'dialog', 'Tissue drawer keeps dialog semantics');
  assert.equal(tissuePanelBox.ariaModal, 'false', 'Tissue drawer is explicitly non-modal');
  assert.equal(tissuePanelBox.hidden, false, 'Tissue drawer is shown without native dialog top-layer state');
  assert.ok(tissuePanelBox.left > 760 && tissuePanelBox.right <= 1200, 'Tissue panel should dock to the right edge');
  assert.equal(await page.evaluate(() => window.__FABRIC_APP__.controls.enabled), true,
    'Orbit controls stay enabled while the tissue side panel is open');
  await page.locator('#globalElasticity').evaluate(input => {
    input.value = '150';
    input.dispatchEvent(new Event('input', {bubbles: true}));
  });
  assert.equal(await page.locator('#globalElasticityValue').textContent(), '150%');
  assert.equal(await page.evaluate(() => window.__FABRIC_APP__.softSkin.metrics.elasticityMultiplier), 1.5,
    'Global elasticity multiplier reaches every tissue region');
  await page.locator('#skinFirmness').evaluate(input => {
    input.value = '20';
    input.dispatchEvent(new Event('input', {bubbles: true}));
  });
  assert.equal(await page.locator('#skinFirmnessValue').textContent(), '20');
  await page.locator('[data-dialog-close="tissueModal"]').click();
  assert.ok(await page.locator('#tissueModal').isHidden());

  await page.locator('#structuresOpen').click();
  assert.ok(await page.locator('#structuresModal').isVisible(), 'Structure diagnostics open separately');
  await page.waitForFunction(() => document.querySelector('#fasciaLinksValue').textContent !== '—');
  const structureReadout = await page.locator('#structuresModal').textContent();
  assert.match(structureReadout, /Fascia links/);
  assert.match(structureReadout, /Ligament links/);
  assert.match(structureReadout, /Internal masses/);
  await page.locator('[data-dialog-close="structuresModal"]').click();

  await page.locator('#poseOpen').click();
  assert.ok(await page.locator('#poseModal').isVisible(), 'Pose and hand controls open in a separate modal');
  assert.ok(await page.locator('#motionWalk').isVisible());
  assert.ok(await page.locator('#handFingerSliders').isVisible());
  const posePanelState = await page.locator('#poseModal').evaluate(panel => ({
    role: panel.getAttribute('role'),
    ariaModal: panel.getAttribute('aria-modal'),
    hidden: panel.hidden,
    left: panel.getBoundingClientRect().left
  }));
  assert.equal(posePanelState.role, 'dialog');
  assert.equal(posePanelState.ariaModal, 'false');
  assert.equal(posePanelState.hidden, false, 'Pose drawer is visible and interactive');
  assert.ok(posePanelState.left > 760, 'Pose controls share the side-drawer position');

  // Exercise actual pointer input inside the drawer, not only DOM visibility.
  await page.locator('#motionWave').click();
  await page.waitForFunction(() => window.__FABRIC_APP__.joints.pose.rightShoulder > 0.5,
    null, {timeout: 5000});
  await page.locator('.hand-controls > summary').click();
  assert.equal(await page.locator('.hand-controls').evaluate(details => details.open), false,
    'Hand articulation disclosure receives mouse clicks');
  await page.locator('.hand-controls > summary').click();
  assert.equal(await page.locator('.hand-controls').evaluate(details => details.open), true,
    'Hand articulation disclosure can be reopened');
  await page.locator('#handSide').selectOption('left');
  await page.locator('#handGesture').selectOption('fist');
  await page.locator('#applyHandGesture').click();
  assert.equal(await page.evaluate(() => window.__FABRIC_APP__.handMotion.snapshot('left').gesture),
    'fist', 'Hand gesture button receives mouse clicks and updates the hand rig');
  assert.match(await page.locator('#fabricStatus').textContent(), /Fist gesture applied/);
  await page.locator('#poseReset').click();
  assert.equal(await page.evaluate(() => window.__FABRIC_APP__.handMotion.snapshot('left').gesture),
    'relaxed', 'Pose reset button also receives mouse clicks');
  await page.locator('[data-dialog-close="poseModal"]').click();

  await page.locator('#materials').click();
  assert.ok(await page.locator('#materialPanel').isVisible(), 'Materials control should open the panel');
  assert.ok(await page.locator('#regionalSkin').isVisible(), 'Regional skin controls are available in the materials panel');
  assert.ok(await page.locator('#regionalSkin').evaluate(details => details.open), 'Regional controls should be expanded by default');
  assert.equal(await page.locator('#skinNipples').evaluate(input => input.labels.length), 1, 'Regional slider keeps its associated accessible label');
  await page.locator('#skinNipples').evaluate(input => {
    input.value = '1.5';
    input.dispatchEvent(new Event('input', {bubbles: true}));
  });
  assert.equal(await page.locator('#skinNipplesValue').textContent(), '1.50', 'Regional skin slider readout follows its value');
  await page.locator('#skinNipples').evaluate(input => {
    input.value = '1';
    input.dispatchEvent(new Event('input', {bubbles: true}));
  });

  await page.selectOption('#skirtCut', 'aLine');
  await page.selectOption('#skirtMaterial', 'satin');
  for (const [id, value] of [['wind', '82'], ['denier', '38'], ['elasticity', '78']]) {
    await page.locator('#' + id).evaluate((input, nextValue) => {
      input.value = nextValue;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    }, value);
  }
  await page.locator('#repair').click();
  await page.locator('#resetFabric').click();
  await page.waitForTimeout(250);

  assert.equal(await page.locator('#skirtCut').inputValue(), 'aLine');
  assert.equal(await page.locator('#skirtMaterial').inputValue(), 'satin');
  assert.ok(await page.locator('#fabricStatus').textContent());
  assert.equal(await page.locator('#skinFirmnessValue').textContent(), '20', 'Skin firmness readout should follow the slider');
  assert.equal(await page.evaluate(() => window.__FABRIC_APP__.softSkin.metrics.firmness), 20,
    'Skin firmness slider should reach the soft skin');
  assert.equal(await page.evaluate(() => window.__FABRIC_APP__.softSkin.metrics.elasticityMultiplier), 1.5,
    'Global elasticity persists while other dialogs and the fabric panel are used');

  // Soft-body skin: a real pointer press and drag on the bare torso, then recovery.
  await page.locator('#skirtToggle').click();
  const skinProbe = await page.evaluate(() => {
    const app = window.__FABRIC_APP__;
    const mesh = app.body.bodyMesh;
    const position = mesh.geometry.getAttribute('position');
    let front = 0;
    for (let i = 1; i < position.count; i++) if (position.getY(i) > position.getY(front)) front = i;
    const rect = app.renderer.domElement.getBoundingClientRect();
    const projected = new app.camera.position.constructor().fromBufferAttribute(position, front)
      .applyMatrix4(mesh.matrixWorld).project(app.camera);
    return {
      index: front,
      x: rect.left + (projected.x + 1) / 2 * rect.width,
      y: rect.top + (1 - projected.y) / 2 * rect.height
    };
  });
  await page.mouse.move(skinProbe.x, skinProbe.y);
  await page.mouse.down();
  await page.waitForTimeout(500);
  // Depth is read before the drag: the drag moves the dent away from this vertex.
  const skinDepth = await page.evaluate(index => window.__FABRIC_APP__.softSkin.depthAt(window.__FABRIC_APP__.body.bodyMesh, index),
    skinProbe.index);
  await page.mouse.move(skinProbe.x + 30, skinProbe.y, {steps: 4});
  await page.waitForTimeout(400);
  const skinPressed = await page.evaluate(() => ({...window.__FABRIC_APP__.softSkin.metrics}));
  const skinStatus = await page.locator('#fabricStatus').textContent();
  await page.mouse.up();
  // Software WebGL runs below real time and the solver only advances per frame.
  await page.waitForFunction(() => window.__FABRIC_APP__.softSkin.metrics.awakeVertexCount === 0, null, {timeout: 30000});
  const skinReleased = await page.evaluate(index => window.__FABRIC_APP__.softSkin.depthAt(window.__FABRIC_APP__.body.bodyMesh, index),
    skinProbe.index);
  assert.equal(skinPressed.pressCount, 1, 'Pressing the bare skin should start one skin press');
  assert.match(skinStatus, /Skin pressed/, 'Pressing the skin should explain the interaction');
  assert.ok(skinPressed.maxDisplacement > 0.001, 'A skin press should dent the fitting surface');
  assert.ok(skinPressed.maxDisplacement < 0.08, 'A skin dent should stay within the tissue limits');
  assert.ok(skinDepth > 0.001, 'The pressed torso vertex should be pushed inward');
  assert.ok(skinPressed.awakeVertexCount > 10, 'A skin press should wake the tissue around it');
  assert.ok(Math.abs(skinReleased) < 1e-4, 'Released skin should return to the fitting shape and go back to sleep');
  for (const [id, value] of [['skinFirmness', '55']]) {
    await page.locator('#' + id).evaluate((input, nextValue) => {
      input.value = nextValue;
      input.dispatchEvent(new Event('input', {bubbles: true}));
    }, value);
  }
  await page.locator('#skirtToggle').click();

  const viewShots = await page.evaluate(() => {
    const app = window.__FABRIC_APP__;
    app.renderer.setAnimationLoop(null);
    app.bodyGroup.updateMatrixWorld(true);
    const bounds = new (app.camera.position.constructor)();
    app.body.bodyMesh.geometry.computeBoundingBox();
    const box = new app.body.bodyMesh.geometry.boundingBox.constructor();
    for (const mesh of app.body.meshes) {
      mesh.geometry.computeBoundingBox();
      box.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld));
    }
    box.getCenter(bounds);
    const views = {
      front: [0, 1, 0],
      rear: [0, -1, 0],
      side: [1, 0, 0],
      threeQuarter: [0.70710678, 0.70710678, 0]
    };
    const images = {};
    for (const [name, direction] of Object.entries(views)) {
      app.camera.up.set(0, 0, 1);
      app.camera.position.set(
        bounds.x + direction[0] * 12,
        bounds.y + direction[1] * 12,
        bounds.z + direction[2] * 12
      );
      app.camera.lookAt(bounds);
      app.camera.updateProjectionMatrix();
      app.controls.target.copy(bounds);
      app.controls.update();
      app.renderer.render(app.scene, app.camera);
      images[name] = app.renderer.domElement.toDataURL('image/png');
    }
    return images;
  });
  for (const [name, dataUrl] of Object.entries(viewShots)) {
    assert.ok(dataUrl.startsWith('data:image/png;base64,'), name + ' view should export a PNG data URL');
    fs.writeFileSync(path.join(outputDir, 'fabric-body-' + name + '.png'),
      Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
  }
  const screenshot = path.join(outputDir, 'fabric-lab.png');
  fs.copyFileSync(path.join(outputDir, 'fabric-body-front.png'), screenshot);

  // Exercise the body-shape editor against the real measured body scene.
  await page.locator('#materials').click();
  assert.ok(await page.locator('#materialPanel').isVisible(), 'Body shape editor opens with the material panel');
  await page.locator('#bodyShapeControls > summary').click();
  assert.equal(await page.locator('#bodyParameterControls input').count(), 16,
    'All body region parameters should be exposed as controls');
  const measureThighSectionWidth = () => page.evaluate(() => {
    const mesh = window.__FABRIC_APP__.body.legMeshes.find(item =>
      item.geometry.userData.bodySurface.side === 1);
    const geometry = mesh.geometry;
    const info = geometry.userData.bodySurface;
    const position = geometry.getAttribute('position');
    const columns = info.angularSegments + 1;
    let selectedRow = 0, bestError = Infinity;
    for (let row = 0; row <= info.verticalRows; row++) {
      let centerZ = 0;
      for (let column = 0; column < info.angularSegments; column++) {
        centerZ += position.getZ(row * columns + column);
      }
      centerZ /= info.angularSegments;
      const error = Math.abs(centerZ + 4 - 2.5);
      if (error < bestError) { bestError = error; selectedRow = row; }
    }
    let minX = Infinity, maxX = -Infinity;
    for (let column = 0; column < info.angularSegments; column++) {
      const x = position.getX(selectedRow * columns + column);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
    }
    return maxX - minX;
  });
  const referenceThighWidth = await measureThighSectionWidth();
  const thighControl = page.locator('[aria-label="Thigh width percentage"]');
  await thighControl.evaluate(input => {
    input.value = '110';
    input.dispatchEvent(new Event('input', {bubbles: true}));
  });
  assert.equal(await page.locator('#bodyParameterStatus').textContent(),
    'Unapplied changes · select Apply & rebuild.');
  const [shapeDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#bodyParametersExport').click()
  ]);
  assert.equal(shapeDownload.suggestedFilename(), 'cloth-form-body-shape.json');
  const shapePath = await shapeDownload.path();
  assert.ok(shapePath && fs.existsSync(shapePath), 'Body shape preset should be downloaded');
  const exportedShape = JSON.parse(fs.readFileSync(shapePath, 'utf8'));
  assert.equal(exportedShape.schema, 'body-parameters-v1');
  assert.equal(exportedShape.values.thighWidth, 1.1,
    'Shape export must preserve the current slider draft, including unapplied edits');

  await page.locator('#bodyParametersImport').setInputFiles({
    name: 'unsupported-body-shape.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      schema: 'body-parameters-v0', values: {thighWidth: 1.2}
    }))
  });
  await page.waitForFunction(() => document.querySelector('#bodyParameterStatus')
    .textContent.includes('Unsupported body parameter schema'));
  assert.equal(await page.evaluate(() => window.__FABRIC_APP__.bodyParameters.thighWidth), 1,
    'An unsupported shape preset must not alter the active body');

  await page.locator('#bodyParametersImport').setInputFiles(shapePath);
  await page.waitForFunction(() => window.__FABRIC_APP_READY__ === true
    && window.__FABRIC_APP__?.bodyParameters?.thighWidth === 1.1,
  null, {timeout: 60000});
  const importedShape = await page.evaluate(() => ({
    parameters: {...window.__FABRIC_APP__.bodyParameters},
    startupFailed: window.__FABRIC_STARTUP__.failed
  }));
  assert.equal(importedShape.startupFailed, null, 'Imported body shape should rebuild without startup errors');
  assert.equal(importedShape.parameters.thighWidth, 1.1,
    'The imported shape should be active after rebuilding the studio');
  const parameterizedThighWidth = await measureThighSectionWidth();
  const thighWidthRatio = parameterizedThighWidth / referenceThighWidth;
  assert.ok(thighWidthRatio > 1.08 && thighWidthRatio < 1.12,
    'The imported thigh-width control must change the generated thigh mesh by 10%; got ratio ' + thighWidthRatio);
  assert.equal(importedShape.parameters.abdomenDepth, 1,
    'Parameters omitted from an imported preset should retain reference defaults');

  if (errors.length) {
    throw new Error(errors.join('\n'));
  }
  fs.writeFileSync(path.join(outputDir, 'fabric-lab-browser-info.json'), JSON.stringify({
    page: '/',
    timestamp: new Date().toISOString(),
    metrics,
    startup,
    interactions: ['cut', 'material', 'wind', 'denier', 'elasticity', 'skinFirmness', 'skinPress', 'repair', 'reset'],
    softSkin: {pressed: skinPressed, releasedDepth: skinReleased, pressedDepth: skinDepth},
    bodyViews: Object.keys(viewShots),
    bodyValidation: {
      finitePositions: metrics.nonFinitePositions === 0,
      finiteNormals: metrics.nonFiniteNormals === 0,
      nonDegenerateBounds: metrics.bodyBounds.size.every(value => value > 0)
    },
    browserErrors: errors
  }, null, 2) + '\n');

  console.log('Fabric Lab browser smoke test passed.');
  console.log(JSON.stringify(metrics, null, 2));
  console.log('Screenshot: ' + path.relative(root, screenshot));
} catch (error) {
  exitCode = 1;
  console.error(error?.stack || String(error));
  if (errors.length) console.error(errors.join('\n'));
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
process.exitCode = exitCode;
