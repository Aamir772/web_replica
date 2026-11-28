'use strict';

const { manager, store } = require('../lib/runtime');

const CLIENT_ID = /^[a-zA-Z0-9_-]{1,64}$/;

function reply(acknowledge, payload) {
  if (typeof acknowledge === 'function') acknowledge(payload);
}

function clientIdOf(data) {
  return data && typeof data.clientId === 'string' && CLIENT_ID.test(data.clientId) ? data.clientId : null;
}

module.exports = (io) => {
  manager.onEvent = (event, payload) => {
    if (payload && CLIENT_ID.test(payload.ownerClientId || '')) {
      io.to('owner:' + payload.ownerClientId).emit(event, payload);
    }
  };

  io.on('connection', (socket) => {
    socket.jobs = new Set();

    socket.on('register', (data) => {
      const clientId = clientIdOf(data);
      if (!clientId) return;
      socket.clientId = clientId;
      socket.join('owner:' + clientId);
    });

    socket.on('job:analyze', async (data, acknowledge) => {
      try {
        const clientId = clientIdOf(data);
        if (!clientId) throw new Error('Invalid client session.');
        if (!data || typeof data.website !== 'string') throw new Error('Please enter a website URL.');
        const analysis = await manager.analyze({ website: data.website, config: data.config, createJob: false });
        reply(acknowledge, { ok: true, profile: analysis.profile, recommendedConfig: analysis.recommendedConfig });
      } catch (error) {
        reply(acknowledge, { ok: false, error: error.message });
      }
    });

    socket.on('job:start', async (data, acknowledge) => {
      try {
        const clientId = clientIdOf(data);
        if (!clientId) throw new Error('Invalid client session.');
        if (!data || typeof data.website !== 'string') throw new Error('Please enter a website URL.');
        const job = await manager.start({ website: data.website, config: data.config, ownerClientId: clientId });
        socket.join('owner:' + clientId);
        socket.jobs.add(job.id);
        reply(acknowledge, { ok: true, jobId: job.id });
      } catch (error) {
        reply(acknowledge, { ok: false, error: error.message });
      }
    });

    const control = (name, action) => {
      socket.on(name, async (data, acknowledge) => {
        try {
          const clientId = clientIdOf(data);
          const jobId = data && data.jobId;
          const job = store.read(jobId);
          if (!clientId || !job || job.ownerClientId !== clientId) throw new Error('This job is not available for this session.');
          const result = await action(jobId);
          reply(acknowledge, { ok: true, job: result });
        } catch (error) {
          reply(acknowledge, { ok: false, error: error.message });
        }
      });
    };

    control('job:stop', async (jobId) => manager.stop(jobId, 'Stopped by user'));
    control('job:resume', async (jobId) => manager.resume(jobId));
    control('job:retry', async (jobId) => manager.retryFailed(jobId));
    socket.on('job:validate', async (data, acknowledge) => {
      try {
        const clientId = clientIdOf(data);
        const jobId = data && data.jobId;
        const job = store.read(jobId);
        if (!clientId || !job || job.ownerClientId !== clientId) throw new Error('This job is not available for this session.');
        const { validateJob } = require('../lib/validation/validation-manager');
        const report = await validateJob(store, jobId, data && data.options);
        reply(acknowledge, { ok: true, validationScore: report.summary.overallScore });
      } catch (error) {
        reply(acknowledge, { ok: false, error: error.message });
      }
    });

    socket.on('disconnect', () => {
      for (const jobId of socket.jobs) {
        const job = store.read(jobId);
        if (job && job.config.cancelOnDisconnect && ['running', 'queued'].includes(job.status)) {
          manager.stop(jobId, 'Client disconnected');
        }
      }
      socket.jobs.clear();
    });
  });
};
