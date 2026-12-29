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
  const page = await browser.newPage({viewport: {width: 320, height: 320}, deviceScaleFactor: 1});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('requestfailed', request => errors.push(
    'REQUEST FAILED: ' + request.url() + ' :: ' + request.failure()?.errorText
  ));
  await page.goto('http://127.0.0.1:' + server.address().port + '/tools/gpu-pose-smoke.html', {
    waitUntil: 'load',
    timeout: 45000
  });
  await page.waitForFunction(() => Boolean(window.__GPU_POSE_SMOKE__), null, {timeout: 30000});
  const result = await page.evaluate(() => window.__GPU_POSE_SMOKE__);
  assert.deepEqual(result.sourceVisible, [false, false, false],
    'CPU source torso and legs should be hidden while GPU replacements are drawn');
  assert.deepEqual(result.gpuVisible, [true, true, true],
    'GPU replacements for the torso and both legs must all be visible');
  assert.equal(result.gpuNames.length, 3);
  assert.ok(result.materialCount > 0, 'WebGL must compile the GPU skin material');
  assert.equal(result.glError, 0, 'WebGL must render without a GL error');
  assert.ok(result.foregroundPixels > 300, 'the GPU joint-pose meshes must draw visible pixels');
  assert.ok(result.comparison.worst < 0.002 && result.comparison.mean < 0.0002,
    'GPU joint positions must match the CPU reference: ' + JSON.stringify(result.comparison));
  assert.deepEqual(errors, [], 'GPU shader compilation and rendering must not log browser errors');
  console.log('GPU skinning WebGL render passed:', JSON.stringify(result));
} catch (error) {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
