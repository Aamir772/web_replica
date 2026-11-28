(function () {
  'use strict';

  const byId = (id) => document.getElementById(id);
  const socket = io();
  let clientId = localStorage.getItem('site-archive-client-id');
  if (!clientId || !/^[a-zA-Z0-9_-]{1,64}$/.test(clientId)) {
    clientId = typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    localStorage.setItem('site-archive-client-id', clientId);
  }

  let currentJobId = null;
  let archiveFile = null;
  let currentProfile = null;

  function register() {
    socket.emit('register', { clientId });
  }

  function acknowledge(event, data) {
    return new Promise((resolve) => socket.emit(event, data, resolve));
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  }

  function formatDuration(milliseconds) {
    if (milliseconds === null || milliseconds === undefined || !Number.isFinite(milliseconds)) return '--:--';
    const seconds = Math.max(0, Math.floor(milliseconds / 1000));
    const minutes = Math.floor(seconds / 60);
    const remainder = seconds % 60;
    if (minutes >= 60) return Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0') + ':' + String(remainder).padStart(2, '0');
    return String(minutes).padStart(2, '0') + ':' + String(remainder).padStart(2, '0');
  }

  function appendLog(level, message) {
    const line = document.createElement('div');
    line.className = 'log-line ' + (level || 'info');
    const time = document.createElement('span');
    time.className = 'log-time';
    time.textContent = new Date().toLocaleTimeString();
    const text = document.createElement('span');
    text.className = 'log-message';
    text.textContent = message;
    line.append(time, text);
    const log = byId('log');
    log.appendChild(line);
    while (log.childElementCount > 500) log.removeChild(log.firstChild);
    log.scrollTop = log.scrollHeight;
  }

  function setStatus(status) {
    const badge = byId('statusBadge');
    badge.textContent = status || 'Idle';
    badge.className = 'status ' + (status || '');
  }

  function setRunning(running) {
    byId('startButton').disabled = running;
    byId('analyzeButton').disabled = running;
    byId('stopButton').disabled = !running;
    byId('retryButton').disabled = !running && !currentJobId;
    byId('resumeButton').disabled = running || !currentJobId;
    byId('deleteButton').disabled = running || !currentJobId;
    byId('validateButton').disabled = running || !currentJobId;
  }

  function clearError() {
    const banner = byId('errorBanner');
    banner.textContent = '';
    banner.hidden = true;
  }

  function showError(message) {
    if (!message) return clearError();
    const banner = byId('errorBanner');
    banner.textContent = message;
    banner.hidden = false;
  }

  function resetStats() {
    archiveFile = null;
    clearError();
    byId('archiveButton').disabled = true;
    byId('previewButton').disabled = true;
    byId('validateButton').disabled = true;
    byId('pageValidationButton').disabled = true;
    byId('updateArchiveButton').disabled = true;
    byId('snapshotButton').disabled = true;
    byId('reportLink').hidden = true;
    byId('fidelityLink').hidden = true;
    byId('validationLink').hidden = true;
    byId('failureLink').hidden = true;
    for (const id of ['pagesDiscoveredCount', 'pagesCount', 'renderedCount', 'assetsDiscoveredCount', 'assetsCount', 'filesCount', 'failedCount', 'screenshotsCount']) byId(id).textContent = '0';
    byId('fidelityCount').textContent = '-';
    byId('bytesCount').textContent = '0 B';
    byId('currentUrl').textContent = '-';
    byId('elapsedTime').textContent = '00:00';
    byId('etaTime').textContent = '--:--';
    byId('percentText').textContent = '0%';
    byId('progressFill').style.width = '0%';
    byId('progressBar').setAttribute('aria-valuenow', '0');
    byId('progressText').textContent = 'Starting crawl';
  }

  function numeric(id, fallback) {
    const value = Number(byId(id).value);
    return Number.isFinite(value) ? value : fallback;
  }

  function boolean(id) {
    return byId(id).checked;
  }

  function configFromForm() {
    return {
      maxDepth: numeric('maxDepth', 2),
      maxPages: numeric('maxPages', 50),
      maxAssets: numeric('maxAssets', 200),
      maxTotalBytes: numeric('totalMb', 100) * 1048576,
      maxFileBytes: numeric('fileMb', 10) * 1048576,
      allowedDomains: byId('allowedDomains').value,
      includeSubdomains: boolean('includeSubdomains'),
      rateLimitMs: numeric('rateLimitMs', 250),
      concurrency: numeric('concurrency', 3),
      pageTimeoutMs: numeric('pageTimeout', 15) * 1000,
      browserTimeoutMs: numeric('browserTimeout', 10) * 1000,
      stabilizationMs: numeric('stabilizationMs', 750),
      jobTimeoutMs: numeric('jobTimeout', 300) * 1000,
      retries: numeric('retries', 1),
      robots: byId('robots').value,
      adaptive: boolean('adaptive'),
      renderingMode: byId('renderingMode').value,
      browserRendering: boolean('browserRendering') || byId('renderingMode').value === 'browser',
      sitemapDiscovery: boolean('sitemapDiscovery'),
      urlNormalization: byId('urlNormalization').value,
      captureScreenshots: boolean('captureScreenshots'),
      visualValidation: boolean('visualValidation'),
      sourceMaps: boolean('sourceMaps'),
      cancelOnDisconnect: boolean('cancelOnDisconnect')
    };
  }

  function relevant(payload) {
    return !currentJobId || !payload.jobId || payload.jobId === currentJobId;
  }

  function displayProfile(profile, recommended) {
    currentProfile = profile;
    byId('analysisCard').hidden = false;
    byId('profileSiteType').textContent = profile.siteType;
    byId('profileClassification').textContent = (profile.classification && profile.classification.classification) || profile.siteType;
    byId('profileFramework').textContent = profile.framework;
    byId('profileRendering').textContent = profile.renderingStrategy;
    byId('profileJavaScript').textContent = profile.requiresJavaScript ? 'Yes' : 'No';
    byId('profileRobots').textContent = profile.robotsAvailable ? 'Available' : 'Missing';
    byId('profileSitemap').textContent = profile.sitemapAvailable ? profile.sitemapUrls.length + ' URLs' : 'No';
    byId('profilePages').textContent = String(profile.sitemapUrls.length || profile.linkCount);
    byId('profileConfidence').textContent = profile.confidence + '%';
    byId('profileUncertainty').textContent = (profile.classification && profile.classification.uncertainty) || '-';
    byId('profileTechnologies').textContent = 'Technologies: ' + (((profile.classification && profile.classification.technologies) || []).join(', ') || 'none detected');
    byId('profileSelectedMethods').textContent = 'Selected strategy: ' + (((profile.strategy && profile.strategy.selectedMethods) || []).join(', ') || '-');
    byId('profileStrategy').textContent = 'Recommended: ' + profile.renderingStrategy + ' rendering, depth ' + recommended.maxDepth + ', ' + recommended.maxPages + ' pages, ' + recommended.maxAssets + ' assets.';
    if (recommended) {
      byId('maxDepth').value = recommended.maxDepth;
      byId('maxPages').value = recommended.maxPages;
      byId('maxAssets').value = recommended.maxAssets;
      byId('totalMb').value = Math.round(recommended.maxTotalBytes / 1048576);
      byId('fileMb').value = Math.round(recommended.maxFileBytes / 1048576);
      byId('concurrency').value = recommended.concurrency;
      byId('rateLimitMs').value = recommended.rateLimitMs;
      byId('pageTimeout').value = Math.round(recommended.pageTimeoutMs / 1000);
      byId('browserTimeout').value = Math.round(recommended.browserTimeoutMs / 1000);
      byId('stabilizationMs').value = recommended.stabilizationMs;
      byId('jobTimeout').value = Math.round(recommended.jobTimeoutMs / 1000);
      byId('retries').value = recommended.retries;
      byId('robots').value = recommended.robots;
      byId('renderingMode').value = recommended.renderingMode;
      byId('browserRendering').checked = recommended.browserRendering;
      byId('sitemapDiscovery').checked = recommended.sitemapDiscovery;
      byId('urlNormalization').value = recommended.urlNormalization;
      byId('captureScreenshots').checked = recommended.captureScreenshots;
      byId('visualValidation').checked = recommended.visualValidation;
      byId('sourceMaps').checked = recommended.sourceMaps;
    }
  }

  socket.on('connect', () => {
    register();
    byId('connectionBadge').textContent = 'Connected';
    loadJobs();
  });
  socket.on('disconnect', () => {
    byId('connectionBadge').textContent = 'Disconnected';
  });

  socket.on('job:update', (payload) => {
    if (!relevant(payload)) return;
    if (payload.jobId) currentJobId = payload.jobId;
    const counters = payload.counters || {};
    const pages = counters.pagesDone || 0;
    const assets = counters.assetsDone || 0;
    const failed = (counters.pagesFailed || 0) + (counters.assetsFailed || 0);
    const percent = Math.max(0, Math.min(100, Number(payload.progress) || 0));
    byId('pagesDiscoveredCount').textContent = String(counters.pagesDiscovered || 0);
    byId('pagesCount').textContent = String(pages);
    byId('renderedCount').textContent = String(counters.renderedPages || 0);
    byId('assetsDiscoveredCount').textContent = String(counters.assetsDiscovered || 0);
    byId('assetsCount').textContent = String(assets);
    byId('filesCount').textContent = String(pages + assets);
    byId('failedCount').textContent = String(failed);
    byId('screenshotsCount').textContent = String(counters.screenshots || 0);
    byId('bytesCount').textContent = formatBytes(counters.bytesDownloaded);
    byId('currentUrl').textContent = payload.currentUrl || '-';
    byId('elapsedTime').textContent = formatDuration(payload.elapsedMs);
    byId('etaTime').textContent = formatDuration(payload.etaMs);
    byId('percentText').textContent = percent + '%';
    byId('progressFill').style.width = percent + '%';
    byId('progressBar').setAttribute('aria-valuenow', String(percent));
    byId('progressText').textContent = 'Saved ' + (pages + assets) + ' files · ' + (counters.queueSize || 0) + ' queued';
    setStatus(payload.status);
    if (payload.status === 'running') {
      clearError();
      setRunning(true);
    }
    if (payload.status === 'failed' && payload.error) showError(payload.error);
    if (payload.status === 'completed' || payload.status === 'completed_with_warnings' || payload.status === 'cancelled' || payload.status === 'failed') {
      setRunning(false);
      byId('resumeButton').disabled = false;
      byId('deleteButton').disabled = false;
    }
  });

  socket.on('job:log', (payload) => {
    if (!relevant(payload)) return;
    appendLog(payload.level, payload.message);
  });

  socket.on('job:complete', (payload) => {
    if (!relevant(payload)) return;
    setStatus(payload.status);
    setRunning(false);
    if (payload.error) showError(payload.error);
    else clearError();
    if (payload.archiveFile) {
      archiveFile = payload.archiveFile;
      byId('archiveButton').disabled = false;
      appendLog('success', 'Archive ready: ' + payload.archiveFile);
    }
    if (payload.fidelityScore !== undefined && payload.fidelityScore !== null) {
      byId('fidelityCount').textContent = payload.fidelityScore + '%';
    }
    if (payload.jobId) {
      byId('reportLink').href = '/api/jobs/' + payload.jobId + '/report';
      byId('reportLink').hidden = false;
      byId('failureLink').href = '/api/jobs/' + payload.jobId + '/failures';
      byId('failureLink').hidden = false;
      byId('fidelityLink').href = '/api/jobs/' + payload.jobId + '/fidelity';
      byId('fidelityLink').hidden = false;
      byId('previewButton').disabled = !payload.archiveFile;
      byId('validateButton').disabled = false;
      byId('pageValidationButton').disabled = false;
      byId('updateArchiveButton').disabled = false;
      byId('snapshotButton').disabled = false;
      byId('resumeButton').disabled = false;
      byId('deleteButton').disabled = false;
    }
    loadJobs();
  });

  socket.on('job:error', (payload) => {
    if (!relevant(payload)) return;
    appendLog('error', payload.error);
    showError(payload.error);
    setStatus('failed');
    setRunning(false);
  });

  byId('analyzeButton').addEventListener('click', async () => {
    const website = byId('website').value.trim();
    if (!website) {
      appendLog('error', 'Enter a website URL first.');
      return;
    }
    byId('analyzeButton').disabled = true;
    appendLog('info', 'Analyzing ' + website);
    const response = await acknowledge('job:analyze', { clientId, website, config: configFromForm() });
    byId('analyzeButton').disabled = false;
    if (!response || !response.ok) {
      const message = (response && response.error) || 'Could not analyze the website.';
      appendLog('error', message);
      showError(message);
      return;
    }
    displayProfile(response.profile, response.recommendedConfig);
    appendLog('success', 'Adaptive profile generated.');
  });

  byId('crawlForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const website = byId('website').value.trim();
    if (!website) {
      appendLog('error', 'Enter a website URL first.');
      return;
    }
    byId('startButton').disabled = true;
    appendLog('info', 'Starting archive for ' + website);
    const response = await acknowledge('job:start', { clientId, website, config: configFromForm() });
    if (!response || !response.ok) {
      const message = (response && response.error) || 'Could not start the crawl.';
      appendLog('error', message);
      showError(message);
      byId('startButton').disabled = false;
      return;
    }
    currentJobId = response.jobId;
    resetStats();
    setRunning(true);
    setStatus('running');
    byId('resumeButton').disabled = true;
    loadJobs();
  });

  byId('stopButton').addEventListener('click', async () => {
    if (!currentJobId) return;
    const response = await acknowledge('job:stop', { clientId, jobId: currentJobId });
    if (response && response.ok) appendLog('warn', 'Stop requested.');
    else {
      appendLog('error', response.error);
      showError(response.error);
    }
  });

  byId('resumeButton').addEventListener('click', async () => {
    const jobId = byId('jobSelect').value || currentJobId;
    if (!jobId) return;
    const response = await acknowledge('job:resume', { clientId, jobId });
    if (!response || !response.ok) {
      const message = (response && response.error) || 'Could not resume the job.';
      appendLog('error', message);
      showError(message);
      return;
    }
    currentJobId = jobId;
    resetStats();
    setRunning(true);
    setStatus('running');
  });

  byId('retryButton').addEventListener('click', async () => {
    if (!currentJobId) return;
    const response = await acknowledge('job:retry', { clientId, jobId: currentJobId });
    if (!response || !response.ok) {
      const message = (response && response.error) || 'Could not retry failed resources.';
      appendLog('error', message);
      showError(message);
      return;
    }
    appendLog('info', 'Retrying ' + response.job.retried + ' failed resource(s).');
    resetStats();
    setRunning(true);
  });

  byId('deleteButton').addEventListener('click', async () => {
    const jobId = byId('jobSelect').value || currentJobId;
    if (!jobId) return;
    const response = await fetch('/api/jobs/' + encodeURIComponent(jobId), { method: 'DELETE' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      appendLog('error', data.error || 'Could not delete the job.');
      showError(data.error || 'Could not delete the job.');
      return;
    }
    appendLog('info', 'Deleted job ' + jobId);
    if (currentJobId === jobId) {
      currentJobId = null;
      resetStats();
      setStatus('Idle');
    }
    loadJobs();
  });

  byId('archiveButton').addEventListener('click', () => {
    if (archiveFile) window.location.assign('/api/archives/' + encodeURIComponent(archiveFile));
  });

  byId('previewButton').addEventListener('click', () => {
    if (currentJobId) window.open('/preview/' + encodeURIComponent(currentJobId), '_blank', 'noopener,noreferrer');
  });

  byId('updateArchiveButton').addEventListener('click', async () => {
    if (!currentJobId) return;
    byId('updateArchiveButton').disabled = true;
    appendLog('info', 'Updating archive...');
    const response = await fetch('/api/jobs/' + encodeURIComponent(currentJobId) + '/incremental-update', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
    const data = await response.json().catch(() => ({}));
    byId('updateArchiveButton').disabled = false;
    if (!response.ok) { appendLog('error', data.error || 'Update failed.'); showError(data.error || 'Update failed.'); return; }
    appendLog('success', 'Archive updated. Changed pages: ' + ((data.result && data.result.comparison && data.result.comparison.changedPages && data.result.comparison.changedPages.length) || 0));
  });

  byId('snapshotButton').addEventListener('click', async () => {
    if (!currentJobId) return;
    const response = await fetch('/api/jobs/' + encodeURIComponent(currentJobId) + '/snapshots', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'manual' }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) { appendLog('error', data.error || 'Snapshot failed.'); showError(data.error || 'Snapshot failed.'); return; }
    appendLog('success', 'Snapshot created: ' + data.snapshot);
  });

  byId('pageValidationButton').addEventListener('click', async () => {
    if (!currentJobId) return;
    const response = await fetch('/api/jobs/' + encodeURIComponent(currentJobId) + '/validation');
    const report = await response.json().catch(() => ({}));
    if (!response.ok) {
      byId('pageValidationTable').textContent = report.error || 'No validation report available.';
      return;
    }
    const rows = (report.pageReports || []).map((page) => '<tr><td>' + (page.originalUrl || '-') + '</td><td>' + (page.captureStatus || '-') + '</td><td>' + (page.visualScore || 0) + '</td><td>' + (page.contentScore || 0) + '</td><td>' + (page.structuralScore || 0) + '</td><td>' + (page.failureDetails || []).join('; ') + '</td></tr>').join('');
    byId('pageValidationTable').innerHTML = '<table><thead><tr><th>URL</th><th>Capture</th><th>Visual</th><th>Content</th><th>Structure</th><th>Failures</th></tr></thead><tbody>' + rows + '</tbody></table>';
  });

  byId('validateButton').addEventListener('click', async () => {
    if (!currentJobId) return;
    byId('validateButton').disabled = true;
    appendLog('info', 'Validating archive...');
    const response = await fetch('/api/jobs/' + encodeURIComponent(currentJobId) + '/validate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}) });
    const data = await response.json().catch(() => ({}));
    byId('validateButton').disabled = false;
    if (!response.ok) {
      appendLog('error', data.error || 'Validation failed.');
      showError(data.error || 'Validation failed.');
      return;
    }
    byId('validationLink').href = '/api/jobs/' + currentJobId + '/validation';
    byId('validationLink').hidden = false;
    byId('fidelityCount').textContent = data.validationScore + '%';
    appendLog('success', 'Validation score: ' + data.validationScore + '%');
  });

  byId('clearLog').addEventListener('click', () => {
    byId('log').textContent = '';
  });

  byId('jobSelect').addEventListener('change', (event) => {
    if (event.target.value) currentJobId = event.target.value;
  });

  async function loadJobs() {
    try {
      const response = await fetch('/api/jobs', { headers: { accept: 'application/json' } });
      if (!response.ok) return;
      const jobs = await response.json();
      const select = byId('jobSelect');
      select.textContent = '';
      if (!jobs.length) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = 'No jobs yet';
        select.appendChild(option);
        return;
      }
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = 'Select a previous job';
      select.appendChild(placeholder);
      for (const job of jobs) {
        const option = document.createElement('option');
        option.value = job.id;
        option.textContent = job.id + ' · ' + job.status + ' · ' + job.seedUrl;
        select.appendChild(option);
      }
      const running = jobs.find((job) => job.status === 'running');
      if (running && !currentJobId) currentJobId = running.id;
      byId('resumeButton').disabled = !currentJobId;
      byId('deleteButton').disabled = !currentJobId;
    } catch (error) {
      appendLog('warn', 'Could not load recent jobs: ' + error.message);
    }
  }

  register();
  resetStats();
  setRunning(false);
})();
