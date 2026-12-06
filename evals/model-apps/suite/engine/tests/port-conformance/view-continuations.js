'use strict';
// Conformance cases for the writer's `stores.viewContinuations` port (engine/ports/writer.js: the record of an ordinary view create
// that stopped with its outcome unknown), for any host.
//
//   registerViewContinuationsConformance(label, async () => ({ port, workspace(), missing(), plantUntrusted(dir, file, text?), putDraft(dir, id) }))
//     workspace() answers a fresh, empty workspace; missing() a workspace that was never made; plantUntrusted(dir, file, text?) leaves at
//     that record's name `text` (by default `{}`, something that is not a record); putDraft(dir, id) leaves the SDK's draft views/<id>.json in the workspace.
//
// A record is the one the library binding writes (scripts/host/ordinary-view-continuation.js): its exact fields, for the scope its
// file name hashes, so a host that checks what it reads (the Node one does) reads it back.

const test = require('node:test');
const assert = require('node:assert/strict');
const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');

const METHODS = ['readRecord', 'amendRecord', 'holdsDraftFile'];
const VIEW_ID = '11111111-2222-4333-8444-555555555555';
const HEX = 'a'.repeat(64);

// A record and its file name, as host/ordinary-view-continuation.js names them: ordinary-view-create.<sha256 of the scope tuple>.json.
function recordOf(nameKey, extra = {}) {
  const scope = { environmentFingerprint: HEX, appUniqueName: 'contoso_app', solutionUniqueName: 'contososolution', table: 'contoso_project', queryType: 0, nameKey };
  const file = `ordinary-view-create.${sha256(JSON.stringify([scope.environmentFingerprint, scope.appUniqueName, scope.solutionUniqueName, scope.table, scope.queryType, scope.nameKey]))}.json`;
  return { file, record: { schemaVersion: 1, ...scope, viewId: VIEW_ID, definitionSha256: HEX, draftSha256: 'b'.repeat(64), phase: 'sent', revision: 'r1', ...extra } };
}

function registerViewContinuationsConformance(label, makeFixture) {
  const run = (name, body) => test(`${label}: viewContinuations: ${name}`, async () => body(await makeFixture()));

  run('the store has readRecord, amendRecord and holdsDraftFile', async ({ port }) => {
    for (const method of METHODS) assert.equal(typeof port[method], 'function', method);
  });

  run('a record that is not there, or a workspace never made, reads as null', async ({ port, workspace, missing }) => {
    const { file } = recordOf('open projects');
    assert.equal(port.readRecord(workspace(), file), null);
    assert.equal(port.readRecord(missing(), file), null);
  });

  run('a change is handed the record as it is now: what it answers is written and read back, null leaves it, false removes it', async ({ port, workspace }) => {
    const ws = workspace();
    const { file, record } = recordOf('open projects');
    const seen = [];
    assert.equal(port.amendRecord(ws, file, (now) => { seen.push(now); return record; }), undefined);
    assert.deepEqual(port.readRecord(ws, file), record);
    const proved = { ...record, phase: 'proved', revision: 'r2' };
    port.amendRecord(ws, file, (now) => { seen.push(now); return proved; });
    port.amendRecord(ws, file, (now) => { seen.push(now); return null; });
    assert.deepEqual(port.readRecord(ws, file), proved);
    port.amendRecord(ws, file, (now) => { seen.push(now); return false; });
    assert.equal(port.readRecord(ws, file), null);
    assert.deepEqual(seen, [null, record, proved, proved]);
  });

  run('a change that refuses changes nothing, and the refusal is what the store throws', async ({ port, workspace }) => {
    const ws = workspace();
    const { file, record } = recordOf('active projects');
    port.amendRecord(ws, file, () => record);
    const refusal = new Error('another build changed it meanwhile');
    assert.throws(() => port.amendRecord(ws, file, () => { throw refusal; }), (e) => e === refusal);
    assert.deepEqual(port.readRecord(ws, file), record);
  });

  run('records of two scopes are apart', async ({ port, workspace }) => {
    const ws = workspace();
    const a = recordOf('a view');
    const b = recordOf('b view');
    port.amendRecord(ws, a.file, () => a.record);
    assert.equal(port.readRecord(ws, b.file), null);
    assert.deepEqual(port.readRecord(ws, a.file), a.record);
  });

  run('a record with a field this build does not write, or of another schema version, is refused by name, and a change is not asked', async ({ port, workspace, plantUntrusted }) => {
    const ws = workspace();
    for (const extra of [{ note: 'hand edited' }, { schemaVersion: 2 }]) {
      const { file, record } = recordOf('later view', extra);
      plantUntrusted(ws, file, `${JSON.stringify(record)}\n`);
      assert.throws(() => port.readRecord(ws, file), (e) => e.message.endsWith(`${file} is not a view create record this build can read`), JSON.stringify(extra));
      const asked = [];
      assert.throws(() => port.amendRecord(ws, file, (now) => { asked.push(now); return null; }), /is not a view create record this build can read/);
      assert.deepEqual(asked, []);
    }
  });

  run('a record it cannot trust is never read as none: the read throws, and a change throws without being asked', async ({ port, workspace, plantUntrusted }) => {
    const ws = workspace();
    const { file, record } = recordOf('broken view');
    plantUntrusted(ws, file);
    assert.throws(() => port.readRecord(ws, file));
    const asked = [];
    assert.throws(() => port.amendRecord(ws, file, (now) => { asked.push(now); return record; }));
    assert.deepEqual(asked, []);
  });

  run('holdsDraftFile answers whether the workspace holds views/<id>.json, and false for a workspace never made', async ({ port, workspace, missing, putDraft }) => {
    const ws = workspace();
    assert.equal(port.holdsDraftFile(ws, VIEW_ID), false);
    putDraft(ws, VIEW_ID);
    assert.equal(port.holdsDraftFile(ws, VIEW_ID), true);
    assert.equal(port.holdsDraftFile(ws, '99999999-2222-4333-8444-555555555555'), false);
    assert.equal(port.holdsDraftFile(missing(), VIEW_ID), false);
  });
}

module.exports = { registerViewContinuationsConformance, recordOf };
