'use strict';

class RouteCoverageManager {
  constructor() {
    this.routes = new Map();
  }

  add(url, source = 'discovery', depth = 0) {
    if (!url || this.routes.has(url)) return false;
    this.routes.set(url, { url, source, depth, status: 'discovered', attempts: 0, priority: this.priorityFor(source, depth), updatedAt: new Date().toISOString() });
    return true;
  }

  mark(url, status, details = {}) {
    const route = this.routes.get(url);
    if (!route) return false;
    route.status = status;
    route.attempts = details.attempts === undefined ? route.attempts : details.attempts;
    route.details = details;
    route.updatedAt = new Date().toISOString();
    return true;
  }

  priorityFor(source, depth) {
    let score = 0;
    if (source === 'sitemap') score += 40;
    if (source === 'rendered-dom') score += 30;
    if (source === 'navigation') score += 20;
    score += Math.max(0, 20 - (depth * 5));
    return score;
  }

  pending() {
    return [...this.routes.values()].filter((route) => route.status === 'discovered' || route.status === 'queued').sort((a, b) => b.priority - a.priority);
  }

  summary() {
    const values = [...this.routes.values()];
    const count = (status) => values.filter((route) => route.status === status).length;
    return {
      total: values.length,
      discovered: count('discovered'),
      queued: count('queued'),
      captured: count('captured'),
      rendered: count('rendered'),
      validated: count('validated'),
      failed: count('failed'),
      skipped: count('skipped'),
      blocked: count('blocked'),
      uncovered: values.filter((route) => !['captured', 'rendered', 'validated'].includes(route.status)).map((route) => route.url)
    };
  }
}

module.exports = { RouteCoverageManager };
