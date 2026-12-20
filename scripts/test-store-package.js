'use strict';
// electron-builder's `afterAllArtifactBuild` hook: on the build server, every Microsoft Store
// package is installed and tried out (test/store-test.js) right after it was made, so a
// package that doesn't work fails the build and is never offered for upload.
const { spawnSync } = require('child_process');
const path = require('path');

module.exports = async function afterAllArtifactBuild({ artifactPaths }) {
  const pkg = artifactPaths.find((p) => /\.(msix|appx)$/i.test(p));
  if (!pkg || !process.env.GITHUB_ACTIONS || process.platform !== 'win32') return [];
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'test', 'store-test.js'), pkg], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('the Store package failed its test');
  return [];
};
