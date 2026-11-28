'use strict';

const { validateTarget } = require('../security/url-security');

class BrowserRenderer {
  constructor(timeoutMs = 10000, options = {}) {
    this.timeoutMs = timeoutMs;
    this.stabilizationMs = Math.max(0, Math.min(5000, Number(options.stabilizationMs) || 750));
    this.captureScreenshots = options.captureScreenshots !== false;
    this.browser = null;
    this.closed = false;
    this.reason = null;
    this.consoleMessages = [];
    this.pageErrors = [];
  }

  async launch() {
    if (this.browser || this.reason) return this.browser;
    let playwright;
    try {
      playwright = require('playwright');
    } catch (error) {
      this.reason = 'Playwright is not installed. Install it with "npm install playwright" and "npx playwright install chromium" to enable rendering.';
      return null;
    }
    try {
      this.browser = await playwright.chromium.launch({
        headless: true,
        args: ['--disable-extensions', '--disable-background-networking', '--disable-popup-blocking', '--no-sandbox']
      });
    } catch (error) {
      this.reason = 'Chromium could not be started: ' + error.message;
      return null;
    }
    return this.browser;
  }

  async render(url, options = {}) {
    const browser = await this.launch();
    if (!browser) return { available: false, html: null, reason: this.reason };
    let context;
    const requests = [];
    const consoleMessages = [];
    const pageErrors = [];
    const viewport = options.viewport || { width: 1366, height: 768 };
    try {
      context = await browser.newContext({
        javaScriptEnabled: true,
        serviceWorkers: 'block',
        acceptDownloads: false,
        viewport
      });
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      page.setDefaultTimeout(this.timeoutMs);
      page.on('console', (message) => {
        if (consoleMessages.length < 50) consoleMessages.push({ type: message.type(), text: message.text() });
      });
      page.on('pageerror', (error) => {
        if (pageErrors.length < 20) pageErrors.push(error && error.message ? error.message : String(error));
      });
      page.on('request', (request) => {
        const target = request.url();
        if (requests.length < 500 && !requests.includes(target)) requests.push(target);
      });
      await page.route('**/*', async (route) => {
        const target = route.request().url();
        if (!options.scope || !options.scope.isInScope(target)) {
          await route.abort();
          return;
        }
        try {
          await validateTarget(target, { allowLocal: options.allowLocal });
          await route.continue();
        } catch (error) {
          await route.abort();
        }
      });
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.timeoutMs });
      await page.waitForLoadState('networkidle', { timeout: Math.min(2000, this.timeoutMs) }).catch(() => {});
      await page.waitForTimeout(this.stabilizationMs);
      const html = await page.content();
      const title = await page.title();
      const meta = await page.evaluate(() => {
        const get = (selector) => {
          const element = document.querySelector(selector);
          return element ? element.getAttribute('content') || element.textContent || '' : '';
        };
        return {
          description: get('meta[name="description"]'),
          canonical: get('link[rel="canonical"]') || get('meta[property="og:url"]'),
          robots: get('meta[name="robots"]')
        };
      }).catch(() => ({}));
      const links = await page.evaluate(() => Array.from(document.querySelectorAll('a[href], area[href]')).map((element) => element.getAttribute('href')).filter(Boolean)).catch(() => []);
      const assets = await page.evaluate(() => {
        const urls = [];
        for (const element of document.querySelectorAll('img[src], script[src], link[href], video[src], audio[src], source[src], iframe[src]')) {
          const value = element.getAttribute('src') || element.getAttribute('href');
          if (value) urls.push(value);
        }
        return urls;
      }).catch(() => []);
      let screenshot = null;
      if (this.captureScreenshots) {
        screenshot = await page.screenshot({ type: 'png', fullPage: false }).catch(() => null);
      }
      await context.close();
      return {
        available: true,
        html,
        title,
        meta,
        links,
        assets,
        requests,
        consoleMessages,
        pageErrors,
        screenshot,
        status: response ? response.status() : null,
        reason: null
      };
    } catch (error) {
      if (context) await context.close().catch(() => {});
      return { available: false, html: null, reason: error.message, consoleMessages, pageErrors, requests };
    }
  }

  async captureScreenshot(url, options = {}) {
    const rendered = await this.render(url, Object.assign({}, options, { captureScreenshot: true }));
    return rendered.available ? rendered.screenshot : null;
  }

  async close() {
    this.closed = true;
    if (this.browser) await this.browser.close().catch(() => {});
    this.browser = null;
  }
}

module.exports = { BrowserRenderer };
