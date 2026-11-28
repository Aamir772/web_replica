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

test('preview serves archived files and blocks traversal', async () => {
  const store = new JobStore();
  const job = store.create({}, 'https://example.com/');
  fs.mkdirSync(store.filesPath(job.id, 'pages'), { recursive: true });
  fs.writeFileSync(store.filesPath(job.id, 'pages', 'index.html'), '<h1>preview</h1>');
  const app = require('../app');
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const preview = await fetch(base + '/preview/' + job.id);
    assert.equal(preview.status, 200);
    assert.match(await preview.text(), /preview/);
    const file = await fetch(base + '/preview/' + job.id + '/pages/index.html');
    assert.equal(file.status, 200);
    const traversal = await fetch(base + '/preview/' + job.id + '/../../package.json');
    assert.ok([400, 404].includes(traversal.status));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    try { fs.rmSync(store.resolve(job.id), { recursive: true, force: true }); } catch (error) { /* Best-effort cleanup. */ }
  }
});
