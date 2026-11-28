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
const { validateZip } = require('../lib/crawler/archive-validator');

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

test('adaptive browser crawl captures multiple pages and validates the archive', async () => {
  const site = await startServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/robots.txt') return send(response, 200, 'text/plain', 'User-agent: *\nAllow: /\nSitemap: /sitemap.xml\n');
    if (pathname === '/sitemap.xml') return send(response, 200, 'application/xml', '<?xml version="1.0"?><urlset><url><loc>/page2</loc></url></urlset>');
    if (pathname === '/') return send(response, 200, 'text/html', '<html><head><title>Home</title></head><body><div id="app"></div><script>document.querySelector("#app").innerHTML="<a href=/page2>Page 2</a><img src=/hero.png>";</script></body></html>');
    if (pathname === '/page2') return send(response, 200, 'text/html', '<html><body><h1>Page 2</h1><img src="/hero.png"></body></html>');
    if (pathname === '/hero.png') return send(response, 200, 'image/png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
    return send(response, 404, 'text/plain', 'missing');
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-adaptive-'));
  const store = new JobStore(root);
  const manager = new CrawlManager(store);
  let archiveName = null;
  try {
    const completion = waitForCompletion(manager);
    const job = await manager.start({
      website: site.url,
      ownerClientId: 'test-client',
      config: { adaptive: true, maxDepth: 2, maxPages: 10, maxAssets: 20, rateLimitMs: 0, concurrency: 2, retries: 0, robots: 'respect', browserRendering: true, captureScreenshots: true, jobTimeoutMs: 60000 }
    });
    const terminal = await completion;
    assert.equal(terminal.status, 'completed');
    const saved = store.read(job.id);
    assert.ok(saved.counters.pagesDone >= 2, 'expected multiple pages');
    assert.ok(saved.counters.renderedPages >= 1, 'expected rendered page');
    assert.ok(saved.counters.assetsDone >= 1, 'expected asset');
    archiveName = saved.archiveFile;
    const zipPath = path.join(__dirname, '..', 'public', 'sites', archiveName);
    const zip = await validateZip(zipPath);
    assert.equal(zip.ok, true);
    const fidelity = JSON.parse(fs.readFileSync(store.filePath(job.id, 'fidelity-report.json'), 'utf8'));
    assert.ok(fidelity.fidelityScore >= 50);
    assert.equal(fidelity.summary.zipValidation.ok, true);
  } finally {
    await new Promise((resolve) => site.server.close(resolve));
    if (archiveName) fs.rmSync(path.join(__dirname, '..', 'public', 'sites', archiveName), { force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('adaptive analysis produces a site profile', async () => {
  const site = await startServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname === '/robots.txt') return send(response, 200, 'text/plain', 'User-agent: *\nAllow: /\n');
    if (pathname === '/') return send(response, 200, 'text/html', '<html><head><script src="/app.js"></script></head><body><div id="root"></div></body></html>');
    return send(response, 404, 'text/plain', 'missing');
  });
  const store = new (require('../lib/crawler/job-store').JobStore)(fs.mkdtempSync(path.join(os.tmpdir(), 'sas-profile-')));
  const manager = new (require('../lib/crawler/crawl-manager').CrawlManager)(store);
  try {
    const analysis = await manager.analyze({ website: site.url, config: { adaptive: true } });
    assert.ok(analysis.profile);
    assert.equal(typeof analysis.profile.siteType, 'string');
    assert.equal(typeof analysis.profile.framework, 'string');
    assert.equal(typeof analysis.recommendedConfig.browserRendering, 'boolean');
    assert.ok(analysis.recommendedConfig.maxPages > 0);
  } finally {
    await new Promise((resolve) => site.server.close(resolve));
  }
});
