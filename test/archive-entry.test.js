'use strict';

process.env.NODE_ENV = 'test';
process.env.ALLOW_TEST_HOSTS = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const yauzl = require('yauzl');
const { JobStore } = require('../lib/crawler/job-store');
const { CrawlManager } = require('../lib/crawler/crawl-manager');
const { validateZip, validateEntryPoint } = require('../lib/crawler/archive-validator');

function waitForCompletion(manager, jobId, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { unsubscribe(); reject(new Error('Timed out.')); }, timeout);
    const unsubscribe = manager.addListener((event, payload) => {
      if (event !== 'job:complete' && event !== 'job:error') return;
      if (jobId && payload.jobId !== jobId) return;
      clearTimeout(timer); unsubscribe(); resolve(payload);
    });
  });
}

function startServer(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: 'http://127.0.0.1:' + server.address().port })));
}

function send(response, status, contentType, body) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  response.writeHead(status, { 'content-type': contentType, 'content-length': payload.length });
  response.end(payload);
}

function readZipEntry(zipPath, name) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (error, zipfile) => {
      if (error) return reject(error);
      zipfile.on('entry', (entry) => {
        if (entry.fileName === name) {
          zipfile.openReadStream(entry, (streamError, stream) => {
            if (streamError) return reject(streamError);
            const chunks = [];
            stream.on('data', (chunk) => chunks.push(chunk));
            stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
            stream.on('error', reject);
          });
        } else {
          zipfile.readEntry();
        }
      });
      zipfile.on('end', () => reject(new Error('Entry not found: ' + name)));
      zipfile.on('error', reject);
      zipfile.readEntry();
    });
  });
}

function readZipEntries(zipPath) {
  return new Promise((resolve, reject) => {
    const names = [];
    yauzl.open(zipPath, { lazyEntries: true }, (error, zipfile) => {
      if (error) return reject(error);
      zipfile.on('entry', (entry) => { names.push(entry.fileName); zipfile.readEntry(); });
      zipfile.on('end', () => resolve(names));
      zipfile.on('error', reject);
      zipfile.readEntry();
    });
  });
}

test('archive has a valid entry point and README references it', async () => {
  const site = await startServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/robots.txt') return send(response, 200, 'text/plain', 'User-agent: *\nAllow: /\n');
    if (pathname === '/') return send(response, 200, 'text/html', '<html><head><title>Home</title></head><body><h1>Home</h1><a href="/about">About</a></body></html>');
    if (pathname === '/about') return send(response, 200, 'text/html', '<html><body><h1>About</h1></body></html>');
    return send(response, 404, 'text/plain', 'missing');
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-entry-'));
  const store = new JobStore(root);
  const manager = new CrawlManager(store);
  try {
    const completion = waitForCompletion(manager);
    const job = await manager.start({ website: site.url, ownerClientId: 'test', config: { maxDepth: 2, maxPages: 10, maxAssets: 10, rateLimitMs: 0, concurrency: 2, retries: 0, robots: 'respect', browserRendering: false, jobTimeoutMs: 30000 } });
    await completion;
    const saved = store.read(job.id);
    const filesDirectory = store.filesPath(job.id);
    const entryValidation = validateEntryPoint(filesDirectory);
    assert.equal(entryValidation.ok, true);
    const entryHtml = fs.readFileSync(path.join(filesDirectory, 'index.html'), 'utf8');
    assert.match(entryHtml, /pages\/.+\.html/);
    assert.ok(fs.existsSync(path.join(filesDirectory, entryValidation.target)));
    const zipPath = path.join(__dirname, '..', 'public', 'sites', saved.archiveFile);
    const zip = await validateZip(zipPath);
    assert.equal(zip.ok, true);
    assert.equal(zip.entryPoint.ok, true);
    const entries = await readZipEntries(zipPath);
    assert.ok(entries.includes('files/index.html'));
    assert.ok(entries.includes('README.txt'));
    const readme = await readZipEntry(zipPath, 'README.txt');
    assert.match(readme, /files\/index\.html/);
  } finally {
    await new Promise((resolve) => site.server.close(resolve));
    const saved = store.read ? store.read : null;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
