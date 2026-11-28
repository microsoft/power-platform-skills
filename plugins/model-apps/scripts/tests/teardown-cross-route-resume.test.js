'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test } = require('node:test');
const { ENVIRONMENT, runOn } = require('./helpers/teardown-both-routes.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { APP_ROW, PAGE_ROW, FIRST_RELATIONSHIP, NEXT_RELATIONSHIP, cuts, paths, readOrg, scenarios } = require('./helpers/teardown-rollback-scenarios.js');
const { SNAPSHOT_FILE } = require('../lib/apply-snapshot-store.js');

const suite = require.resolve('./helpers/teardown-rollback-scenarios.js');
const MILESTONE = "/EntityDefinitions(LogicalName='contoso_milestone')";
const endings = {
  complete: '✓ teardown complete — 12 deleted, 0 not found, 0 failed (12 steps)',
  'before-first-delete': '✓ teardown complete — 12 deleted, 0 not found, 0 failed (12 steps)',
  'after-app-delete': '✓ teardown complete — 11 deleted, 1 not found, 0 failed (12 steps)',
  'before-completion-scan': '✓ teardown complete — 10 deleted, 2 not found, 0 failed (12 steps)',
  'between-relationship-deletes': '✓ teardown complete — 9 deleted, 3 not found, 0 failed (12 steps)',
  'between-table-deletes': '✓ teardown complete — 7 deleted, 5 not found, 0 failed (12 steps)',
};

function end(run, point) {
  assert.deepEqual(run.refused, [], 'each request was answered by the fake service on the chosen route');
  assert.deepEqual([run.status, run.signal], [0, null], `${run.stdout}\n${run.stderr}`);
  assert.equal(JSON.parse(run.stdout).ok, true);
  assert.deepEqual(run.stderr.split(/\r?\n/).filter((line) => /teardown (?:complete|finished with errors)/.test(line)), [endings[point]]);
}

const rowOf = (url) => decodeURIComponent(new URL(url, ENVIRONMENT).pathname).replace(/^\/api\/data\/v9\.0/, '');

function sentDeletes(run) {
  return run.requests.flatMap((req) => req.method === 'DELETE' ? [rowOf(req.url)]
    : req.method === 'POST' && req.url.endsWith('/$batch')
      ? [...req.body.matchAll(/^DELETE (\S+) HTTP\/1\.1\r?$/gm)].map((match) => rowOf(match[1]))
      : []);
}

function expectAbsentTable(run) {
  const { transcript } = run;
  const requests = transcript.filter(({ ev }) => ev === 'request').sort((a, b) => a.n - b.n);
  const index = requests.findIndex((req) => req.method === 'DELETE' && rowOf(req.url) === MILESTONE);
  // The SDK checks for dependent workflows between the table handler's own
  // metadata read and the by-name delete. A different step's read is not proof.
  const [read, dependencies, remove] = requests.slice(index - 2, index + 1);
  assert.deepEqual([read?.method, read && rowOf(read.url), read && new URL(read.url).searchParams.get('$select')],
    ['GET', '/EntityDefinitions', 'LogicalName,SchemaName,EntitySetName,DisplayName,IsCustomEntity'],
    'the table step reads its metadata before its by-name DELETE');
  assert.equal(dependencies.method, 'GET');
  assert.equal(rowOf(dependencies.url), '/workflows');
  assert.match(new URL(dependencies.url).searchParams.get('$filter'), /^primaryentity eq 'contoso_milestone' and /);
  const replyTo = (req) => {
    const answers = transcript.filter(({ ev, n }) => ev === 'socket-answer' && n === req.n);
    assert.equal(answers.length, 1, `one answer for ${req.method} ${req.url}`);
    return answers[0];
  };
  const listed = replyTo(read);
  assert.ok(transcript.indexOf(listed) < transcript.indexOf(remove), 'the table read completed before the DELETE was sent');
  assert.equal(listed.status, 200);
  assert.deepEqual(JSON.parse(listed.text).value.map(({ LogicalName }) => LogicalName),
    ['account', 'contoso_project', 'contoso_task'], 'the table metadata list no longer contains contoso_milestone');
  const absent = replyTo(remove);
  assert.equal(absent.status, 404, 'the service answers not-found for the already-removed table');
  assert.deepEqual(JSON.parse(absent.text), { error: { code: '0x80040217', message: 'The record does not exist.' } });

  const progress = run.stderr.split(/\r?\n/).filter((line) => / table contoso_milestone\b/.test(line));
  assert.deepEqual(progress, ['  [7/12] ⊘ table contoso_milestone (not found)'], 'the table is reported as absent, not deleted');
  const result = JSON.parse(run.stdout);
  assert.ok(result.skipped.includes('table contoso_milestone'));
  assert.ok(!result.deleted.table.includes('contoso_milestone'));
  return { requests: run.requests, answers: transcript.filter(({ ev }) => ev === 'socket-answer'), stdout: run.stdout, progress };
}

function interrupted(run, point) {
  assert.deepEqual(run.refused, [], run.stderr);
  assert.deepEqual(run.transcript.filter(({ ev }) => ev === 'interrupted'), [{ ev: 'interrupted', point }], run.stderr);
  assert.deepEqual(run.cancel, [{ ev: 'cancel', signal: 'SIGINT', handled: false }]);
  assert.deepEqual([run.status, run.signal], process.platform === 'win32' ? [1, null] : [null, 'SIGINT']);
  assert.equal(run.stdout, '', 'the interrupted process never reported completion');
  const tombstone = run.workspace[SNAPSHOT_FILE];
  assert.match(tombstone, /"eligible":\s*false/);
  assert.match(tombstone, /"teardowns":\s*\[\s*\{/);
  assert.equal(Object.keys(run.workspace).filter((name) => /^app-build\..+\.lock$/.test(name)).length, 1);
}

describe('teardown resumes after changing its apply route', { concurrency: 2 }, () => {
  const root = makeTempDir('teardown-cross-route-');
  const start = fs.mkdtempSync(path.join(root, 'start-'));
  scenarios.complete.setup({ runDir: start, environment: ENVIRONMENT });
  let control;
  let tableResume;
  const complete = () => control ??= runOn('older', suite, 'complete', start, { root });
  for (const [firstRoute, secondRoute] of [['older', 'engine'], ['engine', 'older']]) {
    for (const point of cuts) {
      test(`${firstRoute} to ${secondRoute}: ${point}`, async () => {
        const reference = await complete();
        end(reference, 'complete');
        const first = await runOn(firstRoute, suite, point, start, { root });
        interrupted(first, point);
        const { gone: applied, exited } = readOrg(paths(first.runDir));
        assert.equal(exited, first.pid, 'the workspace is held by the child that just exited');
        const receipts = Object.keys(first.workspace).filter((name) => name.startsWith('page-ownership.')).map((name) => name.split('.')[1]).sort();
        assert.deepEqual(receipts, point === 'before-first-delete' ? ['created', 'pending']
          : point === 'after-app-delete' ? ['created', 'pending', 'teardown'] : []);
        if (point === 'before-first-delete') {
          assert.deepEqual([...applied], []);
          assert.deepEqual(sentDeletes(first), [], 'the stop is before any delete was sent');
        } else {
          assert.ok(applied.has(APP_ROW), 'the app change set applied');
          assert.equal(applied.has(PAGE_ROW), point !== 'after-app-delete', 'the page delete applied only beyond the app stop');
          if (point === 'between-relationship-deletes') {
            assert.ok(applied.has(FIRST_RELATIONSHIP));
            assert.ok(!applied.has(NEXT_RELATIONSHIP));
          }
          if (point === 'between-table-deletes') {
            assert.ok(applied.has(MILESTONE));
            assert.ok(!applied.has("/EntityDefinitions(LogicalName='contoso_task')"));
          }
        }

        // Restart in the same workspace and fake service left by the dead child.
        const resumed = await runOn(secondRoute, suite, 'complete', start, { root, reuse: first.runDir });
        // The table handler (sdk-teardown.js) always sends a by-name DELETE
        // after its metadata read, and only counts a 404 as absent when that
        // read found no table. No other previously applied DELETE may reappear.
        const tableCut = point === 'between-table-deletes';
        assert.deepEqual(sentDeletes(resumed).filter((row) => applied.has(row)), tableCut ? [MILESTONE] : [],
          'already applied deletes must not be sent again except for the one by-name table DELETE');
        if (tableCut) {
          const observed = expectAbsentTable(resumed);
          if (tableResume) assert.deepEqual(observed, tableResume, 'both resume routes agree on the wire and the absent table result');
          tableResume = observed;
        }
        end(resumed, point);
        assert.deepEqual(readOrg(paths(resumed.runDir)).gone, readOrg(paths(reference.runDir)).gone, 'the same service rows are gone as in an uninterrupted run');
        assert.deepEqual(resumed.workspace, reference.workspace, 'receipts, tombstone and lease end as in the uninterrupted run');
        assert.deepEqual(resumed.workspace, {}, 'the page receipts, tombstone and lease are all removed on success');
      });
    }
  }

  // The other direction of the same probe: the interrupted child's id reads alive at the restart (a busy machine gave it to
  // another process). Its lock's owner stamp still proves it gone, so the restart takes the lock over and completes; its
  // tombstone entry carries the bare id only, so the restart cannot tell it from a teardown still running and keeps the
  // snapshot. What each route says of that is pinned here; the engine route's words promise nothing of the other run.
  for (const route of ['older', 'engine']) {
    test(`${route}: a restart whose interrupted run's id reads alive completes and keeps the snapshot, and says why`, async () => {
      const first = await runOn(route, suite, 'before-first-delete', start, { root });
      interrupted(first, 'before-first-delete');
      const resumed = await runOn(route, suite, 'complete-owner-alive', start, { root, reuse: first.runDir });
      end(resumed, 'before-first-delete');
      assert.deepEqual(Object.keys(resumed.workspace), [SNAPSHOT_FILE], 'only the tombstone stays: receipts and lease are gone');
      const kept = JSON.parse(resumed.workspace[SNAPSHOT_FILE]);
      assert.deepEqual([kept.eligible, kept.teardowns.map((t) => t.pid)], [false, [first.pid]], 'the interrupted run is the entry kept');
      const result = JSON.parse(resumed.stdout);
      const said = resumed.stderr.split(/\r?\n/).filter((line) => line.startsWith('▸ the changed-only snapshot stays tombstoned'));
      if (route === 'older') {
        assert.equal(result.snapshotKept, '1 other teardown(s) of this workspace are still running');
        assert.deepEqual(said, ['▸ the changed-only snapshot stays tombstoned: 1 other teardown(s) of this workspace are still running. The last of them to finish removes it.']);
      } else {
        const words = `it still lists 1 other teardown(s) of this workspace (pid ${first.pid}) whose process id is in use, and this run cannot tell `
          + 'whether that is a teardown still running or another process that now has its id. Once no other teardown of this app is running, '
          + 're-run this teardown to remove the snapshot (an entry stops counting 5 minutes after it was last seen).';
        assert.equal(result.snapshotKept, words);
        assert.deepEqual(said, [`▸ the changed-only snapshot stays tombstoned: ${words}`]);
        assert.doesNotMatch(resumed.stderr, /last of them to finish removes it/, 'no promise that another run removes it');
      }
    });
  }
});
