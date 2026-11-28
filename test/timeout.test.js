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

function waitForCompletion(manager, jobId, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error('Timed out waiting for job completion.'));
    }, timeout);
    const unsubscribe = manager.addListener((event, payload) => {
      if (event === 'job:complete' && payload.jobId === jobId) {
        clearTimeout(timer);
        unsubscribe();
        resolve(payload);
      }
    });
  });
}

test('slow resources time out and are recorded as failures', async () => {
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/robots.txt') {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end('');
      return;
    }
    if (pathname === '/') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<html><body><img src="/slow.png"></body></html>');
      return;
    }
    setTimeout(() => {
      response.writeHead(200, { 'content-type': 'image/png' });
      response.end('late');
    }, 1500);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-timeout-'));
  const store = new JobStore(root);
  const manager = new CrawlManager(store);
  let archiveName = null;
  try {
    const job = await manager.start({
      website: base,
      ownerClientId: 'test-client',
      config: { maxDepth: 0, maxPages: 1, maxAssets: 5, pageTimeoutMs: 1000, rateLimitMs: 0, retries: 0, robots: 'respect', browserRendering: false, jobTimeoutMs: 20000 }
    });
    const completion = await waitForCompletion(manager, job.id);
    const saved = store.read(job.id);
    assert.equal(saved.counters.pagesDone, 1);
    assert.equal(saved.counters.assetsFailed, 1);
    assert.equal(saved.counters.assetsDone, 0);
    assert.equal(completion.status, 'completed_with_warnings');
    const failures = JSON.parse(fs.readFileSync(store.filePath(job.id, 'failed-resources.json'), 'utf8'));
    assert.ok(failures[0].error.match(/timed out|aborted/i));
    archiveName = saved.archiveFile;
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (archiveName) fs.rmSync(path.join(__dirname, '..', 'public', 'sites', archiveName), { force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the browser renderer degrades gracefully when Playwright is unavailable', async () => {
  const { BrowserRenderer } = require('../lib/crawler/browser-renderer');
  const renderer = new BrowserRenderer(1000);
  const result = await renderer.render('https://example.invalid/', { scope: { isInScope: () => true } });
  if (!result.available) assert.ok(result.reason && result.reason.length > 0);
  else assert.ok(typeof result.html === 'string');
  await renderer.close();
});
