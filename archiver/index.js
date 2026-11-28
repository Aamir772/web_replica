'use strict';

const { buildFromDirectory } = require('../lib/crawler/archive-builder');

module.exports = (sourceDirectory, zipName, callback) => {
  buildFromDirectory(sourceDirectory, zipName).then(
    (result) => callback(null, result.file),
    (error) => callback(error, zipName)
  );
};
