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
const { createSnapshot, listSnapshots, compareSnapshots } = require('../lib/crawler/snapshot-manager');
const { buildGraphFromJob, dependencySummary } = require('../lib/crawler/dependency-graph');

function waitForCompletion(manager, jobId, timeout = 60000) {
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

test('snapshot creation, listing and comparison work', async () => {
  const site = await startServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/robots.txt') return send(response, 200, 'text/plain', 'User-agent: *\nAllow: /\n');
    if (pathname === '/') return send(response, 200, 'text/html', '<html><body><a href="/about">About</a></body></html>');
    if (pathname === '/about') return send(response, 200, 'text/html', '<html><body><h1>About</h1></body></html>');
    return send(response, 404, 'text/plain', 'missing');
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-snapshot-'));
  const store = new JobStore(root);
  const manager = new CrawlManager(store);
  try {
    const completion = waitForCompletion(manager);
    const job = await manager.start({ website: site.url, ownerClientId: 'test', config: { maxDepth: 2, maxPages: 10, maxAssets: 10, rateLimitMs: 0, concurrency: 2, retries: 0, robots: 'respect', browserRendering: false, jobTimeoutMs: 30000 } });
    await completion;
    const first = createSnapshot(store, job.id, { label: 'first' });
    const second = createSnapshot(store, job.id, { label: 'second' });
    assert.equal(listSnapshots(store, job.id).length, 2);
    const comparison = compareSnapshots(store, job.id, first.id, second.id);
    assert.equal(comparison.addedPages.length, 0);
    assert.equal(comparison.removedPages.length, 0);
  } finally {
    await new Promise((resolve) => site.server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('dependency graph is persisted and summarized', async () => {
  const site = await startServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/robots.txt') return send(response, 200, 'text/plain', 'User-agent: *\nAllow: /\n');
    if (pathname === '/') return send(response, 200, 'text/html', '<html><head><link rel="stylesheet" href="/style.css"></head><body><a href="/about">About</a></body></html>');
    if (pathname === '/about') return send(response, 200, 'text/html', '<html><body><h1>About</h1></body></html>');
    if (pathname === '/style.css') return send(response, 200, 'text/css', 'body{color:red}');
    return send(response, 404, 'text/plain', 'missing');
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-graph-'));
  const store = new JobStore(root);
  const manager = new CrawlManager(store);
  try {
    const completion = waitForCompletion(manager);
    const job = await manager.start({ website: site.url, ownerClientId: 'test', config: { maxDepth: 2, maxPages: 10, maxAssets: 10, rateLimitMs: 0, concurrency: 2, retries: 0, robots: 'respect', browserRendering: false, jobTimeoutMs: 30000 } });
    await completion;
    const summary = dependencySummary(store, job.id);
    assert.ok(summary.nodeCount >= 2);
    assert.ok(summary.edgeCount >= 1);
  } finally {
    await new Promise((resolve) => site.server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('incremental update creates a snapshot without corrupting the archive', async () => {
  const site = await startServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/robots.txt') return send(response, 200, 'text/plain', 'User-agent: *\nAllow: /\n');
    if (pathname === '/') return send(response, 200, 'text/html', '<html><body><a href="/about">About</a></body></html>');
    if (pathname === '/about') return send(response, 200, 'text/html', '<html><body><h1>About</h1></body></html>');
    return send(response, 404, 'text/plain', 'missing');
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-incremental-'));
  const store = new JobStore(root);
  const manager = new CrawlManager(store);
  try {
    const completion = waitForCompletion(manager);
    const job = await manager.start({ website: site.url, ownerClientId: 'test', config: { maxDepth: 2, maxPages: 10, maxAssets: 10, rateLimitMs: 0, concurrency: 2, retries: 0, robots: 'respect', browserRendering: false, jobTimeoutMs: 30000 } });
    await completion;
    const beforeArchive = store.read(job.id).archiveFile;
    const { incrementalUpdate } = require('../lib/crawler/snapshot-manager');
    const result = await incrementalUpdate(store, manager, job.id, {});
    assert.ok(result.before);
    assert.ok(result.after);
    assert.ok(store.read(job.id).archiveFile);
    assert.notEqual(store.read(job.id).archiveFile, null);
  } finally {
    await new Promise((resolve) => site.server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
