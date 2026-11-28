'use strict';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Scheduler {
  constructor(options = {}) {
    this.concurrency = Math.max(1, Math.min(10, Number(options.concurrency) || 1));
    this.intervalMs = Math.max(0, Number(options.intervalMs) || 0);
    this.signal = options.signal;
    this.lastRequestAt = 0;
  }

  async waitForTurn() {
    const now = Date.now();
    const remaining = this.lastRequestAt + this.intervalMs - now;
    if (remaining > 0) await delay(Math.min(remaining, 5000));
    this.lastRequestAt = Date.now();
  }

  async run(queue, worker) {
    const runners = [];
    for (let index = 0; index < this.concurrency; index++) runners.push(this.runWorker(queue, worker));
    await Promise.all(runners);
  }

  async runWorker(queue, worker) {
    while (!this.signal || !this.signal.aborted) {
      const item = queue.next();
      if (!item) {
        const counts = queue.counts();
        if (counts.pending === 0 && counts.active === 0) return;
        await delay(25);
        continue;
      }
      try {
        await this.waitForTurn();
        if (this.signal && this.signal.aborted) {
          queue.requeueActive();
          return;
        }
        const outcome = await worker(item);
        if (outcome === false) queue.discard(item);
        else queue.complete(item);
      } catch (error) {
        if (this.signal && this.signal.aborted) queue.requeue(item);
        else queue.fail(item, error, worker.retries || 0);
      }
    }
  }
}

module.exports = { Scheduler, delay };
