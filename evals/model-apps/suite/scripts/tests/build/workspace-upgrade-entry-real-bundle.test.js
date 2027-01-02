'use strict'; // @test area=build layer=root kind=behaviour
// REAL BUNDLES: a `.maker-workspace` the PREVIOUS release wrote, and a download or a teardown as the FIRST thing this release does
// with it — no build of this release has re-read a copy first. Each path starts from the state the previous release's bundle left
// (helpers/workspace-upgrade.js) and is compared with the same step on a workspace this release's bundle wrote. See
// workspace-upgrade-real-bundle.test.js for how an old copy is read, and for the rebuilds. Each path runs on the workspace the previous
// release left, and, as its own case, with every copy stamped one projection version older (the previous release can project at this
// bundle's own version, so its workspace alone is not a stale one).
//   DOWNLOAD  reads the environment through a throwaway workspace and writes the spec and its baseline into the app folder that holds
//             the old workspace: it writes nothing to the environment and gives the spec a current workspace gives
//   TEARDOWN  fences the old workspace while it deletes: it deletes what it deletes after a current build, and leaves the environment
//             as it was before the build (but the build's publisher)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { diffContents } = require('../helpers/lifecycle-harness.js');
const { PREVIOUS_RELEASES, skipWithoutPrevious } = require('../helpers/previous-bundle.js');
const { startFrom, stage, withoutIds, appUniqueName, kitchenSinkSpec } = require('../helpers/workspace-upgrade.js');

const WORKSPACES = [[false, 'the previous release\'s workspace'], [true, 'a workspace whose copies are all one projection version older']];

// Each run is made once: the control, beside this release's own workspace, is every release's.
const once = (run) => {
  const made = new Map();
  return (which, staleProjection = false) => {
    const key = `${which} ${staleProjection}`;
    if (!made.has(key)) made.set(key, run(which, staleProjection));
    return made.get(key);
  };
};
const downloaded = once(async (which, staleProjection) => {
  const s = await startFrom(which, { staleProjection });
  // Into the app folder itself, beside the old workspace: the download's baseline goes into that workspace.
  s.download = await s.next.measure(() => s.next.download(appUniqueName(kitchenSinkSpec()), s.next.appDir));
  s.afterDownload = s.org.inventory();
  return s;
});
const tornDown = once(async (which, staleProjection) => {
  const s = await startFrom(which, { staleProjection });
  s.teardown = await s.next.measure(() => s.next.teardown(kitchenSinkSpec()));
  s.afterTeardown = s.org.inventory();
  s.afterTeardownContents = s.org.contents();
  return s;
});

for (const release of PREVIOUS_RELEASES) for (const [staleProjection, workspace] of WORKSPACES) test(`upgrade from ${release}: a first download beside ${workspace} writes nothing to the environment and gives the spec a current workspace gives`, { skip: skipWithoutPrevious(release) }, async () => {
  const [upgrade, control] = [await downloaded(release, staleProjection), await downloaded('current')];
  stage(upgrade.build, 'previous release\'s build');
  const download = stage(upgrade.download, 'download').value;
  const current = stage(control.download, 'control download').value;
  assert.equal(download.emitted.ok, true, download.stderr);
  assert.deepEqual(upgrade.download.writes, {}, 'a download writes nothing');
  assert.deepEqual(upgrade.afterDownload, upgrade.afterBuild);
  assert.equal(withoutIds(download.spec), withoutIds(current.spec), 'the same spec, but for the ids the fake mints at random');
  assert.deepEqual(download.stderr.split('\n').sort(), current.stderr.split('\n').sort(), 'and the same warnings');
  assert.ok(fs.existsSync(path.join(upgrade.next.workspaceDir, 'last-applied.json')), 'its baseline is written into the old workspace');
});

for (const release of PREVIOUS_RELEASES) for (const [staleProjection, workspace] of WORKSPACES) test(`upgrade from ${release}: a first teardown over ${workspace} deletes what it deletes after a current build, and leaves the environment as it was`, { skip: skipWithoutPrevious(release) }, async () => {
  const [upgrade, control] = [await tornDown(release, staleProjection), await tornDown('current')];
  stage(upgrade.build, 'previous release\'s build');
  const { value: { result } } = stage(upgrade.teardown, 'teardown');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(upgrade.teardown.writes, stage(control.teardown, 'control teardown').writes, 'the same deletes as after a current build');
  const builtPublisher = upgrade.afterBuild.rows.publishers.filter((p) => !upgrade.seed.rows.publishers.includes(p));
  const now = upgrade.afterTeardown;
  assert.deepEqual({ ...now, rows: { ...now.rows, publishers: now.rows.publishers.filter((p) => !builtPublisher.includes(p)) } }, upgrade.seed, 'every row but the build\'s publisher is as it was before the build');
  assert.deepEqual(diffContents(upgrade.seedContents, upgrade.afterTeardownContents, { added: false }), [], 'and holds exactly what it held');
});
