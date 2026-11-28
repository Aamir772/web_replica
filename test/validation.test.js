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

function waitForCompletion(manager, jobId, timeout = 30000) {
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
      resolve(payload);
    });
  });
}

function startServer(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, url: 'http://127.0.0.1:' + server.address().port }));
  });
}

function send(response, status, contentType, body) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  response.writeHead(status, { 'content-type': contentType, 'content-length': payload.length });
  response.end(payload);
}

test('validation engine produces a report with category scores', async () => {
  const site = await startServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/robots.txt') return send(response, 200, 'text/plain', 'User-agent: *\nAllow: /\n');
    if (pathname === '/') return send(response, 200, 'text/html', '<html><head><title>Home</title></head><body><h1>Home</h1><p>Hello world</p><a href="/about">About</a><img src="/pic.png"></body></html>');
    if (pathname === '/about') return send(response, 200, 'text/html', '<html><body><h1>About</h1><p>Details</p></body></html>');
    if (pathname === '/pic.png') return send(response, 200, 'image/png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
    return send(response, 404, 'text/plain', 'missing');
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-validation-'));
  const store = new JobStore(root);
  const manager = new CrawlManager(store);
  try {
    const completion = waitForCompletion(manager);
    const job = await manager.start({
      website: site.url,
      ownerClientId: 'test-client',
      config: { maxDepth: 2, maxPages: 10, maxAssets: 20, rateLimitMs: 0, concurrency: 2, retries: 0, robots: 'respect', browserRendering: false, jobTimeoutMs: 30000 }
    });
    await completion;
    const report = await manager.validate(job.id, { maxPages: 2, allowLocal: true });
    assert.ok(report.summary.overallScore >= 0 && report.summary.overallScore <= 100);
    assert.equal(typeof report.summary.categories.visual, 'number');
    assert.equal(typeof report.summary.categories.content, 'number');
    assert.equal(typeof report.summary.categories.assets, 'number');
    assert.equal(typeof report.summary.categories.links, 'number');
    assert.ok(Array.isArray(report.pageReports));
    assert.ok(report.pageReports.length >= 1);
    assert.ok(report.assets.localReferences >= 1);
    assert.ok(report.links.totalLinks >= 1);
    const savedJob = store.read(job.id);
    assert.equal(savedJob.validationScore, report.summary.overallScore);
    const validationPath = store.resolve(job.id, 'validation-report.json');
    assert.ok(fs.existsSync(validationPath));
  } finally {
    await new Promise((resolve) => site.server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
