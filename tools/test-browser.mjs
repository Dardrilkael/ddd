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
  await page.waitForFunction(() => window.__FABRIC_APP_READY__ === true, null, {timeout: 45000});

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

  assert.ok(await page.locator('#materialPanel').isHidden(), 'Material panel should start closed');
  await page.locator('#materials').click();
  assert.ok(await page.locator('#materialPanel').isVisible(), 'Materials control should open the panel');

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

  if (errors.length) {
    throw new Error(errors.join('\n'));
  }
  fs.writeFileSync(path.join(outputDir, 'fabric-lab-browser-info.json'), JSON.stringify({
    page: '/',
    timestamp: new Date().toISOString(),
    metrics,
    interactions: ['cut', 'material', 'wind', 'denier', 'elasticity', 'repair', 'reset'],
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
