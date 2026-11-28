'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

function startPreviewServer(filesDirectory, options = {}) {
  const root = path.resolve(filesDirectory);
  const server = http.createServer((request, response) => {
    const requested = decodeURIComponent((request.url || '/').split('?')[0]);
    const relative = requested === '/' ? 'pages/index.html' : requested.replace(/^\/+/, '');
    const target = path.resolve(root, relative);
    if (target !== root && !target.startsWith(root + path.sep)) {
      response.statusCode = 400;
      response.end('Invalid path.');
      return;
    }
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      const fallback = path.join(root, 'pages', 'index.html');
      if (fs.existsSync(fallback)) {
        response.setHeader('content-type', 'text/html; charset=utf-8');
        fs.createReadStream(fallback).pipe(response);
        return;
      }
      response.statusCode = 404;
      response.end('Not found.');
      return;
    }
    const ext = path.extname(target).toLowerCase();
    const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };
    response.setHeader('content-type', types[ext] || 'application/octet-stream');
    fs.createReadStream(target).pipe(response);
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, url: 'http://127.0.0.1:' + server.address().port, close: () => new Promise((done) => server.close(done)) });
    });
    server.on('error', reject);
  });
}

module.exports = { startPreviewServer };
