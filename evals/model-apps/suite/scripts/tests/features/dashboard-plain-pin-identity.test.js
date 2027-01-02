'use strict'; // @test area=features layer=root kind=behaviour
// The identity of a plain dashboard's one create (host/dashboard-plain-publication.js) on the engine route. The run's gate screens a
// write at its handoff (final-leave.js `rechecked`) and again at its dispatch facets' check (dispatch-facets.js), and once more for
// every change of the barrier while it was screened; the create pin is one-shot. The gate hands the barrier's pin screen a private
// token of the attempt's issuance (create-facets.js), which the pin screen hands to this pin alone: the pin's record entry is prepared
// once, on the first screen, and only the same attempt — the same address and body, the record entry still the one it prepared — is
// let through again. A second call, a retry under a new issuance, another address or body, a sibling pin, a quarantined record or a
// failed record write is refused, unsent.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { openPlainDashboardPublication } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-plain-publication.js');
const { plainDashboardBuild } = require('../helpers/plain-dashboard-root.js');

const ORG = 'https://contoso.crm.dynamics.com';
const ID = '29e760bb-590e-41e6-beee-efcaba37234c';
const NAME = 'Status board';
const DASH = { name: NAME, tiles: [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] };
const XML = '<form><tabs><tab id="{1}" name="General" showlabel="true"><columns><column width="100%"><sections><section id="{2}" name="S" showlabel="false"><labels><label description="Status" languagecode="1033" /></labels><rows /></section></sections></column></columns></tab></tabs></form>';
const BODY = { formid: ID, name: NAME, description: '', formxml: XML, istabletenabled: false, type: '0' };
const create = (body = BODY, url = `${ORG}/api/data/v9.2/systemforms?$select=formid`) => ({ method: 'POST', url, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const RECORD = /[\\/]dashboard-publication\.[0-9a-f]{64}\.json$/;

// The plain record's create of DASH under ID, over a barrier whose pin screen `push(screen)` asks as the gate does, with a token per
// attempt of its own making. Answers the screen's answers (null, or the 409's code), the record's writes and what the create threw.
async function screened(push, { leaseOk = () => true, dir = makeTempDir('dash-pin-identity-') } = {}) {
  const barrier = createPublicationBarrier();
  const screen = barrier.pinScreen();
  const plain = openPlainDashboardPublication({
    workspaceDir: dir, environment: ORG, appUniqueName: 'contoso_boards', solutionUniqueName: 'ContosoBoards', barrier, leaseOk, buildLease: {},
    dataverse: { get: async () => ({ status: 404, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } }) }, settle: { sleep: async () => {} }, warn: () => {},
  });
  const said = [];
  const ask = (req, attempt) => { const a = screen(req, attempt); said.push(a === null ? null : JSON.parse(a.body).error.code); return a; };
  const writes = [];
  const { renameSync } = fs;
  fs.renameSync = function rename(from, to, ...rest) { if (RECORD.test(String(to))) writes.push(path.basename(String(to))); return renameSync.call(this, from, to, ...rest); };
  let thrown = null;
  let prepared = null;
  try {
    await plain.create(DASH, ID, async () => { try { await push(ask, { barrier, dir, plain }); } finally { prepared = writes.length; } });
  } catch (e) { thrown = e; } finally { fs.renameSync = renameSync; }
  return { said, writes: prepared, thrown };
}

test('the handoff screen, the dispatch facets\' screen and a recheck of one attempt: its record prepared once, and it is let through each time', async () => {
  const one = Object.freeze({});
  const r = await screened(async (ask) => { ask(create(), one); ask(create(), one); ask(create(), one); });
  assert.deepEqual(r.said, [null, null, null]);
  assert.equal(r.writes, 1, 'one record write before it leaves');
});

test('none of these is let through after the attempt that prepared it: another call, a retry under a new issuance, another address or body', async () => {
  const cases = {
    'a second identical call': (ask) => ask(create(), Object.freeze({})),
    'a retry under a new issuance (after a 401 or a 503)': (ask) => ask(create(), Object.freeze({})),
    'another address': (ask, one) => ask(create(BODY, `${ORG}/api/data/v9.1/systemforms?$select=formid`), one),
    'another body naming the row': (ask, one) => ask(create({ ...BODY, description: 'changed' }), one),
    'no token at all': (ask) => ask(create()),
    'a token placed on the request by its caller': (ask, one) => ask({ ...create(), attempt: one }),
  };
  for (const [name, second] of Object.entries(cases)) {
    const one = Object.freeze({});
    const r = await screened(async (ask) => { ask(create(), one); second(ask, one); });
    assert.deepEqual(r.said, [null, 'create-local-draft-changed'], name);
    assert.equal(r.writes, 1, `${name}: prepared once`);
  }
});

test('a sibling pin placed before it leaves, a quarantined record, a record write that failed or a lost lease: the recheck of the same attempt is refused', async () => {
  const one = Object.freeze({});
  const sibling = await screened(async (ask, { barrier }) => {
    ask(create(), one);
    barrier.pinCreate({ collection: 'systemforms', idField: 'formid', id: ID, matches: () => false });
    ask(create(), one);
  });
  assert.deepEqual(sibling.said, [null, 'create-local-draft-changed'], 'a sibling pin');
  const quarantined = await screened(async (ask, { dir, plain }) => {
    ask(create(), one);
    for (const f of fs.readdirSync(dir, { recursive: true })) if (RECORD.test(`/${f}`)) fs.writeFileSync(path.join(dir, f), '{ not a record');
    // Another entry's write reads the record from disk, finds it unreadable and sets it aside for the rest of the run.
    plain.older({ name: 'Other board', tiles: [] }, ['39e760bb-590e-41e6-beee-efcaba37234c'], false);
    ask(create(), one);
  });
  assert.deepEqual(quarantined.said, [null, 'create-local-draft-changed'], 'a quarantined record');
  const failed = await screened(async (ask) => { ask(create(), one); ask(create(), one); }, { leaseOk: () => false });
  assert.deepEqual([failed.said, failed.writes], [['create-local-draft-changed', 'create-local-draft-changed'], 0], 'a failed record write stays failed');
  // The build lease lost after the record was prepared, while awaited marks sat between the preparation and the leave.
  const lease = { held: true };
  const lost = await screened(async (ask) => { ask(create(), one); lease.held = false; ask(create(), one); }, { leaseOk: () => lease.held });
  assert.deepEqual([lost.said, lost.writes], [[null, 'create-local-draft-changed'], 1], 'a lease lost before the leave');
});

// What physically reached the socket: each dashboard create the root saw.
const creates = (seen) => seen.filter((s) => s.method === 'POST' && /\/systemforms(\?|$)/.test(s.path.replace(/\?.*$/, '')));

test('the engine root: a plain dashboard\'s create leaves once, past both of the gate\'s screens, its record prepared before it', async () => {
  let prepared = null;
  const r = await plainDashboardBuild({
    hold: async (request) => {
      if (request.method === 'POST' && /\/systemforms\?/.test(request.path) && prepared === null) {
        prepared = fs.readdirSync(r0.dir, { recursive: true }).filter((f) => RECORD.test(`/${f}`)).map((f) => JSON.parse(fs.readFileSync(path.join(r0.dir, f), 'utf8')));
      }
      return null;
    },
    before: ({ workspaceDir }) => { r0.dir = workspaceDir; },
  });
  assert.equal(creates(r.seen).length, 1, r.errors.map((e) => e.message).join('\n'));
  assert.match(JSON.stringify(prepared), /"state":"prepared"/);
});
const r0 = {};

test('the engine root: a create answered 503 is not sent again under the retry\'s new issuance', async () => {
  let first = true;
  const r = await plainDashboardBuild({
    hold: async (request) => {
      if (request.method === 'POST' && /\/systemforms\?/.test(request.path) && first) { first = false; return { status: 503, body: { error: { code: '0x80072322', message: 'Service unavailable' } } }; }
      return null;
    },
  });
  assert.equal(creates(r.seen).length, 1, 'the one physical create');
});
