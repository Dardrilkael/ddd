#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mime = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8']
]);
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
  fs.readFile(target, (error, data) => {
    if (error) {
      response.writeHead(404).end('Not found');
      return;
    }
    response.writeHead(200, {'content-type': mime.get(path.extname(target)) || 'application/octet-stream'});
    response.end(data);
  });
});

let browser;
try {
  const {chromium} = await import('playwright');
  const hardware = process.argv.includes('--hardware');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch(hardware ? {
    // Visible system Edge, using the installed Windows GPU driver (no SwiftShader).
    channel: 'msedge',
    headless: false,
    args: ['--enable-webgl', '--ignore-gpu-blocklist']
  } : {
    // Deterministic software WebGL for CI.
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
  const page = await browser.newPage({
    viewport: hardware ? {width: 1280, height: 900} : {width: 320, height: 320},
    deviceScaleFactor: 1
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('requestfailed', request => errors.push(
    'REQUEST FAILED: ' + request.url() + ' :: ' + request.failure()?.errorText
  ));
  const requireBody = process.argv.includes('--require-body');
  const hasBodyData = fs.existsSync(path.join(root, 'body-surface-data.json'));
  if (requireBody && !hasBodyData) {
    throw new Error('Missing root body-surface-data.json. Keep this local payload in the project root.');
  }
  const query = new URLSearchParams();
  if (requireBody) query.set('requireBody', '1');
  if (hasBodyData) query.set('hasBodyData', '1');
  const queryString = query.size ? '?' + query.toString() : '';
  await page.goto('http://127.0.0.1:' + server.address().port
    + '/tools/gpu-pose-smoke.html' + queryString, {
    waitUntil: 'load',
    timeout: 45000
  });
  await page.waitForFunction(() =>
    Boolean(window.__GPU_POSE_SMOKE__ || window.__GPU_POSE_FAILURE__), null, {timeout: 30000});
  const pageResult = await page.evaluate(() => ({
    smoke: window.__GPU_POSE_SMOKE__ ?? null,
    failure: window.__GPU_POSE_FAILURE__ ?? null
  }));
  assert.equal(pageResult.failure, null, 'GPU browser setup failed: ' + pageResult.failure);
  const result = pageResult.smoke;
  assert.ok(result, 'GPU browser setup did not produce diagnostics');
  console.log('GPU pose diagnostics:', JSON.stringify(result));
  assert.ok(result.sourceCount >= 3, 'joint posing must include the torso and limb meshes');
  if (requireBody) {
    assert.equal(result.bodyDataLoaded, true, 'real body-surface-data.json must be loaded');
  }
  assert.equal(result.gpuError, null,
    'real GPU pose diverged from CPU and triggered fallback: ' + JSON.stringify(result.gpuError));
  assert.equal(result.usingGpu, true,
    'GPU pose must remain active; automatic CPU fallback detected: ' + JSON.stringify(result.gpuError));
  assert.equal(result.sourceVisible.length, result.sourceCount);
  assert.ok(result.sourceVisible.every(visible => !visible),
    'CPU source meshes should be hidden while posed copies are drawn');
  assert.equal(result.gpuVisible.length, result.sourceCount);
  assert.equal(result.gpuNames.length, result.sourceCount);
  assert.deepEqual(result.gpuVisible, result.shownAtRest,
    'each GPU replacement mesh must be visible exactly when its source was');
  assert.ok(result.bodyReport.tied > 0, 'the fixture must exercise the bridge tie pass');
  assert.equal(result.cpuVisible.length, result.sourceCount);
  assert.ok(result.cpuVisible.every(visible => !visible),
    'CPU posed copies should be hidden while GPU posing is active');
  assert.ok(result.materialCount > 0, 'WebGL must compile the GPU skin material');
  assert.equal(result.glError, 0, 'WebGL must render without a GL error');
  assert.ok(result.foregroundPixels > 300, 'the GPU joint-pose meshes must draw visible pixels');
  assert.ok(result.comparison
      && result.comparison.worst < 0.002 && result.comparison.mean < 0.0002,
    'GPU joint positions must match the CPU reference: ' + JSON.stringify(result.comparison));
  if (hardware) {
    const rendererName = result.webgl?.unmaskedRenderer ?? '';
    assert.ok(rendererName, 'Edge must expose the actual WebGL renderer for hardware verification');
    assert.ok(!/swiftshader|llvmpipe|software rasterizer/i.test(rendererName),
      'Hardware test must use the GPU, not a software renderer: ' + rendererName);
  }
  assert.deepEqual(errors, [], 'GPU shader compilation and rendering must not log browser errors');
  console.log('GPU skinning WebGL render passed:', JSON.stringify(result));
} catch (error) {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
