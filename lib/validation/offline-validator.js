'use strict';

const { startPreviewServer } = require('../crawler/preview-server');

async function validateOffline(filesDirectory, entryPath) {
  const preview = await startPreviewServer(filesDirectory);
  const external = new Set();
  const failed = [];
  let loaded = false;
  let browser;
  try {
    const playwright = require('playwright');
    browser = await playwright.chromium.launch({ headless: true, args: ['--disable-extensions', '--disable-background-networking'] });
    const context = await browser.newContext({ javaScriptEnabled: true, serviceWorkers: 'block', acceptDownloads: false });
    const page = await context.newPage();
    page.on('request', (request) => {
      try {
        const url = new URL(request.url());
        if (url.hostname && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') external.add(url.href);
      } catch (error) { /* Ignore malformed request URLs. */ }
    });
    page.on('requestfailed', (request) => {
      failed.push({ url: request.url(), error: request.failure() ? request.failure().errorText : 'request failed' });
    });
    const response = await page.goto(preview.url + '/' + entryPath.replace(/^\/+/, ''), { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForTimeout(1000);
    loaded = Boolean(response && response.ok());
    const title = await page.title().catch(() => '');
    await context.close();
    const score = failed.length === 0 && external.size === 0 ? 100 : Math.max(0, 100 - (failed.length * 10) - (external.size * 5));
    return { score, loaded, title, externalDependencies: [...external], failedRequests: failed, previewUrl: preview.url };
  } catch (error) {
    return { score: 0, loaded: false, title: '', externalDependencies: [...external], failedRequests: failed, error: error.message, previewUrl: preview.url };
  } finally {
    if (browser) await browser.close().catch(() => {});
    await preview.close();
  }
}

module.exports = { validateOffline };
