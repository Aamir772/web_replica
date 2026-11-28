'use strict';

process.env.NODE_ENV = 'test';
process.env.ALLOW_TEST_HOSTS = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const app = require('../app');

test('server starts and serves the UI, health and API routes', async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Site Archive Studio/);
    const health = await fetch(base + '/health');
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
    const jobs = await fetch(base + '/api/jobs');
    assert.equal(jobs.status, 200);
    assert.ok(Array.isArray(await jobs.json()));
    const invalid = await fetch(base + '/api/jobs/not-a-job');
    assert.equal(invalid.status, 400);
    const traversal = await fetch(base + '/api/archives/..%2F..%2Fapp.js');
    assert.equal(traversal.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
