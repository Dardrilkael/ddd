#!/usr/bin/env node
/**
 * Render front/rear/side/three-quarter overlays of the procedural upper body
 * and the GLB reference in the same approximately 43-degree A-pose.
 *
 * Output: render-output/shoulder-reference/*.png
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const htmlPath = path.join(root, 'tools', 'shoulder-compare.html');
if (!fs.existsSync(htmlPath)) throw new Error('Missing tools/shoulder-compare.html');

const outputDir = path.join(root, 'render-output', 'shoulder-reference');
fs.mkdirSync(outputDir, {recursive: true});
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.png': 'image/png',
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
      response.writeHead(404).end('Not found: ' + pathname);
      return;
    }
    response.writeHead(200, {'content-type': mime[path.extname(actual)] || 'application/octet-stream'});
    response.end(data);
  });
});

let browser;
const errors = [];
const consoleErrors = [];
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
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('requestfailed', request => errors.push(
    'REQUEST FAILED: ' + request.url() + ' :: ' + request.failure()?.errorText
  ));
  const response = await page.goto(
    'http://127.0.0.1:' + server.address().port + '/tools/shoulder-compare.html',
    {waitUntil: 'domcontentloaded', timeout: 45000}
  );
  if (!response || response.status() >= 400) throw new Error('Shoulder comparison page did not load.');
  try {
    await page.waitForFunction(() => window.__SHOULDER_COMPARE_READY__ === true, null, {timeout: 45000});
  } catch (error) {
    const diagnostics = {
      pageErrors: errors,
      consoleErrors,
      url: page.url(),
      title: await page.title().catch(() => null),
      ready: await page.evaluate(() => window.__SHOULDER_COMPARE_READY__ ?? false).catch(() => false)
    };
    throw new Error('Shoulder comparison page failed to initialize: '
      + JSON.stringify(diagnostics) + '\\n' + (error?.stack || String(error)));
  }
  const info = await page.evaluate(() => window.__SHOULDER_COMPARE_INFO__);
  if (!info || info.sourceVertices < 1000 || info.generatedVertices < 1000) {
    throw new Error('Shoulder comparison did not load both reference and generated surfaces: '
      + JSON.stringify(info));
  }

  const views = ['front', 'rear', 'side', 'threeQuarter'];
  for (const view of views) {
    await page.evaluate(name => window.setShoulderView(name), view);
    await page.waitForTimeout(120);
    const screenshot = path.join(outputDir, 'shoulder-' + view + '.png');
    await page.screenshot({path: screenshot});
    console.log('Wrote ' + path.relative(root, screenshot));
  }
  if (errors.length) throw new Error(errors.join('\\n'));
  fs.writeFileSync(path.join(outputDir, 'comparison-info.json'), JSON.stringify({
    ...info,
    views,
    overlays: {
      generated: 'warm solid surface',
      reference: 'blue wireframe',
      alignedPose: '43-degree arm abduction',
      coordinateMapping: 'GLB (+Y up, +Z front, +X left) -> DDD (+Z up, +Y front, -X left)'
    },
    browserErrors: errors,
    consoleErrors
  }, null, 2) + '\\n');
  console.log('GLB shoulder comparison renders completed.');
  console.log(JSON.stringify(info, null, 2));
} catch (error) {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
