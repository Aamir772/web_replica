'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const { manager, store } = require('../lib/runtime');
const { ID_PATTERN, resolveJob } = require('../lib/crawler/job-store');
const { SITES_DIRECTORY } = require('../lib/crawler/archive-builder');
const { validateZip } = require('../lib/crawler/archive-validator');
const { generateFidelityReport } = require('../lib/crawler/fidelity-report');
const { validateJob } = require('../lib/validation/validation-manager');
const { createSnapshot, listSnapshots, compareSnapshots, incrementalUpdate } = require('../lib/crawler/snapshot-manager');
const { buildGraphFromJob, dependencySummary } = require('../lib/crawler/dependency-graph');
const { captureInteractiveStates } = require('../lib/crawler/interactive-state');
const { ResourceManager } = require('../lib/strategy/resource-manager');

const router = express.Router();

function validJob(request, response) {
  if (!ID_PATTERN.test(request.params.jobId)) {
    response.status(400).json({ error: 'Invalid job id.' });
    return null;
  }
  const job = store.read(request.params.jobId);
  if (!job) {
    response.status(404).json({ error: 'Job not found.' });
    return null;
  }
  return job;
}

router.get('/', (request, response) => {
  response.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

router.get('/health', (request, response) => {
  response.json({ ok: true, activeJobs: manager.active.size, service: 'site-archive-studio' });
});

router.get('/api/jobs', (request, response) => {
  response.json(store.list().map((job) => ({
    id: job.id,
    seedUrl: job.seedUrl,
    status: job.status,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
    counters: job.counters,
    archiveFile: job.archiveFile
  })));
});

router.get('/api/jobs/:jobId', (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  response.json(job);
});

router.get('/api/jobs/:jobId/report', (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  const report = path.join(path.dirname(resolveJob(job.id, 'job.json')), 'crawl-report.json');
  if (!fs.existsSync(report)) return response.status(404).json({ error: 'Report is not available yet.' });
  response.sendFile(report);
});

router.get('/api/jobs/:jobId/failures', (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  const failures = path.join(path.dirname(resolveJob(job.id, 'job.json')), 'failed-resources.json');
  if (!fs.existsSync(failures)) return response.status(404).json({ error: 'Failure report is not available yet.' });
  response.sendFile(failures);
});

router.get('/api/jobs/:jobId/fidelity', async (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  const fidelityPath = path.join(path.dirname(resolveJob(job.id, 'job.json')), 'fidelity-report.json');
  if (!fs.existsSync(fidelityPath)) {
    try {
      await generateFidelityReport(store, job.id);
    } catch (error) {
      return response.status(404).json({ error: 'Fidelity report is not available yet.' });
    }
  }
  response.sendFile(fidelityPath);
});

router.post('/api/jobs/:jobId/revalidate', async (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  if (!job.archiveFile) return response.status(409).json({ error: 'This job has no archive to validate.' });
  const result = await validateZip(path.join(SITES_DIRECTORY, job.archiveFile));
  const fidelity = await generateFidelityReport(store, job.id);
  store.update(job.id, { fidelityScore: fidelity.fidelityScore });
  response.json({ jobId: job.id, archiveFile: job.archiveFile, zipValidation: result, fidelityScore: fidelity.fidelityScore });
});

router.delete('/api/jobs/:jobId', (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  const active = manager.active.get(job.id);
  if (active) return response.status(409).json({ error: 'Stop the job before deleting it.' });
  store.deleteJob(job.id, SITES_DIRECTORY);
  response.json({ ok: true, deleted: job.id });
});

router.get('/preview/:jobId', (request, response) => {
  if (!ID_PATTERN.test(request.params.jobId)) return response.status(400).json({ error: 'Invalid job id.' });
  const job = store.read(request.params.jobId);
  if (!job) return response.status(404).json({ error: 'Job not found.' });
  const filesDirectory = store.filesPath(job.id);
  const indexPath = path.join(filesDirectory, 'pages', 'index.html');
  const fallback = path.join(filesDirectory, 'index.html');
  const target = fs.existsSync(indexPath) ? indexPath : (fs.existsSync(fallback) ? fallback : null);
  if (!target) return response.status(404).json({ error: 'Preview is not available for this job.' });
  response.sendFile(target);
});

router.get('/preview/:jobId/*', (request, response) => {
  if (!ID_PATTERN.test(request.params.jobId)) return response.status(400).json({ error: 'Invalid job id.' });
  const job = store.read(request.params.jobId);
  if (!job) return response.status(404).json({ error: 'Job not found.' });
  const requested = request.params[0] || '';
  const filesDirectory = path.resolve(store.filesPath(job.id));
  const target = path.resolve(filesDirectory, requested);
  if (target !== filesDirectory && !target.startsWith(filesDirectory + path.sep)) return response.status(400).json({ error: 'Invalid preview path.' });
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return response.status(404).json({ error: 'Preview file not found.' });
  response.sendFile(target);
});

router.post('/api/jobs/:jobId/validate', async (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  try {
    const report = await validateJob(store, job.id, request.body || {});
    response.json({ ok: true, jobId: job.id, validationScore: report.summary.overallScore, report: '/api/jobs/' + job.id + '/validation' });
  } catch (error) {
    response.status(500).json({ error: error.message });
  }
});

router.get('/api/jobs/:jobId/validation', (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  const validationPath = path.join(path.dirname(resolveJob(job.id, 'job.json')), 'validation-report.json');
  if (!fs.existsSync(validationPath)) return response.status(404).json({ error: 'Validation report is not available yet.' });
  response.sendFile(validationPath);
});

router.get('/api/jobs/:jobId/snapshots', (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  response.json(listSnapshots(store, job.id));
});

router.post('/api/jobs/:jobId/snapshots', (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  const snapshot = createSnapshot(store, job.id, request.body || {});
  response.json({ ok: true, snapshot: snapshot.id });
});

router.post('/api/jobs/:jobId/compare-snapshots', (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  const from = request.body && request.body.from;
  const to = request.body && request.body.to;
  if (!from || !to) return response.status(400).json({ error: 'Both snapshot ids are required.' });
  response.json(compareSnapshots(store, job.id, from, to));
});

router.post('/api/jobs/:jobId/incremental-update', async (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  if (manager.active.has(job.id)) return response.status(409).json({ error: 'This job is already running.' });
  try {
    const result = await incrementalUpdate(store, manager, job.id, request.body || {});
    response.json({ ok: true, jobId: job.id, result });
  } catch (error) {
    response.status(500).json({ error: error.message });
  }
});

router.post('/api/jobs/:jobId/interactive-states', async (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  const url = (request.body && request.body.url) || job.seedUrl;
  const result = await captureInteractiveStates(url, Object.assign({ allowLocal: true, timeoutMs: job.config.browserTimeoutMs || 10000 }, request.body || {}));
  const states = (result.states || []).map((state) => {
    if (state.screenshot) {
      const destination = store.filesPath(job.id, 'interactive-states', state.id + '.png');
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, state.screenshot);
      const { screenshot, ...rest } = state;
      return Object.assign({}, rest, { screenshotPath: 'interactive-states/' + state.id + '.png' });
    }
    const { screenshot, ...rest } = state;
    return rest;
  });
  const existing = Array.isArray(job.interactiveStates) ? job.interactiveStates : [];
  store.update(job.id, { interactiveStates: existing.concat(states) });
  response.json({ ok: result.available, reason: result.reason, captured: states.length });
});

router.get('/api/jobs/:jobId/dependencies', (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  buildGraphFromJob(store, job.id);
  response.json(dependencySummary(store, job.id));
});

router.get('/api/jobs/:jobId/telemetry', (request, response) => {
  const job = validJob(request, response);
  if (!job) return;
  const manager = new ResourceManager({ maxConcurrency: job.config.concurrency || 3, maxMemoryMB: 512 });
  response.json({
    jobId: job.id,
    status: job.status,
    durationMs: Date.now() - new Date(job.startedAt).getTime(),
    memory: manager.usage(),
    disk: manager.diskUsage(store.filesPath(job.id, '..')),
    counters: job.counters,
    active: manager.active ? manager.active.size : undefined
  });
});

router.get('/api/archives/:name', (request, response) => {
  const name = request.params.name;
  if (!/^[a-zA-Z0-9_-]+\.zip$/.test(name)) return response.status(400).json({ error: 'Invalid archive name.' });
  const target = path.join(SITES_DIRECTORY, name);
  if (!fs.existsSync(target)) return response.status(404).json({ error: 'Archive not found.' });
  response.setHeader('Content-Disposition', 'attachment; filename="' + name + '"');
  response.sendFile(target);
});

module.exports = router;
