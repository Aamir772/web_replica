'use strict';

const fs = require('fs');
const crypto = require('crypto');
const { discoverHtml } = require('./asset-discovery');
const { saveToDisk } = require('./download-client');
const { localPathFor } = require('./path-mapper');
const { safeSegments } = require('./url-normalizer');

function readTextPreview(file, maximumBytes = 2097152) {
  const handle = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(handle).size;
    const length = Math.min(size, maximumBytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(handle, buffer, 0, length, 0);
    return { text: buffer.toString('utf8'), truncated: size > length, size };
  } finally {
    fs.closeSync(handle);
  }
}

async function downloadPage(url, context) {
  const parsed = new URL(url);
  const relative = localPathFor(url, 'page', 'text/html', safeSegments(parsed));
  const destination = context.store.filesPath(context.jobId, relative);
  const result = await saveToDisk(url, destination, {
    maxBytes: context.config.maxFileBytes,
    timeoutMs: context.config.pageTimeoutMs,
    allowLocal: context.allowLocal,
    signal: context.signal,
    validateRedirect: (candidate) => context.scope.isInScope(candidate),
    onProgress: context.onBytes
  });
  if (result.error) throw new Error(result.error);
  const preview = readTextPreview(destination);
  let html = preview.text;
  let rendered = false;
  let renderReason = null;
  let renderedLinks = [];
  let renderedAssets = [];
  let title = null;
  let meta = null;
  let screenshotPath = null;
  let browserErrors = [];
  if (context.config.browserRendering && /html|xml/i.test(result.contentType)) {
    const renderedResult = await context.renderer.render(result.finalUrl, {
      signal: context.signal,
      scope: context.scope,
      allowLocal: context.allowLocal
    });
    if (renderedResult.available && renderedResult.html) {
      html = renderedResult.html;
      fs.writeFileSync(destination, html, 'utf8');
      rendered = true;
      renderedLinks = Array.isArray(renderedResult.links) ? renderedResult.links : [];
      renderedAssets = Array.isArray(renderedResult.assets) ? renderedResult.assets : [];
      title = renderedResult.title || null;
      meta = renderedResult.meta || null;
      browserErrors = (renderedResult.consoleMessages || []).concat(renderedResult.pageErrors || []);
      if (renderedResult.screenshot && context.store) {
        const screenshotRelative = 'screenshots/' + crypto.createHash('sha256').update(result.finalUrl).digest('hex').slice(0, 16) + '.png';
        const screenshotDestination = context.store.filesPath(context.jobId, screenshotRelative);
        fs.mkdirSync(require('path').dirname(screenshotDestination), { recursive: true });
        fs.writeFileSync(screenshotDestination, renderedResult.screenshot);
        screenshotPath = screenshotRelative;
        context.store.incrementCounters(context.jobId, { screenshots: 1 });
      }
    } else {
      renderReason = renderedResult.reason;
      context.onLog('warn', 'Browser rendering unavailable: ' + renderReason);
    }
  }
  const discovered = discoverHtml(html, result.finalUrl);
  const links = Array.from(new Set(discovered.links.concat(renderedLinks)));
  const assets = discovered.assets;
  for (const asset of renderedAssets) {
    const normalized = require('./url-normalizer').normalizeUrl(asset, result.finalUrl);
    if (normalized) assets.push({ url: normalized, type: require('./path-mapper').classify(undefined, normalized, 'other') });
  }
  return {
    filePath: destination,
    relativePath: relative,
    bytes: result.bytes,
    contentType: result.contentType,
    finalUrl: result.finalUrl,
    links,
    assets,
    rendered,
    renderReason,
    title,
    meta,
    screenshotPath,
    browserErrors,
    truncated: preview.truncated
  };
}

module.exports = { downloadPage, readTextPreview };
