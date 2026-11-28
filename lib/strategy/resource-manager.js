'use strict';

class ResourceManager {
  constructor(limits = {}) {
    this.limits = Object.assign({ maxConcurrency: 10, maxMemoryMB: 512 }, limits);
  }

  usage() {
    const memory = process.memoryUsage();
    return {
      rssMB: Math.round(memory.rss / 1048576),
      heapUsedMB: Math.round(memory.heapUsed / 1048576),
      heapTotalMB: Math.round(memory.heapTotal / 1048576),
      cpuUsage: process.cpuUsage()
    };
  }

  adjustConcurrency(requested, queueSize) {
    const safe = Math.max(1, Math.min(this.limits.maxConcurrency, Number(requested) || 1));
    if (queueSize > 100) return Math.min(safe, 4);
    return safe;
  }

  withinMemoryLimit() {
    return this.usage().rssMB <= this.limits.maxMemoryMB;
  }

  diskUsage(directory) {
    const fs = require('fs');
    const path = require('path');
    let total = 0;
    function walk(current) {
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const target = path.join(current, entry.name);
        if (entry.isDirectory()) walk(target);
        else total += fs.statSync(target).size;
      }
    }
    try { if (directory && fs.existsSync(directory)) walk(directory); } catch (error) { /* Best-effort telemetry. */ }
    return { bytes: total, mb: Math.round(total / 1048576) };
  }
}

module.exports = { ResourceManager };
