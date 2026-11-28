'use strict';

const { PNG } = require('pngjs');

function comparePngBuffers(originalBuffer, archivedBuffer) {
  let original;
  let archived;
  try {
    original = PNG.sync.read(originalBuffer);
    archived = PNG.sync.read(archivedBuffer);
  } catch (error) {
    return { ok: false, reason: 'Could not decode PNG screenshots: ' + error.message, similarity: 0, diffPixels: 0, totalPixels: 0, diffBuffer: null };
  }
  if (original.width !== archived.width || original.height !== archived.height) {
    return { ok: false, reason: 'Screenshot dimensions differ (' + original.width + 'x' + original.height + ' vs ' + archived.width + 'x' + archived.height + ').', similarity: 0, diffPixels: original.width * original.height, totalPixels: original.width * original.height, diffBuffer: null };
  }
  const diff = new PNG({ width: original.width, height: original.height });
  let diffPixels = 0;
  const totalPixels = original.width * original.height;
  for (let i = 0; i < original.data.length; i += 4) {
    const delta = Math.abs(original.data[i] - archived.data[i]) + Math.abs(original.data[i + 1] - archived.data[i + 1]) + Math.abs(original.data[i + 2] - archived.data[i + 2]);
    if (delta > 30) {
      diffPixels++;
      diff.data[i] = 255;
      diff.data[i + 1] = 0;
      diff.data[i + 2] = 0;
      diff.data[i + 3] = 255;
    } else {
      diff.data[i] = archived.data[i];
      diff.data[i + 1] = archived.data[i + 1];
      diff.data[i + 2] = archived.data[i + 2];
      diff.data[i + 3] = 90;
    }
  }
  const similarity = totalPixels ? Math.round((1 - diffPixels / totalPixels) * 100) : 100;
  return { ok: true, reason: diffPixels === 0 ? 'No visual differences detected.' : diffPixels + ' of ' + totalPixels + ' pixels differ.', similarity, diffPixels, totalPixels, diffBuffer: PNG.sync.write(diff) };
}

module.exports = { comparePngBuffers };
