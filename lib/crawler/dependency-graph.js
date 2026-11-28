'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function graphPath(store, jobId) {
  return path.join(path.dirname(store.resolve(jobId, 'job.json')), 'dependency-graph.json');
}

function loadGraph(store, jobId) {
  try {
    return JSON.parse(fs.readFileSync(graphPath(store, jobId), 'utf8'));
  } catch (error) {
    return { nodes: [], edges: [], updatedAt: null };
  }
}

function saveGraph(store, jobId, graph) {
  graph.updatedAt = new Date().toISOString();
  fs.writeFileSync(graphPath(store, jobId), JSON.stringify(graph, null, 2));
  return graph;
}

function addNode(graph, node) {
  if (!node || !node.id) return graph;
  if (!graph.nodes.some((entry) => entry.id === node.id)) graph.nodes.push(Object.assign({ addedAt: new Date().toISOString() }, node));
  return graph;
}

function addEdge(graph, edge) {
  if (!edge || !edge.source || !edge.target) return graph;
  const key = edge.source + '->' + edge.target + ':' + (edge.type || 'dependency');
  if (!graph.edges.some((entry) => entry.key === key)) graph.edges.push(Object.assign({ key, addedAt: new Date().toISOString() }, edge));
  return graph;
}

function buildGraphFromJob(store, jobId, extras = {}) {
  const graph = loadGraph(store, jobId);
  const manifest = store.getCollection(jobId, 'manifest') || {};
  const inventory = store.getCollection(jobId, 'inventory') || [];
  const job = store.read(jobId);
  const seed = job ? job.seedUrl : null;
  if (seed) addNode(graph, { id: seed, type: 'page', url: seed, localPath: null });
  for (const [url, relative] of Object.entries(manifest)) {
    const type = relative.includes('/css/') ? 'css' : relative.includes('/scripts/') ? 'script' : relative.includes('/images/') ? 'image' : relative.includes('/fonts/') ? 'font' : relative.includes('/media/') ? 'media' : relative.includes('/pages/') ? 'page' : 'asset';
    addNode(graph, { id: url, type, url, localPath: relative });
    if (seed && url !== seed) addEdge(graph, { source: seed, target: url, type: 'discovered-from-seed', discoveryMethod: 'crawl' });
  }
  for (const entry of inventory) {
    if (entry.originalUrl) addNode(graph, { id: entry.originalUrl, type: entry.type || 'asset', url: entry.originalUrl, localPath: entry.localFilename || null, status: entry.status });
  }
  for (const edge of extras.edges || []) addEdge(graph, edge);
  return saveGraph(store, jobId, graph);
}

function dependencySummary(store, jobId) {
  const graph = loadGraph(store, jobId);
  const byType = {};
  for (const node of graph.nodes) byType[node.type] = (byType[node.type] || 0) + 1;
  return { nodeCount: graph.nodes.length, edgeCount: graph.edges.length, byType, updatedAt: graph.updatedAt };
}

module.exports = { addEdge, addNode, buildGraphFromJob, dependencySummary, loadGraph, saveGraph };
