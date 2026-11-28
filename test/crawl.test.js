'use strict';

process.env.NODE_ENV = 'test';
process.env.ALLOW_TEST_HOSTS = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { JobStore } = require('../lib/crawler/job-store');
const { CrawlManager } = require('../lib/crawler/crawl-manager');

const PIXEL = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function waitForCompletion(manager, jobId, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error('Timed out waiting for job completion.'));
    }, timeout);
    const unsubscribe = manager.addListener((event, payload) => {
      if (event !== 'job:complete' && event !== 'job:error') return;
      if (jobId && payload.jobId !== jobId) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(Object.assign({ status: 'failed' }, payload));
    });
  });
}

function startServer(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: 'http://127.0.0.1:' + server.address().port });
    });
  });
}

function send(response, status, contentType, body) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  response.writeHead(status, { 'content-type': contentType, 'content-length': payload.length });
  response.end(payload);
}

async function createSite() {
  return startServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/robots.txt') return send(response, 200, 'text/plain', 'User-agent: *\nDisallow: /private/\n');
    if (pathname === '/') {
      return send(response, 200, 'text/html', '<html><head><link rel="stylesheet" href="/style.css"></head><body><a href="/page2">Page 2</a><a href="/private/secret">Private</a><img src="/img/logo.png"><img src="/missing.png"></body></html>');
    }
    if (pathname === '/page2') return send(response, 200, 'text/html', '<html><body><h1>Page 2</h1><img srcset="/img/big.png 2x"></body></html>');
    if (pathname === '/style.css') return send(response, 200, 'text/css', 'body{background:url(/img/bg.png)} @import url("/extra.css");');
    if (pathname === '/extra.css') return send(response, 200, 'text/css', 'body{color:blue}');
    if (pathname.startsWith('/img/')) return send(response, 200, 'image/png', PIXEL);
    return send(response, 404, 'text/plain', 'not found');
  });
}

test('authorized local crawl produces inventory, reports and a real archive', async () => {
  const site = await createSite();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-crawl-'));
  const store = new JobStore(root);
  const manager = new CrawlManager(store);
  let archiveName = null;
  try {
    const completion = waitForCompletion(manager);
    const job = await manager.start({
      website: site.url,
      ownerClientId: 'test-client',
      config: { maxDepth: 2, maxPages: 20, maxAssets: 30, maxFileBytes: 1048576, rateLimitMs: 0, concurrency: 2, retries: 0, robots: 'respect', browserRendering: false, jobTimeoutMs: 30000 }
    });
    const complete = await completion;
    assert.equal(complete.jobId, job.id);
    const saved = store.read(job.id);
    assert.equal(saved.counters.pagesDone, 2);
    assert.ok(saved.counters.assetsDone >= 4);
    assert.equal(saved.counters.assetsFailed, 1);
    const completed = store.getCollection(job.id, 'completed');
    assert.equal(new Set(completed).size, completed.length);
    assert.ok(!completed.some((url) => url.includes('/private/')));
    const inventory = store.getCollection(job.id, 'inventory');
    assert.ok(inventory.some((entry) => entry.originalUrl.endsWith('/style.css') && entry.status === 'ok'));
    assert.ok(inventory.some((entry) => entry.originalUrl.endsWith('/missing.png') && entry.status === 'failed'));
    const manifest = store.getCollection(job.id, 'manifest');
    assert.ok(Object.keys(manifest).length >= 4);
    const report = JSON.parse(fs.readFileSync(store.filePath(job.id, 'crawl-report.json'), 'utf8'));
    assert.ok(report.limitations.length >= 5);
    assert.ok(report.missing.some((entry) => entry.url.endsWith('/missing.png')));
    archiveName = saved.archiveFile;
    const archive = path.join(__dirname, '..', 'public', 'sites', archiveName);
    assert.ok(fs.existsSync(archive));
    assert.equal(fs.readFileSync(archive).subarray(0, 2).toString(), 'PK');
  } finally {
    await new Promise((resolve) => site.server.close(resolve));
    if (archiveName) fs.rmSync(path.join(__dirname, '..', 'public', 'sites', archiveName), { force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('cancel and resume reuse completed work without duplicate downloads', async () => {
  const site = await startServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/robots.txt') return send(response, 200, 'text/plain', '');
    if (pathname === '/') return send(response, 200, 'text/html', '<html><body><a href="/a">A</a><a href="/b">B</a><a href="/c">C</a></body></html>');
    if (['/a', '/b', '/c'].includes(pathname)) return send(response, 200, 'text/html', '<html><body>' + pathname + '</body></html>');
    return send(response, 404, 'text/plain', 'missing');
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-resume-'));
  const store = new JobStore(root);
  const manager = new CrawlManager(store);
  const archiveNames = [];
  try {
    const firstCompletion = waitForCompletion(manager);
    const job = await manager.start({
      website: site.url,
      ownerClientId: 'test-client',
      config: { maxDepth: 1, maxPages: 4, maxAssets: 5, rateLimitMs: 0, concurrency: 1, retries: 0, robots: 'respect', browserRendering: false, jobTimeoutMs: 30000 }
    });
    const startedAt = Date.now();
    while (store.read(job.id).counters.pagesDone < 1 && Date.now() - startedAt < 2000) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    manager.stop(job.id, 'test cancel');
    const first = await firstCompletion;
    assert.equal(first.status, 'cancelled');
    if (first.archiveFile) archiveNames.push(first.archiveFile);
    const completedBefore = store.getCollection(job.id, 'completed').length;
    assert.ok(completedBefore >= 1);

    const secondCompletion = waitForCompletion(manager, job.id);
    await manager.resume(job.id);
    const second = await secondCompletion;
    if (second.archiveFile) archiveNames.push(second.archiveFile);
    const saved = store.read(job.id);
    assert.ok(['completed', 'completed_with_warnings'].includes(saved.status));
    assert.equal(saved.counters.pagesDone, 4);
    const completed = store.getCollection(job.id, 'completed');
    assert.equal(new Set(completed).size, completed.length);
  } finally {
    await new Promise((resolve) => site.server.close(resolve));
    for (const name of archiveNames) fs.rmSync(path.join(__dirname, '..', 'public', 'sites', name), { force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('strict robots mode fails clearly when robots.txt cannot be read', async () => {
  const site = await startServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/robots.txt') return send(response, 500, 'text/plain', 'robots unavailable');
    return send(response, 200, 'text/html', '<html><body>Allowed content</body></html>');
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-robots-strict-'));
  const store = new JobStore(root);
  const manager = new CrawlManager(store);
  try {
    const completion = waitForCompletion(manager);
    const job = await manager.start({
      website: site.url,
      ownerClientId: 'test-client',
      config: { maxDepth: 0, maxPages: 2, maxAssets: 2, rateLimitMs: 0, concurrency: 1, retries: 0, robots: 'strict', browserRendering: false, jobTimeoutMs: 20000 }
    });
    const terminal = await completion;
    assert.equal(terminal.status, 'failed');
    assert.match(terminal.error, /robots\.txt.*strict/i);
    const saved = store.read(job.id);
    assert.equal(saved.status, 'failed');
    assert.equal(saved.counters.pagesDone, 0);
    const robots = store.getCollection(job.id, 'robots');
    assert.ok(robots.error && /HTTP 500/i.test(robots.error));
  } finally {
    await new Promise((resolve) => site.server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('zero-file jobs are reported as failed without an archive', async () => {
  const site = await startServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/robots.txt') return send(response, 200, 'text/plain', '');
    return send(response, 404, 'text/plain', 'not found');
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-empty-job-'));
  const store = new JobStore(root);
  const manager = new CrawlManager(store);
  try {
    const completion = waitForCompletion(manager);
    const job = await manager.start({
      website: site.url,
      ownerClientId: 'test-client',
      config: { maxDepth: 0, maxPages: 2, maxAssets: 2, rateLimitMs: 0, concurrency: 1, retries: 0, robots: 'respect', browserRendering: false, jobTimeoutMs: 20000 }
    });
    const terminal = await completion;
    assert.equal(terminal.status, 'failed');
    assert.equal(terminal.archiveFile, null);
    assert.match(terminal.error, /No files were downloaded/i);
    const saved = store.read(job.id);
    assert.equal(saved.status, 'failed');
    assert.equal(saved.counters.pagesDone, 0);
    assert.equal(saved.counters.assetsDone, 0);
    assert.equal(saved.archiveFile, null);
    const report = JSON.parse(fs.readFileSync(store.filePath(job.id, 'crawl-report.json'), 'utf8'));
    assert.ok(report.notes.some((note) => /No files were downloaded/i.test(note)));
  } finally {
    await new Promise((resolve) => site.server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
