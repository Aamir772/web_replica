'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { agentFor, validateTarget } = require('../security/url-security');

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_HEADERS = Object.freeze({
  'user-agent': 'SiteArchiveStudio/1.0 (authorized local archiver)',
  accept: '*/*',
  'accept-encoding': 'identity'
});

function requestOnce(url, agent, destination, options) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error instanceof Error ? error : new Error(String(error)));
      else resolve(value);
    };
    const abort = () => {
      if (settled) return;
      fs.rmSync(destination, { force: true });
      finish(new Error('Cancelled'));
    };
    if (options.signal && options.signal.aborted) {
      finish(new Error('Cancelled'));
      return;
    }
    const req = transport.request(url, {
      method: 'GET',
      agent,
      headers: Object.assign({}, DEFAULT_HEADERS, options.headers || {}),
      timeout: options.timeoutMs
    }, (res) => {
      const status = res.statusCode || 0;
      if (REDIRECT_CODES.has(status)) {
        res.resume();
        finish(null, { status, location: res.headers.location || '', skipped: true });
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        finish(null, { status, skipped: true, error: 'HTTP ' + status });
        return;
      }
      const declared = Number(res.headers['content-length'] || 0);
      if (declared > options.maxBytes) {
        res.resume();
        finish(new Error('Declared file size exceeds the configured limit (' + declared + ' bytes).'));
        return;
      }
      try {
        fs.mkdirSync(path.dirname(destination), { recursive: true });
      } catch (error) {
        res.resume();
        finish(error);
        return;
      }
      const output = fs.createWriteStream(destination);
      let bytes = 0;
      const fail = (error) => {
        res.destroy();
        output.destroy();
        fs.rmSync(destination, { force: true });
        finish(error);
      };
      res.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > options.maxBytes) {
          fail(new Error('File exceeded the configured size limit of ' + options.maxBytes + ' bytes.'));
          return;
        }
        options.onProgress(bytes);
      });
      res.on('error', fail);
      output.on('error', fail);
      output.on('finish', () => {
        finish(null, {
          status,
          bytes,
          contentType: String(res.headers['content-type'] || 'application/octet-stream'),
          headers: res.headers,
          filePath: destination,
          skipped: false
        });
      });
      res.pipe(output);
    });
    req.setTimeout(options.timeoutMs, () => req.destroy(new Error('Request timed out after ' + options.timeoutMs + ' ms.')));
    req.on('error', (error) => finish(error));
    if (options.signal) {
      options.signal.addEventListener('abort', abort, { once: true });
      const clear = () => options.signal.removeEventListener('abort', abort);
      req.on('close', clear);
    }
    req.end();
  });
}

async function saveToDisk(url, destination, options = {}) {
  const settings = {
    maxBytes: options.maxBytes || 10485760,
    timeoutMs: options.timeoutMs || 15000,
    redirects: options.redirects === undefined ? 5 : options.redirects,
    signal: options.signal,
    headers: options.headers,
    onProgress: options.onProgress || (() => {})
  };
  let current = url;
  for (let hop = 0; hop <= settings.redirects; hop++) {
    let validation;
    try {
      validation = await validateTarget(current, { allowLocal: options.allowLocal });
    } catch (error) {
      throw new Error('Could not validate ' + current + ': ' + error.message);
    }
    if (options.validateRedirect && !options.validateRedirect(validation.url.href)) {
      throw new Error('Redirect destination is outside the allowed scope.');
    }
    let agent;
    try {
      agent = agentFor(validation.url, validation.addresses, { allowLocal: options.allowLocal });
    } catch (error) {
      throw new Error('Could not pin an address for ' + validation.url.href + ': ' + error.message);
    }
    const result = await requestOnce(validation.url, agent, destination, settings);
    if (REDIRECT_CODES.has(result.status)) {
      if (!result.location) throw new Error('Server sent a redirect without a destination.');
      if (hop === settings.redirects) throw new Error('Too many redirects while fetching ' + url + '.');
      let next;
      try {
        next = new URL(result.location, validation.url);
      } catch (error) {
        throw new Error('Server sent an invalid redirect destination.');
      }
      if (next.protocol !== 'http:' && next.protocol !== 'https:') throw new Error('Redirect destination must use HTTP or HTTPS.');
      current = next.href;
      continue;
    }
    result.finalUrl = validation.url.href;
    result.redirects = hop;
    return result;
  }
  throw new Error('Too many redirects while fetching ' + url + '.');
}

module.exports = { REDIRECT_CODES, saveToDisk };
