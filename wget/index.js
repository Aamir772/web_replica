'use strict';

const { manager } = require('../lib/runtime');

module.exports = (socket, data, onFinished) => {
  const done = typeof onFinished === 'function' ? onFinished : () => {};
  const owner = data && typeof data.token === 'string' && data.token ? data.token : 'legacy';
  const send = (payload) => socket.emit(owner, payload);
  let jobId = null;

  const listener = (event, payload) => {
    if (!payload || payload.jobId !== jobId) return;
    if (event === 'job:log') send({ progress: payload.message });
    else if (event === 'job:error') send({ error: payload.error });
    else if (event === 'job:complete') {
      if (payload.status === 'cancelled') send({ error: 'Cancelled' });
      else send({ progress: 'Completed', file: payload.archiveFile });
      done();
    }
  };
  manager.addListener(listener);

  manager.start({ website: data && data.website, config: data && data.config, ownerClientId: owner })
    .then((job) => { jobId = job.id; })
    .catch((error) => {
      send({ error: error.message });
      manager.removeListener(listener);
      done();
    });

  return {
    cancel() {
      if (jobId) manager.stop(jobId, 'Cancelled by client').catch(() => {});
      manager.removeListener(listener);
    }
  };
};
