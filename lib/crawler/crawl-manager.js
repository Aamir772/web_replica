'use strict';

const fs = require('fs');
const crypto = require('crypto');
const { defaultConfig, normalizeConfig } = require('../config');
const { localAllowed, validateTarget } = require('../security/url-security');
const { JobStore } = require('./job-store');
const { CrawlQueue } = require('./crawl-queue');
const { Scheduler } = require('./scheduler');
const { saveToDisk } = require('./download-client');
const { downloadPage, readTextPreview } = require('./page-downloader');
const { downloadAsset } = require('./asset-downloader');
const { BrowserRenderer } = require('./browser-renderer');
const { discoverCss } = require('./asset-discovery');
const { classify } = require('./path-mapper');
const { normalizeUrl } = require('./url-normalizer');
const { createScope } = require('./scope');
const { analyzeWebsite } = require('./site-analyzer');
const { captureInteractiveStates } = require('./interactive-state');
const { loadGraph, saveGraph, addNode, addEdge, buildGraphFromJob } = require('./dependency-graph');
const { RouteCoverageManager } = require('../strategy/route-coverage');
const { ResourceManager } = require('../strategy/resource-manager');
const { AdaptiveRetryManager } = require('../strategy/adaptive-retry');
const { evaluateCompletion } = require('../strategy/completion-evaluator');
const { collectSitemapUrls } = require('./sitemap');
const { parseRobots, createRobotsChecker, extractSitemaps } = require('./robots');
const { buildArchive, writeReports } = require('./archive-builder');
const { generateFidelityReport } = require('./fidelity-report');

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

class CrawlManager {
  constructor(store) {
    this.store = store || new JobStore();
    this.active = new Map();
    this.listeners = new Set();
    this.onEvent = null;
    this.store.prune(Number(process.env.KEEP_JOBS) || 20);
  }

  addListener(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  removeListener(listener) {
    this.listeners.delete(listener);
  }

  emit(event, payload) {
    for (const listener of this.listeners) {
      try {
        listener(event, payload);
      } catch (error) {
        console.error('Crawl event listener failed:', error.message);
      }
    }
    if (typeof this.onEvent === 'function') this.onEvent(event, payload);
  }

  async analyze(options = {}) {
    const result = await analyzeWebsite(options.website, {
      allowLocal: true,
      userConfig: options.config || {},
      timeoutMs: (options.config && options.config.pageTimeoutMs) || 15000,
      maxSitemaps: (options.config && options.config.maxSitemaps) || 3,
      maxSitemapPages: (options.config && options.config.maxSitemapPages) || 200
    });
    const job = options.createJob ? await this.start(Object.assign({}, options, { config: result.recommendedConfig, siteProfile: result.profile })) : null;
    return { profile: result.profile, recommendedConfig: result.recommendedConfig, job };
  }

  async start(options = {}) {
    const maximumActive = Number(process.env.MAX_ACTIVE_JOBS) || 3;
    if (this.active.size >= maximumActive) throw new Error('The maximum number of active jobs has been reached. Please wait or stop a job.');
    const rawConfig = options.config && typeof options.config === 'object' ? options.config : {};
    const allowLocal = true;
    let profile = options.siteProfile || null;
    let recommended = null;
    const adaptiveDefault = defaultConfig().adaptive;
    const adaptive = rawConfig.adaptive === undefined || rawConfig.adaptive === null || rawConfig.adaptive === ''
      ? adaptiveDefault
      : rawConfig.adaptive !== false;
    if (adaptive) {
      const analysis = await analyzeWebsite(options.website, {
        allowLocal,
        userConfig: {},
        timeoutMs: rawConfig.pageTimeoutMs || 15000,
        maxSitemaps: rawConfig.maxSitemaps || 3,
        maxSitemapPages: rawConfig.maxSitemapPages || 200
      });
      profile = analysis.profile;
      recommended = analysis.recommendedConfig;
    }
    const source = {};
    const boundsKeys = ['maxDepth', 'maxPages', 'maxAssets', 'maxTotalBytes', 'maxFileBytes', 'concurrency', 'rateLimitMs', 'pageTimeoutMs', 'browserTimeoutMs', 'stabilizationMs', 'jobTimeoutMs', 'retries', 'maxSitemaps', 'maxSitemapPages', 'maxSitemapBytes', 'maxSitemapDepth'];
    for (const key of boundsKeys) {
      if (rawConfig[key] === undefined || rawConfig[key] === null || rawConfig[key] === '') {
        source[key] = recommended ? recommended[key] : undefined;
      } else {
        source[key] = rawConfig[key];
      }
    }
    for (const key of ['allowedDomains', 'includeSubdomains', 'robots', 'adaptive', 'sitemapDiscovery', 'urlNormalization', 'captureScreenshots', 'visualValidation', 'resourceCategories', 'sourceMaps', 'cancelOnDisconnect']) {
      if (rawConfig[key] === undefined || rawConfig[key] === null || rawConfig[key] === '') {
        source[key] = recommended ? recommended[key] : undefined;
      } else {
        source[key] = rawConfig[key];
      }
    }
    if (adaptive && recommended) {
      if (rawConfig.renderingMode === undefined || rawConfig.renderingMode === null || rawConfig.renderingMode === '' || rawConfig.renderingMode === 'auto') {
        source.renderingMode = recommended.renderingMode;
        source.browserRendering = recommended.browserRendering;
      } else {
        source.renderingMode = rawConfig.renderingMode;
        source.browserRendering = rawConfig.renderingMode === 'browser' ? true : (rawConfig.renderingMode === 'static' ? false : Boolean(rawConfig.browserRendering));
      }
    } else {
      source.renderingMode = rawConfig.renderingMode === undefined || rawConfig.renderingMode === null || rawConfig.renderingMode === '' ? 'auto' : rawConfig.renderingMode;
      source.browserRendering = Boolean(rawConfig.browserRendering);
    }
    if (source.renderingMode === 'browser') source.browserRendering = true;
    if (source.renderingMode === 'static') source.browserRendering = false;
    const config = normalizeConfig(source);
    const renderer = new BrowserRenderer(config.browserTimeoutMs, { stabilizationMs: config.stabilizationMs, captureScreenshots: config.captureScreenshots });
    let renderingFallbackReason = null;
    if (config.browserRendering) {
      const browser = await renderer.launch();
      if (!browser) {
        renderingFallbackReason = renderer.reason;
        // Rebuild a static config because the recommended browser runtime is unavailable.
        source.browserRendering = false;
        source.renderingMode = 'static';
        if (profile) profile = Object.assign({}, profile, { renderingStrategy: 'static', renderingFallback: renderingFallbackReason });
      }
    }
    const finalConfig = renderingFallbackReason ? normalizeConfig(source) : config;
    const validation = await validateTarget(options.website, { allowLocal: true });
    const job = this.store.create(finalConfig, validation.url.href, { ownerClientId: options.ownerClientId || 'legacy', siteProfile: profile, adaptiveConfig: recommended, renderingFallbackReason });
    const controller = new AbortController();
    const state = { controller, renderer, config: finalConfig, profile };
    this.active.set(job.id, state);
    this.log(job, 'info', 'Job created for ' + job.seedUrl);
    if (profile) this.log(job, 'info', 'Adaptive profile: ' + profile.siteType + ' (' + profile.framework + '), rendering=' + profile.renderingStrategy + ', confidence=' + profile.confidence + '%');
    if (renderingFallbackReason) this.log(job, 'warn', 'Browser rendering unavailable; using static crawling: ' + renderingFallbackReason);
    state.promise = this.runJob(job.id, finalConfig, controller, renderer, profile).catch((error) => {
      this.log(job, 'error', 'Unexpected job error: ' + error.message);
      this.store.update(job.id, { status: 'failed', error: error.message, finishedAt: new Date().toISOString() });
      this.emit('job:error', Object.assign({}, { jobId: job.id, ownerClientId: job.ownerClientId }, { status: 'failed', error: error.message }));
      this.emitUpdate(job.id);
    });
    return job;
  }

  async resume(jobId, options = {}) {
    const job = this.store.read(jobId);
    if (!job) throw new Error('Job not found.');
    const resumable = ['cancelled', 'failed', 'interrupted', 'completed_with_warnings'];
    if (!options.force && !resumable.includes(job.status)) throw new Error('Only cancelled, failed or interrupted jobs can be resumed.');
    const existing = this.active.get(jobId);
    if (existing && existing.promise) await existing.promise.catch(() => {});
    if (this.active.has(jobId)) throw new Error('This job is already running.');
    const controller = new AbortController();
    const renderer = new BrowserRenderer(job.config.browserTimeoutMs, { stabilizationMs: job.config.stabilizationMs, captureScreenshots: job.config.captureScreenshots });
    const state = { controller, renderer, config: job.config };
    this.active.set(jobId, state);
    this.store.requeueActive(jobId);
    this.store.update(jobId, { status: 'running', error: null, finishedAt: null });
    this.log(job, 'info', 'Resuming job ' + jobId);
    state.promise = this.runJob(jobId, job.config, controller, renderer).catch((error) => {
      this.log(job, 'error', 'Unexpected job error: ' + error.message);
      this.store.update(jobId, { status: 'failed', error: error.message, finishedAt: new Date().toISOString() });
      this.emit('job:error', Object.assign({}, { jobId, ownerClientId: job.ownerClientId }, { status: 'failed', error: error.message }));
      this.emitUpdate(jobId);
    });
    return this.store.read(jobId);
  }

  async validate(jobId, options = {}) {
    const { validateJob } = require('../validation/validation-manager');
    return validateJob(this.store, jobId, options);
  }

  async retryFailed(jobId) {
    const job = this.store.read(jobId);
    if (!job) throw new Error('Job not found.');
    const count = this.store.retryFailed(jobId);
    if (!count) return { retried: 0, job };
    if (this.active.has(jobId)) {
      this.active.get(jobId).controller.abort();
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const resumed = await this.resume(jobId, { force: true });
    return { retried: count, job: resumed };
  }

  stop(jobId, reason = 'Stopped by user') {
    const state = this.active.get(jobId);
    if (state) state.controller.abort();
    const job = this.store.read(jobId);
    if (!job) throw new Error('Job not found.');
    this.store.update(jobId, { status: 'cancelled', error: reason, finishedAt: new Date().toISOString() });
    this.log(job, 'warn', 'Job stopped: ' + reason);
    return this.store.read(jobId);
  }

  log(job, level, message) {
    this.emit('job:log', {
      jobId: job.id,
      ownerClientId: job.ownerClientId,
      level,
      message,
      at: new Date().toISOString()
    });
  }

  emitUpdate(jobId) {
    const job = this.store.read(jobId);
    if (!job) return;
    const counts = this.store.queueCounts(jobId);
    const done = job.counters.pagesDone + job.counters.assetsDone;
    const remaining = counts.pending + counts.active;
    const progress = job.status === 'completed' || job.status === 'completed_with_warnings'
      ? 100
      : done + remaining > 0 ? Math.min(99, Math.floor((done / (done + remaining)) * 100)) : 0;
    const elapsedMs = Date.now() - new Date(job.startedAt).getTime();
    const etaMs = done > 0 && remaining > 0 ? Math.round((elapsedMs / done) * remaining) : null;
    this.emit('job:update', {
      jobId: job.id,
      ownerClientId: job.ownerClientId,
      status: job.status,
      seedUrl: job.seedUrl,
      counters: Object.assign({}, job.counters, { queueSize: counts.pending, active: counts.active }),
      currentUrl: job.currentUrl,
      progress,
      elapsedMs,
      etaMs,
      archiveFile: job.archiveFile,
      error: job.error
    });
  }

  async runJob(jobId, config, controller, renderer, profile = null) {
    const job = this.store.read(jobId);
    if (!job) throw new Error('Job not found.');
    const allowLocal = localAllowed({ allowLocal: true });
    const queue = new CrawlQueue(this.store, jobId);
    const dependencyGraph = loadGraph(this.store, jobId);
    addNode(dependencyGraph, { id: job.seedUrl, type: 'page', url: job.seedUrl, localPath: null });
    const routeCoverage = new RouteCoverageManager();
    const resourceManager = new ResourceManager({ maxConcurrency: config.concurrency, maxMemoryMB: 512 });
    const retryManager = new AdaptiveRetryManager({ maxRetries: config.retries });
    const scope = createScope(job.seedUrl, config, { allowLocal: true });
    const robotsInfo = { applied: false, crawlDelay: 0, blocked: [], mode: config.robots, error: null, sitemaps: [] };
    let checker = null;
    let renderedPages = 0;
    let pendingBytes = 0;
    let notes = [];
    const base = { jobId, ownerClientId: job.ownerClientId };
    const log = (level, message) => this.log(job, level, message);

    const timer = setTimeout(() => {
      log('error', 'Job timeout exceeded (' + Math.round(config.jobTimeoutMs / 1000) + ' seconds).');
      controller.abort();
    }, config.jobTimeoutMs);

    try {
      if (config.robots !== 'ignore') {
        const robotsUrl = new URL('/robots.txt', job.seedUrl).href;
        const temporary = this.store.filesPath(jobId, 'assets', 'robots.txt');
        let robotsError = null;
        try {
          const response = await saveToDisk(robotsUrl, temporary, {
            maxBytes: 262144,
            timeoutMs: Math.min(config.pageTimeoutMs, 10000),
            allowLocal,
            signal: controller.signal,
            validateRedirect: (candidate) => scope.isInScope(candidate)
          });
          if (response.error) robotsError = response.error;
          else {
            const robotsText = readTextPreview(temporary, 262144).text;
            checker = createRobotsChecker(parseRobots(robotsText));
            robotsInfo.applied = true;
            robotsInfo.crawlDelay = checker.crawlDelay();
            robotsInfo.sitemaps = extractSitemaps(robotsText);
          }
        } catch (error) {
          robotsError = error.message;
          log('warn', 'robots.txt could not be read: ' + robotsError);
        } finally {
          fs.rmSync(temporary, { force: true });
        }
        if (robotsError) robotsInfo.error = robotsError;
        this.store.setRobots(jobId, robotsInfo);
        if (robotsError) {
          notes.push('robots.txt could not be read; crawling continued without robots rules: ' + robotsError);
          if (config.robots === 'strict') throw new Error('robots.txt could not be read in strict mode: ' + robotsError);
        }
        if (config.robots === 'strict' && checker && !checker.isAllowed(job.seedUrl)) {
          throw new Error('robots.txt disallows the seed URL and strict mode is enabled.');
        }
      } else {
        notes.push('robots.txt checking was disabled by configuration.');
      }
      this.store.setRobots(jobId, robotsInfo);

      function robotsAllow(url) {
        if (!checker || config.robots === 'ignore') return true;
        if (checker.isAllowed(url)) return true;
        if (!robotsInfo.blocked.includes(url)) robotsInfo.blocked.push(url);
        return false;
      }

      const discoveredPages = new Set();
      const discoveredAssets = new Set();
      function enqueuePage(url, depth, referrer, source = 'discovery') {
        const normalized = normalizeUrl(url);
        if (!normalized || !scope.isInScope(normalized) || depth > config.maxDepth) {
          this.store.incrementCounters(jobId, { pagesBlocked: 1 });
          return;
        }
        if (!discoveredPages.has(normalized)) {
          discoveredPages.add(normalized);
          this.store.incrementCounters(jobId, { pagesDiscovered: 1 });
        }
        routeCoverage.add(normalized, source, depth);
        addNode(dependencyGraph, { id: normalized, type: 'page', url: normalized, localPath: null });
        if (referrer) addEdge(dependencyGraph, { source: referrer, target: normalized, type: 'links-to', discoveryMethod: source });
        if (!robotsAllow(normalized)) {
          this.store.incrementCounters(jobId, { pagesBlocked: 1 });
          return;
        }
        const current = this.store.read(jobId);
        const counts = queue.counts();
        const pages = current.counters.pagesDone + counts.pending;
        if (pages >= config.maxPages) {
          this.store.incrementCounters(jobId, { pagesSkipped: 1 });
          return;
        }
        if (queue.push({ url: normalized, type: 'page', depth, referrer })) {
          this.store.incrementCounters(jobId, { pagesQueued: 1 });
          routeCoverage.mark(normalized, 'queued');
        } else {
          routeCoverage.mark(normalized, 'queued');
        }
      }

      function enqueueAsset(url, hint, referrer) {
        const normalized = normalizeUrl(url);
        if (!normalized || !scope.isInScope(normalized)) {
          this.store.incrementCounters(jobId, { assetsSkipped: 1 });
          return;
        }
        if (!discoveredAssets.has(normalized)) {
          discoveredAssets.add(normalized);
          this.store.incrementCounters(jobId, { assetsDiscovered: 1 });
        }
        addNode(dependencyGraph, { id: normalized, type: classify(undefined, normalized, hint), url: normalized, localPath: null });
        if (referrer) addEdge(dependencyGraph, { source: referrer, target: normalized, type: 'requires', discoveryMethod: 'asset-discovery' });
        if (!robotsAllow(normalized)) {
          this.store.incrementCounters(jobId, { assetsSkipped: 1 });
          return;
        }
        const current = this.store.read(jobId);
        const counts = queue.counts();
        const assets = current.counters.assetsDone + counts.pending;
        if (assets >= config.maxAssets || current.counters.bytesDownloaded >= config.maxTotalBytes) {
          this.store.incrementCounters(jobId, { assetsSkipped: 1 });
          return;
        }
        if (queue.push({ url: normalized, type: 'asset', assetType: classify(undefined, normalized, hint), referrer })) {
          this.store.incrementCounters(jobId, { assetsQueued: 1 });
        }
      }

      if (config.sitemapDiscovery) {
        const sitemapCandidates = robotsInfo.sitemaps && robotsInfo.sitemaps.length ? robotsInfo.sitemaps : [new URL('/sitemap.xml', job.seedUrl).href];
        try {
          const collected = await collectSitemapUrls(sitemapCandidates, {
            allowLocal,
            timeoutMs: Math.min(config.pageTimeoutMs, 10000),
            maxSitemaps: config.maxSitemaps || 3,
            maxSitemapPages: config.maxSitemapPages || 200,
            maxSitemapBytes: config.maxSitemapBytes || 26214400,
            maxSitemapDepth: config.maxSitemapDepth || 2,
            signal: controller.signal,
            validateRedirect: (target) => scope.isInScope(target)
          });
          robotsInfo.sitemapFailures = collected.failures;
          this.store.setRobots(jobId, robotsInfo);
          for (const failure of collected.failures) log('warn', 'Sitemap could not be read: ' + failure.url + ' (' + failure.error + ')');
          let queuedFromSitemap = 0;
          for (const pageUrl of collected.urls) {
            if (!scope.isInScope(pageUrl)) continue;
            if (!robotsAllow(pageUrl)) continue;
            const before = queue.counts().pending;
              enqueuePage.call(this, pageUrl, 1, job.seedUrl, 'sitemap');
            if (queue.counts().pending > before) queuedFromSitemap++;
          }
          log('info', 'Sitemap discovery processed ' + collected.sitemaps.length + ' sitemap(s) and queued ' + queuedFromSitemap + ' page(s).');
        } catch (error) {
          log('warn', 'Sitemap discovery failed: ' + error.message);
          robotsInfo.sitemapFailures = [{ url: sitemapCandidates.join(', '), error: error.message }];
          this.store.setRobots(jobId, robotsInfo);
        }
      }

      enqueuePage.call(this, job.seedUrl, 0, null, 'navigation');

      const context = {
        store: this.store,
        jobId,
        config,
        scope,
        allowLocal,
        signal: controller.signal,
        renderer,
        onBytes: (bytes) => { pendingBytes = Math.max(pendingBytes, bytes); },
        onLog: (level, message) => log(level, message)
      };

      const worker = async (item) => {
        pendingBytes = 0;
        if (controller.signal.aborted) return false;
        const current = this.store.read(jobId);
        if (current.counters.bytesDownloaded >= config.maxTotalBytes) {
          queue.clearPending();
          log('warn', 'Total archive size limit reached; remaining items were skipped.');
          if (item.type === 'page') routeCoverage.mark(item.url, 'skipped');
          return false;
        }
        const counts = queue.counts();
        if (item.type === 'page' && current.counters.pagesDone + counts.pending + 1 > config.maxPages) {
          routeCoverage.mark(item.url, 'skipped');
          return false;
        }
        if (item.type === 'asset' && current.counters.assetsDone + counts.pending + 1 > config.maxAssets) return false;
        this.store.update(jobId, { currentUrl: item.url });
        try {
          if (item.type === 'page') {
            const page = await downloadPage(item.url, context);
            this.store.setManifest(jobId, item.url, page.relativePath);
            this.store.addInventory(jobId, { type: 'page', originalUrl: item.url, localFilename: page.relativePath, status: 'ok', size: page.bytes, contentType: page.contentType, contentHash: crypto.createHash('sha256').update(fs.readFileSync(page.filePath)).digest('hex'), sourcePage: item.url, at: new Date().toISOString() });
            routeCoverage.mark(item.url, 'captured');
            if (page.rendered) {
              renderedPages++;
              this.store.incrementCounters(jobId, { renderedPages: 1 });
              routeCoverage.mark(item.url, 'rendered');
            }
            this.store.incrementCounters(jobId, { pagesDone: 1, bytesDownloaded: pendingBytes });
            if (page.screenshotPath) {
              this.store.addInventory(jobId, { type: 'screenshot', originalUrl: item.url, localFilename: page.screenshotPath, status: 'ok', size: 0, contentType: 'image/png', sourcePage: item.url, at: new Date().toISOString() });
            }
            if (config.interactiveStates && page.rendered) {
              const stateResult = await captureInteractiveStates(page.finalUrl, { timeoutMs: config.browserTimeoutMs, allowLocal, scope, viewport: { width: 1366, height: 768 }, limit: 5, stabilizationMs: config.stabilizationMs });
              if (stateResult.available && stateResult.states.length) {
                const savedStates = stateResult.states.map((state) => {
                  let screenshotPath = null;
                  if (state.screenshot) {
                    screenshotPath = 'interactive-states/' + state.id + '.png';
                    const destination = this.store.filesPath(jobId, screenshotPath);
                    fs.mkdirSync(path.dirname(destination), { recursive: true });
                    fs.writeFileSync(destination, state.screenshot);
                  }
                  const { screenshot, ...rest } = state;
                  return Object.assign({}, rest, { screenshotPath });
                });
                const existing = (this.store.read(jobId).interactiveStates || []);
                this.store.update(jobId, { interactiveStates: existing.concat(savedStates) });
                log('info', 'Captured ' + savedStates.length + ' interactive state(s) for ' + item.url);
              } else if (stateResult.reason) {
                log('warn', 'Interactive state capture unavailable: ' + stateResult.reason);
              }
            }
            for (const link of page.links) enqueuePage.call(this, link, (item.depth || 0) + 1, item.url, page.rendered ? 'rendered-dom' : 'navigation');
            for (const asset of page.assets) enqueueAsset.call(this, asset.url, asset.type, item.url);
            if (page.title) this.store.update(jobId, { currentTitle: page.title });
            log('info', 'Saved page ' + item.url + ' (' + formatBytes(page.bytes) + ')' + (page.rendered ? ' [rendered]' : '') + (page.browserErrors && page.browserErrors.length ? ' with browser warnings' : ''));
          } else {
            const result = await downloadAsset(item, context);
            this.store.incrementCounters(jobId, { assetsDone: 1, bytesDownloaded: pendingBytes });
            if (item.assetType === 'css' || /css/i.test(result.contentType)) {
              const preview = readTextPreview(result.filePath, 1048576);
              for (const asset of discoverCss(preview.text, result.finalUrl)) {
                enqueueAsset.call(this, asset.url, asset.type, item.url);
              }
            }
            log('info', 'Saved ' + result.entry.type + ' ' + item.url + ' (' + formatBytes(result.bytes) + ')');
          }
          pendingBytes = 0;
          this.emitUpdate(jobId);
        } catch (error) {
          pendingBytes = 0;
          if (!controller.signal.aborted) {
            this.store.incrementCounters(jobId, item.type === 'page' ? { pagesFailed: 1 } : { assetsFailed: 1 });
            if (item.type === 'page') routeCoverage.mark(item.url, 'failed', { error: error.message });
            log('error', 'Failed ' + item.url + ': ' + error.message);
          }
          throw error;
        }
      };
      worker.retries = config.retries;

      const intervalMs = Math.max(config.rateLimitMs, Math.min(Math.round(robotsInfo.crawlDelay * 1000), 5000));
      const scheduler = new Scheduler({ concurrency: resourceManager.adjustConcurrency(config.concurrency, queue.counts().pending), intervalMs, signal: controller.signal });
      let retryCycle = 0;
      while (true) {
        await scheduler.run(queue, worker);
        const latest = this.store.read(jobId);
        const failedCount = (latest.counters.pagesFailed || 0) + (latest.counters.assetsFailed || 0);
        const totalLimitReached = (latest.counters.bytesDownloaded || 0) >= config.maxTotalBytes;
        if (controller.signal.aborted || failedCount === 0 || retryCycle >= config.retries || totalLimitReached || !retryManager.canRetry('failed-resources')) break;
        const retried = this.store.retryFailed(jobId);
        if (!retried) break;
        retryManager.record('failed-resources', 'retried', { retried, cycle: retryCycle + 1 });
        retryCycle++;
        log('info', 'Adaptive retry ' + retryCycle + ': requeued ' + retried + ' failed resource(s).');
      }
      this.store.setRobots(jobId, robotsInfo);
      this.store.cleanupTemporary(jobId);
      const latest = this.store.read(jobId);
      const cancelled = controller.signal.aborted || latest.status === 'cancelled';
      const savedFiles = latest.counters.pagesDone + latest.counters.assetsDone;
      const failedCount = latest.counters.pagesFailed + latest.counters.assetsFailed;
      if (!cancelled && failedCount > 0) notes.push(failedCount + ' resource(s) could not be downloaded. See failed-resources.json.');
      if (!cancelled && savedFiles === 0) {
        const message = 'No files were downloaded. The job is empty and no archive was created.';
        notes.push(message);
        this.store.update(jobId, { status: 'failed', error: message, finishedAt: new Date().toISOString() });
        log('error', message);
        writeReports(this.store, jobId, { renderedPages, notes });
        try { await generateFidelityReport(this.store, jobId, { visualValidation: false }); } catch (error) { /* Report is best-effort for empty jobs. */ }
        this.store.update(jobId, { routeCoverage: routeCoverage.summary(), retryHistory: retryManager.summary(), completionEvaluation: evaluateCompletion(this.store.read(jobId), null) });
        this.emit('job:complete', Object.assign({}, base, {
          status: 'failed',
          error: message,
          archiveFile: null,
          fidelityScore: null,
          counters: this.store.read(jobId).counters,
          report: '/api/jobs/' + jobId + '/report',
          fidelityReport: '/api/jobs/' + jobId + '/fidelity'
        }));
        this.emitUpdate(jobId);
        return;
      }
      const status = cancelled ? 'cancelled' : failedCount > 0 ? 'completed_with_warnings' : 'completed';
      this.store.update(jobId, { status, finishedAt: new Date().toISOString() });
      try {
        await buildArchive(this.store, jobId, { renderedPages, notes });
        let fidelityScore = null;
        try {
          fidelityScore = JSON.parse(fs.readFileSync(this.store.filePath(jobId, 'fidelity-report.json'), 'utf8')).fidelityScore;
        } catch (error) {
          // Fidelity report is optional for failed archive builds.
        }
        this.store.update(jobId, { fidelityScore });
        log('info', 'Archive created for job ' + jobId + (fidelityScore === null ? '' : ' (fidelity ' + fidelityScore + '%)'));
      } catch (error) {
        notes.push('Archive creation failed: ' + error.message);
        log('error', 'Archive creation failed: ' + error.message);
        if (!cancelled) this.store.update(jobId, { status: 'failed', error: error.message });
      }
      const fidelityReport = (() => { try { return JSON.parse(fs.readFileSync(this.store.filePath(jobId, 'fidelity-report.json'), 'utf8')); } catch (error) { return null; } })();
      try { buildGraphFromJob(this.store, jobId); } catch (error) { log('warn', 'Dependency graph could not be saved: ' + error.message); }
      const final = this.store.read(jobId);
      const completionEvaluation = evaluateCompletion(final, fidelityReport);
      this.store.update(jobId, {
        routeCoverage: routeCoverage.summary(),
        retryHistory: retryManager.summary(),
        completionEvaluation,
        fidelityScore: final.fidelityScore
      });
      const updated = this.store.read(jobId);
      this.emit('job:complete', Object.assign({}, base, {
        status: updated.status,
        error: updated.error,
        archiveFile: updated.archiveFile,
        fidelityScore: updated.fidelityScore,
        completionEvaluation: updated.completionEvaluation,
        routeCoverage: updated.routeCoverage,
        counters: updated.counters,
        report: '/api/jobs/' + jobId + '/report',
        fidelityReport: '/api/jobs/' + jobId + '/fidelity'
      }));
      this.emitUpdate(jobId);
    } finally {
      clearTimeout(timer);
      await renderer.close();
      this.active.delete(jobId);
      this.emitUpdate(jobId);
    }
  }
}

module.exports = { CrawlManager, formatBytes };
