'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', 'downloads', 'jobs');
const ID_PATTERN = /^[a-f0-9]{16}$/;
const COLLECTIONS = ['queue', 'completed', 'failed', 'inventory', 'manifest', 'robots'];

function resolveJob(root, id, ...parts) {
  if (!ID_PATTERN.test(String(id))) throw new Error('Invalid job id.');
  const target = path.resolve(path.join(root, id, ...parts));
  const base = path.resolve(root);
  if (target !== base && !target.startsWith(base + path.sep)) throw new Error('Invalid job path.');
  return target;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return fallback;
  }
}

function writeJson(file, value) {
  const temporary = file + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2));
  if (fs.existsSync(file)) fs.rmSync(file, { force: true });
  fs.renameSync(temporary, file);
}

class JobStore {
  constructor(root) {
    this.root = root || ROOT;
    fs.mkdirSync(this.root, { recursive: true });
  }

  resolve(id, ...parts) {
    return resolveJob(this.root, id, ...parts);
  }

  collectionFile(id, name) {
    if (!COLLECTIONS.includes(name)) throw new Error('Unknown collection.');
    return this.resolve(id, name + '.json');
  }

  filePath(id, name) {
    return this.resolve(id, name);
  }

  create(config, seedUrl, meta = {}) {
    const id = crypto.randomBytes(8).toString('hex');
    const now = new Date().toISOString();
    const job = {
      id,
      seedUrl,
      ownerClientId: meta.ownerClientId || 'legacy',
      config,
      status: 'running',
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      finishedAt: null,
      currentUrl: null,
      currentTitle: null,
      archiveFile: null,
      fidelityScore: null,
      routeCoverage: null,
      retryHistory: null,
      completionEvaluation: null,
      siteProfile: meta.siteProfile || null,
      interactiveStates: [],
      snapshots: [],
      adaptiveConfig: meta.adaptiveConfig || null,
      renderingFallbackReason: meta.renderingFallbackReason || null,
      error: null,
      counters: {
        pagesDiscovered: 0,
        pagesQueued: 0,
        pagesDone: 0,
        pagesFailed: 0,
        pagesSkipped: 0,
        pagesBlocked: 0,
        renderedPages: 0,
        assetsDiscovered: 0,
        assetsQueued: 0,
        assetsDone: 0,
        assetsFailed: 0,
        assetsSkipped: 0,
        screenshots: 0,
        bytesDownloaded: 0,
        queueSize: 0
      }
    };
    fs.mkdirSync(this.resolve(id), { recursive: true });
    for (const directory of ['pages', 'css', 'scripts', 'images', 'fonts', 'media', 'assets']) {
      fs.mkdirSync(this.resolve(id, 'files', directory), { recursive: true });
    }
    writeJson(this.resolve(id, 'job.json'), job);
    for (const name of COLLECTIONS) writeJson(this.collectionFile(id, name), name === 'manifest' || name === 'robots' ? {} : []);
    return job;
  }

  read(id) {
    return readJson(this.resolve(id, 'job.json'), null);
  }

  update(id, patch) {
    const job = this.read(id);
    if (!job) return null;
    const next = Object.assign({}, job, patch);
    if (patch.counters) next.counters = Object.assign({}, job.counters, patch.counters);
    next.updatedAt = new Date().toISOString();
    writeJson(this.resolve(id, 'job.json'), next);
    return next;
  }

  incrementCounters(id, patch) {
    const job = this.read(id);
    if (!job) return null;
    const counters = Object.assign({}, job.counters);
    for (const [key, value] of Object.entries(patch)) {
      counters[key] = (counters[key] || 0) + value;
    }
    return this.update(id, { counters });
  }

  list() {
    const jobs = [];
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !ID_PATTERN.test(entry.name)) continue;
      const job = this.read(entry.name);
      if (job) jobs.push(job);
    }
    return jobs.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  getCollection(id, name) {
    return readJson(this.collectionFile(id, name), name === 'manifest' || name === 'robots' ? {} : []);
  }

  setCollection(id, name, value) {
    writeJson(this.collectionFile(id, name), value);
    return value;
  }

  queue(id) {
    return this.getCollection(id, 'queue');
  }

  pushQueue(id, item) {
    const queue = this.queue(id);
    queue.push(item);
    this.setCollection(id, 'queue', queue);
    return queue.length;
  }

  dequeue(id) {
    const queue = this.queue(id);
    const item = queue.find((entry) => entry.status === 'pending');
    if (!item) return null;
    item.status = 'active';
    item.attempts = (item.attempts || 0) + 1;
    this.setCollection(id, 'queue', queue);
    return Object.assign({}, item);
  }

  removeQueue(id, url) {
    const queue = this.queue(id).filter((entry) => entry.url !== url);
    this.setCollection(id, 'queue', queue);
    return queue.length;
  }

  requeueActive(id) {
    const queue = this.queue(id);
    let changed = false;
    for (const item of queue) {
      if (item.status !== 'active') continue;
      item.status = 'pending';
      changed = true;
    }
    if (changed) this.setCollection(id, 'queue', queue);
    return changed;
  }

  clearPending(id) {
    const queue = this.queue(id);
    const kept = queue.filter((entry) => entry.status !== 'pending');
    this.setCollection(id, 'queue', kept);
    return queue.length - kept.length;
  }

  queueCounts(id) {
    const queue = this.queue(id);
    return {
      pending: queue.filter((entry) => entry.status === 'pending').length,
      active: queue.filter((entry) => entry.status === 'active').length
    };
  }

  isCompleted(id, url) {
    return this.getCollection(id, 'completed').includes(url);
  }

  addCompleted(id, url) {
    const completed = this.getCollection(id, 'completed');
    if (!completed.includes(url)) {
      completed.push(url);
      this.setCollection(id, 'completed', completed);
    }
    return completed.length;
  }

  addFailed(id, entry) {
    const failed = this.getCollection(id, 'failed');
    failed.push(entry);
    this.setCollection(id, 'failed', failed);
    return failed.length;
  }

  retryFailed(id) {
    const failed = this.getCollection(id, 'failed');
    const queue = this.queue(id);
    const completed = this.getCollection(id, 'completed');
    let retried = 0;
    for (const entry of failed) {
      if (!entry.url || completed.includes(entry.url) || queue.some((item) => item.url === entry.url)) continue;
      queue.push({
        id: crypto.randomBytes(6).toString('hex'),
        url: entry.url,
        type: entry.type || 'asset',
        assetType: entry.assetType || 'other',
        depth: entry.depth || 0,
        attempts: 0,
        status: 'pending',
        referrer: entry.referrer || null
      });
      entry.retried = true;
      retried++;
    }
    this.setCollection(id, 'queue', queue);
    this.setCollection(id, 'failed', failed);
    return retried;
  }

  addInventory(id, entry) {
    const inventory = this.getCollection(id, 'inventory');
    const index = inventory.findIndex((item) => item.originalUrl === entry.originalUrl);
    if (index === -1) inventory.push(entry);
    else inventory[index] = entry;
    this.setCollection(id, 'inventory', inventory);
    return inventory.length;
  }

  setManifest(id, url, relativePath) {
    const manifest = this.getCollection(id, 'manifest');
    manifest[url] = relativePath;
    this.setCollection(id, 'manifest', manifest);
  }

  setRobots(id, value) {
    this.setCollection(id, 'robots', value);
  }

  filesPath(id, ...parts) {
    return this.resolve(id, 'files', ...parts);
  }

  prune(keep = 20) {
    const jobs = this.list();
    for (const job of jobs.slice(Math.max(0, keep))) {
      const target = this.resolve(job.id);
      if (target === path.resolve(ROOT) || !target.startsWith(path.resolve(ROOT) + path.sep)) continue;
      fs.rmSync(target, { recursive: true, force: true });
    }
    return Math.max(0, jobs.length - keep);
  }

  deleteJob(id, archiveDirectory) {
    const job = this.read(id);
    if (!job) return false;
    const target = this.resolve(id);
    if (target === path.resolve(this.root) || !target.startsWith(path.resolve(this.root) + path.sep)) throw new Error('Invalid job path.');
    fs.rmSync(target, { recursive: true, force: true });
    if (job.archiveFile && archiveDirectory) {
      const archivePath = path.join(archiveDirectory, job.archiveFile);
      if (path.resolve(archivePath).startsWith(path.resolve(archiveDirectory))) fs.rmSync(archivePath, { force: true });
    }
    return true;
  }

  cleanupTemporary(id) {
    const stack = [this.resolve(id)];
    while (stack.length) {
      const directory = stack.pop();
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const target = path.join(directory, entry.name);
        if (entry.isDirectory()) stack.push(target);
        else if (entry.name.endsWith('.tmp') || entry.name.endsWith('.part')) fs.rmSync(target, { force: true });
      }
    }
  }
}

module.exports = { ID_PATTERN, JobStore, ROOT, resolveJob: (id, ...parts) => resolveJob(ROOT, id, ...parts) };
