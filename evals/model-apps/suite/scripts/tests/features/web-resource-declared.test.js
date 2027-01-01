'use strict'; // @test area=features layer=root kind=behaviour
// A declared web resource (webResources[].reconcile: "declared"): its validation and verify messages, and the whole build —
// runSdkBuild's web-resources phase with the build's own featureCtx, creation port and settlement. The SDK is an in-memory
// double that records every call, so each case can say exactly which reads and writes reached it and in what order: a create,
// an adoption that waits for its approval, a settlement that stops the build (never retried), the receipt of an unconfirmed
// publication, and an undeclared resource that keeps the old path.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { writeUnconfirmedWebResources, readUnconfirmedWebResources } = require('../../../../../../plugins/model-apps/scripts/host/web-resource-records.js');
const { RETRY } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const { validateAppSpec } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { verifySpec } = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const ENV = 'https://contoso.crm.dynamics.com';
const ROW = 'abababab-abab-4bab-8bab-abababababab';
const NEWID = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd';
const NAME = 'contoso_/scripts/form.js';
const KEY = NAME.toLowerCase();
const WANT = 'var a = 1;';
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const specOf = (webResources) => ({
  schemaVersion: 2, solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' }, app: { name: 'Contoso' },
  languageCode: 1033, entities: [], appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
  webResources,
});
const declared = (extra = {}) => [{ name: NAME, type: 'js', content: WANT, reconcile: 'declared', ...extra }];
const DEPENDENTS = [
  { t: 60, id: '11111111-1111-4111-8111-111111111111' },
  { t: 60, id: '22222222-2222-4222-8222-222222222222' },
  { t: 26, id: '33333333-3333-4333-8333-333333333333' },
];

// One build of the web-resources phase over an in-memory SDK. `exists` puts a row of NAME on the server with `live` as its
// published content; `receipt` records an earlier unconfirmed write of that row; `store` brings a managed-artifacts store.
// `plainTag` / `savedTag` are the row's two `@odata.etag` tokens — of its published layer (the name lookup and the plain read by
// id) and of its saved layer (RetrieveUnpublished); `null` leaves the property out. They differ when a saved change is not
// published. `plainAnswer` / `savedAnswer` replace the whole answer of the plain or the unpublished read by id.
async function run({ webResources = declared(), exists = false, live = 'var a = 0;', dependentsFail = false, membershipFails = false,
  approval = {}, store = false, receipt = false, publishedAbsent = false, updateThrows = null,
  plainTag = 'W/"7"', savedTag = 'W/"7"', plainAnswer = null, savedAnswer = null } = {}) {
  const ledger = [];
  const seq = [];
  const calls = { creates: [], updates: [], adds: [] };
  const L = (x) => ledger.push(x);
  // The raw reads the helper makes (engine/features/web-resources/web-resource-reconcile.js webResourceReads, readWebResourceDependents):
  //   GET /webresourceset?$select=webresourceid,name,webresourcetype&$filter=name eq '<name>'               the row of that name
  //   GET /webresourceset(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=...              the saved row of an id
  //   GET /RetrieveDependentComponents(ObjectId=@p1,ComponentType=@p2)?@p1=<id>&@p2=61               its platform-reported dependents
  //   GET /webresourceset(<id>)?$select=webresourceid,name,webresourcetype                            the published row of an id
  //   GET /webresourceset(<id>)?$select=webresourceid,content                                         its published content
  const tagged = (tag, row) => (tag === null ? row : { '@odata.etag': tag, ...row });
  const missing = { status: 404, body: { error: { code: '0x80040217' } } };
  const get = async (p) => {
    if (p.startsWith('/webresourceset?')) { L('GET byName'); return { status: 200, body: { value: exists ? [tagged(plainTag, { webresourceid: ROW, name: NAME, webresourcetype: 3 })] : [] } }; }
    if (p.includes('RetrieveUnpublished')) { L('GET saved(id)'); return savedAnswer || (exists ? { status: 200, body: tagged(savedTag, { webresourceid: ROW, name: NAME, webresourcetype: 3 }) } : missing); }
    if (p === `/webresourceset(${ROW})?$select=webresourceid,name,webresourcetype`) {
      L('GET plain(id)');
      return plainAnswer || (exists && !publishedAbsent ? { status: 200, body: tagged(plainTag, { webresourceid: ROW, name: NAME, webresourcetype: 3 }) } : missing);
    }
    if (p.startsWith('/RetrieveDependentComponents')) {
      L('GET dependents');
      if (dependentsFail) return { status: 500, body: { error: { code: '0x80040216', message: 'boom' } } };
      return { status: 200, body: { value: DEPENDENTS.map((d) => ({ dependentcomponenttype: d.t, dependentcomponentobjectid: d.id })) } };
    }
    if (p.startsWith(`/webresourceset(${ROW})?`)) { L('GET published(id)'); return publishedAbsent ? { status: 404, body: { error: { code: '0x80040217' } } } : { status: 200, body: { webresourceid: ROW, content: b64(live) } }; }
    L(`GET other ${p.slice(0, 60)}`);
    return { status: 404, body: { error: { code: '0x80040217' } } };
  };
  const sdk = {
    queryRecords: async (entity) => { L(`queryRecords(${entity})`); return []; },
    addSolutionComponent: async (c) => {
      L(`addSolutionComponent(${c.componentType})`);
      seq.push(`member:${c.componentType}`);
      calls.adds.push(`${c.componentType}:${c.componentId}`);
      if (membershipFails && c.componentType === 61) throw new Error('simulated solution membership refusal');
      return {};
    },
    createWebResource: async (o) => { L('createWebResource'); calls.creates.push(o.name); return { id: NEWID }; },
    updateWebResource: async (id, c) => {
      L(`updateWebResource(${id === ROW ? 'row' : id})`);
      calls.updates.push({ id, content: c.content });
      if (updateThrows) throw Object.assign(new Error('publication not confirmed'), { code: updateThrows, id });
      return { id };
    },
    dataverse: { get },
  };
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wr-declared-'));
  dirs.push(appDir);
  const workspaceDir = path.join(appDir, '.ws');
  fs.mkdirSync(workspaceDir, { recursive: true });
  if (receipt) writeUnconfirmedWebResources(workspaceDir, ENV, new Map([[KEY, { name: NAME, id: ROW }]]));
  const rows = new Map();
  const managedArtifacts = store ? { lookup: (kind, key) => rows.get(`${kind}|${key}`) || null, recordApplied: (b) => { seq.push(`bind:${b.kind}`); rows.set(`${b.kind}|${b.key}`, b); } } : undefined;
  let result;
  let halt = null;
  try {
    result = await runSdkBuild(specOf(webResources), {
      sdk, provisionSdk: sdk, apply: true, appDir, workspaceDir, env: ENV, phases: ['web-resources'], emit: () => {},
      ...approval, ...(managedArtifacts ? { managedArtifacts } : {}),
    });
  } catch (e) {
    halt = e;
  }
  const recorded = readUnconfirmedWebResources(workspaceDir, ENV);
  return {
    result, halt, ledger, seq, bindings: [...rows.keys()],
    creates: calls.creates, updates: calls.updates, adds: calls.adds,
    map: result ? { ...result.created.webResources } : null,
    receiptAfter: recorded.has(KEY) ? recorded.get(KEY).id : null,
  };
}

// The web resource's own approval (--authorize adopt:webresource:<name>), as build-model-app.js main() hands it to the engine.
const approve = { authorizedWebResourceAdoption: new Set([KEY]) };

// Every halt of a declared web resource that did not settle: the phase's BuildHalt, never retried, and its own first code.
function assertNeverHalt(r, code) {
  assert.ok(r.halt, `expected the build to halt with ${code}`);
  assert.equal(r.halt.retry, RETRY.NEVER);
  assert.equal(r.halt.transient, false);
  assert.ok(String(r.halt.message).includes(code), r.halt.message);
  assert.equal(r.map, null, 'no output map is returned from a halted build');
}

test('a new declared web resource is created once and joins the solution with the server id before its binding is recorded', async () => {
  const r = await run({ store: true });
  assert.equal(r.halt, null, r.halt && r.halt.message);
  assert.deepEqual(r.creates, [NAME]);
  assert.ok(r.adds.includes(`61:${NEWID}`));
  assert.ok(r.seq.indexOf('member:61') >= 0 && r.seq.indexOf('member:61') < r.seq.indexOf('bind:web-resource'), r.seq.join(','));
  assert.equal(r.map[NAME], NEWID);
});

test('without a managed-artifacts store (as the CLI runs) a new declared web resource is created and added, and no binding is kept', async () => {
  const r = await run();
  assert.equal(r.halt, null, r.halt && r.halt.message);
  assert.deepEqual(r.creates, [NAME]);
  assert.ok(r.adds.includes(`61:${NEWID}`));
  assert.deepEqual(r.bindings, []);
  assert.equal(r.map[NAME], NEWID);
});

test('a declared web resource whose solution add fails stops the build: managed-membership-failed, no binding, no map entry', async () => {
  const r = await run({ membershipFails: true, store: true });
  assertNeverHalt(r, 'managed-membership-failed');
  assert.deepEqual(r.bindings, []);
});

test('a declared web resource whose content file is missing stops the build before any request', async () => {
  const r = await run({ webResources: [{ name: NAME, type: 'js', contentPath: 'scripts/gone.js', reconcile: 'declared' }] });
  assertNeverHalt(r, 'web-resource-source-unreadable');
  assert.deepEqual(r.ledger, []);
});

test('an existing row with other content is not written without the adoption approval; the halt names it, the row and its dependents', async () => {
  const r = await run({ exists: true });
  assertNeverHalt(r, 'web-resource-adoption-not-authorized');
  assert.ok(r.halt.message.includes(`row ${ROW}`), r.halt.message);
  assert.ok(r.halt.message.includes('3 dependent component(s) (1 of component type 26, 2 of component type 60)'), r.halt.message);
  assert.deepEqual(r.updates, []);
  assert.deepEqual(r.creates, []);
});

test('with the adoption approval the existing row is written once, by id, and the map holds it', async () => {
  const r = await run({ exists: true, approval: approve });
  assert.equal(r.halt, null, r.halt && r.halt.message);
  assert.deepEqual(r.updates.map((u) => u.id), [ROW]);
  assert.ok(r.adds.includes(`61:${ROW}`));
  assert.equal(r.map[NAME], ROW);
});

test('an existing row whose content already matches needs no approval and is not written', async () => {
  const r = await run({ exists: true, live: WANT });
  assert.equal(r.halt, null, r.halt && r.halt.message);
  assert.deepEqual(r.updates, []);
  assert.deepEqual(r.creates, []);
  assert.equal(r.map[NAME], ROW);
});

test('dependents that cannot be read stop the build even with the approval, and nothing is written', async () => {
  const r = await run({ exists: true, dependentsFail: true, approval: approve });
  assertNeverHalt(r, 'web-resource-dependents-unreadable');
  assert.deepEqual(r.updates, []);
});

// The reads a declared update of an existing row makes, in order, when its two tokens match: the row by name (its published
// token) or, from a receipt, by id through RetrieveUnpublished (its saved token); its dependents; the OTHER layer's row by id
// (the one read this check adds); then, only after the pair compared equal, its published content.
const GETS = (r) => r.ledger.filter((x) => x.startsWith('GET '));
const ON_NAME = ['GET byName', 'GET dependents', 'GET saved(id)', 'GET published(id)'];
const ON_RECEIPT = ['GET saved(id)', 'GET dependents', 'GET plain(id)', 'GET published(id)'];
// Measured shapes: a saved, unpublished change moves the row's saved token one past its published one.
const SPLIT = { plainTag: 'W/"5197"', savedTag: 'W/"5198"' };
const noResourceWrite = (r) => {
  assert.ok(!r.ledger.includes('GET published(id)'), `no content read: ${r.ledger.join(',')}`);
  assert.deepEqual([r.updates.length, r.creates.length], [0, 0]);
  assert.ok(!r.adds.some((a) => a.startsWith('61:')), r.adds.join(','));
  assert.deepEqual(r.bindings, []);
};
function assertPending(r) {
  assertNeverHalt(r, 'web-resource-saved-change-pending');
  noResourceWrite(r);
  for (const s of [`'${NAME}' (${ROW})`, 'its saved and published versions differ', 'This build did not read or write its content',
    'Review the saved change in Power Apps; publish this web resource to keep it (an earlier interrupted build can also leave one), or discard the change, then rebuild']) {
    assert.ok(r.halt.message.includes(s), `${s} — ${r.halt.message}`);
  }
  assert.doesNotMatch(r.halt.message, /publish(ing)? the app/i);
}
function assertUnchecked(r, why) {
  assertNeverHalt(r, 'web-resource-saved-change-unchecked');
  noResourceWrite(r);
  assert.match(r.halt.message, /could not be checked/);
  assert.doesNotMatch(r.halt.message, /versions differ/);
  if (why) assert.match(r.halt.message, why);
}

test('an existing declared row is checked for a saved change by one more read without its content, directly before the content read', async () => {
  const byName = await run({ exists: true, approval: approve });
  assert.equal(byName.halt, null, byName.halt && byName.halt.message);
  assert.deepEqual(GETS(byName), ON_NAME);
  assert.deepEqual(byName.updates.map((u) => u.id), [ROW]);
  const receipt = await run({ exists: true, receipt: true, approval: approve });
  assert.equal(receipt.halt, null, receipt.halt && receipt.halt.message);
  assert.deepEqual(GETS(receipt), ON_RECEIPT);
  assert.deepEqual(receipt.updates.map((u) => u.id), [ROW]);
  assert.equal(receipt.receiptAfter, null, 'the receipt clears after the write settles');
  const unapproved = await run({ exists: true, receipt: true });
  assertNeverHalt(unapproved, 'web-resource-adoption-not-authorized');
  assert.deepEqual([unapproved.updates.length, unapproved.receiptAfter], [0, ROW]);
  const fresh = await run();
  assert.deepEqual(GETS(fresh), ['GET byName'], 'a complete empty lookup creates with no read by id');
  assert.deepEqual(fresh.creates, [NAME]);
});

test('a saved change that is not published stops a declared update before its content is read, whatever approval or receipt it has', async () => {
  const overwrite = { ...approve, authorizedWebResourceOverwrite: new Set([KEY]) };
  for (const extra of [{}, { approval: approve }, { approval: overwrite }, { live: WANT }, { store: true, approval: approve },
    { receipt: true }, { receipt: true, approval: overwrite }, { receipt: true, live: WANT, approval: approve }]) {
    const r = await run({ exists: true, ...SPLIT, ...extra });
    assertPending(r);
    if (extra.receipt) {
      assert.deepEqual(GETS(r), ['GET saved(id)', 'GET dependents', 'GET plain(id)']);
      assert.equal(r.receiptAfter, ROW, 'a receipt does not bypass the check, and is kept');
    } else {
      assert.deepEqual(GETS(r), ['GET byName', 'GET dependents', 'GET saved(id)']);
    }
  }
});

test('a saved change that cannot be checked stops with no content read and no write, in either resolution order', async () => {
  const row = (over) => ({ status: 200, body: { '@odata.etag': 'W/"7"', webresourceid: ROW, name: NAME, webresourcetype: 3, ...over } });
  for (const order of [{}, { receipt: true }]) {
    const second = order.receipt ? 'plainAnswer' : 'savedAnswer';
    for (const [extra, why] of [
      [{ plainTag: null }], [{ savedTag: null }], [{ plainTag: null, savedTag: null }],
      [{ savedTag: '5198' }], [{ plainTag: 'W/"7" ' }], [{ savedTag: 7 }],
      [{ [second]: row({ webresourceid: NEWID }) }], [{ [second]: row({ name: 'contoso_/scripts/other.js' }) }], [{ [second]: row({ webresourcetype: 1 }) }],
      [{ [second]: { status: 403, body: { error: { code: '0x80040220', message: 'denied' } } } }],
      [{ [second]: { status: 404, body: { error: { code: '0x80060888', message: 'Resource not found for the segment' } } } }],
      [{ [second]: { status: 404, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } } }, /not found/],
    ]) {
      const r = await run({ exists: true, approval: approve, ...order, ...extra });
      assert.ok(r.halt, `no halt for ${JSON.stringify({ ...order, ...extra })}: ${GETS(r).join(',')}`);
      assertUnchecked(r, why);
      if (order.receipt) {
        assert.ok(!r.ledger.includes('GET byName'), 'never a replacement lookup by name');
        assert.equal(r.receiptAfter, ROW);
      }
    }
  }
});

// A version token is checked against the RFC 9110 entity-tag grammar before the two are compared:
//   entity-tag = [ "W/" ] DQUOTE *etagc DQUOTE ; etagc = %x21 / %x23-7E / obs-text (%x80-FF)
// so a control byte, a space, an inner quote, a missing quote pair or a lower-case `w/` is no token, even when both sides carry
// the same one. An empty opaque tag (`""`, `W/""`) is in the grammar (`*etagc`), so it compares like any other token.
// https://www.rfc-editor.org/rfc/rfc9110#name-etag
test('a version token outside the entity-tag grammar cannot be checked, even when both sides carry the same one; a conforming pair proceeds', async () => {
  const malformed = ['W/"\u0000"', 'W/"\u007f"', 'W/"51 98"', 'W/5198', '5198', 'W/"a"b"', 'w/"5198"', 'W/"\u0100"', 'W/"5198'];
  for (const order of [{}, { receipt: true }]) {
    for (const t of malformed) {
      for (const tags of [{ plainTag: t, savedTag: t }, { plainTag: t }, { savedTag: t }]) {
        const r = await run({ exists: true, approval: approve, ...order, ...tags });
        assert.ok(r.halt, `no halt for ${JSON.stringify({ ...order, ...tags })}: ${GETS(r).join(',')}`);
        assertUnchecked(r);
      }
    }
    for (const t of ['W/"5198"', '"5198"', 'W/""', '""', 'W/"\\!#~"', 'W/"\u0080\u00ff"']) {
      const r = await run({ exists: true, approval: approve, ...order, plainTag: t, savedTag: t });
      assert.equal(r.halt, null, `${JSON.stringify(t)}: ${r.halt && r.halt.message}`);
      assert.deepEqual(r.updates.map((u) => u.id), [ROW], JSON.stringify(t));
    }
  }
});

test('an earlier unconfirmed write whose row has no published layer is not written again: its saved change could not be checked', async () => {
  for (const approval of [{}, approve]) {
    const r = await run({ exists: true, receipt: true, publishedAbsent: true, approval });
    assertUnchecked(r, /not found/);
    assert.deepEqual(GETS(r), ['GET saved(id)', 'GET dependents', 'GET plain(id)']);
    assert.equal(r.receiptAfter, ROW, 'the receipt is kept');
  }
});

test('a row deleted after its two tokens compared equal is not written by id, even from a receipt', async () => {
  for (const order of [{ receipt: true, plainAnswer: { status: 200, body: { '@odata.etag': 'W/"7"', webresourceid: ROW, name: NAME, webresourcetype: 3 } } }, {}]) {
    const r = await run({ exists: true, publishedAbsent: true, approval: approve, ...order });
    assertNeverHalt(r, 'web-resource-content-unreadable');
    assert.deepEqual([r.updates.length, r.creates.length], [0, 0]);
    assert.deepEqual(GETS(r), order.receipt ? ON_RECEIPT : ON_NAME);
    if (order.receipt) assert.equal(r.receiptAfter, ROW);
  }
});

test('a write whose publication is not confirmed stops the build and keeps the receipt for the next run', async () => {
  const r = await run({ exists: true, approval: approve, updateThrows: 'WEB_RESOURCE_UNVERIFIED' });
  assertNeverHalt(r, 'web-resource-publication-unconfirmed');
  assert.equal(r.receiptAfter, ROW);
});

test('an undeclared web resource keeps the existing path: no dependents read, no binding, no halt', async () => {
  const r = await run({ webResources: [{ name: NAME, type: 'js', content: WANT }], store: true });
  assert.equal(r.halt, null, r.halt && r.halt.message);
  assert.deepEqual(r.bindings, []);
  assert.ok(!r.ledger.includes('GET dependents'), r.ledger.join(','));
});

// ---- validation and verify

const gateSpec = (extra = {}) => ({
  schemaVersion: 2, solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso', publisherName: 'Contoso' },
  app: { name: 'Contoso', uniqueName: 'contoso_app' }, entities: [], appShell: { areas: [] }, ...extra,
});
const wr = (extra = {}) => ({ name: 'contoso_/scripts/Form.js', displayName: 'Form', type: 'js', content: 'var a = 1;', ...extra });
const validate = (spec) => validateAppSpec(spec, { profile: 'plan' });
const floorWarnings = (v) => v.warnings.filter((w) => w.includes('minimumPluginVersion'));

test('validation: reconcile on a web resource is "declared" or absent, never with external, and asks for the 2.21.0 floor', () => {
  const ok = validate(gateSpec({ minimumPluginVersion: '2.21.0', webResources: [wr({ reconcile: 'declared' })] }));
  assert.ok(!ok.errors.some((e) => /reconcile/.test(e)), JSON.stringify(ok.errors));
  assert.deepEqual(floorWarnings(ok), []);
  assert.equal(floorWarnings(validate(gateSpec({ webResources: [wr({ reconcile: 'declared' })] }))).length, 1, 'a declared web resource without the floor is warned');
  assert.deepEqual(floorWarnings(validate(gateSpec({ webResources: [wr()] }))), [], 'an undeclared one is not');
  const other = validate(gateSpec({ minimumPluginVersion: '2.21.0', webResources: [wr({ reconcile: 'other' })] }));
  assert.ok(other.errors.some((e) => e.includes('reconcile must be "declared"')), JSON.stringify(other.errors));
  const ext = validate(gateSpec({ minimumPluginVersion: '2.21.0', webResources: [wr({ reconcile: 'declared', external: true })] }));
  assert.ok(ext.errors.some((e) => e.includes('cannot also be declared')), JSON.stringify(ext.errors));
});

test('validation: a declared web resource needs a name no other web resource shares, letter case aside', () => {
  const sameRow = (v) => v.errors.filter((e) => e.includes('name one web resource'));
  const two = validate(gateSpec({ minimumPluginVersion: '2.21.0', webResources: [wr({ name: 'contoso_/scripts/form.js', reconcile: 'declared' }), wr({ reconcile: 'declared', content: 'var b = 2;' })] }));
  assert.equal(sameRow(two).length, 1, JSON.stringify(two.errors));
  assert.ok(sameRow(two)[0].includes("'contoso_/scripts/form.js'") && sameRow(two)[0].includes("'contoso_/scripts/Form.js'"), sameRow(two)[0]);
  const withUndeclared = validate(gateSpec({ minimumPluginVersion: '2.21.0', webResources: [wr({ reconcile: 'declared' }), wr({ name: 'CONTOSO_/SCRIPTS/FORM.JS' })] }));
  assert.equal(sameRow(withUndeclared).length, 1, 'a declared entry may not share its row with an undeclared one either');
  const exact = validate(gateSpec({ minimumPluginVersion: '2.21.0', webResources: [wr({ reconcile: 'declared' }), wr({ reconcile: 'declared' })] }));
  assert.equal(sameRow(exact).length, 1, 'the same name twice is one row too');
  // Neighbours that must not change: undeclared duplicates keep the acceptance earlier releases gave them, and distinct names pass.
  assert.deepEqual(sameRow(validate(gateSpec({ webResources: [wr(), wr({ name: 'CONTOSO_/scripts/form.js' })] }))), []);
  assert.deepEqual(sameRow(validate(gateSpec({ minimumPluginVersion: '2.21.0', webResources: [wr({ reconcile: 'declared' }), wr({ name: 'contoso_/scripts/Other.js', reconcile: 'declared' })] }))), []);
});

test('validation: a form, a dashboard, a business rule and a business process flow take reconcile', () => {
  const v = validate(gateSpec({ minimumPluginVersion: '2.21.0', dashboards: [{ name: 'D', reconcile: 'declared' }], forms: [{ name: 'F', entity: 'account', reconcile: 'declared' }], businessRules: [{ name: 'R', entity: 'account', reconcile: 'declared' }], businessProcessFlows: [{ name: 'P', entity: 'account', reconcile: 'declared' }] }));
  for (const kind of ['forms', 'dashboards', 'businessRules', 'businessProcessFlows']) {
    assert.ok(!v.errors.some((e) => e.startsWith(`${kind}:`) && /reconcile is supported only/.test(e)), `${kind}: ${JSON.stringify(v.errors)}`);
  }
  // A process flow's own key list refuses a reconcile it does not take, under its own label.
  assert.ok(!v.errors.some((e) => e.startsWith("business process flow 'P'") && /reconcile/.test(e)), JSON.stringify(v.errors));
});

test('verify: a declared web resource whose deployed content differs says to build again; an undeclared one says which the build updates', async () => {
  const reader = (rows) => ({ webResource: async (n) => rows[n] || null, sitemapXml: async () => '', findTable: async () => null, findColumns: async () => [], queryRecords: async () => [] });
  const rows = { 'contoso_/scripts/Form.js': { id: 'wr-1', content: b64('var a = 0;') } };
  const d = (await verifySpec({ webResources: [wr({ reconcile: 'declared' })] }, reader(rows))).checks.find((c) => c.kind === 'web-resource');
  assert.equal(d.present, false);
  assert.match(d.detail, /^its deployed content differs from the spec's — run the build again/);
  const u = (await verifySpec({ webResources: [wr()] }, reader(rows))).checks.find((c) => c.kind === 'web-resource');
  assert.equal(u.present, false);
  assert.match(u.detail, /run the build again: it updates a web resource it made that nobody changed since/);
});
// ---- the approvals, through the CLI and over the real vendored SDK

// What build-model-app.js's main() hands the engine for these `--authorize` keys (authorizationKeys): a view's or chart's
// approval and a web resource's are kept apart, so one family's flag can never write the other's artifact.
function approvals(spec, ...keys) {
  const { authorizationKeys } = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');
  const a = authorizationKeys(keys.flatMap((k) => ['--authorize', k]), spec);
  assert.equal(a.error, null);
  return {
    ...(a.adopt.size ? { authorizedAdoption: a.adopt } : {}),
    ...(a.overwrite.size ? { authorizedOverwrite: a.overwrite } : {}),
    ...(a.webResourceAdopt && a.webResourceAdopt.size ? { authorizedWebResourceAdoption: a.webResourceAdopt } : {}),
    ...(a.webResourceOverwrite && a.webResourceOverwrite.size ? { authorizedWebResourceOverwrite: a.webResourceOverwrite } : {}),
  };
}

test('the CLI hands the engine a web resource\'s approvals in their own sets, never as a view\'s or chart\'s', async () => {
  const { loadCli } = require('../helpers/cli-harness.js');
  const scriptsDir = path.join(PLUGIN_ROOT, 'scripts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wr-declared-cli-'));
  dirs.push(dir);
  const spec = JSON.parse(fs.readFileSync(path.join(scriptsDir, '..', 'samples', 'app-spec.support-desk.json'), 'utf8'));
  spec.webResources = [{ name: 'new_/scripts/Case.js', type: 'js', content: 'var a = 1;', reconcile: 'declared' }];
  fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify(spec));
  const engines = [];
  // A plan runs on the plan host (host/build-plan-host.js): the engine is the invocation's entry runner, and the SDKs are made where
  // loadCli's `requires` do not reach (helpers/plan-host-maker-sdk.js puts the stand-in there).
  const sdkBuild = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const cli = loadCli(path.join(scriptsDir, 'build-model-app.js'), {
    argv: ['--env', ENV, '--spec', `@${path.join(dir, 'app-spec.json')}`, '--no-live-plan', '--authorize', 'adopt:webresource:new_/scripts/case.js', '--authorize=overwrite:webresource:NEW_/scripts/Case.js'],
    env: { PATH: path.dirname(process.execPath), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    requires: {
      './host/dataverse-auth.js': loadCli(path.join(scriptsDir, 'host', 'dataverse-auth.js')).exports,
      './host/sdk-build.js': { ...sdkBuild, createEngineEntry: () => ({ ...sdkBuild.createEngineEntry(), run: async (s, options) => { engines.push(options); return { ok: true, dryRun: true, planItems: [] }; } }) },
    },
  });
  const { withPlanHostMakerSdk } = require('../helpers/plan-host-maker-sdk.js');
  await withPlanHostMakerSdk({ createNodeWorkspaceStorage: (d) => ({ dir: d }), createMakerSdk: () => ({ initWorkspace: async () => {} }) },
    () => assert.rejects(cli.main(), (err) => err && err.exitCode === 0));
  assert.equal(engines.length, 1);
  assert.deepEqual([...(engines[0].authorizedWebResourceAdoption || [])], ['new_/scripts/case.js']);
  assert.deepEqual([...(engines[0].authorizedWebResourceOverwrite || [])], ['new_/scripts/case.js']);
  assert.equal(engines[0].authorizedAdoption, undefined, 'no view or chart is approved');
  assert.equal(engines[0].authorizedOverwrite, undefined);
});

// A declared view `script` of contoso_case and a declared web resource named contoso_case/script, built by the real vendored
// SDK against the stateful fake environment (helpers/fake-app-build-org.js), so what is asserted is what reached the wire.
function realBundle({ emptyAsNull = false, displace = false } = {}) {
  const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
  const { createFakeBuildOrg } = require('../helpers/fake-app-build-org.js');
  // `emptyAsNull`: answer an empty row as the platform does — the property present, its value null. `displace`: a content read
  // of a row holding a saved change replaces that change, as measured on the platform.
  const org = createFakeBuildOrg({ entities: { contoso_case: { attributes: { contoso_name: 'String', contoso_code: 'String' } } }, solution: { uniqueName: 'Contoso' }, emptyContentAsNull: emptyAsNull, contentReadsDisplace: displace });
  // The fake has no route for a web resource's dependents; add it (reads by id, writes and publication stay the fake's).
  org.intercept((c) => c.method === 'GET' && c.path.startsWith('/RetrieveDependentComponents'), () => ({ status: 200, body: { value: [] } }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wr-declared-real-'));
  dirs.push(dir);
  const spec = {
    schemaVersion: 2, minimumPluginVersion: '2.21.0',
    solution: { uniqueName: 'Contoso', publisherPrefix: 'contoso', displayName: 'Contoso' },
    app: { name: 'Cases', uniqueName: 'contoso_cases' },
    entities: [{ schemaName: 'contoso_case', existing: true, displayName: 'Case', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text' }] }],
    views: [{ entity: 'contoso_case', name: 'script', columns: ['contoso_name'], reconcile: 'declared' }],
    webResources: [{ name: 'contoso_case/script', type: 'js', content: 'var initial = 1;', reconcile: 'declared' }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Cases', subAreas: [{ entity: 'contoso_case', title: 'Cases' }] }] }] },
  };
  const build = async (s, opts = {}) => {
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: org.origin, httpClient: org.httpClient });
    await sdk.initWorkspace();
    const mark = org.calls.length;
    let err;
    try {
      await runSdkBuild(s, { sdk, apply: true, publish: false, workspaceDir: dir, appDir: dir, env: org.origin, phases: ['web-resources', 'views'], warn: () => {}, ...opts });
    } catch (e) { err = e; }
    const patches = org.calls.slice(mark).filter((c) => c.method === 'PATCH');
    const wrPublishes = org.calls.slice(mark).filter((c) => c.method === 'POST' && c.path === '/PublishXml' && /<webresource>/.test(String(c.body && c.body.ParameterXml)));
    return { err, wire: org.calls.slice(mark), wrPatches: patches.filter((c) => c.path.startsWith('/webresourceset(')), viewPatches: patches.filter((c) => c.path.startsWith('/savedqueries(')), wrPublishes };
  };
  return { spec, build, dir, org };
}

test('real SDK: a view\'s approval never writes the web resource of the same name, and a web resource\'s never writes the view', async () => {
  const { spec, build } = realBundle();
  assert.equal((await build(spec)).err, undefined);
  const changed = structuredClone(spec);
  changed.views[0].columns.push('contoso_code');
  changed.webResources[0].content = 'var changed = 1;';

  const viewOnly = await build(changed, approvals(changed, 'adopt:contoso_case/script'));
  assert.equal(viewOnly.err && viewOnly.err.code, 'web-resource-adoption-not-authorized', 'the web resource still waits for its own approval');
  assert.ok(viewOnly.err.message.includes('--authorize adopt:webresource:contoso_case/script'), viewOnly.err.message);
  assert.deepEqual([viewOnly.wrPatches.length, viewOnly.viewPatches.length], [0, 0]);

  const wrOnly = await build(changed, approvals(changed, 'adopt:webresource:contoso_case/script'));
  assert.equal(wrOnly.err && wrOnly.err.code, 'view-adoption-not-authorized', 'the view still waits for its own approval');
  assert.ok(wrOnly.err.message.includes('--authorize adopt:view:contoso_case/script'), wrOnly.err.message);
  assert.ok(!wrOnly.err.message.includes('adopt:webresource:'), wrOnly.err.message);
  assert.deepEqual([wrOnly.wrPatches.length, wrOnly.viewPatches.length], [1, 0]);
  assert.equal(Buffer.from(wrOnly.wrPatches[0].body.content, 'base64').toString('utf8'), 'var changed = 1;');

  const both = await build(changed, approvals(changed, 'adopt:contoso_case/script', 'adopt:webresource:contoso_case/script'));
  assert.equal(both.err, undefined, both.err && both.err.message);
  assert.deepEqual([both.wrPatches.length, both.viewPatches.length], [0, 1], 'the web resource already holds the spec\'s content');
});
test('real SDK: emptying a declared web resource halts naming --allow-destructive, and following that halt writes it empty', async () => {
  const { remedyFor } = require('../../../../../../plugins/model-apps/engine/contract/declared-reconcile.js');
  assert.match(remedyFor('web-resource-clear-not-authorized'), /destructive approval/);
  const { spec, build } = realBundle();
  assert.equal((await build(spec)).err, undefined);
  const cleared = structuredClone(spec);
  cleared.webResources[0].content = '';
  const adopt = approvals(cleared, 'adopt:webresource:contoso_case/script');
  const refused = await build(cleared, adopt);
  assert.equal(refused.err && refused.err.code, 'web-resource-clear-not-authorized', 'the adoption approval is not consent to empty it');
  assert.ok(refused.err.message.includes('(approve with --allow-destructive)'), refused.err.message);
  assert.equal(refused.wrPatches.length, 0);
  const approved = await build(cleared, { ...adopt, allowDestructive: true });
  assert.equal(approved.err, undefined, approved.err && approved.err.message);
  assert.deepEqual(approved.wrPatches.map((c) => c.body.content), ['']);
});
// The platform stores an emptied web resource as a null content column, and a read of the row answers the property with null
// (measured live after `PATCH { "content": "" }` and its PublishXml): { "webresourceid": "<id>", "content": null, ... }.
test('real SDK: emptying a declared web resource that the platform reads back as content null finishes, leaves no receipt, and a rebuild writes nothing', async () => {
  const { spec, build, dir, org } = realBundle({ emptyAsNull: true });
  assert.equal((await build(spec)).err, undefined);
  const cleared = structuredClone(spec);
  cleared.webResources[0].content = '';
  const approve = { ...approvals(cleared, 'adopt:webresource:contoso_case/script'), allowDestructive: true };
  const first = await build(cleared, approve);
  assert.equal(first.err, undefined, first.err && first.err.message);
  assert.deepEqual(first.wrPatches.map((c) => c.body.content), ['']);
  assert.equal(first.wrPublishes.length, 1);
  assert.equal(readUnconfirmedWebResources(dir, org.origin).size, 0, 'the write is confirmed: no receipt is kept');
  const again = await build(cleared, approve);
  assert.equal(again.err, undefined, again.err && again.err.message);
  assert.deepEqual([again.wrPatches.length, again.wrPublishes.length], [0, 0], 'an emptied resource is not written or published again');
});

test('real SDK: a new declared web resource with empty content that reads back as content null is created once, and a rebuild writes nothing', async () => {
  const { spec, build, dir, org } = realBundle({ emptyAsNull: true });
  const empty = structuredClone(spec);
  empty.webResources[0].content = '';
  const first = await build(empty);
  assert.equal(first.err, undefined, first.err && first.err.message);
  assert.equal(readUnconfirmedWebResources(dir, org.origin).size, 0);
  const again = await build(empty);
  assert.equal(again.err, undefined, again.err && again.err.message);
  assert.deepEqual([again.wrPatches.length, again.wrPublishes.length], [0, 0]);
  assert.equal(org.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/webresourceset')).length, 1, 'one create, never a second');
});
// The platform fault the SDK documents: a content PATCH answers 204, but the publish after it is refused under the
// customization lock (429 0x80071151) and the PATCH's write is lost. `intercept` routes run before the fake's own.
function refusePublishOf(org, id, { losePatch = false } = {}) {
  const state = { on: true };
  if (losePatch) org.intercept((c) => state.on && c.method === 'PATCH' && c.path === `/webresourceset(${id()})`, () => ({ status: 204, headers: {}, body: null }));
  org.intercept((c) => state.on && c.method === 'POST' && c.path === '/PublishXml' && String(c.body && c.body.ParameterXml).includes(`<webresource>${id()}</webresource>`),
    () => ({ status: 429, headers: {}, body: { error: { code: '0x80071151', message: 'Another customization operation holds the lock.' } } }));
  return state;
}

const apiOf = (org) => `${org.origin}/api/data/v9.0`;
const publishResource = (org, id) => org.httpClient.post(`${apiOf(org)}/PublishXml`, { ParameterXml: `<importexportxml><webresources><webresource>${id}</webresource></webresources></importexportxml>` });
// What reached the wire for the web resource `id` that would read or write its content: a by-id read selecting `content`, a
// create, a PATCH, its publish, or its solution add.
const contentTraffic = (wire, id) => wire.filter((c) =>
  (c.method === 'GET' && c.path.startsWith(`/webresourceset(${id})`) && /\$select=[^&]*content/.test(c.path))
  || (c.method === 'POST' && c.path.startsWith('/webresourceset'))
  || (c.method === 'PATCH' && c.path.startsWith('/webresourceset('))
  || (c.method === 'POST' && c.path === '/PublishXml' && String(c.body && c.body.ParameterXml).includes(id))
  || (c.method === 'POST' && /AddSolutionComponent/.test(c.path) && String(c.body && c.body.ComponentId).toLowerCase() === id));

// The fake answers a web resource read with the columns its `$select` names (plus the id and `@odata.etag`, as the service
// does), so a metadata read never carries `content`:
//   GET /webresourceset?$select=webresourceid,name,webresourcetype&$filter=name eq '<name>'
//   -> { "value": [{ "@odata.etag": "W/\"5002\"", "webresourceid": "<id>", "name": "<name>", "webresourcetype": 3 }] }
test('the build fake answers a web resource read with the columns it selects: a metadata read carries no content', async () => {
  const { spec, build, org } = realBundle();
  assert.equal((await build(spec)).err, undefined);
  const name = spec.webResources[0].name;
  const row = [...org.resources.values()].find((r) => r.name === name);
  const bodyOf = async (p) => { const r = await org.httpClient.get(`${apiOf(org)}${p}`); assert.equal(r.status, 200, p); return r.body; };
  const META = ['@odata.etag', 'name', 'webresourceid', 'webresourcetype'];
  const byName = await bodyOf(`/webresourceset?$select=webresourceid,name,webresourcetype&$filter=name eq '${name}'`);
  assert.deepEqual(byName.value.map((v) => Object.keys(v).sort()), [META]);
  for (const p of [`/webresourceset(${row.webresourceid})?$select=webresourceid,name,webresourcetype`,
    `/webresourceset(${row.webresourceid})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=webresourceid,name,webresourcetype`]) {
    assert.deepEqual(Object.keys(await bodyOf(p)).sort(), META, p);
  }
  const withContent = await bodyOf(`/webresourceset?$select=webresourceid,content&$filter=name eq '${name}'&$top=1`);
  assert.deepEqual(withContent.value.map((v) => [v.webresourceid, v.content]), [[row.webresourceid, row.publishedContent]]);
});

// A maker's saved but unpublished change, as Power Apps saves one: a PATCH of the row's content, or of its label alone.
test('real SDK: a maker\'s saved, unpublished change of a declared web resource stops the build before its content is read; once published, the rebuild proceeds and the change survives', async () => {
  for (const edit of [{ content: b64('var maker = 1;') }, { displayname: 'Edited by a maker' }]) {
    const { spec, build, org } = realBundle({ displace: true });
    assert.equal((await build(spec)).err, undefined);
    const row = [...org.resources.values()].find((r) => r.name === spec.webResources[0].name);
    await org.httpClient.patch(`${apiOf(org)}/webresourceset(${row.webresourceid})`, edit);
    const before = { ...row };
    const changed = structuredClone(spec);
    changed.webResources[0].content = 'var changed = 1;';
    for (const s of [spec, changed]) {
      for (const opts of [{}, approvals(s, `adopt:webresource:${row.name}`), { ...approvals(s, `adopt:webresource:${row.name}`, `overwrite:webresource:${row.name}`), allowDestructive: true }]) {
        const halted = await build(s, opts);
        assert.equal(halted.err && halted.err.code, 'web-resource-saved-change-pending', halted.err && halted.err.message);
        assert.deepEqual(contentTraffic(halted.wire, row.webresourceid), [], 'no content read, create, PATCH, publish or solution add');
        assert.deepEqual({ ...row }, before, 'the saved change and both tokens are untouched');
      }
    }
    await publishResource(org, row.webresourceid);
    const proceeds = await build(changed);
    assert.equal(proceeds.err && proceeds.err.code, 'web-resource-adoption-not-authorized', 'the ordinary checks run again');
    assert.equal(proceeds.wire.filter((c) => c.method === 'GET' && /\$select=webresourceid,content$/.test(c.path)).length, 1, 'the content is read once');
    assert.equal(row.publishedContent, edit.content || b64('var initial = 1;'));
    if (edit.displayname) assert.equal(row.displayname, edit.displayname);
  }
});

test('real SDK: a create whose publish was refused leaves a row with no published layer; the rerun from its receipt cannot check it and writes nothing', async () => {
  const { spec, build, dir, org } = realBundle();
  const id = () => { const r = [...org.resources.values()].find((x) => x.name === spec.webResources[0].name); return r ? r.webresourceid : '<none>'; };
  const fault = refusePublishOf(org, id);
  assert.equal((await build(spec)).err.code, 'web-resource-publication-unconfirmed');
  assert.equal(readUnconfirmedWebResources(dir, org.origin).size, 1);
  for (const opts of [{}, approvals(spec, `adopt:webresource:${spec.webResources[0].name}`)]) {
    const rerun = await build(spec, opts);
    assert.equal(rerun.err && rerun.err.code, 'web-resource-saved-change-unchecked', rerun.err && rerun.err.message);
    assert.deepEqual(contentTraffic(rerun.wire, id()), []);
    assert.ok(!rerun.wire.some((c) => c.method === 'GET' && c.path.startsWith('/webresourceset?')), 'no lookup by name replaces the receipt');
    assert.equal(readUnconfirmedWebResources(dir, org.origin).size, 1, 'the receipt is kept');
  }
  fault.on = false;
  await publishResource(org, id());
  const after = await build(spec, approvals(spec, `adopt:webresource:${spec.webResources[0].name}`));
  assert.equal(after.err, undefined, after.err && after.err.message);
  assert.equal(readUnconfirmedWebResources(dir, org.origin).size, 0, 'once published, the receipt settles');
});

test('real SDK: an earlier interrupted build that saved but did not publish stops its rerun too; publishing that save lets the receipt write again by id', async () => {
  const { spec, build, dir, org } = realBundle();
  assert.equal((await build(spec)).err, undefined);
  const wr = spec.webResources[0];
  const row = [...org.resources.values()].find((r) => r.name === wr.name);
  const wanted = b64(wr.content);
  // An earlier build's write reached the saved layer and its publish did not; the published layer still matches today's spec.
  const pending = b64('var olderPending = 9;');
  await org.httpClient.patch(`${apiOf(org)}/webresourceset(${row.webresourceid})`, { content: pending });
  assert.equal(row.publishedContent, wanted);
  writeUnconfirmedWebResources(dir, org.origin, new Map([[wr.name, { name: wr.name, id: row.webresourceid }]]));
  const fault = refusePublishOf(org, () => row.webresourceid, { losePatch: true });
  const adopt = approvals(spec, `adopt:webresource:${wr.name}`);
  const halted = await build(spec, adopt);
  assert.equal(halted.err && halted.err.code, 'web-resource-saved-change-pending', 'a receipt does not bypass the check');
  assert.deepEqual(contentTraffic(halted.wire, row.webresourceid), []);
  assert.equal(readUnconfirmedWebResources(dir, org.origin).size, 1, 'the receipt is kept');
  assert.deepEqual([row.content, row.publishedContent], [pending, wanted], 'the earlier save is still there to review');
  // The halt's advice taken: publish the save. The receipt's rewrite is then lost again and its publish refused — an
  // unchanged published copy is never taken as confirmation.
  fault.on = false;
  await publishResource(org, row.webresourceid);
  assert.equal(row.publishedContent, pending);
  fault.on = true;
  const result = await build(spec, adopt);
  assert.deepEqual(result.wrPatches.map((c) => c.body.content), [wanted], 'the receipt is written again by id');
  assert.equal(result.wrPublishes.length, 1);
  assert.equal(result.err && result.err.code, 'web-resource-publication-unconfirmed', 'a refused publish never settles as written');
  assert.equal(readUnconfirmedWebResources(dir, org.origin).size, 1, 'the only recovery receipt is kept');
});

// The control a receipt rewrite rests on: the row's two tokens compare EQUAL, then — after the check, as the content is read —
// a late save puts older bytes in the saved layer; the rewrite's PATCH is lost and its publish refused. The published copy still
// equals the spec's bytes, yet a refused publish is never confirmation: the receipt stays, and a later publish exposes the save.
test('real SDK: a refused publish whose receipt rewrite was lost is not confirmed by an unchanged published copy that matches the spec; the receipt stays', async () => {
  const { spec, build, dir, org } = realBundle();
  assert.equal((await build(spec)).err, undefined);
  const wr = spec.webResources[0];
  const row = [...org.resources.values()].find((r) => r.name === wr.name);
  const wanted = b64(wr.content);
  const pending = b64('var olderPending = 9;');
  assert.deepEqual([row.version, row.publishedContent], [row.publishedVersion, wanted], 'an equal pair, published as the spec');
  writeUnconfirmedWebResources(dir, org.origin, new Map([[wr.name, { name: wr.name, id: row.webresourceid }]]));
  let late = true;
  org.intercept((c) => {
    if (late && c.method === 'GET' && c.path === `/webresourceset(${row.webresourceid})?$select=webresourceid,content`) {
      late = false;
      row.content = pending;
      row.version += 1000;
    }
    return false;
  }, () => null);
  const fault = refusePublishOf(org, () => row.webresourceid, { losePatch: true });
  const result = await build(spec, approvals(spec, `adopt:webresource:${wr.name}`));
  assert.equal(late, false, 'the late save landed after the pair compared equal');
  assert.deepEqual(result.wrPatches.map((c) => c.body.content), [wanted], 'the receipt is written again by id');
  assert.equal(result.wrPublishes.length, 1);
  assert.equal(result.err && result.err.code, 'web-resource-publication-unconfirmed', 'a refused publish never settles as written');
  assert.equal(readUnconfirmedWebResources(dir, org.origin).size, 1, 'the only recovery receipt is kept');
  assert.equal(row.publishedContent, wanted, 'the published copy matches the spec');
  // What the receipt protects: the saved layer still holds the older bytes, which a later ordinary publish exposes.
  fault.on = false;
  await publishResource(org, row.webresourceid);
  assert.equal(row.publishedContent, pending);
});

test('real SDK: a refused publish of a write whose published layer still holds other bytes stays unconfirmed and keeps its receipt', async () => {
  const { spec, build, dir, org } = realBundle();
  assert.equal((await build(spec)).err, undefined);
  const row = [...org.resources.values()].find((r) => r.name === spec.webResources[0].name);
  const initial = row.publishedContent;
  const changed = structuredClone(spec);
  changed.webResources[0].content = 'var changed = 2;';
  refusePublishOf(org, () => row.webresourceid);
  const result = await build(changed, approvals(changed, `adopt:webresource:${row.name}`));
  assert.equal(result.err && result.err.code, 'web-resource-publication-unconfirmed');
  assert.equal(readUnconfirmedWebResources(dir, org.origin).size, 1);
  assert.equal(row.publishedContent, initial);
  assert.equal(row.content, b64('var changed = 2;'));
});

test('real SDK: a new empty declared web resource whose publish is refused is not a confirmed create, even when its row already reads back empty', async () => {
  const { spec, build, dir, org } = realBundle({ emptyAsNull: true });
  const empty = structuredClone(spec);
  empty.webResources[0].content = '';
  const created = () => { const r = [...org.resources.values()].find((x) => x.name === empty.webResources[0].name); return r ? r.webresourceid : '<none>'; };
  // The publish is refused, yet the row's plain read answers its saved bytes (`content: null`), as a never-published row
  // may: equal bytes, but nothing proves what a later publish shows.
  org.intercept((c) => c.method === 'POST' && c.path === '/PublishXml' && String(c.body && c.body.ParameterXml).includes(`<webresource>${created()}</webresource>`), () => {
    const row = org.resources.get(created());
    row.publishedContent = row.content;
    return { status: 429, headers: {}, body: { error: { code: '0x80071151', message: 'Another customization operation holds the lock.' } } };
  });
  const result = await build(empty);
  assert.equal(result.err && result.err.code, 'web-resource-publication-unconfirmed');
  assert.equal(readUnconfirmedWebResources(dir, org.origin).size, 1, 'the create keeps its receipt');
});