'use strict';

function evaluateCompletion(job, report) {
  const counters = (job && job.counters) || {};
  const summary = report && report.summary ? report.summary : {};
  const categories = summary.categories || {};
  const overall = summary.overallScore || summary.fidelityScore || report && report.fidelityScore || 0;
  const visual = categories.visual !== undefined ? categories.visual : overall;
  const content = categories.content !== undefined ? categories.content : overall;
  const structural = categories.structural !== undefined ? categories.structural : overall;
  const assets = categories.assets !== undefined ? categories.assets : overall;
  const links = categories.links !== undefined ? categories.links : overall;
  const offline = categories.offline !== undefined ? categories.offline : overall;
  const downloadSuccess = (counters.pagesDone || 0) + (counters.assetsDone || 0) > 0;
  const captureSuccess = (counters.pagesDone || 0) > 0;
  const renderingSuccess = job && job.config && job.config.browserRendering ? (counters.renderedPages || 0) >= Math.max(1, Math.floor((counters.pagesDone || 0) * 0.5)) : true;
  const structuralSuccess = structural >= 70;
  const visualSuccess = visual >= 70;
  const offlineSuccess = offline >= 70;
  const validationSuccess = overall >= 70;
  const finalStatus = !downloadSuccess ? 'failed' : (!captureSuccess ? 'failed' : (validationSuccess ? 'completed' : 'completed_with_warnings'));
  return {
    downloadSuccess,
    captureSuccess,
    renderingSuccess,
    structuralSuccess,
    visualSuccess,
    offlineSuccess,
    validationSuccess,
    finalStatus,
    overallScore: overall
  };
}

module.exports = { evaluateCompletion };
