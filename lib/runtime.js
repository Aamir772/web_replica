'use strict';

const { JobStore } = require('./crawler/job-store');
const { CrawlManager } = require('./crawler/crawl-manager');

const store = new JobStore();
const manager = new CrawlManager(store);

module.exports = { manager, store };
