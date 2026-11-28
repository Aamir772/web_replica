'use strict';

const crypto = require('crypto');
const fs = require('fs');
const { saveToDisk } = require('./download-client');
const { classify, localPathFor } = require('./path-mapper');
const { safeSegments } = require('./url-normalizer');

async function downloadAsset(item, context) {
  const parsed = new URL(item.url);
  const relative = localPathFor(item.url, item.assetType || 'other', undefined, safeSegments(parsed));
  const destination = context.store.filesPath(context.jobId, relative);
  const entry = {
    type: item.assetType || 'other',
    originalUrl: item.url,
    localFilename: relative,
    status: 'failed',
    size: 0,
    error: null,
    contentType: null,
    finalUrl: null,
    at: new Date().toISOString()
  };
  try {
    const result = await saveToDisk(item.url, destination, {
      maxBytes: context.config.maxFileBytes,
      timeoutMs: context.config.pageTimeoutMs,
      allowLocal: context.allowLocal,
      signal: context.signal,
      validateRedirect: (candidate) => context.scope.isInScope(candidate),
      onProgress: context.onBytes
    });
    if (result.error) throw new Error(result.error);
    entry.type = classify(result.contentType, item.url, item.assetType);
    entry.status = 'ok';
    entry.size = result.bytes;
    entry.contentType = result.contentType;
    entry.finalUrl = result.finalUrl;
    entry.contentHash = crypto.createHash('sha256').update(fs.readFileSync(destination)).digest('hex');
    entry.at = new Date().toISOString();
    context.store.setManifest(context.jobId, item.url, relative);
    context.store.addInventory(context.jobId, entry);
    return { ...result, relativePath: relative, entry };
  } catch (error) {
    entry.error = error && error.message ? error.message : String(error);
    context.store.addInventory(context.jobId, entry);
    throw error;
  }
}

module.exports = { downloadAsset };
