'use strict';

const crypto = require('crypto');
const { validateTarget } = require('../security/url-security');

const SAFE_LABELS = /menu|nav|tab|accordion|expand|more|details|faq|dropdown|banner|notice|cookie|search|load more|show/i;
const UNSAFE_LABELS = /buy|purchase|checkout|delete|remove|submit|login|sign|pay|order|transfer|confirm/i;

function safeCandidate(text, role, tag, expanded) {
  const label = String(text || '').trim();
  if (UNSAFE_LABELS.test(label)) return false;
  if (expanded === 'true') return false;
  if (role === 'tab' || tag === 'summary' || tag === 'details') return true;
  if (SAFE_LABELS.test(label)) return true;
  if (role === 'button' && label.length > 0 && label.length < 80) return true;
  return false;
}

async function captureInteractiveStates(url, options = {}) {
  const limit = Math.max(0, Math.min(12, Number(options.limit) || 8));
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || 10000);
  const allowLocal = Boolean(options.allowLocal);
  let playwright;
  try {
    playwright = require('playwright');
  } catch (error) {
    return { available: false, reason: 'Playwright is not installed.', states: [] };
  }
  let browser;
  const states = [];
  try {
    browser = await playwright.chromium.launch({ headless: true, args: ['--disable-extensions', '--disable-background-networking', '--no-sandbox'] });
    const context = await browser.newContext({ javaScriptEnabled: true, serviceWorkers: 'block', acceptDownloads: false, viewport: options.viewport || { width: 1366, height: 768 } });
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);
    await page.route('**/*', async (route) => {
      const target = route.request().url();
      if (!options.scope || !options.scope.isInScope(target)) { await route.abort(); return; }
      try { await validateTarget(target, { allowLocal }); await route.continue(); } catch (error) { await route.abort(); }
    });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await page.waitForLoadState('networkidle', { timeout: Math.min(2000, timeoutMs) }).catch(() => {});
    await page.waitForTimeout(Math.min(500, Math.max(0, Number(options.stabilizationMs) || 500)));

    const candidates = await page.evaluate(() => {
      const elements = Array.from(document.querySelectorAll('button, [role="tab"], summary, [aria-haspopup], [aria-expanded]'));
      return elements.map((element, index) => {
        const rect = element.getBoundingClientRect();
        return {
          index,
          tag: element.tagName.toLowerCase(),
          role: element.getAttribute('role') || '',
          text: (element.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 120),
          ariaExpanded: element.getAttribute('aria-expanded'),
          ariaHasPopup: element.getAttribute('aria-haspopup'),
          visible: rect.width > 0 && rect.height > 0
        };
      }).filter((item) => item.visible);
    });

    for (const candidate of candidates) {
      if (states.length >= limit) break;
      if (!safeCandidate(candidate.text, candidate.role, candidate.tag, candidate.ariaExpanded)) continue;
      const locator = page.locator('button, [role="tab"], summary, [aria-haspopup], [aria-expanded]').nth(candidate.index);
      let beforeUrl = page.url();
      try {
        await locator.click({ timeout: Math.min(2000, timeoutMs) });
        await page.waitForTimeout(Math.min(750, Math.max(100, Number(options.stabilizationMs) || 500)));
        const screenshot = await page.screenshot({ type: 'png', fullPage: false }).catch(() => null);
        const html = await page.content();
        const discoveredLinks = await page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).map((element) => element.getAttribute('href')).filter(Boolean));
        const discoveredAssets = await page.evaluate(() => {
          const urls = [];
          for (const element of document.querySelectorAll('img[src], script[src], link[href]')) {
            const value = element.getAttribute('src') || element.getAttribute('href');
            if (value) urls.push(value);
          }
          return urls;
        });
        states.push({
          id: crypto.createHash('sha256').update(url + ':' + candidate.index + ':' + candidate.text).digest('hex').slice(0, 12),
          pageUrl: url,
          interactionType: candidate.role === 'tab' ? 'tab' : candidate.tag === 'summary' ? 'accordion' : 'toggle',
          elementDescription: candidate.text || candidate.role || candidate.tag,
          result: 'captured',
          screenshot,
          domSnippet: html.slice(0, 20000),
          discoveredUrls: discoveredLinks,
          discoveredAssets,
          validationStatus: 'pending',
          capturedAt: new Date().toISOString()
        });
      } catch (error) {
        states.push({
          id: crypto.createHash('sha256').update(url + ':' + candidate.index + ':' + candidate.text).digest('hex').slice(0, 12),
          pageUrl: url,
          interactionType: candidate.role === 'tab' ? 'tab' : candidate.tag === 'summary' ? 'accordion' : 'toggle',
          elementDescription: candidate.text || candidate.role || candidate.tag,
          result: 'failed',
          screenshot: null,
          domSnippet: '',
          discoveredUrls: [],
          discoveredAssets: [],
          validationStatus: 'failed',
          error: error.message,
          capturedAt: new Date().toISOString()
        });
      }
      // Reset to the original page before testing the next candidate.
      if (page.url() !== beforeUrl) await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => {});
      else await page.reload({ waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => {});
      await page.waitForTimeout(250).catch(() => {});
    }

    await context.close();
  } catch (error) {
    if (browser) await browser.close().catch(() => {});
    return { available: false, reason: error.message, states };
  }
  if (browser) await browser.close().catch(() => {});
  return { available: true, reason: null, states };
}

module.exports = { captureInteractiveStates, safeCandidate };
