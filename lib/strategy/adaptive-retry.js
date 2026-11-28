'use strict';

class AdaptiveRetryManager {
  constructor(limits = {}) {
    this.maxRetries = Math.max(0, Number(limits.maxRetries) || 2);
    this.history = [];
  }

  isRecoverable(issue) {
    const recoverable = ['missing-assets', 'broken-links', 'incomplete-content', 'static-capture-incomplete', 'browser-capture-failed'];
    return recoverable.includes(issue);
  }

  canRetry(issue) {
    const count = this.history.filter((entry) => entry.issue === issue).length;
    return this.isRecoverable(issue) && count < this.maxRetries;
  }

  record(issue, outcome, details = {}) {
    this.history.push({ issue, outcome, details, at: new Date().toISOString() });
  }

  summary() {
    return { maxRetries: this.maxRetries, attempts: this.history.length, history: this.history };
  }
}

module.exports = { AdaptiveRetryManager };
