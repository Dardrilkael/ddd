#!/usr/bin/env node
/**
 * Local static server for the studio. Serves the project root so index.html,
 * styles.css and the ES modules under src/ load over HTTP.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const port = Number(option('--port', process.env.PORT || 8080));
// Bind all network interfaces so other devices on the same LAN can connect.
// Pass --host 127.0.0.1 to restrict access to this computer only.
const host = option('--host', '0.0.0.0');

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
    response.writeHead(200, { 'content-type': mime[path.extname(actual)] || 'application/octet-stream' });
    response.end(data);
  });
});

server.listen(port, host, () => {
  console.log('Cloth & Form Studio listening on ' + host + ':' + port + '/');
  console.log('On this PC, open http://localhost:' + port + '/');
  console.log('On another LAN device, open http://<this-PC-LAN-IPv4>:' + port + '/');
  console.log('Use ipconfig to find this PC LAN IPv4 address.');
  console.log('Only expose this development server on a trusted network. Press Ctrl+C to stop.');
});