'use strict';
// Thin wiring test for build-model-app.js: validation gate, dry-run, and that apply
// threads through to the SDK engine (runSdkBuild). The engine's per-phase behavior is
// covered exhaustively in sdk-build.test.js.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
// An apply that names no app folder and no workspace gets a workspace of its own, which holds its build lease (helpers/own-app-folder.js): its specs name
// page source that is not on disk, which an app folder would make the build check.
const { inOwnWorkspace } = require('./helpers/own-app-folder.js');
const { buildModelApp: buildModelAppInPlace, isTransientHalt, discoverOpDiffState, parseLanguageCode, assertSnapshotInvalidated } = require(path.join(__dirname, '..', 'build-model-app.js'));
const buildModelApp = inOwnWorkspace(buildModelAppInPlace);
const { verifySpec } = require(path.join(__dirname, '..', 'lib', 'verify-spec.js'));
const { resolveLanguageCode } = require(path.join(__dirname, '..', 'lib', 'entity-provision.js'));
const { validateAppSpec, normalizeLanguageCode } = require(path.join(__dirname, '..', 'lib', 'app-spec.js'));
const { readProvisionedLanguages } = require(path.join(__dirname, '..', 'lib', 'dataverse-auth.js'));

const desk = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', '..', 'samples', 'app-spec.support-desk.json'), 'utf8')
);

// Minimal JsonPointer + form-seed helpers so the mock can simulate the SDK's generic mutation
// surface (addElement/updateElement/removeElement/getArtifact) the build engine now uses.
function jpGet(o, p) { let c = o; for (const t of (p === '' ? [] : p.split('/').slice(1))) { if (c == null) return undefined; c = c[t]; } return c; }
function jpSet(o, p, v) { const ts = p.split('/').slice(1); const l = ts.pop(); let c = o; for (const t of ts) c = c[t]; c[l] = v; }
function jpRemove(o, p) { const ts = p.split('/').slice(1); const l = ts.pop(); let c = o; for (const t of ts) c = c[t]; if (Array.isArray(c)) c.splice(Number(l), 1); else delete c[l]; }
const jclone = (v) => JSON.parse(JSON.stringify(v));
function seedForm(id) { return { id, tabs: [{ columns: [{ sections: [{ name: 'section_general', columns: 1, rows: [] }] }] }], bag: { a: [], c: [] } }; }

function mockSdk() {
  const calls = [];
  let idc = 0;
  const store = {};
  const sdk = {
    queryRecords: async (e) => (e === 'organization' ? [{ languagecode: 1033 }] : e === 'solution' ? [] : [{ publisherid: 'pub-1' }]),
    createPublisher: async () => ({ id: 'pub-new' }),
    createSolution: async (o) => { calls.push(['createSolution', o]); return { id: 'sol-1' }; },
    createTable: async (o) => { calls.push(['createTable', o]); return { logicalName: o.schemaName.toLowerCase(), entitySetName: `${o.schemaName.toLowerCase()}s` }; },
    createColumn: async (e, o) => { calls.push(['createColumn', e, o]); return { logicalName: o.schemaName.toLowerCase() }; },
    createRelationship: async (o) => { calls.push(['createRelationship', o]); return { schemaName: o.schemaName }; },
    findTables: async () => [],
    findColumns: async () => [],
    fetchEntityMetadata: async (l) => ({ logicalName: l, displayName: l, entitySetName: `${l}s`, attributes: [], relationships: [] }),
    createRecordsBulk: async (e, rows) => { calls.push(['createRecordsBulk', e]); return rows.map((_, i) => `${e}-${i}`); },
    seedRecordGraph: async (groups) => { calls.push(['seedRecordGraph', groups]); const createdIds = {}; for (const g of groups) createdIds[g.entityLogical] = g.records.map((_, i) => `${g.entityLogical}-${i}`); return { createdIds }; },
    enrichDefaultViews: async (logical) => { calls.push(['enrichDefaultViews', logical]); return { updated: [`defview-${logical}`] }; },
    createArtifact: (t, def) => {
      calls.push(['createArtifact', t]);
      const id = `${t}-${++idc}`;
      const art = t === 'form' ? Object.assign(seedForm(id), { name: def.name, entityLogicalName: def.entityLogicalName, formType: def.formType, status: def.status })
        : t === 'dashboard' ? Object.assign({ id, components: [] }, def) : Object.assign({ id }, def);
      art.id = id; store[`${t}:${id}`] = art; return jclone(art);
    },
    createWebResource: async (o) => { calls.push(['createWebResource', o.name]); return { id: `wr-${++idc}`, name: o.name }; },
    pushArtifact: async (t, id) => ({ type: t, id, saved: true, shipped: false, publish: { kind: 'notRequested' } }),
    fetchArtifact: async (t, id) => { if (!store[`${t}:${id}`]) store[`${t}:${id}`] = t === 'form' ? seedForm(id) : t === 'app' ? { id, siteMap: { areas: [] } } : { id, columns: [] }; return store[`${t}:${id}`]; },
    getArtifact: async (t, id) => { await Promise.resolve(); return store[`${t}:${id}`] || { id, columns: [] }; },
    addElement: async (t, id, ptr, el) => { await Promise.resolve(); const a = store[`${t}:${id}`] || (store[`${t}:${id}`] = { id }); const arr = jpGet(a, ptr); if (Array.isArray(arr)) arr.push(jclone(el)); return jclone(a); },
    updateElement: async (t, id, ptr, patch) => { await Promise.resolve(); const a = store[`${t}:${id}`] || (store[`${t}:${id}`] = { id }); jpSet(a, ptr, jclone(patch)); return jclone(a); },
    removeElement: async (t, id, ptr) => { await Promise.resolve(); const a = store[`${t}:${id}`]; if (a) jpRemove(a, ptr); return jclone(a || { id }); },
    updateRecord: async () => undefined,
    addSolutionComponent: async () => undefined,
    publishArtifact: async (type, id) => ({ type, id, shipped: true, publish: { kind: 'verified' } }),
    findArtifact: async (kind, identity) => null,
  };
  return { sdk, calls };
}
const logCapture = () => { const logs = []; return { log: (m) => logs.push(m), logs }; };

test('rejects an invalid spec before any build', async () => {
  const { sdk, calls } = mockSdk();
  const r = await buildModelApp({ entities: [] }, { apply: true, env: 'https://x' }, { sdk });
  assert.strictEqual(r.ok, false);
  assert.ok(Array.isArray(r.errors) && r.errors.length);
  assert.strictEqual(calls.length, 0, 'no SDK writes on a bad spec');
});

// An SDK double that counts EVERY method the build calls, not only the ones mockSdk() logs: several writes (createPublisher, pushArtifact, updateRecord,
// addSolutionComponent, publishArtifact) are not in its `calls`, so a count of `calls` alone would miss a build that wrote before it validated.
function countingSdk() {
  const { sdk } = mockSdk();
  const touched = [];
  return { sdk: new Proxy(sdk, { get: (target, name) => (typeof target[name] === 'function' ? (...args) => { touched.push(String(name)); return target[name](...args); } : target[name]) }), touched };
}

test('a view written with `filter` is refused on load, before any SDK call, while the same view written with `filters` is built', async () => {
  const withKey = (key) => { const s = jclone(desk); s.views.find((v) => v.name === 'Active Tickets')[key] = [{ attr: 'new_status', op: 'eq', value: 1 }]; return s; };
  const refused = countingSdk();
  const r = await buildModelApp(withKey('filter'), { apply: true, env: 'https://x' }, { sdk: refused.sdk });
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.some((e) => /^view 'Active Tickets': unknown key 'filter' — did you mean 'filters'\?/.test(e)), JSON.stringify(r.errors));
  assert.deepStrictEqual(refused.touched, [], 'no SDK method is called on a spec whose view would be built without its filter');
  const built = countingSdk();
  const ok = await buildModelApp(withKey('filters'), { apply: true, env: 'https://x' }, { sdk: built.sdk });
  assert.strictEqual(ok.ok, true, JSON.stringify(ok.errors));
  assert.ok(built.touched.length > 0, 'the control spec is built');
});

// The structural profile reads a spec to tear it down or preview it and lets an unknown view key through as a warning; a build that applied under it would
// write the view without that part. So an apply refuses it, with no SDK call, whatever the spec holds — and the same spec under it is still accepted to read.
test('an apply asked to validate under the structural profile is refused before any SDK call, on a spec with a typo and on one without', async () => {
  const withKey = (key) => { const s = jclone(desk); s.views.find((v) => v.name === 'Active Tickets')[key] = [{ attr: 'new_status', op: 'eq', value: 1 }]; return s; };
  for (const [label, spec] of [['with `filter`', withKey('filter')], ['with `filters`', withKey('filters')]]) {
    const refused = countingSdk();
    const r = await buildModelApp(spec, { apply: true, env: 'https://x', profile: 'structural' }, { sdk: refused.sdk });
    assert.strictEqual(r.ok, false, label);
    assert.ok(r.errors.some((e) => /cannot validate under the 'structural' profile/.test(e)), `${label}: ${JSON.stringify(r.errors)}`);
    assert.deepStrictEqual(refused.touched, [], `${label}: no SDK method is called`);
  }
  const structural = validateAppSpec(withKey('filter'), { profile: 'structural' });
  assert.strictEqual(structural.ok, true, 'a spec read to tear it down or preview it is still accepted');
  assert.ok(structural.warnings.some((w) => /unknown key 'filter'/.test(w)));
  for (const profile of ['plan', 'deploy']) {
    const refused = countingSdk();
    const r = await buildModelApp(withKey('filter'), { apply: true, env: 'https://x', profile }, { sdk: refused.sdk });
    assert.strictEqual(r.ok, false, profile);
    assert.ok(r.errors.some((e) => /unknown key 'filter'/.test(e)), `${profile}: ${JSON.stringify(r.errors)}`);
    assert.deepStrictEqual(refused.touched, [], `${profile}: no SDK method is called`);
  }
});

// The web-resources phase reads contentPath files after the solution and tables are written, so a
// missing source must be caught here, with the page sources, before the first SDK call.
test('a web resource whose contentPath file is missing halts before any SDK call', async (t) => {
  const { sdk, calls } = mockSdk();
  const appDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'contoso-wr-source-'));
  t.after(() => fs.rmSync(appDir, { recursive: true, force: true }));
  const spec = jclone(desk);
  spec.webResources = [...(spec.webResources || []), { name: 'new_missing.js', displayName: 'Missing', type: 'js', contentPath: 'scripts/missing.js' }];
  const r = await buildModelApp(spec, { apply: true, env: 'https://x', appDir }, { sdk });
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.some((e) => /^webResource 'new_missing\.js': contentPath 'scripts\/missing\.js' does not exist or is not a file/.test(e)), JSON.stringify(r.errors));
  assert.strictEqual(calls.length, 0, 'no SDK writes before the source check');
});

test('dry-run returns the plan and never touches the SDK', async () => {
  const { sdk, calls } = mockSdk();
  const r = await buildModelApp(desk, { apply: false, env: 'https://x' }, { sdk });
  assert.strictEqual(r.dryRun, true);
  assert.ok(r.plan.some((p) => /solution/.test(p)));
  assert.ok(r.plan.some((p) => /form for/.test(p)));
  assert.strictEqual(calls.length, 0);
});

test('a PRE-EXISTING duplicate page name does NOT block the build — it warns and proceeds (repro: form-only edit on an app with dupe pages)', async () => {
  // Two deployed pages share a name (both carry a pageId → pre-existing). The build did not create them,
  // so an unrelated build must still succeed; the dup name degrades to a warning (narrated + on the result).
  const dupePages = {
    schemaVersion: 2,
    solution: { uniqueName: 'S', publisherPrefix: 'new' },
    app: { name: 'A' },
    entities: [{ schemaName: 'new_o', displayName: 'O', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
    pages: [
      { key: 'supplier-scorecard', name: 'Supplier Scorecard', pageId: '067e0090-250f-4de7-a054-24c4a070f958', source: { kind: 'tsx', codeFile: 'a.tsx' } },
      { key: 'supplier-scorecard-2', name: 'Supplier Scorecard', pageId: '5df2bb50-47ae-47e7-a335-cade1b463c11', source: { kind: 'tsx', codeFile: 'b.tsx' } },
    ],
    appShell: { areas: [{ label: 'M', groups: [{ label: 'G', subAreas: [
      { page: 'supplier-scorecard', title: 'Supplier Scorecard' },
      { page: 'supplier-scorecard-2', title: 'Supplier Scorecard' },
      { entity: 'new_o', title: 'O' },
    ] }] }] },
  };
  const { sdk } = mockSdk();
  const cap = logCapture();
  const r = await buildModelApp(dupePages, { apply: false, env: 'https://x', profile: 'deploy' }, { sdk, log: cap.log });
  assert.strictEqual(r.dryRun, true, 'the build is NOT blocked by a pre-existing dupe page name');
  assert.ok((r.warnings || []).some((w) => /pre-existing duplicate page name 'Supplier Scorecard'/.test(w)), 'the warning is attached to the result');
  assert.ok(cap.logs.some((l) => /⚠.*pre-existing duplicate page name/.test(l)), 'the warning is narrated with a ⚠ marker');
});

test('apply threads through to the SDK engine (solution + tables created)', async () => {
  const { sdk, calls } = mockSdk();
  const r = await buildModelApp(desk, { apply: true, env: 'https://x' }, { sdk });
  assert.strictEqual(r.ok, true);
  assert.ok(calls.some((c) => c[0] === 'createSolution'));  assert.ok(calls.filter((c) => c[0] === 'createTable').length >= 1);
});

// Auto-verify after a successful --apply (opt-in; deps.verify injected)
test('data-model languageCode defaults to the org base language and reaches table/column labels', async () => {
  const { sdk, calls } = mockSdk();
  sdk.queryRecords = async (set) => {
    if (set === 'organization') return [{ languagecode: 1031 }];
    if (set === 'solution') return [];
    return [{ publisherid: 'pub-1' }];
  };
  const r = await buildModelApp(desk, { apply: true, env: 'https://x' }, { sdk });
  assert.strictEqual(r.ok, true);
  assert.ok(calls.some((c) => c[0] === 'createTable' && c[1] && c[1].languageCode === 1031), 'table create carries the org language');
  assert.ok(calls.some((c) => c[0] === 'createColumn' && c[2] && c[2].languageCode === 1031), 'column create carries the org language');
});

test('languageCode option overrides the org base language', async () => {
  const { sdk, calls } = mockSdk();
  sdk.queryRecords = async (set) => {
    if (set === 'organization') return [{ languagecode: 1031 }];
    if (set === 'solution') return [];
    return [{ publisherid: 'pub-1' }];
  };
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', languageCode: 3082 }, { sdk });
  assert.strictEqual(r.ok, true);
  assert.ok(calls.some((c) => c[0] === 'createTable' && c[1] && c[1].languageCode === 3082), 'table create uses the override');
  assert.ok(calls.some((c) => c[0] === 'createColumn' && c[2] && c[2].languageCode === 3082), 'column create uses the override');
});

// The base language is resolved or the build stops before writing (#447): 1033 is exactly the value that stamps a non-English organization's labels in a
// language nobody chose, so it is no longer a fallback. The refusal is typed and deterministic, and names the way on.
const unresolvedLanguage = (pattern) => (err) => err.code === 'LANGUAGE_UNRESOLVED' && err.transient === false && /nothing was written/.test(err.message) && /--language-code/.test(err.message) && (!pattern || pattern.test(err.message));
test('language resolution refuses, typed, when the provision stub has no queryRecords', async () => {
  await assert.rejects(async () => { await resolveLanguageCode({ provision: {}, spec: {} }); }, unresolvedLanguage(/no Dataverse reader/));
});

test('language resolution ignores an invalid override and still honors a valid spec languageCode', async () => {
  const lc = await resolveLanguageCode({ provision: {}, spec: { languageCode: 1031 }, languageCode: 0 });
  assert.strictEqual(lc, 1031);
});

// A read that FAILED is no language the organization lacks: the environment was not reached, or did not answer with its organization row. The
// stop says that, names the environment and the cause, and sends the maker to --env, the sign-in and the network — not to --language-code,
// which would only carry the build to its next request to the same environment.
const refusedLanguage = (env) => (err) => err.code === 'LANGUAGE_UNRESOLVED' && err.transient === false
  && err.message === `could not read the organization's base language from ${env}: read of organization refused (HTTP 403), so nothing was written. Grant the sign-in read on organization, or pass --language-code (or --languageCode) <lcid>.`;
const unreadableLanguage = (env, cause) => (err) => err.code === 'LANGUAGE_UNRESOLVED' && err.transient === false
  && err.message === `could not read the organization's base language from ${env} (${cause}); the environment could not be reached or did not answer with its organization row, so nothing was written. Check --env, the sign-in and the network, then run again.`;

test('language resolution refuses when org-language discovery fails, naming the cause', async () => {
  await assert.rejects(async () => {
    await resolveLanguageCode({ provision: { queryRecords: async () => { throw new Error('boom'); } }, spec: {}, warn: () => {} });
  }, unreadableLanguage('the environment', 'boom'));
});

test('an apply that cannot read the base language says the environment was not reached or did not answer, names it and the cause, and does not ask for a language code', async () => {
  const { resolveAuthoringLanguage } = require('../lib/entity-provision.js');
  const { readOrgLanguageCode } = require('../lib/dataverse-auth.js');
  const env = 'https://fabrikam.crm.dynamics.com';
  const over = (request) => resolveAuthoringLanguage({ envUrl: env, spec: {}, warn: () => {}, readOrg: (url, failed) => readOrgLanguageCode(url, request, failed), provisionedLanguages: async () => null });
  const notFound = 'Request failed: getaddrinfo ENOTFOUND fabrikam.crm.dynamics.com';
  for (const [answer, cause] of [
    [async () => { throw new Error(notFound); }, notFound],
    [async () => { throw new Error('Request failed: connect ECONNREFUSED'); }, 'Request failed: connect ECONNREFUSED'],
    [async () => ({ status: 401, data: null }), 'HTTP 401'],
    [async () => ({ status: 503, data: 'Service Unavailable' }), 'HTTP 503'],
    [async () => ({ status: 200, data: '<html>sign in</html>' }), 'HTTP 200 without the organization rows'],
  ]) await assert.rejects(over(answer), unreadableLanguage(env, cause), cause);
  // A 403 is an answer, not an environment that was not reached: the sign-in may not read the organization table, and a --language-code
  // gets past that one read. The stop says so, whether the refusal comes back as a status or as the SDK's error.
  await assert.rejects(over(async () => ({ status: 403, data: { value: [{ languagecode: 1031 }] } })), refusedLanguage(env));
  await assert.rejects(resolveLanguageCode({ provision: { queryRecords: async () => { throw Object.assign(new Error('Principal user is missing prvReadOrganization privilege'), { statusCode: 403 }); } }, spec: {}, environment: env }), refusedLanguage(env));
  // The organization's row WAS read and names no usable language: that is still a missing language, and still says how to name one.
  for (const value of [[], [{ languagecode: null }], [{ languagecode: 0 }], [{ languagecode: 'de-DE' }]]) {
    await assert.rejects(over(async () => ({ status: 200, data: { value } })), unresolvedLanguage(/base language \(organization\.languagecode was missing or not a valid LCID\)/), JSON.stringify(value));
  }
  assert.strictEqual(await over(async () => ({ status: 200, data: { value: [{ languagecode: 1031 }] } })), 1031);
});

// The build's halt for a workspace folder of another environment comes when its SDK opens the folder, which is made with the language, so
// after this read. A build that cannot read the language asks for that later stop first, and reports it in place of its own.
test('a language refusal is preceded by the stop the build would meet later, when there is one; a read that succeeds, or verify\'s hook, never asks', async () => {
  const halt = Object.assign(new Error('the build stopped: the workspace folder belongs to another environment'), { code: 'WORKSPACE_ORG_MISMATCH' });
  let asked = 0;
  const first = async () => { asked += 1; return halt; };
  const failing = { queryRecords: async () => { throw new Error('HTTP 503'); } };
  await assert.rejects(resolveLanguageCode({ provision: failing, spec: {}, refusedFirst: first }), (err) => err === halt);
  await assert.rejects(resolveLanguageCode({ provision: { queryRecords: async () => [] }, spec: {}, refusedFirst: first }), (err) => err === halt);
  assert.strictEqual(asked, 2);
  await assert.rejects(resolveLanguageCode({ provision: failing, spec: {}, refusedFirst: async () => null }), unreadableLanguage('the environment', 'HTTP 503'));
  assert.strictEqual(await resolveLanguageCode({ provision: { queryRecords: async () => [{ languagecode: 1036 }] }, spec: {}, refusedFirst: first }), 1036);
  assert.strictEqual(await resolveLanguageCode({ provision: failing, spec: {}, refusedFirst: first, undetermined: () => null }), null);
  assert.strictEqual(asked, 2);
});

// A caller that has to KNOW the language rather than choose one — `--verify`, holding an existing deployment to the language its labels were
// written in — must not be handed the build's fallback: a 1033 picked because the organization could not be read is an assumption about what
// was built, not evidence of it. `undetermined` takes the place of the fallback: it is told why, and what it answers is what comes back.
test('language resolution lets a caller that must not guess take the failure, with the reason, in place of the 1033 fallback', async () => {
  const asked = [];
  const unknown = (reason) => { asked.push(reason); return null; };
  const warnings = [];
  const reads = (queryRecords) => resolveLanguageCode({ provision: queryRecords && { queryRecords }, spec: {}, warn: (m) => warnings.push(m), undetermined: unknown });
  assert.strictEqual(await reads(async () => { throw new Error('HTTP 503'); }), null);
  assert.strictEqual(await reads(async () => []), null);
  assert.strictEqual(await reads(async () => [{ languagecode: 'x' }]), null);
  assert.strictEqual(await reads(undefined), null);
  assert.deepStrictEqual(asked, [
    'the organization read failed: HTTP 503',
    'organization.languagecode was missing or not a valid LCID',
    'organization.languagecode was missing or not a valid LCID',
    'no Dataverse reader was supplied',
  ]);
  assert.deepStrictEqual(warnings, [], 'the hook replaces the build\'s warning: the caller says what it makes of the answer');
  // Only a failure reaches it: every language the build is TOLD, and the organization's own, are returned as they always were.
  asked.length = 0;
  assert.strictEqual(await resolveLanguageCode({ provision: {}, spec: { languageCode: 1031 }, undetermined: unknown }), 1031);
  assert.strictEqual(await resolveLanguageCode({ provision: {}, spec: { languageCode: 1031 }, languageCode: 3082, undetermined: unknown }), 3082);
  assert.strictEqual(await resolveLanguageCode({ provision: { queryRecords: async () => [{ languagecode: 1036 }] }, spec: {}, undetermined: unknown }), 1036);
  assert.deepStrictEqual(asked, []);
  // And a build that passes no hook refuses, typed, without a warning standing in for the refusal.
  await assert.rejects(async () => { await resolveLanguageCode({ provision: { queryRecords: async () => { throw new Error('boom'); } }, spec: {}, warn: (m) => warnings.push(m) }); }, unreadableLanguage('the environment', 'boom'));
  assert.deepStrictEqual(warnings, []);
});

test('auto-verify (opts.verify) runs the injected reconcile and attaches r.verify on pass', async () => {
  const { sdk } = mockSdk();
  let received = null;
  let receivedOpts = null;
  const verify = async (s, o) => { received = s; receivedOpts = o; return { ok: true, checks: [{ kind: 'entity', name: 'a', present: true }, { kind: 'form', name: 'b', present: true }], missing: [] }; };
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', verify: true }, { sdk, verify });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(received, desk, 'the injected verifier received the spec');
  assert.deepStrictEqual(r.verify, { ok: true, present: 2, total: 2, missing: [] });

  // The CALL SITE, which nothing covered at first. Dropping the second
  // argument here leaves every other test green while verify goes back to reporting an
  // environment-gated business rule as `not deployed` — which drives verify.ok false, which withholds
  // the exit code, `.last-applied.json` and the `--changed-only` snapshot. The whole fix would be
  // inert and nothing would say so.
  assert.ok(receivedOpts, 'the caller must SUPPLY verify options, not just be able to forward them');
  assert.ok('environmentSkipped' in receivedOpts,
    'the build must tell verify what this environment could not host');
  assert.deepStrictEqual(receivedOpts.environmentSkipped, r.skipped,
    'and it must be the build result\'s own record, so the two cannot drift');
  assert.ok('phases' in receivedOpts,
    'and which phases ran — a --changed-only fast apply produces an EMPTY skip list, so the skip list alone is not enough');
});

test('auto-verify surfaces a silent partial build (verify FAIL) in r.verify and the log; the build itself still succeeded', async () => {
  const { sdk } = mockSdk();
  const cap = logCapture();
  const verify = async () => ({ ok: false, checks: [{ kind: 'entity', name: 'a', present: true }, { kind: 'view', name: 'v', present: false }], missing: [{ kind: 'view', name: 'v' }] });
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', verify: true }, { sdk, verify, log: cap.log });
  assert.strictEqual(r.ok, true, 'the build itself succeeded — verify is a separate signal');
  assert.strictEqual(r.verify.ok, false);
  assert.deepStrictEqual(r.verify.missing, ['view:v']);
  assert.ok(cap.logs.some((l) => /verify FAIL/.test(l)), 'the failure is narrated');
  assert.ok(cap.logs.some((l) => /view: v/.test(l)), 'the missing artifact is listed');
});

test('auto-verify is opt-in — no reconcile runs without opts.verify', async () => {
  const { sdk } = mockSdk();
  let called = false;
  const verify = async () => { called = true; return { ok: true, checks: [], missing: [] }; };
  const r = await buildModelApp(desk, { apply: true, env: 'https://x' }, { sdk, verify });
  assert.strictEqual(called, false, 'verify is opt-in via --verify');
  assert.strictEqual(r.verify, undefined);
});

test('a verify that throws is a warning, not a build failure', async () => {
  const { sdk } = mockSdk();
  const cap = logCapture();
  const verify = async () => { throw new Error('reader boom'); };
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', verify: true }, { sdk, verify, log: cap.log });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.verify, undefined, 'no verify result attached when it could not run');
  assert.ok(cap.logs.some((l) => /verify step could not run/.test(l)));
});

test('apply emits one status-marked [n/total] line per step, with phase headers + a summary', async () => {
  const { sdk } = mockSdk();
  const cap = logCapture();
  await buildModelApp(desk, { apply: true, env: 'https://x' }, { sdk, log: cap.log });
  const lines = cap.logs.filter((l) => /\[\d+\/\d+\]/.test(l));
  assert.ok(lines.length >= 6);
  const parse = (l) => l.match(/\[(\d+)\/(\d+)\]/).slice(1, 3).map(Number);
  const totals = new Set(lines.map((l) => parse(l)[1]));
  assert.strictEqual(totals.size, 1, 'one consistent total');
  const total = [...totals][0];
  const ns = lines.map((l) => parse(l)[0]);
  assert.strictEqual(new Set(ns).size, ns.length, 'each step reported exactly once');
  assert.ok(Math.min(...ns) >= 1 && Math.max(...ns) <= total, 'every n within [1,total]');
  assert.ok(cap.logs.some((l) => /✓/.test(l)), 'completed steps are marked ✓');
  assert.ok(cap.logs.some((l) => /▶ /.test(l)), 'phases are grouped under ▶ headers');
  assert.ok(cap.logs.some((l) => /build complete — \d+ created/.test(l)), 'a closing summary is printed');
});

test('dry-run lists the plan grouped by phase with a ▢ marker (no summary)', async () => {
  const { sdk } = mockSdk();
  const cap = logCapture();
  await buildModelApp(desk, { apply: false, env: 'https://x' }, { sdk, log: cap.log });
  assert.ok(cap.logs.some((l) => /▶ /.test(l)), 'plan is grouped under phase headers');
  assert.ok(cap.logs.some((l) => /\[\d+\/\d+\] ▢ /.test(l)), 'plan items use the ▢ marker');
  assert.ok(!cap.logs.some((l) => /build complete/.test(l)), 'no summary on a dry-run');
});

test('--sample-data threads through (records created); without it, none', async () => {
  const withSd = mockSdk();
  await buildModelApp(desk, { apply: true, sampleData: true, env: 'https://x' }, { sdk: withSd.sdk });
  assert.ok(withSd.calls.some((c) => c[0] === 'seedRecordGraph'), 'records seeded with --sample-data');

  const without = mockSdk();
  await buildModelApp(desk, { apply: true, env: 'https://x' }, { sdk: without.sdk });
  assert.ok(!without.calls.some((c) => c[0] === 'seedRecordGraph'), 'no records without --sample-data');
});

test('build journal: tees step events and closes with a completion summary', async () => {
  const { sdk } = mockSdk();
  const events = [];
  let closed = null;
  const journal = { path: 'x', record: (e) => events.push(e), close: (s) => { closed = s; } };
  await buildModelApp(desk, { apply: true, env: 'https://x' }, { sdk, journal });
  assert.ok(events.some((e) => e.status === 'ok'), 'ok steps journaled');
  assert.ok(closed && closed.status === 'complete', 'journal closed with a completion summary');
});

test('build journal: records a halt (with the failing phase) when the build throws', async () => {
  const { sdk } = mockSdk();
  sdk.createTable = async () => { throw new Error('boom'); };
  let closed = null;
  const journal = { path: 'x', record: () => {}, close: (s) => { closed = s; } };
  await assert.rejects(buildModelApp(desk, { apply: true, env: 'https://x' }, { sdk, journal }));
  assert.ok(closed && closed.status === 'halt', 'journal closed with a halt record');
  assert.strictEqual(closed.phase, 'data-model', 'halt records the failing phase');
});

test('isTransientHalt classifies lock/timeout/429/503 as transient, others not', () => {
  assert.ok(isTransientHalt({ cause: { statusCode: 429 } }));
  assert.ok(isTransientHalt({ cause: { statusCode: 503 } }));
  assert.ok(isTransientHalt({ message: 'Microsoft.Crm.ObjectModel.CustomizationLockException: ...' }));
  assert.ok(isTransientHalt({ cause: { message: 'SQL timeout expired' } }));
  assert.ok(isTransientHalt({ message: 'More than one concurrent Delete requests detected' }));
  // A SQL deadlock victim was rolled back, so running the idempotent build again is safe — captured live. Said in words alone (an error with no status), it is still read; as the service answers it, a 500, it takes the
  // generic SQL error code every SQL failure shares AND the platform's signature in the service's own answer (lib/retry-policy.js, isDeadlockVictimAnswer): neither alone is a deadlock victim.
  const DEADLOCK = ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205';
  const answered = (words, code) => Object.assign(new Error(`HTTP 500 from https://contoso.crm.dynamics.com/api/data/v9.0/workflows(1): ${words}`), { code: 'CONNECTION_ERROR', statusCode: 500, url: 'https://contoso.crm.dynamics.com/api/data/v9.0/workflows(1)', cause: { error: { ...(code ? { code } : {}), message: words } } });
  assert.ok(isTransientHalt({ message: `HTTP 500 from https://contoso.crm.dynamics.com/api/data/v9.0/workflows(1): ${DEADLOCK}` }));
  assert.ok(isTransientHalt(answered(DEADLOCK, '0x80044150')), 'a 500 with the generic SQL error code and the signature');
  assert.ok(!isTransientHalt(answered(DEADLOCK)), 'the signature in a 500 that names no code');
  assert.ok(!isTransientHalt(answered(DEADLOCK.replace('1205', '547'), '0x80044150')), 'the code beside another SQL number');
  assert.ok(!isTransientHalt({ message: 'Sql error: Generic SQL error. Sql Number: 547' }), 'another SQL error is not a deadlock');
  assert.ok(!isTransientHalt({ transient: false, message: 'Sql Number: 1205' }), 'an explicit non-transient still wins');
  // recoverable is a re-runnable-phase flag, NOT a transient signal — must not trigger a retry alone.
  assert.ok(!isTransientHalt({ recoverable: true }));
  assert.ok(!isTransientHalt({ message: 'validation failed', cause: { statusCode: 400 } }));
  assert.ok(!isTransientHalt(null));
  // An error that declares itself non-transient is never retried, whatever status or text it quotes: a
  // dashboard left outside the app's solution would be silently reused by the retry.
  assert.ok(!isTransientHalt({ message: 'x', cause: { transient: false, statusCode: 429, message: 'CustomizationLockException … try again later' } }));
  assert.ok(!isTransientHalt({ transient: false, cause: { statusCode: 503 } }));
});

// A halt that quotes the maker's own words beside the service's — a page's name, then the answer to its refused publish — names the words that decide (`retryText`), so the maker's cannot.
test('isTransientHalt: a halt that names the words it is judged by is judged by them alone — the message, which quotes the maker, is not read', () => {
  const quoting = (retryText, extra = {}) => Object.assign(new Error('page "SQL Timeout Report" was updated as 1 and saved, but publishing it failed (…)'), { retryText }, extra);
  assert.ok(!isTransientHalt(quoting('PublishXml answered 500: the service is busy')), 'the page\'s name is a SQL timeout to the whole message, and to nothing else');
  assert.ok(isTransientHalt(quoting('The service is unavailable. Please try again later.')), 'the service\'s own words still decide');
  assert.ok(isTransientHalt(quoting('Microsoft.Crm.ObjectModel.CustomizationLockException: ...')));
  assert.ok(!isTransientHalt(quoting('')), 'a refusal with no words says nothing');
  // The runner wraps every step's halt once, with the text of the first in its own message: the declaration on the cause is read, and the wrapper's message — the name again — is not.
  const wrapped = (cause) => ({ message: `pages failed: ${cause.message}`, cause });
  assert.ok(!isTransientHalt(wrapped(quoting('PublishXml answered 500: the service is busy'))));
  assert.ok(isTransientHalt(wrapped(quoting('SQL timeout expired'))));
  // A status still counts, and an explicit never-retry still wins over the words.
  assert.ok(isTransientHalt(quoting('busy', { statusCode: 503 })));
  assert.ok(!isTransientHalt(quoting('try again later', { transient: false })));
  // A halt that names nothing is read as it always was.
  assert.ok(isTransientHalt(new Error('page "SQL Timeout Report" has a token')), 'unmarked and undeclared: the whole message is read');
});

// ── What a halt is judged by ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// A halt's message is the plugin's own, and it quotes what the maker named; the failure the halt wraps is the service's. The decision to run the whole build again reads the second, by
// structure first (the HTTP status, the transport, the SDK's typed errors) and by the service's words after — never the first. lib/retry-policy.js holds the rule; halt-retry-policy.test.js holds each halt.
const SERVICE_URL = "https://contoso.crm.dynamics.com/api/data/v9.2/roles?$filter=name eq 'SQL Timeout Reader'";
const serviceError = (statusCode, words, url = SERVICE_URL) => Object.assign(new Error(`${statusCode > 0 ? `HTTP ${statusCode} from ${url}` : `Transport failure reaching ${url}`}: ${words}`), { code: 'CONNECTION_ERROR', statusCode, url });

test('isTransientHalt: a halt is judged by the failure it wraps — its own message, which quotes the maker, is never read', () => {
  const { BuildHalt } = require('../lib/entity-provision.js');
  const quoting = 'security role "SQL Timeout Reader" could not be authored: same-name role is managed';
  assert.strictEqual(isTransientHalt(new BuildHalt(quoting, { phase: 'security', code: 'security-role-failed' })), false, 'a halt with no failure behind it');
  assert.strictEqual(isTransientHalt(new BuildHalt(quoting, { phase: 'security', code: 'security-role-failed', cause: new Error('same-name role is managed') })), false, 'a failure with nothing transient in it');
  assert.strictEqual(isTransientHalt(new BuildHalt(quoting, { phase: 'security', code: 'security-role-failed', cause: serviceError(503, 'The service is unavailable.') })), true, 'a 503 behind it');
  assert.strictEqual(isTransientHalt(new BuildHalt('x', { phase: 'security', code: 'x', cause: new Error('Please try again later.') })), true, 'the service\'s words behind it');
  assert.strictEqual(isTransientHalt(new BuildHalt(quoting, { phase: 'security', code: 'x', retry: 'never', cause: serviceError(503, 'x') })), false, 'a halt that says never');
});

test('isTransientHalt: 502 and 504 are transient beside 429 and 503, and so are a timeout and a reset of the transport — a 500 and a certificate failure are not', () => {
  for (const status of [429, 502, 503, 504]) assert.strictEqual(isTransientHalt({ message: 'x', cause: serviceError(status, 'nothing to read') }), true, String(status));
  assert.strictEqual(isTransientHalt({ message: 'x', cause: serviceError(500, 'nothing to read') }), false, 'a bare 500');
  for (const words of ['Request failed: read ECONNRESET', 'Request timed out', 'Request failed: connect ETIMEDOUT 10.0.0.1:443']) assert.strictEqual(isTransientHalt({ message: 'x', cause: serviceError(0, words) }), true, words);
  assert.strictEqual(isTransientHalt({ message: 'x', cause: serviceError(0, 'Request failed: unable to verify the first certificate') }), false);
  assert.strictEqual(isTransientHalt(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })), true, 'a system error of the transport');
  assert.strictEqual(isTransientHalt(Object.assign(new Error('EACCES: permission denied, open \'/work/SQL Timeout/page.json\''), { code: 'EACCES' })), false, 'a file error');
});

test('isTransientHalt: an error the SDK or the plugin types is a refusal whatever its message quotes — and a typed error that carries a throttle is the service\'s answer all the same', () => {
  for (const code of ['VALIDATION_ERROR', 'VERSION_CONFLICT', 'APP_SOURCE_PATH']) {
    assert.strictEqual(isTransientHalt({ message: 'wrapper', cause: Object.assign(new Error('"SQL Timeout Reader": try again later'), { code }) }), false, code);
  }
  assert.strictEqual(isTransientHalt(Object.assign(new Error('x'), { code: 'APP_COMPONENT_UNREADABLE', statusCode: 429 })), true);
});

test('isTransientHalt: the url of a request is where it went, not what the service said — a maker\'s name in the query is not a SQL timeout, and the words of an answer under a status that says no are not read either', () => {
  assert.strictEqual(isTransientHalt({ message: 'x', cause: serviceError(500, 'The server is busy') }), false, 'SQL Timeout in the url only');
  assert.strictEqual(isTransientHalt({ message: 'x', cause: serviceError(500, 'SQL timeout expired') }), false, 'in the answer of a 500: a status that is not transient is final, and an answer echoes what the maker named');
  assert.strictEqual(isTransientHalt({ message: 'x', cause: serviceError(503, 'SQL timeout expired') }), true, 'a 503 is run again, whatever it says');
});

test('transient auto-retry: a refusal whose message quotes a name that reads as a transient error is run once — a 503 is retried, whatever the name', async () => {
  const run = async (failure) => {
    const { sdk } = mockSdk();
    let attempts = 0;
    sdk.createTable = async () => { attempts += 1; throw failure; };
    await assert.rejects(buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk }));
    return attempts;
  };
  assert.strictEqual(await run(Object.assign(new Error('Table "SQL Timeout 503 try again later" is invalid'), { code: 'VALIDATION_ERROR' })), 1, 'a typed refusal');
  assert.strictEqual(await run(serviceError(403, 'permission denied')), 1, 'a 403 whose url quotes the name');
  assert.strictEqual(await run(serviceError(503, 'The service is unavailable.')), 4, 'a 503: the first run and three more');
});

// The lag is the SERVICE's answer — an HTTP 400 — and a 400 is final unless the service names the condition by the code it returns (lib/retry-policy.js): `QueryBuilderNoAttribute`, "The specified attribute does not
// exist on this entity" (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/web-service-error-codes). The words alone — which any answer that echoes a table can hold — decide nothing; the code
// says what kind of answer it is, and the spec says whether the missing column is one this build creates. The SDK's own ConnectionError carries the answer's body as its cause.
// Live-captured words, renamed onto the support-desk sample: a view pushed moments after the build created the relationship whose lookup the view names. `new_CustomerId` is declared with mixed case; Dataverse
// reports the logical (lower-case) name.
const LAG_WORDS = "The column, fetchxml, has invalid fetch.  Error : 'new_ticket' entity doesn't contain attribute with Name = 'new_customerid' and NameMapping = 'Logical' (look up";
const lagAnswer = (words, code = '0x80041103', status = 400) => new (require('../lib/maker-sdk.js').ConnectionError)('https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries?$select=savedqueryid', status, words, { error: { ...(code ? { code } : {}), message: words } });

test('isTransientHalt: the lag is run again when the service names it by its code and the spec creates the column — and by nothing the answer\'s words say', () => {
  const spec = desk;
  assert.strictEqual(isTransientHalt(lagAnswer(LAG_WORDS), { spec }), true, 'the code, and a column the spec declares (case differs)');
  assert.strictEqual(isTransientHalt(lagAnswer(LAG_WORDS, '0x80040303'), { spec }), true, 'the code of the validation that wraps the missing attribute: both documented codes are taken');
  assert.strictEqual(isTransientHalt({ message: 'views failed', cause: lagAnswer(LAG_WORDS) }, { spec }), true, 'behind the halt the runner raises');
  assert.strictEqual(isTransientHalt(lagAnswer(LAG_WORDS, '0x80041103', 500), { spec }), true, 'the status the service gave it does not matter: the code says what it is');
  assert.strictEqual(isTransientHalt(lagAnswer(LAG_WORDS), {}), false, 'without the spec nothing proves the column is ours');
  assert.strictEqual(isTransientHalt(lagAnswer(LAG_WORDS, null), { spec }), false, 'the same words with no code: any answer that echoes a table can say them');
  assert.strictEqual(isTransientHalt(lagAnswer(LAG_WORDS, '0x80040220'), { spec }), false, 'the words under another code (a missing privilege)');
  assert.strictEqual(isTransientHalt(lagAnswer(LAG_WORDS.replace("'new_customerid'", "'new_typo'")), { spec }), false, 'a column nobody declared is an authoring error');
  assert.strictEqual(isTransientHalt(lagAnswer(LAG_WORDS.replace("'new_ticket'", "'new_comment'")), { spec }), false, 'declared on another table only');
  assert.strictEqual(isTransientHalt(lagAnswer(LAG_WORDS.replace("'new_customerid'", "'new_priority'")), { spec }), true, 'a declared column');
  assert.strictEqual(isTransientHalt(lagAnswer(LAG_WORDS.replace("'new_customerid'", "'new_name'")), { spec }), true, 'the primary name column');
  assert.strictEqual(isTransientHalt(lagAnswer(LAG_WORDS.replace("doesn't", 'doesn\u2019t')), { spec }), true, 'a typographic apostrophe');
  assert.strictEqual(isTransientHalt(lagAnswer('The column, fetchxml, has invalid fetch.'), { spec }), false, 'another fetch error');
  assert.strictEqual(isTransientHalt(Object.assign(lagAnswer(LAG_WORDS), { transient: false }), { spec }), false, 'an explicit non-transient still wins');
  // The words of an answer with no code and no ConnectionError behind them — what an older caller's failure looked like — are not the lag either.
  assert.strictEqual(isTransientHalt({ message: LAG_WORDS, cause: { statusCode: 400 } }, { spec }), false);
});

test('isTransientHalt: only attributes the build materializes ride the lag retry', () => {
  const lag = (table, column) => lagAnswer(LAG_WORDS.replace("'new_ticket'", `'${table}'`).replace("'new_customerid'", `'${column}'`));
  const spec = {
    entities: [
      { schemaName: 'new_asset', existing: true, primaryAttribute: { schemaName: 'new_title' },
        columns: [{ schemaName: 'new_OwnerRef', type: 'Lookup' }, { schemaName: 'new_points', type: 'Integer' }] },
      { schemaName: 'new_site', primaryAttribute: { schemaName: 'new_name' }, columns: [] },
    ],
    relationships: [],
  };
  // Provisioning skips a standalone Lookup entry (a lookup is the side effect of a relationship), so a view
  // naming one is an authoring error, not lag. `existing: true` marks ownership, not presence: a downloaded
  // spec rebuilt into another environment still creates that table WITH its primary column.
  assert.strictEqual(isTransientHalt(lag('new_asset', 'new_ownerref'), { spec }), false, 'a Lookup entry in columns[]');
  assert.strictEqual(isTransientHalt(lag('new_asset', 'new_title'), { spec }), true, 'the primary attribute of a table marked existing');
  assert.strictEqual(isTransientHalt(lag('new_asset', 'new_points'), { spec }), true, 'a scalar column the build adds to an existing table');
  assert.strictEqual(isTransientHalt(lag('new_site', 'new_name'), { spec }), true, 'the primary attribute created with a new table');
});

test('transient auto-retry: a view rejected for a lookup the build just created is retried, then succeeds', async () => {
  const { sdk, calls } = mockSdk();
  let failed = 0;
  const push = sdk.pushArtifact;
  sdk.pushArtifact = async (type, ...rest) => {
    if (type === 'view' && failed === 0) { failed += 1; throw lagAnswer(LAG_WORDS); }
    return push(type, ...rest);
  };
  const events = [];
  const journal = { path: 'x', record: (e) => events.push(e), close: () => {} };
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, journal });
  assert.strictEqual(failed, 1, 'the view push failed once');
  assert.strictEqual(r.ok, true, 'the retry completed the build');
  assert.ok(events.some((e) => e.status === 'retry'), 'the retry was journaled');
  assert.ok(calls.some((c) => c[0] === 'createSolution'), 'the build ran');
});

test('transient auto-retry: an attempt that noted a final push outcome is never run again, even when the error it reports is transient', async () => {
  // A sibling's write whose outcome is final (lib/final-outcome-veto.js notes it on the invocation's barrier) vetoes the run:
  // running the attempt again would send that write again, whichever error the limiter reported.
  const { noteFinalOutcome } = require('../../engine/support/push-facts.js');
  const publicationBarrier = require('../lib/publication-barrier.js').createPublicationBarrier();
  const { sdk } = mockSdk();
  const sent = [];
  const push = sdk.pushArtifact;
  sdk.pushArtifact = async (type, ...rest) => {
    if (type !== 'view') return push(type, ...rest);
    sent.push(rest[0]);
    noteFinalOutcome(publicationBarrier, { type: 'form', id: '00000000-0000-4000-8000-000000000001', code: 'PUSH_OUTCOME_UNKNOWN', scope: null });
    throw lagAnswer(LAG_WORDS);
  };
  const events = [];
  const journal = { path: 'x', record: (e) => events.push(e), close: () => {} };
  await assert.rejects(buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, journal, publicationBarrier }));
  // The views of one attempt are pushed side by side; no view is pushed twice, as a second attempt would.
  assert.ok(sent.length > 0);
  assert.strictEqual(new Set(sent).size, sent.length, 'each view sent once: one attempt');
  assert.ok(!events.some((e) => e.status === 'retry'), 'no retry');
});

test('transient auto-retry: a view rejected for a column the spec never declared halts at once', async () => {
  const { sdk } = mockSdk();
  const push = sdk.pushArtifact;
  sdk.pushArtifact = async (type, ...rest) => {
    if (type === 'view') throw lagAnswer(LAG_WORDS.replace("'new_customerid'", "'new_typo'"));
    return push(type, ...rest);
  };
  const events = [];
  const journal = { path: 'x', record: (e) => events.push(e), close: () => {} };
  await assert.rejects(buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, journal }));
  assert.ok(!events.some((e) => e.status === 'retry'), 'no retry for a column nobody declared');
});

test('transient auto-retry: the same words under no code halt at once — the lag is the service\'s answer by its code, not by what an answer says', async () => {
  const { sdk } = mockSdk();
  const push = sdk.pushArtifact;
  sdk.pushArtifact = async (type, ...rest) => {
    if (type === 'view') throw lagAnswer(LAG_WORDS, null);
    return push(type, ...rest);
  };
  const events = [];
  const journal = { path: 'x', record: (e) => events.push(e), close: () => {} };
  await assert.rejects(buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, journal }));
  assert.ok(!events.some((e) => e.status === 'retry'), 'no retry');
});

test('transient auto-retry: a declared column that never appears exhausts the retries and surfaces the original error', async () => {
  // The lag clause must not loop: maxRetries (3 on --apply) bounds it to four attempts, and the halt that ends the
  // run still carries Dataverse's own words so the operator can see which column never became visible.
  const { sdk } = mockSdk();
  const push = sdk.pushArtifact;
  sdk.pushArtifact = async (type, ...rest) => {
    if (type === 'view') throw lagAnswer(LAG_WORDS);
    return push(type, ...rest);
  };
  const events = [];
  const journal = { path: 'x', record: (e) => events.push(e), close: () => {} };
  await assert.rejects(
    buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, journal }),
    (err) => /entity doesn't contain attribute with Name = 'new_customerid'/.test(String((err && err.message) || '') + String((err && err.cause && err.cause.message) || '')),
  );
  assert.strictEqual(events.filter((e) => e.status === 'retry').length, 3, 'three retries, then the halt');
});

// The lag of a TABLE the build has only just created (lib/retry-policy.js, markFreshTable). Live-captured: the update of a default view, which names its table, is refused 400 `0x80040203` while the server that
// validates it does not have the new table, and a read of the table's forms is refused 400 `0x80041102` in the same window. Neither is a refusal of the request; a run again succeeds. The same answers are final for
// a table no attempt of this invocation created, and for any other answer.
const NO_TABLE_WORDS = 'Saved Query cannot have returnedTypeCode of 0 and a non null fetchXml';
const notInCache = (table) => `The entity with a name = '${table}' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache with version 9495075 and timestamp 9495075`;
// A build against a stateful organization: a create acknowledges a table once and `findTables` finds it from then on (as the real one does), so the build's second attempt REUSES the table — it is not "created"
// again. `existing` names tables that were there before the build started. The default-view enrichment fails as `answers(table, n)` says, n counting that table's tries across all attempts.
// With `lookups(kind, table, n, name)` (#796), the SDK's lookup of a view or chart by name fails as it says, n counting that artifact's lookups across all attempts, and the organization keeps what the build creates, so a later
// attempt's lookup finds a view or chart an earlier one made (as the real one does) and nothing is created twice. `formLookups(table, n)` does the same for the build's lookup of a spec-named form. `spec` replaces the
// support-desk sample.
const freshTableBuild = async ({ answers = () => null, lookups = null, formLookups = null, existing = [], publish = false, retryDelayMs = 0, spec = desk }) => {
  const { sdk, calls } = mockSdk();
  const tables = new Map(existing.map((logical) => [logical, { logicalName: logical, entitySetName: `${logical}s` }]));
  const create = sdk.createTable;
  sdk.createTable = async (o) => {
    const made = { ...(await create(o)), metadataId: `id-${o.schemaName.toLowerCase()}` };
    tables.set(made.logicalName, { logicalName: made.logicalName, entitySetName: made.entitySetName });
    return made;
  };
  sdk.findTables = async (schemaName) => [...tables.values()].filter((t) => t.logicalName === String(schemaName).toLowerCase());
  // The raw reads a build makes of a table that exists: its probe (`/EntityDefinitions(LogicalName='x')?$select=LogicalName,EntitySetName`) and its Date and Time behaviours, which a table with none answers with an empty list.
  sdk.dataverse = {
    get: async (url) => {
      const probed = /^\/EntityDefinitions\(LogicalName='([^']+)'\)\?\$select=LogicalName,EntitySetName/.exec(url);
      if (probed) {
        const found = tables.get(probed[1]);
        return found ? { status: 200, body: { LogicalName: found.logicalName, EntitySetName: found.entitySetName } } : { status: 404 };
      }
      return { status: 200, body: { value: [] } };
    },
  };
  const tries = {};
  const enrich = sdk.enrichDefaultViews;
  sdk.enrichDefaultViews = async (logical, ...rest) => {
    tries[logical] = (tries[logical] || 0) + 1;
    const failure = answers(logical, tries[logical]);
    if (failure) throw failure;
    return enrich(logical, ...rest);
  };
  const lookupTries = {};
  const formTries = {};
  if (lookups || formLookups) {
    const made = new Map();
    const createArtifact = sdk.createArtifact;
    sdk.createArtifact = (t, def) => {
      const art = createArtifact(t, def);
      made.set(`${t}|${String(def.entityLogicalName).toLowerCase()}|${def.name}`, art.id);
      return art;
    };
    sdk.findArtifact = async (kind, identity) => {
      const table = String(identity.entity).toLowerCase();
      const key = `${kind}|${table}|${identity.name}`;
      lookupTries[key] = (lookupTries[key] || 0) + 1;
      const failure = lookups ? lookups(kind, table, lookupTries[key], identity.name) : null;
      if (failure) throw failure;
      return made.get(key) || null;
    };
    // The build's own lookup of a spec-named form (sdk-build.js resolveExistingFormId), whose filter is
    //   objecttypecode eq 'new_ticket' and name eq 'Ticket' and type eq 2
    const query = sdk.queryRecords;
    sdk.queryRecords = async (entity, q, ...rest) => {
      const named = entity === 'systemform' && /objecttypecode eq '([^']+)' and name eq '((?:[^']|'')*)'/.exec((q && q.filter) || '');
      if (!named) return query(entity, q, ...rest);
      const table = named[1];
      const key = `form|${table}|${named[2].replace(/''/g, "'")}`;
      formTries[key] = (formTries[key] || 0) + 1;
      const failure = formLookups ? formLookups(table, formTries[key]) : null;
      if (failure) throw failure;
      return made.has(key) ? [{ formid: made.get(key) }] : [];
    };
  }
  const events = [];
  const journal = { path: 'x', record: (e) => events.push(e), close: () => {} };
  let result = null;
  let halt = null;
  try {
    result = await buildModelApp(spec, { apply: true, env: 'https://x', ...(publish ? { publish: true } : {}), retryDelayMs }, { sdk, journal });
  } catch (err) { halt = err; }
  const creates = (logical) => calls.filter((c) => c[0] === 'createTable' && String(c[1].schemaName).toLowerCase() === logical).length;
  return { result, halt, events, tries, calls, creates, lookupTries, formTries };
};
const noTable = (code = '0x80040203') => lagAnswer(NO_TABLE_WORDS, code);

test('transient auto-retry: the default views of a table the build just created are saved again in the next attempts, which find the table and reuse it, then the build completes', async () => {
  for (const publish of [false, true]) {
    const first = desk.entities[0].schemaName.toLowerCase();
    const { result, halt, events, tries, creates } = await freshTableBuild({ publish, answers: (logical, n) => (logical === first && n <= 2 ? (n === 1 ? noTable() : lagAnswer(notInCache(first), '0x80041102')) : null) });
    assert.strictEqual(halt, null, `publish=${publish}: no halt (${halt && halt.message})`);
    assert.strictEqual(result.ok, true, `publish=${publish}`);
    assert.strictEqual(creates(first), 1, `publish=${publish}: the table was created once; the later attempts reused it`);
    assert.strictEqual(events.filter((e) => e.status === 'retry').length, 2, `publish=${publish}: two retries were journaled`);
    assert.strictEqual(tries[first], 3, `publish=${publish}: the third try saved the views`);
  }
});

test('transient auto-retry: a table that never resolves exhausts the whole build\'s three retries, sends no more than four saves, and surfaces the platform\'s answer', async () => {
  const first = desk.entities[0].schemaName.toLowerCase();
  for (const answer of [() => noTable(), () => lagAnswer(notInCache(first), '0x80041102')]) {
    const { halt, events, tries, creates } = await freshTableBuild({ answers: (logical) => (logical === first ? answer() : null) });
    assert.ok(halt, 'the build halted');
    assert.match(String(halt.message) + String(halt.cause && halt.cause.message), /returnedTypeCode of 0|not found in the MetadataCache/);
    assert.strictEqual(events.filter((e) => e.status === 'retry').length, 3, 'three retries, then the halt');
    // The retries are the build's own (build-model-app.js): the saves of the table's default views are one per attempt, never one per attempt per inner wait.
    assert.strictEqual(tries[first], 4, 'four saves of the first default view in all: the first run and the three retries');
    assert.strictEqual(creates(first), 1, 'one create across all four attempts');
  }
});

test('transient auto-retry: the same answers for a table the build did not create, or for any other table or answer, halt at once', async () => {
  const first = desk.entities[0].schemaName.toLowerCase();
  const final = async (label, options) => {
    const { halt, events, tries } = await freshTableBuild(options);
    assert.ok(halt, `${label}: the build halted`);
    assert.strictEqual(events.filter((e) => e.status === 'retry').length, 0, `${label}: no retry`);
    assert.strictEqual(tries[first], 1, `${label}: one save only`);
  };
  await final('a table that was there before the build', { existing: [first], answers: (logical) => (logical === first ? noTable() : null) });
  await final('the cache answer for a table that was there before the build', { existing: [first], answers: (logical) => (logical === first ? lagAnswer(notInCache(first), '0x80041102') : null) });
  await final('the cache answer names another table', { answers: (logical) => (logical === first ? lagAnswer(notInCache('new_elsewhere'), '0x80041102') : null) });
  await final('the words under no code', { answers: (logical) => (logical === first ? noTable(null) : null) });
  await final('the words under another code', { answers: (logical) => (logical === first ? noTable('0x80040220') : null) });
  await final('another saved-query refusal', { answers: (logical) => (logical === first ? lagAnswer('Saved Query has an invalid layoutxml', '0x80040203') : null) });
  await final('an unrelated 400', { answers: (logical) => (logical === first ? lagAnswer('The value of the attribute is not valid', '0x80040265') : null) });
});

test('isTransientHalt: the lag of a created table is read only where the build marked the table, and the answer names no other', () => {
  const { markFreshTable } = require('../lib/retry-policy.js');
  const answers = [noTable(), lagAnswer(notInCache('new_ticket'), '0x80041102')];
  for (const answer of answers) {
    assert.strictEqual(isTransientHalt(answer, { spec: desk }), false, 'no mark: the answer alone decides nothing');
    assert.strictEqual(isTransientHalt(markFreshTable({ message: 'views failed', cause: answer }, 'new_ticket'), { spec: desk }), true, 'marked, behind the halt the runner raises');
    assert.strictEqual(isTransientHalt(markFreshTable(answer, 'NEW_TICKET')), true, 'marked, whatever the case of the name, and with no spec');
  }
  assert.strictEqual(isTransientHalt(markFreshTable(lagAnswer(notInCache('new_comment'), '0x80041102'), 'new_ticket')), false, 'the cache answer is for another table');
  assert.strictEqual(isTransientHalt(markFreshTable(Object.assign(noTable(), { transient: false }), 'new_ticket')), false, 'an explicit non-transient still wins');
  assert.strictEqual(isTransientHalt(markFreshTable(lagAnswer(LAG_WORDS), 'new_ticket'), { spec: desk }), true, 'the 2.20.6 words stay the lag they were, marked or not');
  assert.strictEqual(isTransientHalt(lagAnswer(LAG_WORDS), { spec: desk }), true);
});

// #796: a READ of a table the build has only just created meets the same metadata-cache lag — live, the lookup of a view by name on a new table answered 400 `0x80041102` and the build stopped, to be run again by hand.
// The read is made again where it failed, only for a table this invocation created, and each time from the invocation's one retry allowance (build-model-app.js retryFreshRead), so nothing already sent is sent again;
// a lookup that answered is never replayed as a create.
test('transient auto-retry (#796): a view or chart looked up on a table the build just created is read again in place, and the build completes with each created once', async () => {
  const table = 'new_ticket';
  const lagged = { view: 'Active Tickets', chart: 'Tickets by Priority' };
  for (const kind of ['view', 'chart']) {
    const { result, halt, events, creates, calls, lookupTries } = await freshTableBuild({
      lookups: (k, t, n, name) => (k === kind && t === table && name === lagged[kind] && n <= 2 ? lagAnswer(notInCache(table), '0x80041102') : null),
    });
    assert.strictEqual(halt, null, `${kind}: no halt (${halt && halt.message})`);
    assert.strictEqual(result.ok, true, kind);
    assert.strictEqual(events.filter((e) => e.status === 'retry').length, 2, `${kind}: two retries were journaled`);
    assert.strictEqual(creates(table), 1, `${kind}: the table was created once`);
    assert.strictEqual(lookupTries[`${kind}|${table}|${lagged[kind]}`], 3, `${kind}: the third lookup answered`);
    // Each view and chart of the sample is created exactly once, and nothing else was looked up again.
    assert.strictEqual(calls.filter((c) => c[0] === 'createArtifact' && c[1] === 'view').length, 3, `${kind}: three views, each created once`);
    assert.strictEqual(calls.filter((c) => c[0] === 'createArtifact' && c[1] === 'chart').length, 2, `${kind}: two charts, each created once`);
    assert.ok(Object.entries(lookupTries).every(([k, n]) => k === `${kind}|${table}|${lagged[kind]}` || !/^(view|chart)\|/.test(k) || n === 1), `${kind}: every other view and chart looked up once`);
  }
});

test('transient auto-retry (#796): a lookup on a just-created table that never answers spends the invocation\'s three retries, not three for each lookup, and surfaces the platform\'s answer', async () => {
  const table = 'new_ticket';
  for (const kind of ['view', 'chart']) {
    const { halt, events, creates, lookupTries } = await freshTableBuild({ lookups: (k, t) => (k === kind && t === table ? lagAnswer(notInCache(table), '0x80041102') : null) });
    assert.ok(halt, `${kind}: the build halted`);
    assert.match(String(halt.message) + String(halt.cause && halt.cause.message), /not found in the MetadataCache/, kind);
    assert.strictEqual(events.filter((e) => e.status === 'retry').length, 3, `${kind}: three retries, then the halt`);
    // Every lookup of the kind on the table is lagged (one view; two charts, which may be read side by side): one read each, and the three retries between them.
    const tried = Object.entries(lookupTries).filter(([k]) => k.startsWith(`${kind}|${table}|`)).map(([, n]) => n);
    assert.strictEqual(tried.reduce((a, b) => a + b, 0), tried.length + 3, `${kind}: ${tried.length} lookups and three retries in all`);
    assert.strictEqual(creates(table), 1, `${kind}: one create`);
  }
});

test('transient auto-retry (#796): a lookup answer for a table the build did not create, for another table, or of any other kind halts at once', async () => {
  const table = 'new_ticket';
  const ambiguous = () => Object.assign(new Error('2 views named "Active Tickets" on new_ticket'), { code: 'AMBIGUOUS_ARTIFACT' });
  const final = async (label, kind, answer, existing = []) => {
    const { halt, events, lookupTries } = await freshTableBuild({ existing, lookups: (k, t) => (k === kind && t === table ? answer() : null) });
    assert.ok(halt, `${label}: the build halted`);
    assert.strictEqual(events.filter((e) => e.status === 'retry').length, 0, `${label}: no retry`);
    const tried = Object.entries(lookupTries).filter(([k]) => k.startsWith(`${kind}|${table}|`)).map(([, n]) => n);
    assert.strictEqual(Math.max(...tried), 1, `${label}: one lookup only`);
  };
  for (const kind of ['view', 'chart']) {
    await final(`${kind}: a table that was there before the build`, kind, () => lagAnswer(notInCache(table), '0x80041102'), [table]);
    await final(`${kind}: the cache answer names another table`, kind, () => lagAnswer(notInCache('new_elsewhere'), '0x80041102'));
    await final(`${kind}: the cache words under another code`, kind, () => lagAnswer(notInCache(table), '0x80040220'));
    await final(`${kind}: an unrelated 400`, kind, () => lagAnswer('The value of the attribute is not valid', '0x80040265'));
    await final(`${kind}: two rows share the name`, kind, ambiguous);
  }
});

test('transient auto-retry (#796): with no lag, each view and chart is looked up once and nothing is retried', async () => {
  const { result, halt, events, lookupTries } = await freshTableBuild({ lookups: () => null });
  assert.strictEqual(halt, null, halt && halt.message);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(events.filter((e) => e.status === 'retry').length, 0);
  assert.deepStrictEqual(Object.fromEntries(Object.entries(lookupTries).filter(([k]) => /^(view|chart)\|/.test(k))), {
    'view|new_customer|Active Customers': 1, 'view|new_ticket|Active Tickets': 1, 'view|new_comment|Active Comments': 1,
    'chart|new_ticket|Tickets by Priority': 1, 'chart|new_ticket|Tickets by Status': 1,
  });
});

// A declared view (views[].reconcile "declared") keeps a failed lookup as an "unknown" finding, which settles as a stop. On a table the build just created, the finding's own read failure is the lag above,
// so the view is planned again in place within the build's retries (and, once they are spent, the step throws that failure); on any other table, or for any other failure, the finding settles as before and the build stops with it.
const declaredDesk = () => {
  const spec = jclone(desk);
  spec.views.find((v) => v.entity === 'new_ticket').reconcile = 'declared';
  return spec;
};
test('transient auto-retry (#796): a declared view whose lookup meets the lag of a just-created table is planned again in place; any other unread lookup still stops the build', async () => {
  const table = 'new_ticket';
  const lag = () => lagAnswer(notInCache(table), '0x80041102');
  const ok = await freshTableBuild({ spec: declaredDesk(), lookups: (k, t, n) => (k === 'view' && t === table && n <= 2 ? lag() : null) });
  assert.strictEqual(ok.events.filter((e) => e.status === 'retry').length, 2, 'two retries');
  assert.strictEqual(ok.lookupTries[`view|${table}|Active Tickets`], 3, 'the third lookup answered');
  // This double has no creation port for a declared view, so the third attempt's create is refused: the step went past the lookup, which is what is pinned here.
  assert.ok(ok.halt, 'the double refuses the declared create');
  assert.doesNotMatch(String(ok.halt.message), /view-lookup-unreadable/);
  assert.match(String(ok.halt.message), /view-create-refused/);
  for (const [label, answer, existing] of [
    ['a table that was there before the build', lag, [table]],
    ['the cache answer names another table', () => lagAnswer(notInCache('new_elsewhere'), '0x80041102'), []],
    ['an unrelated 400', () => lagAnswer('The value of the attribute is not valid', '0x80040265'), []],
  ]) {
    const { halt, events, lookupTries } = await freshTableBuild({ spec: declaredDesk(), existing, lookups: (k, t) => (k === 'view' && t === table ? answer() : null) });
    assert.ok(halt, `${label}: the build halted`);
    assert.match(String(halt.message), /view-lookup-unreadable/, `${label}: the finding settles as it always did`);
    assert.strictEqual(events.filter((e) => e.status === 'retry').length, 0, `${label}: no retry`);
    assert.strictEqual(lookupTries[`view|${table}|Active Tickets`], 1, `${label}: one lookup`);
  }
});

// A form looked up by name on a new table meets the same lag. A failed lookup is never "no form": the platform makes a stock "Information" Main form with every table, and an earlier attempt may have
// made the spec's form, so either miss would create a second form of the same name. On a table this invocation created the read is made again in place, whichever attempt meets it; on a table that was
// there before, the build stops with the service's answer and creates nothing.
test('transient auto-retry (#796): a form lookup that meets the lag on a table the build created is read again rather than create the form twice; on a table that was there before it stops the build', async () => {
  const table = 'new_ticket';
  const lag = () => lagAnswer(notInCache(table), '0x80041102');
  const forms = (r) => r.calls.filter((c) => c[0] === 'createArtifact' && c[1] === 'form').length;
  // The app is looked up after the forms: its first lookup fails as the service can (a 503), so the build runs a second attempt, whose first form lookup on the table meets the lag.
  const appOnce = (k, t, n) => (k === 'app' && n === 1 ? lagAnswer('The service is unavailable.', null, 503) : null);
  const later = await freshTableBuild({ lookups: appOnce, formLookups: (t, n) => (t === table && n === 2 ? lag() : null) });
  assert.strictEqual(later.halt, null, later.halt && later.halt.message);
  assert.strictEqual(later.events.filter((e) => e.status === 'retry').length, 2, 'the 503, then the lag');
  assert.strictEqual(later.formTries[`form|${table}|Ticket`], 3, 'the third lookup found the form the first attempt made');
  assert.strictEqual(forms(later), 3, 'three forms, each created once');
  const first = await freshTableBuild({ lookups: () => null, formLookups: (t, n) => (t === table && n === 1 ? lag() : null) });
  assert.strictEqual(first.halt, null, first.halt && first.halt.message);
  assert.strictEqual(first.events.filter((e) => e.status === 'retry').length, 1, 'the attempt that created the table reads it again too');
  assert.strictEqual(first.formTries[`form|${table}|Ticket`], 2);
  assert.strictEqual(forms(first), 3);
  const existing = await freshTableBuild({ existing: [table], lookups: appOnce, formLookups: (t, n) => (t === table && n === 2 ? lag() : null) });
  assert.ok(existing.halt, 'a table the build did not create: the lag is not read as "no form", and the build stops');
  assert.match(String(existing.halt.message) + String(existing.halt.cause && existing.halt.cause.message), /not found in the MetadataCache/);
  assert.strictEqual(existing.events.filter((e) => e.status === 'retry').length, 1, 'only the 503 was retried');
  assert.strictEqual(existing.formTries[`form|${table}|Ticket`], 2, 'read once in each attempt');
  assert.strictEqual(forms(existing), 3, 'the forms of the first attempt, and none in the second');
});

// The preflight gate (discoverOpDiffState) reads each explicit-layout form to see what a prune would remove. Its lookup's MetadataCache answer proves "no form" only when the table itself reads absent:
// on a table that is there it is the lag, and skipping the form would skip the gate's check of what the build then removes from it.
test('discoverOpDiffState (#796): a form lookup that meets the MetadataCache answer is "not deployed" only when its table reads absent', async () => {
  const spec = { solution: { uniqueName: 'Desk' }, app: { name: 'Desk' }, entities: [{ schemaName: 'new_ticket', displayName: 'Ticket', primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [] }],
    forms: [{ entity: 'new_ticket', name: 'Ticket', layout: 'explicit', tabs: [{ label: 'General', sections: [{ label: 'A', fields: ['new_name'] }] }] }] };
  const env = (tablePresent) => {
    const probes = [];
    return {
      probes,
      provision: {
        queryRecords: async (set) => {
          if (set !== 'systemform') return [];
          throw Object.assign(new Error("The entity with a name = 'new_ticket' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache"), { statusCode: 400 });
        },
        // The table probe, `/EntityDefinitions(LogicalName='new_ticket')?$select=LogicalName,EntitySetName`: 200 with the table, or 404.
        dataverse: { get: async (url) => { probes.push(url); return tablePresent ? { status: 200, body: { LogicalName: 'new_ticket', EntitySetName: 'new_tickets' } } : { status: 404 }; } },
      },
    };
  };
  const absent = env(false);
  const out = await discoverOpDiffState(spec, absent.provision);
  assert.deepStrictEqual(out.forms, [], 'the table reads absent: no form to check');
  assert.strictEqual(absent.probes.length, 1);
  const present = env(true);
  await assert.rejects(() => discoverOpDiffState(spec, present.provision), /not found in the MetadataCache/, 'the table is there: the gate stops rather than skip the form');

  // A table whose labels are localized is asked about as the data-model step asks: an inconclusive narrow read is read again, and the broad,
  // label-bearing table list — which ahead of a localized create keeps only the base-language label — is never the answer.
  const localized = { ...spec, entities: [{ ...spec.entities[0], displayName: { 1033: 'Ticket', 3082: 'Entrada' } }] };
  const flaky = env(false);
  let listReads = 0;
  let narrowReads = 0;
  let stuck = false;
  flaky.provision.findTables = async () => { listReads += 1; return []; };
  flaky.provision.dataverse.get = async () => ((narrowReads++ === 0 || stuck) ? { status: 503, body: {} } : { status: 404 });
  assert.deepStrictEqual((await discoverOpDiffState(localized, flaky.provision)).forms, []);
  assert.strictEqual(narrowReads, 2, 'the narrow read is read again');
  assert.strictEqual(listReads, 0, 'and never settled by the table list');
  stuck = true;
  await assert.rejects(() => discoverOpDiffState(localized, flaky.provision), (e) => e.code === 'table-probe-inconclusive', 'still inconclusive: the gate stops');
  assert.strictEqual(listReads, 0);
  // A plain table keeps the old fallback: one narrow read, then the list.
  stuck = false;
  narrowReads = 0;
  assert.deepStrictEqual((await discoverOpDiffState(spec, flaky.provision)).forms, []);
  assert.strictEqual(listReads, 1);
});

test('transient auto-retry: a transient halt is retried and then succeeds', async () => {
  const { sdk, calls } = mockSdk();
  let firstTable = true;
  const realCreateTable = sdk.createTable;
  sdk.createTable = async (o) => {
    if (firstTable) { firstTable = false; const e = new Error('CustomizationLockException: try again later'); e.recoverable = true; throw e; }
    return realCreateTable(o);
  };
  const events = [];
  const journal = { path: 'x', record: (e) => events.push(e), close: () => {} };
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, journal });
  assert.strictEqual(r.ok, true, 'build succeeded after a retry');
  assert.ok(events.some((e) => e.status === 'retry'), 'a retry was journaled');
  assert.ok(calls.some((c) => c[0] === 'createSolution'), 'the build ran to completion');
});

test('transient auto-retry: a non-transient halt is NOT retried', async () => {
  const { sdk } = mockSdk();
  let attempts = 0;
  sdk.createTable = async () => { attempts += 1; const e = new Error('bad request'); e.recoverable = false; throw e; };
  await assert.rejects(buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk }));
  assert.strictEqual(attempts, 1, 'no retry on a non-transient error');
});

// ── A throttle's wait crosses the layers, and the waits the build's own layers add are one budget with the HTTP client's ─────────────────────────────────
// The page backend sends a throttled page write again up to six times, waiting what the service asked; when that is not enough it raises an error that carries the last ask (`retryAfterMs`) and the moment before which
// nothing may be sent (`retryNotBefore`). The loop that runs the build again then waits for THAT — never its own, shorter, backoff — and every wait it spends on a throttle comes out of the budget the backend spends from:
// five minutes for the whole run (engine/transport/throttle-budget.js). A wait that does not fit ends the run with a halt that says what the service asked, and that a later run continues.
const throttleDriver = async ({ failures, budget, retryDelayMs, spec = desk, onRun }) => {
  const { BuildHalt } = require('../lib/entity-provision.js');
  const { sdk } = mockSdk();
  let clock = 1800000000000;
  let attempts = 0;
  const sleeps = [];
  const logs = [];
  const warnings = [];
  const budgets = [];
  const closed = [];
  let halt = null;
  let result = null;
  try {
    result = await buildModelApp(spec, { apply: true, env: 'https://x', ...(retryDelayMs !== undefined ? { retryDelayMs } : {}) }, {
      sdk, provisionSdk: sdk, ...(budget ? { throttle: budget } : {}), now: () => clock, sleep: async (ms) => { sleeps.push(ms); clock += ms; },
      log: (m) => logs.push(String(m)), warn: (m) => warnings.push(String(m)),
      journal: { path: 'x', record: () => {}, close: (s) => closed.push(s) },
      discoverOpDiffState: async () => ({ collision: { appExists: false, solutionExists: false }, forms: [], sitemap: null }),
      runBuild: async (s, o) => {
        attempts += 1;
        budgets.push(o.throttle);
        if (onRun) onRun(attempts, () => clock, (ms) => { clock += ms; }, o.throttle);
        const failure = failures(attempts, clock);
        if (failure) throw new BuildHalt(`pages failed: ${failure.message}`, { phase: 'pages', code: 'CONNECTION_ERROR', recoverable: true, cause: failure });
        return { ok: true };
      },
    });
  } catch (e) { halt = e; }
  return { halt, result, attempts, sleeps, logs, warnings, budgets, closed, throttle: budgets[0], clock: () => clock };
};
// What the page backend raises when a throttle outlasts its sends.
const throttledFailure = (clock, askedMs, extra = {}) => Object.assign(new Error('the service throttled all 6 sends, waiting between them (HTTP 429 from https://x/api/data/v9.0/$batch: Too many requests)'), {
  statusCode: 429, ...(askedMs ? { retryAfterMs: askedMs, retryNotBefore: clock + askedMs } : {}), ...extra,
});

test('retry loop: the wait the service asked for crosses to the build — it is waited whole before the next run, and the build\'s own shorter backoff does not replace it', async () => {
  const out = await throttleDriver({ failures: (n, clock) => (n === 1 ? throttledFailure(clock, 7000) : null) });
  assert.strictEqual(out.halt, null);
  assert.strictEqual(out.attempts, 2);
  assert.deepStrictEqual(out.sleeps, [7000], 'the ask, which is longer than the first backoff (3 s plus under a second of jitter)');
  assert.match(out.logs.join('\n'), /retrying \(attempt 1\/3\) after 7000ms.*the service asked to wait 7 s/, 'and the line the build writes says why');
  // An ask shorter than the backoff leaves the backoff in charge, and a throttle that asked for nothing waits the backoff.
  const short = await throttleDriver({ failures: (n, clock) => (n === 1 ? throttledFailure(clock, 1000) : null) });
  assert.ok(short.sleeps.length === 1 && short.sleeps[0] >= 3000 && short.sleeps[0] < 4000, `the build's backoff: ${short.sleeps}`);
  const bare = await throttleDriver({ failures: (n) => (n === 1 ? throttledFailure(0, 0) : null) });
  assert.ok(bare.sleeps.length === 1 && bare.sleeps[0] >= 3000 && bare.sleeps[0] < 4000, `${bare.sleeps}`);
});

test('retry loop: the ask is a moment on the clock — what has passed since the answer is not waited again, and a fraction of a second is waited as the whole second the service counts in', async () => {
  // The failure was raised 2.5 s before the loop looked at it (the layers between did work): 4.5 s of the 7 s are left, and that is waited as 5 s.
  const { BuildHalt } = require('../lib/entity-provision.js');
  const { sdk } = mockSdk();
  let clock = 1800000000000;
  const sleeps = [];
  let n = 0;
  await buildModelApp(desk, { apply: true, env: 'https://x' }, {
    sdk, provisionSdk: sdk, now: () => clock, sleep: async (ms) => { sleeps.push(ms); clock += ms; }, log: () => {}, warn: () => {},
    discoverOpDiffState: async () => ({ collision: { appExists: false, solutionExists: false }, forms: [], sitemap: null }),
    runBuild: async () => {
      n += 1;
      if (n > 1) return { ok: true };
      const failure = throttledFailure(clock, 7000);
      clock += 2500;
      throw new BuildHalt('pages failed', { phase: 'pages', code: 'CONNECTION_ERROR', recoverable: true, cause: failure });
    },
  });
  assert.deepStrictEqual(sleeps, [5000], '4.5 s were left, and a second is the unit the service counts in');
  // A moment already past asks for nothing: the build's own backoff is all there is.
  const past = await throttleDriver({ failures: (n2, c) => (n2 === 1 ? throttledFailure(c, 2000, { retryNotBefore: c - 60000 }) : null) });
  assert.ok(past.sleeps.length === 1 && past.sleeps[0] >= 3000 && past.sleeps[0] < 4000, `${past.sleeps}`);
});

test('retry loop: every wait the build adds for a throttle comes out of one budget of five minutes — the build stops, with a halt that says what the service asked, when the next wait does not fit', async () => {
  // The service asks for two minutes each time: two waits are 240 s of the 300, and the third does not fit.
  const out = await throttleDriver({ failures: (n, clock) => throttledFailure(clock, 120000) });
  assert.strictEqual(out.attempts, 3, 'the build ran three times, and not a fourth');
  assert.deepStrictEqual(out.sleeps, [120000, 120000], 'two waits were taken');
  assert.strictEqual(out.throttle.spentMs(), 240000);
  assert.ok(out.halt, 'the build stops');
  assert.strictEqual(out.halt.code, 'throttle-budget-exhausted');
  assert.strictEqual(out.halt.phase, 'pages');
  assert.strictEqual(out.halt.recoverable, true);
  assert.strictEqual(isTransientHalt(out.halt), true, 'a transient halt: the service is throttling, and a later run can go on');
  assert.strictEqual(out.halt.statusCode, 429);
  assert.match(out.halt.message, /the service asked to wait 120 s before the next send, which does not fit in what is left of the 5 minutes a run allows itself for waiting out a throttled service \(240 s are spent\)/);
  assert.match(out.halt.message, /run the same command again later, and it continues from here/);
  assert.strictEqual(out.halt.cause.cause.statusCode, 429, 'the failure itself is its cause');
  assert.strictEqual(out.closed.length, 1, 'the journal says where the run stopped');
  assert.deepStrictEqual([out.closed[0].status, out.closed[0].code, out.closed[0].phase, out.closed[0].recoverable], ['halt', 'throttle-budget-exhausted', 'pages', true]);
  // One ask that is longer than the whole budget stops the run at once, with nothing waited.
  const long = await throttleDriver({ failures: (n, clock) => throttledFailure(clock, 600000) });
  assert.strictEqual(long.attempts, 1);
  assert.deepStrictEqual(long.sleeps, []);
  assert.match(long.halt.message, /the service asked to wait 600 s before the next send, which does not fit in what is left of the 5 minutes a run allows itself for waiting out a throttled service \(0 s are spent\)/);
});

test('retry loop: the budget is the run\'s — the backend\'s waits count, so what is left for the build is what the backend did not spend — and a caller may give a smaller one', async () => {
  const { makeThrottleBudget } = require('../../engine/transport/throttle-budget.js');
  // The backend spent 250 s: a 60 s ask does not fit in the 50 that are left.
  const spentByBackend = makeThrottleBudget();
  spentByBackend.spend(250000);
  const out = await throttleDriver({ budget: spentByBackend, failures: (n, clock) => throttledFailure(clock, 60000) });
  assert.strictEqual(out.attempts, 1);
  assert.deepStrictEqual(out.sleeps, []);
  assert.match(out.halt.message, /does not fit in what is left of the 5 minutes .*\(250 s are spent\)/);
  // The one budget is handed to every run of the engine: the same object each time, the caller's when it gave one.
  const given = makeThrottleBudget({ totalMs: 10000 });
  const twice = await throttleDriver({ budget: given, failures: (n, clock) => (n === 1 ? throttledFailure(clock, 7000) : null) });
  assert.strictEqual(twice.attempts, 2);
  assert.ok(twice.budgets.every((b) => b === given), 'the caller\'s budget reaches the engine on every run');
  assert.strictEqual(given.spentMs(), 7000, 'and the wait was spent from it');
  const second = await throttleDriver({ budget: makeThrottleBudget({ totalMs: 10000 }), failures: (n, clock) => throttledFailure(clock, 7000) });
  assert.strictEqual(second.attempts, 2, '7 s fits in 10 s, and a second 7 s does not');
  assert.match(second.halt.message, /what is left of the 10 seconds a run allows itself/);
  const own = await throttleDriver({ failures: (n) => (n === 1 ? throttledFailure(0, 0) : null) });
  assert.ok(own.budgets.length === 2 && own.budgets[0] === own.budgets[1], 'a run with no budget given makes one, the same for every run of the engine');
  assert.ok(own.budgets[0].spentMs() >= 3000, 'and a throttle that asked for nothing still waited the build\'s backoff, which is a throttle wait too');
});

// The HTTP client draws its waits for a throttled answer from this same budget (lib/sdk-http-client.js). A wait that does not fit is not taken: the answer comes back as the 429 it is — the SDK's error carries none of what the service asked, nor
// that nothing more was sent — and the client tells the budget (`decline`). The loop reads that, so a request the budget stopped ends the run as the budget's halt does, with what the service asked, and is not run again to be refused again.
const declinedBy = (askedMs, waitMs = askedMs, spent = 250000) => (n, clock, advance, throttle) => { if (n === 1) { throttle.spend(spent); throttle.decline({ askedMs, waitMs }); } };
const sdkThrottle = () => throttledFailure(0, 0);

test('retry loop: a request the HTTP client did not wait for — the budget had no room for what the service asked — ends the run with the budget\'s halt, naming what the service asked, and is not run again', async () => {
  const out = await throttleDriver({ onRun: declinedBy(90000), failures: (n) => (n === 1 ? sdkThrottle() : null) });
  assert.strictEqual(out.attempts, 1, 'the run is not run again to meet the same answer: the service said it was not ready');
  assert.deepStrictEqual(out.sleeps, [], 'and nothing was waited for');
  assert.ok(out.halt, 'the build stops');
  assert.strictEqual(out.halt.code, 'throttle-budget-exhausted');
  assert.strictEqual(out.halt.phase, 'pages');
  assert.strictEqual(out.halt.recoverable, true);
  assert.strictEqual(out.halt.statusCode, 429);
  assert.strictEqual(isTransientHalt(out.halt), true, 'a transient halt: nothing is wrong with the build, and a later run can go on');
  assert.strictEqual(out.halt.message, 'pages stopped: the service asked to wait 90 s before the next send, which does not fit in what is left of the 5 minutes a run allows itself for waiting out a throttled service (250 s are spent). Nothing more is sent now: run the same command again later, and it continues from here.');
  assert.strictEqual(out.halt.cause.cause.statusCode, 429, 'the failure itself is its cause');
  assert.deepStrictEqual([out.closed[0].status, out.closed[0].code, out.closed[0].recoverable], ['halt', 'throttle-budget-exhausted', true], 'the journal says where the run stopped');
  // A decline whose service asked for nothing — the wait that did not fit was the schedule's — says so in the words of the budget's other halt.
  const bare = await throttleDriver({ onRun: declinedBy(0, 8000, 296000), failures: (n) => (n === 1 ? sdkThrottle() : null) });
  assert.strictEqual(bare.halt.code, 'throttle-budget-exhausted');
  assert.match(bare.halt.message, /^pages stopped: the next wait, 8 s, does not fit in what is left of the 5 minutes a run allows itself for waiting out a throttled service \(296 s are spent\)/);
  // What the failure itself asked, when it carries an ask (the page backend's), counts too: the longer of the two is said.
  const both = await throttleDriver({ onRun: declinedBy(90000), failures: (n, clock) => (n === 1 ? throttledFailure(clock, 120000) : null) });
  assert.strictEqual(both.attempts, 1);
  assert.match(both.halt.message, /^pages stopped: the service asked to wait 120 s before the next send, which does not fit/);
});

test('retry loop: a request the client did not wait for ends the run on the last run as on the first — the failure the retries ran out on is the budget\'s halt, not a bare 429', async () => {
  // Three runs end in a throttle that asked for nothing (the build waits 3, 6 and 12 s between them); in the fourth the client is refused a wait.
  const out = await throttleDriver({ onRun: (n, clock, advance, throttle) => { if (n === 4) throttle.decline({ askedMs: 0, waitMs: 9000 }); }, failures: () => sdkThrottle() });
  assert.strictEqual(out.attempts, 4, 'the retries were spent');
  assert.strictEqual(out.halt.code, 'throttle-budget-exhausted', 'and what stopped the last one was the budget');
  assert.match(out.halt.message, /^pages stopped: the next wait, 9 s, does not fit in what is left of the 5 minutes/);
});

test('retry loop: a request the client did not wait for changes nothing for a failure that is not a throttle, nor for a later run in which nothing was refused', async () => {
  // A 503 that follows a refused wait is the service's gateway, not a throttle: the build runs again after its own backoff, as it does for any 503, and the budget's halt is not for it.
  const gateway = await throttleDriver({ onRun: declinedBy(90000), failures: (n) => (n === 1 ? Object.assign(new Error('the service is unavailable'), { statusCode: 503 }) : null) });
  assert.strictEqual(gateway.halt, null);
  assert.strictEqual(gateway.attempts, 2);
  assert.ok(gateway.sleeps.length === 1 && gateway.sleeps[0] >= 3000 && gateway.sleeps[0] < 4000, `the build's backoff: ${gateway.sleeps}`);
  // What was refused in one run is not read again in the next: a throttle in the second run, with nothing refused in it, is waited for as any other.
  const later = await throttleDriver({ onRun: declinedBy(0, 8000, 0), failures: (n) => (n === 1 ? Object.assign(new Error('the service is unavailable'), { statusCode: 503 }) : n === 2 ? sdkThrottle() : null) });
  assert.strictEqual(later.halt, null, 'the third run got through');
  assert.strictEqual(later.attempts, 3);
  assert.deepStrictEqual(later.sleeps.map((ms) => Math.floor(ms / 1000)), [3, 6], 'the build\'s own backoff before each run, and no halt for a refusal of the first');
});

test('retry loop: only a throttle spends the budget — the backoff of any other transient failure is the build\'s own, as it was', async () => {
  const out = await throttleDriver({ failures: (n) => (n <= 3 ? Object.assign(new Error('the service is unavailable'), { statusCode: 503 }) : null) });
  assert.strictEqual(out.attempts, 4, 'three more runs, as ever');
  assert.deepStrictEqual(out.sleeps.map((ms) => Math.floor(ms / 1000)), [3, 6, 12]);
  assert.strictEqual(out.throttle.spentMs(), 0, 'and none of it is the budget\'s');
  // Nor does a throttle whose retries ran out change what the run says: the failure itself.
  const spent = await throttleDriver({ failures: (n) => throttledFailure(0, 0) });
  assert.strictEqual(spent.attempts, 4);
  assert.strictEqual(spent.halt.code, 'CONNECTION_ERROR', 'the retries ran out before the budget did');
});

test('retry loop: the waits the loop takes are on stderr — the retry line says what the service asked — and the budget\'s own announcements go to the warn seam, never anywhere else', async () => {
  const stdout = [];
  const write = process.stdout.write;
  process.stdout.write = (chunk, ...rest) => { stdout.push(String(chunk)); return typeof rest[rest.length - 1] === 'function' ? rest[rest.length - 1]() : true; };
  let out;
  try {
    out = await throttleDriver({ failures: (n, clock) => (n === 1 ? throttledFailure(clock, 30000) : null) });
  } finally { process.stdout.write = write; }
  assert.deepStrictEqual(stdout, [], 'nothing was written to stdout, which carries the JSON result');
  assert.deepStrictEqual(out.sleeps, [30000]);
  assert.ok(out.logs.some((l) => /retrying \(attempt 1\/3\) after 30000ms.*the service asked to wait 30 s/.test(l)), out.logs.join('\n'));
});

// ── A publish the customization lock refused waits longer before the next run (#848) ──────────────────────────────────────────────────────────────────
// The lock is held by another customization — a solution import, another publish — for a minute or more, so the ordinary 3/6/12 s backoff spent the three runs
// again while it was still held. A web-resource publish it refused waits about 30, 60 and 90 s instead, and longer when the answer's Retry-After asks it. The runs are the
// same three: only the wait before each is longer, and it is drawn from the same five-minute budget as any other throttle. The SDK raises the refusal as:
//   { name: 'ConnectionError', code: 'CONNECTION_ERROR', statusCode: 429, url: 'https://x/api/data/v9.2/PublishXml',
//     cause: { error: { code: '0x8004F064', message: 'Cannot start the requested operation [Publish] because there is another [EntityCustomization] running at this moment.' } } }
// and the HTTP client records the answer's Retry-After on that body (HTTP_RETRY_AFTER, lib/sdk-http-client.js).
const HTTP_RETRY_AFTER_KEY = Symbol.for('power-platform-skills.http-retry-after');
const LOCK_WORDS = 'Cannot start the requested operation [Publish] because there is another [EntityCustomization] running at this moment.';
const publishAnswerError = ({ status = 429, code = '0x8004F064', url = 'https://x/api/data/v9.2/PublishXml', message = LOCK_WORDS, ask } = {}) => {
  const body = { error: { ...(code ? { code } : {}), message } };
  if (ask) Object.defineProperty(body, HTTP_RETRY_AFTER_KEY, { value: ask, enumerable: false });
  return Object.assign(new Error(`HTTP ${status} from ${url}: ${message}`), { name: 'ConnectionError', code: 'CONNECTION_ERROR', statusCode: status, url, cause: body });
};
const secondsOf = (sleeps) => sleeps.map((ms) => Math.floor(ms / 1000));
// The publish the lock's wait is for, as the build raises it (lib/sdk-build.js): a web resource written and not confirmed (`WEB_RESOURCE_UNVERIFIED` with its id,
// whose next run writes it again by id, or reads the page manifest's copy and writes it again where it differs, before it publishes). And one it is not for: a
// generative page saved and not published (the halt `pages-publish-failed`), whose next run does not compare the compiled runtime the service publishes, so it keeps
// the ordinary wait. Each carries the publish's answer as its cause.
const pageRefused = (opts) => {
  const { BuildHalt } = require('../lib/entity-provision.js');
  const { retryFrom } = require('../lib/retry-policy.js');
  const cause = publishAnswerError(opts);
  return new BuildHalt(`page "Overview" was updated as p1 and saved, but publishing it failed (${cause.message})`, { phase: 'pages', code: 'pages-publish-failed', recoverable: true, ...retryFrom(cause) });
};
const resourceRefused = (opts) => {
  const { serviceFailure } = require('../lib/retry-policy.js');
  const cause = publishAnswerError(opts);
  return Object.assign(serviceFailure(`Web resource 'contoso_/app.js' (wr-1): ${cause.message}`, { cause }), { code: 'WEB_RESOURCE_UNVERIFIED', id: 'wr-1' });
};

test('retry loop: a web-resource publish the customization lock refused waits about 30, then 60 s before the next run — the same runs as before, only the waits are longer', async () => {
  const out = await throttleDriver({ failures: (n) => (n <= 2 ? resourceRefused() : null) });
  assert.strictEqual(out.halt, null);
  assert.strictEqual(out.attempts, 3, 'no run is added');
  assert.deepStrictEqual(secondsOf(out.sleeps), [30, 60], `the lock's waits, with under a second of jitter: ${out.sleeps}`);
  assert.strictEqual(out.throttle.spentMs(), out.sleeps[0] + out.sleeps[1], 'a 429, so both come out of the run\'s budget, as every throttle\'s wait does');
  assert.ok(out.logs.some((l) => /a publish was refused because another customization is running/.test(l) && /retrying \(attempt 1\/3\) after 30\d{3}ms/.test(l)), out.logs.join('\n'));
  // Every code the platform gives the lock, either case, and the namespaced and PublishAllXml forms of the action, are the lock.
  for (const [code, url] of [['0x80071151', 'https://x/api/data/v9.2/PublishXml'], ['0x80090412', 'https://x/api/data/v9.0/Microsoft.Dynamics.CRM.PublishXml'], ['0x8004f061', 'https://x/api/data/v9.2/PublishAllXml'], ['0x8004F077', 'https://x/api/data/v9.2/PublishXml']]) {
    const one = await throttleDriver({ failures: (n) => (n === 1 ? resourceRefused({ code, url }) : null) });
    assert.deepStrictEqual(secondsOf(one.sleeps), [30], `${code} ${url}: ${one.sleeps}`);
  }
});

test('retry loop: a lock that outlasts the three runs stops the build as before — the same halt — and says the publish was refused and to run the command again once the other operation is done', async () => {
  const out = await throttleDriver({ failures: () => resourceRefused() });
  assert.strictEqual(out.attempts, 4, 'the three runs again, and not a fifth');
  assert.deepStrictEqual(secondsOf(out.sleeps), [30, 60, 90], `${out.sleeps}`);
  assert.strictEqual(out.halt.code, 'CONNECTION_ERROR', 'the failure itself, as it always was');
  assert.strictEqual(out.halt.cause.code, 'WEB_RESOURCE_UNVERIFIED');
  const said = out.logs.join('\n');
  assert.match(said, /a publish was refused 4 times because another customization \(a solution import or another publish\) was running; the build waited 18\d s for it\. Run the same command again once that operation has finished/);
  // Waited 30 + 60 + 90 s of the 300: the budget is not exhausted, and nothing else is drawn from it.
  assert.ok(out.throttle.spentMs() >= 180000 && out.throttle.spentMs() < 183000, `${out.throttle.spentMs()}`);
});

test('retry loop: the Retry-After of a lock-refused publish is honoured — a longer ask is waited, as what is left of it, and an ask that does not fit stops the build with the budget\'s halt', async () => {
  const asked = (askedMs) => (n, clock) => (n === 1 ? resourceRefused({ ask: { askedMs, notBefore: clock + askedMs } }) : null);
  assert.deepStrictEqual((await throttleDriver({ failures: asked(45000) })).sleeps, [45000], 'longer than the lock\'s 30 s: the service\'s ask');
  assert.deepStrictEqual(secondsOf((await throttleDriver({ failures: asked(10000) })).sleeps), [30], 'shorter: the lock\'s own wait');
  const long = await throttleDriver({ failures: (n, clock) => resourceRefused({ ask: { askedMs: 400000, notBefore: clock + 400000 } }) });
  assert.strictEqual(long.attempts, 1);
  assert.deepStrictEqual(long.sleeps, []);
  assert.strictEqual(long.halt.code, 'throttle-budget-exhausted');
  assert.match(long.halt.message, /the service asked to wait 400 s before the next send, which does not fit/);
  assert.match(long.logs.join('\n'), /a publish was refused 1 time because another customization/);
});

test('retry loop: the lock\'s own wait takes no more than the budget has left — and when not even the ordinary backoff fits, the build stops as it did', async () => {
  const { makeThrottleBudget } = require('../../engine/transport/throttle-budget.js');
  const spent = (ms) => { const b = makeThrottleBudget(); b.spend(ms); return b; };
  const tight = await throttleDriver({ budget: spent(280000), failures: (n) => (n === 1 ? resourceRefused() : null) });
  assert.strictEqual(tight.halt, null);
  assert.deepStrictEqual(tight.sleeps, [20000], 'the 20 s that are left, not the lock\'s 30');
  const none = await throttleDriver({ budget: spent(298000), failures: (n) => (n === 1 ? resourceRefused() : null) });
  assert.strictEqual(none.attempts, 1);
  assert.strictEqual(none.halt.code, 'throttle-budget-exhausted', 'not even the ordinary 3 s fit');
});

test('retry loop: only a 429 that names the lock by its code, answered to a web-resource publish, waits for the lock — every other transient failure keeps the ordinary 3, 6, 12 s', async () => {
  const ordinary = [
    ['a service-protection 429 to a publish', resourceRefused({ code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' })],
    ['a lock answered to a read of views', resourceRefused({ url: 'https://x/api/data/v9.2/savedqueries?$select=name' })],
    ['a lock answered to a custom action whose name ends like a publish', resourceRefused({ url: 'https://x/api/data/v9.2/contoso_PublishXml' })],
    ['a 500 to a publish that carries a lock code', resourceRefused({ status: 500 })],
    ['a 503 to a publish', resourceRefused({ status: 503, code: null, message: 'Service Unavailable' })],
    ['a 429 to a publish that names the lock only in words', resourceRefused({ code: null, message: `CustomizationLockException: ${LOCK_WORDS}` })],
    ['another concurrent operation answered to a publish', resourceRefused({ code: '0x80071154' })],
    ['a SQL timeout to a publish', resourceRefused({ status: 500, code: '0x80044151', message: 'SQL timeout expired.' })],
  ];
  for (const [what, failure] of ordinary) {
    const out = await throttleDriver({ failures: () => failure });
    assert.strictEqual(out.attempts, 4, what);
    assert.deepStrictEqual(secondsOf(out.sleeps), [3, 6, 12], `${what}: ${out.sleeps}`);
    assert.ok(!/another customization/.test(out.logs.join('\n')), what);
  }
  // A wait the caller set (--retry-delay, a test) is the wait, for the lock as for anything else.
  const set = await throttleDriver({ retryDelayMs: 0, failures: (n) => (n === 1 ? resourceRefused() : null) });
  assert.deepStrictEqual(set.sleeps, [0]);
});

// The lock's wait is only for a publish whose next run proves its target by id before publishing it again. Any other publish the lock refused — a table's, a form's,
// a view's, a site map's, an app's (the SDK's, or the plugin's own publishAppComponents), the bulk publish — keeps the ordinary wait, as before: its next run is not
// shown to write or read the target first, so a longer wait would only make a blind re-publish likelier to land.
test('retry loop: a lock-refused publish whose next run is not proven to write or read its target first — a table, an app, the plugin\'s own app publish — keeps the ordinary 3, 6, 12 s', async () => {
  const { BuildHalt } = require('../lib/entity-provision.js');
  const { retryFrom } = require('../lib/retry-policy.js');
  const bare = await throttleDriver({ failures: () => publishAnswerError() });
  assert.strictEqual(bare.attempts, 4);
  assert.deepStrictEqual(secondsOf(bare.sleeps), [3, 6, 12], `the SDK's table or app publish, refused by the lock: ${bare.sleeps}`);
  assert.ok(!/another customization/.test(bare.logs.join('\n')), bare.logs.join('\n'));
  const tableHalt = () => new BuildHalt('publishing table contoso_item failed', { phase: 'publish', code: 'publish-failed', recoverable: true, ...retryFrom(publishAnswerError({ code: '0x80071151', ask: { askedMs: 60000, notBefore: 1800000000000 + 60000 } })) });
  assert.deepStrictEqual(secondsOf((await throttleDriver({ failures: (n) => (n === 1 ? tableHalt() : null) })).sleeps), [3], 'under another halt, with a Retry-After of its own: the ordinary wait');

  const { publishAppComponents } = require('../../engine/features/app/app-components.js');
  const APP = '11111111-2222-3333-4444-555555555555';
  const refused = await publishAppComponents({ post: async () => ({ status: 429, headers: { 'Retry-After': '50' }, body: { error: { code: '0x80071151', message: LOCK_WORDS } } }) }, APP, { sleep: async () => {} }).then(() => null, (e) => e);
  assert.strictEqual(refused.code, 'APP_TABLES_NOT_PUBLISHED', 'the refusal is what it always was');
  assert.deepStrictEqual(Object.keys(refused).sort(), ['code', 'statusCode'], 'and carries nothing more');
  assert.deepStrictEqual(secondsOf((await throttleDriver({ failures: (n) => (n === 1 ? refused : null) })).sleeps), [3], 'the plugin\'s own app publish: the ordinary wait');
});

// A generative page saved and not published (the halt `pages-publish-failed`) is not one of the publishes the lock's wait is for: its next run reads the page by id and
// compares the source, but not the compiled runtime the service publishes (lib/genpage-sdk.js, planEdits), so a page whose compiled row an import replaced during a
// longer wait would be published as it is. It keeps the 2.27.0 waits exactly — even with a lock code and a Retry-After on the answer.
test('retry loop: a generative page whose publish the customization lock refused keeps the ordinary 3, 6, 12 s and the same four runs, as in 2.27.0', async () => {
  const all = await throttleDriver({ failures: () => pageRefused({ code: '0x80071151' }) });
  assert.strictEqual(all.attempts, 4);
  assert.deepStrictEqual(secondsOf(all.sleeps), [3, 6, 12], `${all.sleeps}`);
  assert.strictEqual(all.halt.cause.code, 'pages-publish-failed');
  assert.ok(!/another customization/.test(all.logs.join('\n')), all.logs.join('\n'));
  for (const code of ['0x8004F064', '0x80090412', '0x8004f077']) {
    const asked = await throttleDriver({ failures: (n, clock) => (n === 1 ? pageRefused({ code, ask: { askedMs: 60000, notBefore: clock + 60000 } }) : null) });
    assert.deepStrictEqual(secondsOf(asked.sleeps), [3], `${code}, with a Retry-After of 60 s: the ordinary wait (${asked.sleeps})`);
  }
});

test('transient auto-retry: a non-transient halt is NOT retried (the budget is not consulted)', async () => {
  const out = await throttleDriver({ failures: () => Object.assign(new Error('bad request'), { statusCode: 400, retryAfterMs: 5000, retryNotBefore: 1800000000000 + 5000 }) });
  assert.strictEqual(out.attempts, 1, 'a status that says no is final, whatever else the failure carries');
  assert.deepStrictEqual(out.sleeps, []);
});

// With --publish the views a rebuild reconciles are published just before the app is written (sdk-build.js,
// publishReconciledTables), and a refusal there stops the build before the app. A throttled one must still be re-run at
// once, as it was when each reconcile published its own view: the halt carries the refusal's status out of the runner.
test('transient auto-retry: a publish refused with a 429 before the app is written is retried, then succeeds', async () => {
  const { sdk, calls } = mockSdk();
  sdk.findArtifact = async (kind) => (kind === 'view' ? 'view-existing' : null);
  let refused = 0;
  const publish = sdk.publishArtifact;
  sdk.publishArtifact = async (type, id) => {
    calls.push(['publishArtifact', type, id]);
    if (type !== 'view' || refused > 0) return publish(type, id);
    refused += 1;
    return { type, id, shipped: false, publish: { kind: 'failed', error: Object.assign(new Error('HTTP 429 from PublishXml: Rate limit exceeded'), { statusCode: 429 }) } };
  };
  const events = [];
  const journal = { path: 'x', record: (e) => events.push(e), close: () => {} };
  const r = await buildModelApp(desk, { apply: true, publish: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk, journal });
  assert.strictEqual(r.ok, true, 'the build succeeded after the retry');
  assert.strictEqual(events.filter((e) => e.status === 'retry').length, 1, 'one retry');
  assert.strictEqual(calls.filter((c) => c[0] === 'createArtifact' && c[1] === 'app').length, 1, 'only the attempt whose views were published wrote the app');
});

// With --publish the build defers its default-view enrichment's publish to its final phase
// (sdk-build.js, 4b), so a build that halts before that phase still owes it. The CLI pays it only once
// no retry follows: a transient halt is retried at once, and the retry saves the views again and owes
// their publish again — a publish sent into that throttling would only fail the same way.
function owingSdk() {
  const { sdk, calls } = mockSdk();
  // The mock answers every query with a publisher row, which the form lookup would read as an existing
  // (id-less) form and republish; a fresh org has none of the sample's forms.
  const query = sdk.queryRecords;
  sdk.queryRecords = async (entity, ...rest) => (entity === 'systemform' ? [] : query(entity, ...rest));
  sdk.enrichDefaultViews = async (logical, cols, o = {}) => {
    calls.push(['enrichDefaultViews', logical, o]);
    const updated = [`defview-${logical}`];
    if (o.publish !== false) return { updated };
    return { updated, results: [], pendingPublish: [{ scope: { envelope: 'entity', entityLogicalName: logical }, artifacts: [{ type: 'view', id: `defview-${logical}` }] }] };
  };
  sdk.publishArtifacts = async (targets) => { calls.push(['publishArtifacts', targets]); return targets.map(({ type, id }) => ({ type, id, shipped: true, publish: { kind: 'verified' } })); };
  const publishOne = sdk.publishArtifact;
  sdk.publishArtifact = async (type, id) => { calls.push(['publishArtifact', type, id]); return publishOne(type, id); };
  return { sdk, calls };
}

test('a build that halts before its publish phase publishes the default views it enriched, once, after the last retry', async () => {
  const { sdk, calls } = owingSdk();
  let retried = false;
  const create = sdk.createArtifact;
  sdk.createArtifact = (t, def) => {
    if (t !== 'app') return create(t, def);
    calls.push(['attempt']);
    throw new Error(retried ? 'bad request' : 'CustomizationLockException: try again later');
  };
  const journal = { path: 'x', record: (e) => { if (e.status === 'retry') { retried = true; calls.push(['retry']); } }, close: () => {} };
  await assert.rejects(buildModelApp(desk, { apply: true, publish: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk, journal }), /bad request/);
  const at = (name) => calls.findIndex((c) => c[0] === name);
  const publishes = calls.filter((c) => c[0] === 'publishArtifacts' || c[0] === 'publishArtifact');
  assert.strictEqual(calls.filter((c) => c[0] === 'attempt').length, 2, 'one transient retry, then the final halt');
  assert.strictEqual(publishes.length, 1, `one publish, after the final halt: ${JSON.stringify(publishes)}`);
  assert.ok(at('retry') < at('publishArtifacts'), 'nothing was published for the retried attempt');
  const enriched = calls.slice(at('retry')).filter((c) => c[0] === 'enrichDefaultViews' && c[2].publish === false).map((c) => c[1]);
  assert.ok(enriched.length >= 2, `the retry deferred its enrichment publishes: ${enriched}`);
  assert.deepStrictEqual(publishes[0][1], enriched.map((l) => ({ type: 'view', id: `defview-${l}` })), 'exactly the tables the final attempt enriched');
});

test('a final halt whose owed publish fails too warns, and still reports the halt', async () => {
  const { sdk } = owingSdk();
  sdk.publishArtifacts = async () => { throw new Error('envelope refused'); };
  sdk.publishArtifact = async () => { throw new Error('publish down'); };
  const create = sdk.createArtifact;
  sdk.createArtifact = (t, def) => { if (t === 'app') throw new Error('bad request'); return create(t, def); };
  const warnings = [];
  await assert.rejects(buildModelApp(desk, { apply: true, publish: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk, warn: (m) => warnings.push(m) }), /bad request/);
  const failed = warnings.filter((w) => /^the build stopped before its publish phase; publish default views of \w+ FAILED: publish down/.test(w));
  assert.strictEqual(failed.length, 3, `each enriched table is still attempted, and reported by name: ${warnings.join('\n')}`);
});

test('without --publish a halted build owes nothing: the enrichment published itself', async () => {
  const { sdk, calls } = owingSdk();
  const create = sdk.createArtifact;
  sdk.createArtifact = (t, def) => { if (t === 'app') throw new Error('bad request'); return create(t, def); };
  await assert.rejects(buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk }), /bad request/);
  assert.ok(calls.some((c) => c[0] === 'enrichDefaultViews'), 'the enrichment ran');
  assert.ok(calls.filter((c) => c[0] === 'enrichDefaultViews').every((c) => c[2].publish !== false), 'not deferred');
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'publishArtifacts' || c[0] === 'publishArtifact'), []);
});

// Every attempt re-runs every phase, but a later one can halt before the enrichment an earlier one did, so
// what each failed attempt owed is kept until a publish phase pays it, and the final halt settles all of it.
const quietState = { collision: { appExists: false, solutionExists: false }, forms: [], sitemap: null };
const owing = (message, owedPublishes, owedPaid) => Object.defineProperties(new Error(message), {
  ...(owedPublishes ? { owedPublishes: { value: owedPublishes } } : {}),
  ...(owedPaid !== undefined ? { owedPaid: { value: owedPaid } } : {}),
});
const TRANSIENT = 'CustomizationLockException: try again later';
async function haltAfter(attempts) {
  const { sdk, calls } = owingSdk();
  let n = 0;
  const runBuild = async () => { throw attempts[n++]; };
  await assert.rejects(buildModelApp(desk, { apply: true, publish: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk, runBuild, discoverOpDiffState: async () => quietState }), /bad request/);
  assert.strictEqual(n, attempts.length, 'every attempt ran');
  return calls.filter((c) => c[0] === 'publishArtifacts' || c[0] === 'publishArtifact');
}

test('an earlier attempt\u2019s owed publishes are settled when a later attempt halts before its own enrichment', async () => {
  const publishes = await haltAfter([owing(TRANSIENT, [['view', 'defview-a'], ['view', 'defview-b']]), owing('bad request')]);
  assert.deepStrictEqual(publishes.map((c) => c[1].map((t) => t.id)), [['defview-a', 'defview-b']]);
});

test('a later attempt whose publish phase ran pays what an earlier one owed, and a debt owed twice is published once', async () => {
  assert.deepStrictEqual(await haltAfter([owing(TRANSIENT, [['view', 'defview-a']]), owing('bad request', [], true)]), [], 'nothing left to settle');
  const twice = await haltAfter([owing(TRANSIENT, [['view', 'defview-a'], ['view', 'defview-b']]), owing('bad request', [['view', 'defview-b'], ['view', 'defview-a']])]);
  assert.deepStrictEqual(twice.map((c) => c[1].map((t) => t.id)), [['defview-a', 'defview-b']]);
});

test('the names an earlier attempt recorded for a debt are kept when a later attempt stops before them, and a failed settle reports them', async () => {
  const { sdk } = owingSdk();
  sdk.publishArtifacts = async () => { throw new Error('envelope refused'); };
  sdk.publishArtifact = async () => { throw new Error('publish down'); };
  // The first attempt got as far as the form; the retry stopped after the view. One debt, and both names are still owed.
  const attempts = [owing(TRANSIENT, [['view', 'v1', ['view Open Tickets', 'form Ticket']]]), owing('bad request', [['view', 'v1', ['view Open Tickets']]])];
  let n = 0;
  const runBuild = async () => { throw attempts[n++]; };
  const warnings = [];
  await assert.rejects(buildModelApp(desk, { apply: true, publish: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk, runBuild, discoverOpDiffState: async () => quietState, warn: (m) => warnings.push(m) }), /bad request/);
  assert.strictEqual(n, 2, 'every attempt ran');
  assert.deepStrictEqual(warnings.filter((w) => /FAILED/.test(w)).map((w) => w.replace(/ FAILED:.*/, '')), ['the build stopped before its publish phase; publish view Open Tickets, form Ticket']);
});

// What a failed attempt still owes for the primary name column of a table it created (`owedLengths`, from runSdkBuild in sdk-build.js) is
// carried the same way: handed to the next attempt, replaced by what that attempt reports, and — for what no attempt got as far as —
// settled once no retry follows. A debt holds the MetadataId of the table the attempt created, which the settle checks before it writes
// (a table of that name that is not that one is not the build's to change).
const TICKET_ID = '3f2a9c10-0000-4000-8000-00000000a001';
const NAME_ID = '3f2a9c10-0000-4000-8000-00000000a002';
const lengthDebt = (table = 'new_ticket', extra = {}) => ({ table, column: 'new_name', asked: 120, tried: false, tableId: TICKET_ID, columnId: NAME_ID, ...extra });
const owingLengths = (message, owedLengths) => Object.defineProperties(new Error(message), { owedLengths: { value: owedLengths } });
async function attemptsOf(errors, { spec = desk, configure } = {}) {
  const { sdk } = mockSdk();
  if (configure) configure(sdk);
  const handed = [];
  const warnings = [];
  let n = 0;
  const runBuild = async (_spec, options) => {
    handed.push(options.owedLengths);
    const next = errors[n++];
    if (next instanceof Error) throw next;
    return { ok: true, created: {}, skipped: { layout: [] } };
  };
  const outcome = await buildModelApp(spec, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk, runBuild, discoverOpDiffState: async () => quietState, warn: (m) => warnings.push(m) })
    .then((result) => ({ result }), (error) => ({ error }));
  return { handed, warnings, attempts: n, ...outcome };
}
// The support desk with a name column length asked of its Ticket table, and an SDK that can read and set it. `reads` are the reads of the
// column's length, `identity` the reads of which table answers to the name, `definitions` the reads of the column's whole definition, and
// `tableId` is the id of the table that answers. A debt is paid by the SDK's updateColumn given the column's identity — the MetadataIds it
// records (the table's and its name column's) and both logical names — not by updateColumn given names, which resolves them by name again;
// `writes` are those identity updates. What the identity update sends is the SDK's, pinned on the real bundle by table-columns-in-create.test.js.
const deskAskingALength = () => { const spec = jclone(desk); spec.entities.find((e) => e.schemaName === 'new_ticket').primaryAttribute.maxLength = 120; return spec; };
const NAME_URL = `/EntityDefinitions(${TICKET_ID})/Attributes(${NAME_ID})`;
function lengthSdk(sdk, { current = 850, update, tableId = TICKET_ID } = {}) {
  const writes = [];
  const reads = [];
  const identity = [];
  const definitions = [];
  const byNames = sdk.updateColumn;
  sdk.updateColumn = async (column, ...rest) => {
    if (!column || typeof column !== 'object') return byNames.call(sdk, column, ...rest);
    writes.push([column, rest[0]]);
    if (update) await update();
    return undefined;
  };
  sdk.dataverse = {
    get: async (url) => {
      if (/\?\$select=MetadataId,PrimaryNameAttribute$/.test(url)) {
        identity.push(url);
        return { status: 200, headers: {}, body: { MetadataId: tableId, PrimaryNameAttribute: 'new_name' } };
      }
      if (/StringAttributeMetadata$/.test(url)) {
        definitions.push(url);
        return { status: 200, headers: {}, body: { '@odata.context': 'https://x/api/data/v9.2/$metadata#EntityDefinitions', MetadataId: NAME_ID, LogicalName: 'new_name', MaxLength: current } };
      }
      reads.push(url);
      return { status: 200, headers: {}, body: { MaxLength: current, MetadataId: NAME_ID } };
    },
    put: async (url, body, options) => { writes.push([url, body, options && options.headers]); if (update) await update(); return { status: 204, headers: {}, body: null }; },
  };
  return { writes, reads, identity, definitions };
}

test('the name column lengths a failed attempt still owes are handed to the next attempt, and what that attempt reports takes their place', async () => {
  const out = await attemptsOf([owingLengths(TRANSIENT, [lengthDebt()]), owingLengths(TRANSIENT, []), null]);
  assert.strictEqual(out.result.ok, true);
  assert.deepStrictEqual(out.handed, [[], [lengthDebt()], []], 'the first attempt is handed nothing; the second what the first owed; the third what the second left — nothing');
});

test('a halt that carries no record of the lengths leaves what was owed as it was', async () => {
  const out = await attemptsOf([owingLengths(TRANSIENT, [lengthDebt()]), new Error(TRANSIENT), null]);
  assert.strictEqual(out.result.ok, true);
  assert.deepStrictEqual(out.handed, [[], [lengthDebt()], [lengthDebt()]]);
});

test('a halt with a record that is not a list of debts is not taken for one', async () => {
  for (const odd of ['new_ticket', { new_ticket: lengthDebt() }, null, 7]) {
    const out = await attemptsOf([owingLengths(TRANSIENT, [lengthDebt()]), owingLengths(TRANSIENT, odd), null]);
    assert.strictEqual(out.result.ok, true);
    assert.deepStrictEqual(out.handed, [[], [lengthDebt()], [lengthDebt()]], JSON.stringify(odd));
  }
});

test('a halt no retry follows sets the length of a table whose debt no attempt tried, once, and reports the halt', async () => {
  let spy;
  const out = await attemptsOf([owingLengths(TRANSIENT, [lengthDebt()]), new Error('bad request')], { spec: deskAskingALength(), configure: (sdk) => { spy = lengthSdk(sdk); } });
  assert.match(out.error.message, /bad request/, 'the halt is what is reported');
  assert.strictEqual(out.attempts, 2);
  assert.deepStrictEqual(spy.writes, [[{ tableId: TICKET_ID, columnId: NAME_ID, entityLogicalName: 'new_ticket', columnLogicalName: 'new_name' }, { maxLength: 120 }]],
    'the length asked, set once, on the column the debt records: addressed by the ids, with both names for the SDK to prove them by');
  assert.strictEqual(spy.identity.length, 1, 'after one read of which table answers to the name');
  assert.deepStrictEqual(spy.reads, [`${NAME_URL}/Microsoft.Dynamics.CRM.StringAttributeMetadata?$select=MaxLength`], 'and one read of the column, by the ids');
  assert.deepStrictEqual(out.warnings, []);
});

test('a halt no retry follows leaves a table that is not the one the debt records alone, says so, and reports the halt', async () => {
  let spy;
  const out = await attemptsOf([owingLengths(TRANSIENT, [lengthDebt()]), new Error('bad request')], {
    spec: deskAskingALength(), configure: (sdk) => { spy = lengthSdk(sdk, { tableId: '3f2a9c10-0000-4000-8000-00000000b001' }); },
  });
  assert.match(out.error.message, /bad request/, 'the halt is what is reported');
  assert.deepStrictEqual(spy.writes, [], 'the table another maker made again is not written to');
  assert.deepStrictEqual([spy.reads, spy.definitions], [[], []], 'nor is its column read');
  assert.strictEqual(out.warnings.length, 1);
  assert.match(out.warnings[0], /^did not set the length of the primary name column new_ticket\.new_name to 120 — the table new_ticket is not the one this build created /);
});

test('what an attempt already tried is not settled again, and a build that owes nothing settles nothing', async () => {
  for (const [what, errors] of [
    ['a debt an attempt tried', [owingLengths(TRANSIENT, [lengthDebt('new_ticket', { tried: true })]), new Error('bad request')]],
    ['no debt', [new Error(TRANSIENT), new Error('bad request')]],
    ['a debt paid by the attempt after', [owingLengths(TRANSIENT, [lengthDebt()]), owingLengths('bad request', [])]],
    ['a debt for a table the spec asks no length of', [owingLengths(TRANSIENT, [lengthDebt('new_customer')]), new Error('bad request')]],
  ]) {
    let spy;
    const out = await attemptsOf(errors, { spec: deskAskingALength(), configure: (sdk) => { spy = lengthSdk(sdk); } });
    assert.match(out.error.message, /bad request/, what);
    assert.deepStrictEqual([spy.identity, spy.reads, spy.definitions, spy.writes], [[], [], [], []], `${what}: nothing is read or written`);
    assert.deepStrictEqual(out.warnings, [], what);
  }
});

test('a build that succeeds after a retry settles nothing: what the retry owed it paid or reported itself', async () => {
  let spy;
  const out = await attemptsOf([owingLengths(TRANSIENT, [lengthDebt()]), null], { spec: deskAskingALength(), configure: (sdk) => { spy = lengthSdk(sdk); } });
  assert.strictEqual(out.result.ok, true);
  assert.deepStrictEqual([spy.identity, spy.reads, spy.definitions, spy.writes], [[], [], [], []]);
});

// A halt that ends the invocation before any service write (`stopsServiceWrites`: a dashboard or form retirement the build could not
// confirm, sdk-build.js haltOnUnconfirmedRetirements) settles nothing an earlier attempt of the same run left: no table publish and no
// name column length, because nothing may be sent after it. It says what is left instead, and the halt says which attempt stopped.
// Every other halt settles as before (the control).
const { BuildHalt: StopHalt } = require(path.join(__dirname, '..', 'lib', 'entity-provision.js'));
const { RETRY: STOP_RETRY } = require(path.join(__dirname, '..', 'lib', 'retry-policy.js'));
const STOP_FINDINGS = [{ key: 'contoso_item/main/declared item', code: 'managed-not-settled', message: 'managed form "contoso_item/main/declared item" (its retirement could not be confirmed: busy); the build stopped before writing anything, and the next build reads it again' }];
function retirementStop({ signal = true } = {}) {
  const halt = new StopHalt('retirement of form "contoso_item/main/declared item": managed-not-settled — the build stopped before writing anything, and the next build reads it again', { phase: 'preflight', code: 'managed-not-settled', recoverable: false, retry: STOP_RETRY.NEVER });
  Object.defineProperty(halt, 'findings', { value: STOP_FINDINGS, enumerable: false, configurable: true });
  if (signal) Object.defineProperty(halt, 'stopsServiceWrites', { value: true, enumerable: false, configurable: true });
  return halt;
}
const owingBoth = () => Object.defineProperties(new Error(TRANSIENT), { owedPublishes: { value: [['view', 'v1', ['view Open Tickets']]] }, owedLengths: { value: [lengthDebt()] } });
const publishSpy = (sdk) => {
  const published = [];
  sdk.publishArtifacts = async (targets) => { published.push(targets); return targets.map(({ type, id }) => ({ type, id, shipped: true })); };
  sdk.publishArtifact = async (type, id) => { published.push([{ type, id }]); return { shipped: true }; };
  return published;
};

test('a halt that stops service writes settles neither the publish nor the length an earlier attempt owed, and says what is left', async () => {
  let spy;
  let published;
  const stop = retirementStop();
  const out = await attemptsOf([owingBoth(), stop], { spec: deskAskingALength(), configure: (sdk) => { spy = lengthSdk(sdk); published = publishSpy(sdk); } });
  assert.strictEqual(out.attempts, 2);
  assert.deepStrictEqual(published, [], 'no publish is sent after the halt');
  assert.deepStrictEqual([spy.identity, spy.reads, spy.definitions, spy.writes], [[], [], [], []], 'no name column length is read or set after the halt');
  assert.strictEqual(out.error.code, 'managed-not-settled');
  assert.strictEqual(out.error.phase, 'preflight');
  assert.strictEqual(out.error.transient, false);
  assert.strictEqual(out.error.stopsServiceWrites, true);
  assert.deepStrictEqual(out.error.findings, STOP_FINDINGS);
  assert.strictEqual(out.error.cause, stop);
  assert.match(out.error.message, /the build stopped before writing anything, and the next build reads it again/);
  assert.match(out.error.message, /That is attempt 2 of this run: an earlier attempt ended on a transient failure and was retried, and what it had already sent stays as it is; nothing more is sent in this run\.$/);
  assert.strictEqual(out.warnings.length, 2, out.warnings.join('\n'));
  assert.match(out.warnings[0], /^the build stopped before its publish phase and sends nothing more in this run; an earlier attempt of this run saved and did not publish view Open Tickets — the change is SAVED but the runtime still serves the previously published copy until the next build publishes it$/);
  assert.match(out.warnings[1], /^table new_ticket, which an earlier attempt of this run created, may not have its name column new_name at 120 characters: .*this run did not check .* check new_name in Maker and set it to 120 characters if it differs$/);
});

test('a halt that stops service writes on the first attempt is reported as it is, with nothing to settle or say', async () => {
  let spy;
  let published;
  const stop = retirementStop();
  const out = await attemptsOf([stop], { spec: deskAskingALength(), configure: (sdk) => { spy = lengthSdk(sdk); published = publishSpy(sdk); } });
  assert.strictEqual(out.error, stop, 'the first attempt sent nothing, so its own words are true of the run');
  assert.deepStrictEqual(published, []);
  assert.deepStrictEqual(spy.writes, []);
  assert.deepStrictEqual(out.warnings, []);
});

test('the same halt without the signal still settles what an earlier attempt owed (cleanup for every other halt is unchanged)', async () => {
  let spy;
  let published;
  const out = await attemptsOf([owingBoth(), retirementStop({ signal: false })], { spec: deskAskingALength(), configure: (sdk) => { spy = lengthSdk(sdk); published = publishSpy(sdk); } });
  assert.strictEqual(out.error.code, 'managed-not-settled');
  assert.doesNotMatch(out.error.message, /That is attempt/);
  assert.deepStrictEqual(published.map((targets) => targets.map((t) => t.id)), [['v1']], 'the owed publish is settled');
  assert.strictEqual(spy.writes.length, 1, 'and the owed length is set');
});

test('a settle that cannot set the length warns, names the table and the length, and the halt is still what is reported', async () => {
  let spy;
  const out = await attemptsOf([owingLengths(TRANSIENT, [lengthDebt()]), new Error('bad request')], {
    spec: deskAskingALength(),
    configure: (sdk) => { spy = lengthSdk(sdk, { update: async () => { throw new Error('the update was refused'); } }); },
  });
  assert.match(out.error.message, /bad request/);
  assert.strictEqual(spy.writes.length, 1);
  assert.strictEqual(out.warnings.length, 1);
  assert.match(out.warnings[0], /^could not set the length of the primary name column new_ticket\.new_name to 120 .*asked 120, the platform made 850: the update was refused/);
});

test('transient auto-retry: no retries in dry-run', async () => {
  const { sdk } = mockSdk();
  const r = await buildModelApp(desk, { apply: false, env: 'https://x' }, { sdk });
  assert.strictEqual(r.dryRun, true);
});

// Minimal explicit-layout form fixtures for the destructive gate (match formFieldLogicals' walk).
const cell = (fn) => ({ control: { fieldName: fn } });
const formOf = (fields) => ({ tabs: [{ columns: [{ sections: [{ rows: fields.map((f) => ({ cells: [cell(f)] })) }] }] }] });

// In the temp folder, not beside this file: the suite walks its own tests folder (url-service-parity reads every .json there) while the
// tests run in parallel, and a walk that listed a workspace this file was removing failed (ENOENT/EPERM) on a loaded machine.
function makeTestWorkspace(name) {
  return fs.mkdtempSync(path.join(require('node:os').tmpdir(), `prune-approvals-${name}-`));
}

function cleanupTestWorkspace(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function approvalRecordPath(workspaceDir) {
  return path.join(workspaceDir, 'destructive-approval.json');
}

function readApprovalRecord(workspaceDir) {
  return JSON.parse(fs.readFileSync(approvalRecordPath(workspaceDir), 'utf8'));
}

function writeApprovalRecord(workspaceDir, record) {
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.writeFileSync(approvalRecordPath(workspaceDir), JSON.stringify(record, null, 2) + '\n', 'utf8');
}

function successfulRunBuild(capture) {
  return async (spec, runOpts) => {
    if (capture) capture.push(runOpts);
    return { ok: true, created: {}, skipped: { layout: [] } };
  };
}

test('envTruthy: only 1/true (case-insensitive) count as set', () => {
  const { envTruthy } = require(path.join(__dirname, '..', 'build-model-app.js'));
  assert.strictEqual(envTruthy('1'), true);
  assert.strictEqual(envTruthy('true'), true);
  assert.strictEqual(envTruthy('TRUE'), true);
  assert.strictEqual(envTruthy('0'), false);
  assert.strictEqual(envTruthy('yes'), false);
  assert.strictEqual(envTruthy(undefined), false);
  assert.strictEqual(envTruthy(''), false);
});

test('collision gate: a non-interactive run refuses an existing app without --allow-destructive', async () => {
  const { sdk, calls } = mockSdk();
  sdk.queryRecords = async (set) => (set === 'organization' ? [{ languagecode: 1033 }] : set === 'appmodule' ? [{ appmoduleid: 'app-x' }] : set === 'solution' ? [] : [{ publisherid: 'pub-1' }]);
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, nonInteractive: true }, { sdk, provisionSdk: sdk });
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.some((e) => /allow-destructive/.test(e)), 'halt names --allow-destructive');
  assert.ok(!calls.some((c) => c[0] === 'createSolution'), 'halted before any write');
});

test('collision gate: --allow-destructive lets a non-interactive run proceed to update the app', async () => {
  const { sdk, calls } = mockSdk();
  sdk.queryRecords = async (set) => (set === 'organization' ? [{ languagecode: 1033 }] : set === 'appmodule' ? [{ appmoduleid: 'app-x' }] : set === 'solution' ? [] : [{ publisherid: 'pub-1' }]);
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, nonInteractive: true, allowDestructive: true }, { sdk, provisionSdk: sdk });
  assert.notStrictEqual(r.ok, false, 'not halted by the gate');
  assert.ok(calls.some((c) => c[0] === 'createSolution'), 'proceeded past the gate into the build');
});

// The apply above refuses an existing app when the run is unattended. A dry run of that same run said "Re-run with --apply to execute",
// and an unattended caller must not add --allow-destructive on its own, so an additive edit could never apply and nothing said so before
// the apply. The dry run now predicts that refusal and names the remedy; an interactive dry run, one given the flag, and one for a new
// app keep the summary they always had. It writes nothing either way.
test('collision gate: a non-interactive dry run of an existing app says the apply will refuse, and names the remedy', async () => {
  const dryRun = async (app, opts, given = {}) => {
    const { sdk, calls } = mockSdk();
    sdk.queryRecords = async (set) => (set === 'organization' ? [{ languagecode: 1033 }] : set === 'appmodule' ? (app ? [{ appmoduleid: 'app-x' }] : []) : set === 'solution' ? [] : [{ publisherid: 'pub-1' }]);
    sdk.findArtifact = async (kind) => (kind === 'app' && app ? { id: 'app-x' } : null);
    const logs = [];
    const r = await buildModelApp(desk, { apply: false, env: 'https://x', livePlan: true, ...opts }, { sdk, provisionSdk: sdk, log: (m) => logs.push(m), ...given });
    assert.strictEqual(r.dryRun, true);
    assert.deepStrictEqual(calls, [], 'a dry run writes nothing');
    const summary = logs.filter((l) => /▢ dry run —/.test(l));
    assert.strictEqual(summary.length, 1, logs.join('\n'));
    return summary[0];
  };
  const unattended = await dryRun(true, { nonInteractive: true });
  assert.match(unattended, / An unattended apply \(--non-interactive\) will refuse: app 'new_supportdesk' already exists, and updating it needs --allow-destructive\. Pass that flag only when the maker has approved updating this app, or run the apply interactively\.$/, unattended);
  assert.doesNotMatch(unattended, /Re-run with --apply to execute/);
  for (const [app, opts] of [[true, {}], [true, { nonInteractive: true, allowDestructive: true }], [false, { nonInteractive: true }], [false, { nonInteractive: true, phases: require('../../engine/support/stages.js').STAGES.data }]]) {
    assert.match(await dryRun(app, opts), /\. Re-run with --apply to execute\.$/, JSON.stringify({ app, opts }));
  }
  // A --stage data run plans no app step, but its apply runs the same gate: the unattended dry run reads whether the app exists.
  assert.match(await dryRun(true, { nonInteractive: true, phases: require('../../engine/support/stages.js').STAGES.data }), / An unattended apply \(--non-interactive\) will refuse: app 'new_supportdesk' already exists/);
  // A --changed-only apply that re-uploads page content only skips the gate, and only that apply can tell: the dry run says so, and does not over-predict.
  assert.match(await dryRun(true, { nonInteractive: true }, { changedOnlyPlan: true }), / An unattended apply \(--non-interactive\) will refuse unless --changed-only finds that only page content changed \(that fast apply does not run this check\): app 'new_supportdesk' already exists, and updating it needs --allow-destructive\./);
});
test('destructive gate: build halts on a form-field removal without --allow-destructive', async () => {
  const { sdk, calls } = mockSdk();
  const def = Object.assign(formOf(['new_name']), { __explicitLayout: true, __primaryField: 'new_name' });
  const deployedForm = formOf(['new_name', 'new_priority']);
  const state = { collision: { appExists: false, solutionExists: false }, forms: [{ label: 'form "Ticket" (new_ticket)', deployedForm, def }], sitemap: null };
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => state });
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.some((e) => /allow-destructive/.test(e) && /new_priority/.test(e)), 'names the field it would remove');
  assert.ok(!calls.some((c) => c[0] === 'createSolution'), 'halted before any write');
});

// --authorize: consent to one destructive schema change the spec declares, by its key, and to nothing else.
const consentSpec = {
  entities: [{ schemaName: 'new_Ticket', duplicateDetectionEnabled: false, columns: [
    { schemaName: 'new_Salary', type: 'Money', isSecured: false },
    { schemaName: 'new_due', type: 'DateTime', dateTimeBehavior: 'DateOnly' },
    { schemaName: 'new_open', type: 'DateTime' },
  ] }],
};

test('--authorize: each repeated key is read, matched case-insensitively, and kept only for a change the spec declares', () => {
  const { authorizationKeys } = require(path.join(__dirname, '..', 'build-model-app.js'));
  const ok = authorizationKeys(['--env', 'https://x', '--authorize', 'isSecured:new_ticket.new_salary', '--apply', '--authorize=dateTimeBehavior:NEW_TICKET.new_due', '--authorize', 'tableFlags:new_ticket'], consentSpec);
  assert.strictEqual(ok.error, null);
  assert.deepStrictEqual([...ok.keys].sort(), ['dateTimeBehavior:new_ticket.new_due', 'isSecured:new_ticket.new_salary', 'tableFlags:new_ticket']);
  assert.deepStrictEqual([...authorizationKeys(['--env', 'https://x', '--allow-destructive'], consentSpec).keys], [], '--allow-destructive alone consents to none of them');
  for (const [key, why] of [
    ['isSecured:new_ticket', /is not dateTimeBehavior:<table>\.<column>, isSecured:<table>\.<column> or tableFlags:<table>/],
    ['isSecured:new_other.new_salary', /does not declare \(it would need isSecured: false on column new_other\.new_salary\)/],
    ['dateTimeBehavior:new_ticket.new_open', /a dateTimeBehavior on the DateTime column new_ticket\.new_open/],
    ['tableFlags:account', /duplicateDetectionEnabled: false on table account/],
  ]) {
    const r = authorizationKeys(['--authorize', key], consentSpec);
    assert.match(r.error, why, key);
    assert.strictEqual(r.keys.size, 0, key);
  }
});

test('--authorize overwrite:<configuration kind>:<key> approves replacing exactly one declared protected item\'s local copy, only under the opt-in', () => {
  const { authorizationKeys } = require(path.join(__dirname, '..', 'build-model-app.js'));
  const spec = (over = {}) => ({
    configurationIdentity: 'stable-v1',
    customApis: [{ uniqueName: 'contoso_Calc' }],
    environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string' }],
    connectionReferences: [{ logicalName: 'contoso_sp', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline' }],
    duplicateDetectionRules: [{ key: 'Email rule', name: 'Same email', entity: 'contact', conditions: [{ key: 'e', column: 'emailaddress1', match: 'exact' }] }],
    ...over,
  });
  const ok = authorizationKeys(['--authorize', 'overwrite:customApi:CONTOSO_CALC', '--authorize=overwrite:environmentVariable:contoso_apibase',
    '--authorize', 'overwrite:connectionReference:contoso_SP', '--authorize', 'overwrite:duplicateRule:Email rule'], spec());
  assert.strictEqual(ok.error, null);
  // Stored as the preflight asks for it: <kind>:<port key> (a name in lower case, a rule's key byte for byte).
  assert.deepStrictEqual([...ok.overwrite].sort(), ['connectionReference:contoso_sp', 'customApi:contoso_calc', 'duplicateRule:Email rule', 'environmentVariable:contoso_apibase']);
  assert.strictEqual(ok.keys.size, 0, 'an overwrite consents to no destructive change');
  assert.strictEqual(ok.adopt.size, 0);
  for (const [key, over, why] of [
    ['overwrite:duplicateRule:email rule', {}, /names a configuration item the spec does not declare/],
    ['overwrite:customApi:contoso_Other', {}, /names a configuration item the spec does not declare/],
    ['overwrite:customApi:contoso_Calc', { configurationIdentity: undefined }, /does not set configurationIdentity "stable-v1"/],
  ]) {
    const r = authorizationKeys(['--authorize', key], spec(over));
    assert.match(r.error || '', why, key);
    assert.strictEqual(r.overwrite.size, 0, key);
  }
});

test('--authorize adopt:<configuration kind>:... approves binding exactly the one protected row it names, as the stop printed it, only under the opt-in', () => {
  const { authorizationKeys } = require(path.join(__dirname, '..', 'build-model-app.js'));
  const spec = (over = {}) => ({
    configurationIdentity: 'stable-v1',
    customApis: [{ uniqueName: 'contoso_Calc', requestParameters: [{ uniqueName: 'A', type: 'String' }], responseProperties: [{ uniqueName: 'Total', type: 'Integer' }] }],
    environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', value: 'x' }],
    duplicateDetectionRules: [{ key: 'Email rule', name: 'Same email', entity: 'contact', conditions: [{ key: 'e', column: 'emailaddress1', match: 'exact' }] }],
    ...over,
  });
  const ok = authorizationKeys(['--authorize', 'adopt:customApi:CONTOSO_CALC', '--authorize=adopt:customApiRequestParameter:contoso_calc/request%3AA',
    '--authorize', 'adopt:customApiResponseProperty:Contoso_Calc/response%3Atotal', '--authorize', 'adopt:environmentVariableValue:contoso_apibase/value',
    '--authorize', 'adopt:duplicateRuleCondition:Email%20rule/e'], spec());
  assert.strictEqual(ok.error, null);
  // Stored in the stop's own spelling (a name and a parameter in lower case, a rule's and a condition's key byte for byte, both parts
  // percent-encoded), one row each: the root's approval covers none of its children.
  assert.deepStrictEqual([...ok.configurationApprovals].sort(), [
    'adopt:customApi:contoso_calc', 'adopt:customApiRequestParameter:contoso_calc/request%3Aa', 'adopt:customApiResponseProperty:contoso_calc/response%3Atotal',
    'adopt:duplicateRuleCondition:Email%20rule/e', 'adopt:environmentVariableValue:contoso_apibase/value',
  ]);
  assert.strictEqual(ok.adopt.size, 0, 'a configuration row approval adopts no view or chart');
  assert.strictEqual(ok.overwrite.size, 0);
  assert.strictEqual(ok.keys.size, 0);
  for (const [key, over, why] of [
    ['adopt:customApi:contoso_Other', {}, /names a configuration item the spec does not declare/],
    ['adopt:customApiRequestParameter:contoso_calc/request%3Ab', {}, /names a configuration item the spec does not declare/],
    ['adopt:customApiResponseProperty:contoso_calc/request%3Aa', {}, /names a configuration item the spec does not declare/],
    ['adopt:duplicateRuleCondition:email%20rule/e', {}, /names a configuration item the spec does not declare/],
    ['adopt:environmentVariableValue:contoso_apibase/default', {}, /names a configuration item the spec does not declare/],
    ['adopt:customApiRequestParameter:contoso_calc', {}, /is not adopt:<kind>:<declared key> or adopt:<child kind>/],
    ['adopt:customApiRequestParameter:contoso_calc/request%3Aa/x', {}, /is not adopt:<kind>:<declared key> or adopt:<child kind>/],
    ['adopt:customApiRequestParameter:contoso_calc/%E0%A4%A', {}, /is not adopt:<kind>:<declared key> or adopt:<child kind>/],
    ['adopt:customApi:contoso_Calc', { configurationIdentity: undefined }, /does not set configurationIdentity "stable-v1", so there is no such row to bind/],
    ['adopt:duplicateRuleCondition:Email%20rule/e', { configurationIdentity: undefined }, /does not set configurationIdentity "stable-v1", so there is no such row to bind/],
  ]) {
    const r = authorizationKeys(['--authorize', key], spec(over));
    assert.match(r.error || '', why, key);
    assert.strictEqual(r.configurationApprovals.size, 0, key);
  }
});

test('--authorize adopt:...@<row id>[+digest] approves the one namesake row the stop printed; the plain form, every problem and every rule token are read as before', () => {
  const { authorizationKeys } = require(path.join(__dirname, '..', 'build-model-app.js'));
  const ID = '0B7C6F5E-0000-4000-8000-00000000000A';
  const id = ID.toLowerCase();
  const spec = (over = {}) => ({
    configurationIdentity: 'stable-v1',
    customApis: [{ uniqueName: 'contoso_Calc', requestParameters: [{ uniqueName: 'A', type: 'String' }] }],
    environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', value: 'x' }],
    // A rule key may itself end in what reads like an id: the whole text names it first.
    duplicateDetectionRules: [{ key: `odd@${id}`, name: 'Odd', entity: 'contact', conditions: [{ key: 'e', column: 'emailaddress1', match: 'exact' }] },
      { key: 'Email rule', name: 'Same email', entity: 'contact', conditions: [{ key: 'e', column: 'emailaddress1', match: 'exact' }] }],
    ...over,
  });
  const ok = authorizationKeys(['--authorize', `adopt:customApi:CONTOSO_CALC@${ID}+3F2A9C0D1E2B4A59`, '--authorize', `adopt:customApiRequestParameter:contoso_calc/request%3AA@${ID}`,
    '--authorize', `adopt:environmentVariable:contoso_apibase@${ID}`,
    '--authorize', `adopt:duplicateRule:odd@${id}`, '--authorize', 'adopt:customApi:contoso_calc'], spec());
  assert.strictEqual(ok.error, null);
  // The id and digest in lower case, after the key in the stop's own spelling. The two meanings are typed apart: an
  // `@<row id>` approval as adopt-row:, which no plain approval reads as, and the plain form (`odd@<id>` is a declared
  // rule's whole key) as adopt:, exactly as before.
  assert.deepStrictEqual([...ok.configurationApprovals].sort(), [
    `adopt-row:customApi:contoso_calc@${id}+3f2a9c0d1e2b4a59`, `adopt-row:customApiRequestParameter:contoso_calc/request%3Aa@${id}`,
    `adopt-row:environmentVariable:contoso_apibase@${id}`,
    'adopt:customApi:contoso_calc', `adopt:duplicateRule:odd@${id}`,
  ]);
  for (const [key, over, why] of [
    [`adopt:customApi:contoso_Other@${id}`, {}, /names a configuration item the spec does not declare/],
    [`adopt:customApiRequestParameter:contoso_calc/request%3Ab@${id}`, {}, /names a configuration item the spec does not declare/],
    // Not an id, or a digest on a child or of another length: the text is read whole, as before, and names nothing.
    ['adopt:customApi:contoso_calc@not-an-id', {}, /names a configuration item the spec does not declare/],
    [`adopt:customApi:contoso_calc@${id}+3f2a`, {}, /names a configuration item the spec does not declare/],
    [`adopt:customApiRequestParameter:contoso_calc/request%3Aa@${id}+3f2a9c0d1e2b4a59`, {}, /names a configuration item the spec does not declare/],
    [`adopt:customApiRequestParameter:contoso_calc@${id}`, {}, /is not adopt:<kind>:<declared key> or adopt:<child kind>/],
    [`adopt:customApi:contoso_Calc@${id}`, { configurationIdentity: undefined }, /does not set configurationIdentity "stable-v1", so there is no such row to bind/],
    // A duplicate rule or condition is never adopted: an `@<id>` ending is part of its key, exactly as in 2.24.0.
    [`adopt:duplicateRuleCondition:Email%20rule/e@${id}`, {}, /names a configuration item the spec does not declare/],
    [`adopt:duplicateRule:Email rule@${id}`, {}, /names a configuration item the spec does not declare/],
    // Both readings name a declared item (`contoso_calc` as well as `contoso_calc@<id>`, a key no valid App Spec has but
    // the parser does not assume so), or a declared child: refused, never read either way.
    [`adopt:customApi:contoso_calc@${id}`, { customApis: [{ uniqueName: 'contoso_Calc' }, { uniqueName: `contoso_calc@${id}` }] }, /reads both as the approval of one declared configuration item and, ending @<row id>, as the adoption of another's namesake/],
    [`adopt:customApiRequestParameter:contoso_calc/request%3AA@${id}`, { customApis: [{ uniqueName: 'contoso_Calc', requestParameters: [{ uniqueName: 'A' }, { uniqueName: `A@${id}` }] }] }, /reads both as the approval/],
  ]) {
    const r = authorizationKeys(['--authorize', key], spec(over));
    assert.match(r.error || '', why, key);
    assert.strictEqual(r.configurationApprovals.size, 0, key);
  }
  // A rule or condition whose own key ends in what reads like `@<id>`, beside one named by the text before it: the token
  // is the plain approval of the whole key, as in 2.24.0, never refused and never an adoption.
  const rules = { duplicateDetectionRules: [{ key: 'odd', name: 'Odd 2', entity: 'contact', conditions: [{ key: 'e', column: 'emailaddress1', match: 'exact' }, { key: `e@${id}`, column: 'lastname', match: 'exact' }] },
    { key: `odd@${id}`, name: 'Odd', entity: 'contact', conditions: [] }] };
  const plain = authorizationKeys(['--authorize', `adopt:duplicateRule:odd@${id}`, '--authorize', `adopt:duplicateRuleCondition:odd/e@${id}`], spec(rules));
  assert.strictEqual(plain.error, null);
  assert.deepStrictEqual([...plain.configurationApprovals].sort(), [`adopt:duplicateRule:odd@${id}`, `adopt:duplicateRuleCondition:odd/e%40${id}`]);
});

test('--authorize adopt:/overwrite: approve exactly the declared view or chart they name, in separate sets, under its family', () => {
  const { authorizationKeys } = require(path.join(__dirname, '..', 'build-model-app.js'));
  const spec = {
    entities: [{ schemaName: 'new_Ticket', columns: [{ schemaName: 'new_Kind', type: 'Choice', options: ['A', 'B'] }] }],
    views: [{ entity: 'new_Ticket', name: 'Open / Mine', reconcile: 'declared', columns: ['new_name'] }, { entity: 'new_ticket', name: 'Legacy', columns: ['new_name'] }],
    charts: [{ entity: 'new_ticket', name: 'By Kind', chartType: 'Pie', groupBy: 'new_kind', reconcile: 'declared' }],
  };
  // The untyped form still names a single declared view or chart.
  const ok = authorizationKeys(['--authorize', 'adopt:NEW_TICKET/Open / Mine', '--authorize=overwrite:new_ticket/By Kind'], spec);
  assert.strictEqual(ok.error, null);
  assert.deepStrictEqual([...ok.adopt], ['view:new_ticket/Open / Mine']);
  assert.deepStrictEqual([...ok.overwrite], ['chart:new_ticket/By Kind']);
  assert.deepStrictEqual([...ok.keys], [], 'an artifact approval is not a schema consent');
  const typed = authorizationKeys(['--authorize', 'overwrite:view:NEW_TICKET/Open / Mine', '--authorize', 'adopt:chart:new_ticket/By Kind'], spec);
  assert.strictEqual(typed.error, null);
  assert.deepStrictEqual([...typed.overwrite], ['view:new_ticket/Open / Mine']);
  assert.deepStrictEqual([...typed.adopt], ['chart:new_ticket/By Kind']);
  for (const key of ['adopt:new_ticket/Legacy', 'overwrite:new_ticket/by kind', 'adopt:new_ticket/Missing', 'adopt:chart:new_ticket/Open / Mine', 'overwrite:view:new_ticket/By Kind', 'adopt:view:new_ticket/open / mine']) {
    const r = authorizationKeys(['--authorize', key], spec);
    assert.match(r.error, /approves an artifact the spec does not declare/, key);
    assert.strictEqual(r.adopt.size + r.overwrite.size, 0, key);
  }
});

test('--authorize: an untyped key that could name a view and a chart, or two names differing in case, is refused with the typed keys', () => {
  const { authorizationKeys } = require(path.join(__dirname, '..', 'build-model-app.js'));
  const spec = {
    entities: [{ schemaName: 'new_Ticket', columns: [{ schemaName: 'new_Kind', type: 'Choice', options: ['A', 'B'] }] }],
    views: [{ entity: 'new_ticket', name: 'By Kind', reconcile: 'declared', columns: ['new_name'] }, { entity: 'new_ticket', name: 'Mine', reconcile: 'declared', columns: ['new_name'] }, { entity: 'new_ticket', name: 'MINE', reconcile: 'declared', columns: ['new_name'] }],
    charts: [{ entity: 'new_ticket', name: 'By Kind', chartType: 'Pie', groupBy: 'new_kind', reconcile: 'declared' }],
  };
  for (const [key, typedKeys] of [
    ['adopt:new_ticket/By Kind', ['adopt:view:new_ticket/By Kind', 'adopt:chart:new_ticket/By Kind']],
    ['overwrite:new_ticket/By Kind', ['overwrite:view:new_ticket/By Kind', 'overwrite:chart:new_ticket/By Kind']],
    ['overwrite:new_ticket/Mine', ['overwrite:view:new_ticket/Mine', 'overwrite:view:new_ticket/MINE']],
  ]) {
    const r = authorizationKeys(['--authorize', key], spec);
    assert.match(r.error, /could approve more than one declared artifact/, key);
    for (const t of typedKeys) assert.ok(r.error.includes(t), `${key} names ${t}: ${r.error}`);
    assert.strictEqual(r.adopt.size + r.overwrite.size, 0, key);
  }
  const view = authorizationKeys(['--authorize', 'adopt:view:new_ticket/By Kind', '--authorize', 'overwrite:view:new_ticket/Mine'], spec);
  assert.strictEqual(view.error, null);
  assert.deepStrictEqual([...view.adopt], ['view:new_ticket/By Kind']);
  assert.deepStrictEqual([...view.overwrite], ['view:new_ticket/Mine']);
  const chart = authorizationKeys(['--authorize', 'overwrite:chart:new_ticket/By Kind'], spec);
  assert.strictEqual(chart.error, null);
  assert.deepStrictEqual([...chart.overwrite], ['chart:new_ticket/By Kind']);
});

test('a printed --authorize approval reaches the CLI parser as ONE argument and names exactly the key it was printed for', () => {
  const { shellTokens } = require('./helpers/shell-tokens.js');
  const { authorizationKeys } = require(path.join(__dirname, '..', 'build-model-app.js'));
  const { authorizeFlag } = require(path.join(__dirname, '..', 'lib', 'cli-failure.js'));
  const spec = {
    entities: [{ schemaName: 'new_Ticket', columns: [{ schemaName: 'new_Kind', type: 'Choice', options: ['A', 'B'] }] }],
    views: [{ entity: 'new_ticket', name: 'Declared Items', reconcile: 'declared', columns: ['new_name'] }, { entity: 'new_ticket', name: 'Plain', reconcile: 'declared', columns: ['new_name'] }],
    charts: [{ entity: 'new_ticket', name: 'By Kind', chartType: 'Pie', groupBy: 'new_kind', reconcile: 'declared' }],
  };
  for (const [key, set, member] of [
    ['adopt:view:new_ticket/Declared Items', 'adopt', 'view:new_ticket/Declared Items'],
    ['overwrite:chart:new_ticket/By Kind', 'overwrite', 'chart:new_ticket/By Kind'],
    ['adopt:view:new_ticket/Plain', 'adopt', 'view:new_ticket/Plain'],
  ]) {
    const printed = `run the build again with ${authorizeFlag(key)}`;
    const tokens = shellTokens(printed.slice(printed.indexOf('--authorize')));
    assert.deepStrictEqual(tokens, ['--authorize', key], `${printed}: one argument after the flag`);
    const r = authorizationKeys(tokens, spec);
    assert.strictEqual(r.error, null, `${printed}: ${r.error}`);
    assert.deepStrictEqual([...r[set]], [member], printed);
  }
  // What the old, unquoted text became after the shell split it: the parser refused it.
  assert.ok(authorizationKeys(shellTokens('--authorize adopt:view:new_ticket/Declared Items'), spec).error);
  // A plain key is printed exactly as before.
  assert.strictEqual(authorizeFlag('adopt:dashboard:ops'), '--authorize adopt:dashboard:ops');
  assert.strictEqual(authorizeFlag('adopt:view:contoso_item/Items'), '--authorize adopt:view:contoso_item/Items');
});

// Which spelling a printed approval gets: bare when plain, double-quoted when only white space or ordinary punctuation needs quoting, and the single-quoted spelling
// every shell reads literally for `$`, a backtick, `\` and `!`. A key no spelling is proven for (a `"`, an apostrophe together with one of those, a control character)
// gets none: the exact key as a JSON string, to pass as ONE argument, and never a claim that no spelling exists.
test('authorizeFlag prints a spelling only when every shell passes it on unchanged, and otherwise gives the exact key', () => {
  const { authorizeFlag } = require(path.join(__dirname, '..', 'lib', 'cli-failure.js'));
  const { authorizationKeys } = require(path.join(__dirname, '..', 'build-model-app.js'));
  assert.strictEqual(authorizeFlag('adopt:view:t/Items'), '--authorize adopt:view:t/Items');
  for (const name of ['Declared Items', 'Item (open) & more', 'a|b #c', 'caf\u00E9 page', 'It\'s; mine', 'a\tb', 'it\u2019s']) {
    assert.strictEqual(authorizeFlag(`adopt:view:t/${name}`), `--authorize "adopt:view:t/${name}"`, name);
  }
  for (const name of ['cost $5', 'a`b', 'C:\\x y', 'Wow!', '\u201Cq\u201D']) {
    assert.strictEqual(authorizeFlag(`adopt:view:t/${name}`), `--authorize 'adopt:view:t/${name}'`, name);
  }
  for (const name of ['say "hi"', 'n" end', 'a" b"c', 'it\'s $5', 'it\'s `x`', 'it\'s\\x', 'Wow it\'s!', 'it\u2019s $5', 'say \\', 'a\u0001b', 'a\u000Bb', 'a\fb']) {
    const key = `adopt:view:t/${name}`;
    const hard = authorizeFlag(key);
    assert.ok(hard.startsWith('--authorize <approval> '), hard);
    assert.ok(hard.includes(JSON.stringify(key)), `the exact key is printed as a JSON string: ${hard}`);
    assert.ok(/ONE --authorize argument/.test(hard), hard);
    assert.ok(!/no way of writing|no spelling|rename|cannot be given/.test(hard), `a key the parser accepts is neither refused nor renamed: ${hard}`);
    assert.strictEqual(authorizationKeys(['--authorize', key], { entities: [{ schemaName: 't' }], views: [{ entity: 't', name, reconcile: 'declared', columns: ['x'] }] }).error, null, 'the parser accepts it');
  }
  // A line break is the one thing the approval parser's patterns refuse in a name, and NUL, which no command-line argument can carry, it refuses by name:
  // only those keys are said to be impossible to give.
  for (const name of ['a\nb', 'a\rb', 'a\u2028b']) {
    const hard = authorizeFlag(`adopt:view:t/${name}`);
    assert.ok(hard.startsWith('--authorize <approval> ') && /line break/.test(hard) && /cannot be given/.test(hard), hard);
    assert.ok(authorizationKeys(['--authorize', `adopt:view:t/${name}`], { entities: [{ schemaName: 't' }], views: [{ entity: 't', name, reconcile: 'declared', columns: ['x'] }] }).error, 'the parser refuses it');
  }
  for (const key of ['adopt:view:t/a\u0000b', 'adopt:chart:t/a\u0000b', 'overwrite:form:t/main/a\u0000b', 'adopt:dashboard:a\u0000b', 'dateTimeBehavior:t.a\u0000b', 'a\u0000b']) {
    const hard = authorizeFlag(key);
    assert.ok(hard.startsWith('--authorize <approval> ') && /NUL character \(U\+0000\)/.test(hard) && /cannot be given/.test(hard) && /rename/.test(hard), hard);
    const refused = authorizationKeys(['--authorize', key], { entities: [{ schemaName: 't' }], views: [{ entity: 't', name: 'a\u0000b', reconcile: 'declared', columns: ['x'] }] });
    assert.match(refused.error, /NUL character \(U\+0000\)/, 'the parser names the unsupported character');
    assert.ok(!refused.error.includes('\u0000'), 'the message shows it escaped');
    assert.strictEqual(authorizationKeys(['--authorize=' + key], { entities: [] }).adopt.size, 0, 'nothing is approved');
  }
  // A tab is accepted and printed double-quoted (a tab inside double quotes reaches every shell unchanged).
  assert.strictEqual(authorizationKeys(['--authorize', 'adopt:view:t/a\tb'], { entities: [{ schemaName: 't' }], views: [{ entity: 't', name: 'a\tb', reconcile: 'declared', columns: ['x'] }] }).error, null);
  // The NUL key does not hide the other approvals given beside it.
  const beside = authorizationKeys(['--authorize', 'adopt:view:t/ok', '--authorize', 'adopt:view:t/a\u0000b'], { entities: [{ schemaName: 't' }], views: [{ entity: 't', name: 'ok', reconcile: 'declared', columns: ['x'] }] });
  assert.deepStrictEqual([...beside.adopt], ['view:t/ok']);
  assert.match(beside.error, /NUL/);
});

// The printed text itself goes through each real shell this machine has, and the arguments it delivers go through the CLI's own parser: the approval a maker
// pastes is exactly the one the build named, for a plain key, white space, an apostrophe with a semicolon, an ampersand, `$`, a backtick, `\` and `!`.
test('the printed --authorize hint, pasted into each real shell, reaches the CLI parser as exactly the key it names', (t) => {
  const { authorizeFlag } = require(path.join(__dirname, '..', 'lib', 'cli-failure.js'));
  const { authorizationKeys } = require(path.join(__dirname, '..', 'build-model-app.js'));
  const { runPrintedFlags, skipWithoutShells } = require('./helpers/printed-flag-shells.js');
  const names = ['Plain', 'Declared Items', 'It\'s; mine', 'a & b', 'cost $5', 'a`b', 'C:\\x y', 'C:\\x y\\z', 'Wow!', 'it\u2019s', 'q\u201Cr\u201D'];
  const spec = {
    entities: [{ schemaName: 'new_Ticket', columns: [] }],
    views: names.map((name) => ({ entity: 'new_ticket', name, reconcile: 'declared', columns: ['new_name'] })),
  };
  const keys = names.map((name) => `adopt:view:new_ticket/${name}`);
  const printed = keys.map((key) => `view new_ticket/x: view-not-adopted — to manage it, run the build again with ${authorizeFlag(key)}`);
  const ran = runPrintedFlags(printed);
  if (skipWithoutShells(t, ran)) return;
  for (const { shell, argv } of ran) {
    for (const [i, key] of keys.entries()) {
      assert.deepStrictEqual(argv[i], ['--authorize', key], `${shell}: ${printed[i]}`);
      const r = authorizationKeys(argv[i], spec);
      assert.strictEqual(r.error, null, `${shell}: ${printed[i]}: ${r.error}`);
      assert.deepStrictEqual([...r.adopt], [`view:new_ticket/${names[i]}`], shell);
    }
  }
});

test('the shell test helper runs the shells that are installed, skips the ones that are not, and reports a skip, not a failure, when none can run', (t) => {
  const { installedShells, runPrintedFlags, skipWithoutShells } = require('./helpers/printed-flag-shells.js');
  const platformShell = process.platform === 'win32' ? 'powershell.exe' : 'sh';
  // The platform's default shell is missing but another one is installed: the others still run, and nothing fails.
  const withoutDefault = installedShells((shell) => shell === 'pwsh');
  assert.ok(!withoutDefault.some((s) => s.shell === platformShell), 'the absent default shell is skipped');
  assert.deepStrictEqual(withoutDefault.map((s) => s.shell), ['pwsh']);
  assert.strictEqual(skipWithoutShells({ skip() { throw new Error('skipped though a shell ran'); } }, withoutDefault), false);
  // No shell at all: nothing is run, and the test is reported as skipped.
  assert.deepStrictEqual(installedShells(() => false), []);
  assert.deepStrictEqual(runPrintedFlags(['--authorize x'], []), []);
  const skipped = [];
  assert.strictEqual(skipWithoutShells({ skip: (why) => skipped.push(why) }, []), true);
  assert.strictEqual(skipped.length, 1);
  assert.match(skipped[0], /no shell/);
});


test('--authorize overwrite:quickfind:<table> approves replacing the local copy of a declared Quick Find view, and nothing else', () => {
  const { authorizationKeys } = require(path.join(__dirname, '..', 'build-model-app.js'));
  const spec = {
    entities: [{ schemaName: 'new_Ticket', quickFind: { findColumns: ['new_name'] } }, { schemaName: 'new_Other' }, { schemaName: 'new_Third', quickFind: { findColumns: ['new_name'] } }],
    views: [{ entity: 'new_ticket', name: 'quickFind', reconcile: 'declared', columns: ['new_name'] }],
  };
  const ok = authorizationKeys(['--authorize', 'overwrite:quickfind:NEW_TICKET'], spec);
  assert.strictEqual(ok.error, null);
  assert.deepStrictEqual([...ok.overwrite], ['quickfind:new_ticket'], 'never the view named quickFind');
  assert.strictEqual(ok.adopt.size, 0);
  // A view named "quickFind" on a table that declares quickFind: the untyped key could mean either.
  const ambiguous = authorizationKeys(['--authorize', 'overwrite:new_ticket/quickFind'], spec);
  assert.match(ambiguous.error, /could approve more than one declared artifact.*overwrite:view:new_ticket\/quickFind or overwrite:quickfind:new_ticket/);
  assert.strictEqual(ambiguous.overwrite.size, 0);
  // Adoption never applies to a Quick Find view, so it names only the declared view.
  const adopt = authorizationKeys(['--authorize', 'adopt:new_ticket/quickFind'], spec);
  assert.strictEqual(adopt.error, null);
  assert.deepStrictEqual([...adopt.adopt], ['view:new_ticket/quickFind']);
  // Where nothing else could be meant, the untyped overwrite:<table>/quickFind still names the Quick Find view, under its family.
  const untypedQuickFind = authorizationKeys(['--authorize', 'overwrite:NEW_THIRD/quickFind'], spec);
  assert.strictEqual(untypedQuickFind.error, null);
  assert.deepStrictEqual([...untypedQuickFind.overwrite], ['quickfind:new_third']);
  assert.match(authorizationKeys(['--authorize', 'overwrite:new_third/quickfind'], spec).error, /use overwrite:quickfind:new_third/);
  for (const [key, why] of [['adopt:quickfind:new_ticket', /takes only overwrite:quickfind:<id>/], ['overwrite:quickfind:new_other', /does not declare/], ['overwrite:quickfind:new_ticket/quickFind', /does not declare/], ['overwrite:new_other/quickFind', /does not declare/]]) {
    const r = authorizationKeys(['--authorize', key], spec);
    assert.match(r.error, why, key);
    assert.strictEqual(r.adopt.size + r.overwrite.size, 0, key);
  }
});

test('--authorize adopt:webresource:/overwrite:webresource: approve exactly the declared web resource they name, apart from views and charts', () => {
  const { authorizationKeys } = require(path.join(__dirname, '..', 'build-model-app.js'));
  const wrs = (r) => [[...(r.webResourceAdopt || [])], [...(r.webResourceOverwrite || [])]];
  // A view keyed contoso_case/Script and a web resource named contoso_case/script: the same text, two different artifacts.
  const spec = {
    entities: [{ schemaName: 'contoso_case', columns: [] }],
    views: [{ entity: 'contoso_case', name: 'Script', reconcile: 'declared', columns: ['contoso_name'] }],
    webResources: [
      { name: 'contoso_case/script', type: 'js', content: 'x', reconcile: 'declared' },
      { name: 'contoso_/scripts/Form.js', type: 'js', content: 'x', reconcile: 'declared' },
      { name: 'contoso_banner', type: 'html', content: 'x', reconcile: 'declared' },
      { name: 'contoso_/Legacy.js', type: 'js', content: 'x' },
      { name: 'contoso_/dup.js', type: 'js', content: 'x', reconcile: 'declared' },
      { name: 'contoso_/DUP.js', type: 'js', content: 'x', reconcile: 'declared' },
    ],
  };
  const ok = authorizationKeys(['--authorize', 'adopt:webresource:CONTOSO_/scripts/form.js', '--authorize=overwrite:webresource:contoso_banner', '--authorize', 'adopt:contoso_case/Script'], spec);
  assert.strictEqual(ok.error, null);
  assert.deepStrictEqual(wrs(ok), [['contoso_/scripts/form.js'], ['contoso_banner']], 'a web resource is named in any case and kept lower-cased');
  assert.deepStrictEqual([...ok.adopt], ['view:contoso_case/Script'], 'the view key stays the view\'s, even though a web resource has that name in another case');
  assert.strictEqual(ok.overwrite.size, 0);
  const view = authorizationKeys(['--authorize', 'adopt:contoso_case/script'], spec);
  assert.match(view.error, /approves an artifact the spec does not declare.*use adopt:webresource:contoso_case\/script for the declared web resource of that name/, 'an untyped key never approves a web resource');
  assert.deepStrictEqual(wrs(view), [[], []]);
  for (const [key, why] of [
    ['overwrite:contoso_/scripts/Form.js', /use overwrite:webresource:contoso_\/scripts\/Form\.js for the declared web resource of that name/],
    ['adopt:contoso_banner', /use adopt:webresource:contoso_banner for the declared web resource of that name/],
    ['adopt:webresource:contoso_/Legacy.js', /approves a web resource the spec does not declare with reconcile: "declared" \(contoso_\/legacy\.js\)/],
    ['adopt:webresource:contoso_/missing.js', /approves a web resource the spec does not declare/],
    ['overwrite:webresource:contoso_/Dup.js', /names 2 declared web resources that differ only in case/],
  ]) {
    const r = authorizationKeys(['--authorize', key], spec);
    assert.match(r.error, why, key);
    assert.strictEqual(r.adopt.size + r.overwrite.size, 0, key);
    assert.deepStrictEqual(wrs(r), [[], []], key);
  }
});

test('--authorize: the web resource approvals reach the engine in their own sets, and a build without them hands it none', async () => {
  const { sdk } = mockSdk();
  const runOpts = [];
  const adopt = new Set(['contoso_/scripts/form.js']);
  const overwrite = new Set(['contoso_banner']);
  await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, authorizedWebResourceAdoption: adopt, authorizedWebResourceOverwrite: overwrite }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => quietState, runBuild: successfulRunBuild(runOpts) });
  assert.strictEqual(runOpts[0].authorizedWebResourceAdoption, adopt);
  assert.strictEqual(runOpts[0].authorizedWebResourceOverwrite, overwrite);
  assert.strictEqual(runOpts[0].authorizedAdoption, undefined);
  await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => quietState, runBuild: successfulRunBuild(runOpts) });
  assert.ok(!('authorizedWebResourceAdoption' in runOpts[1]) && !('authorizedWebResourceOverwrite' in runOpts[1]));
});

// A spec that declares configuration items (environment variables, connection references) next to a table with a consent field.
const configurationConsentSpec = {
  ...consentSpec,
  environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string' }],
  connectionReferences: [{ logicalName: 'contoso_sp', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline' }],
};

test('--authorize: configuration tokens <kind>:<declared key>:<field> are claimed first; other tokens are read as before in a mixed list', () => {
  const { authorizationKeys } = require(path.join(__dirname, '..', 'build-model-app.js'));
  const ok = authorizationKeys(['--authorize', 'connectionReference:contoso_sp:connectionId', '--authorize=environmentVariableValue:contoso_ApiBase:value', '--authorize', 'isSecured:new_ticket.new_salary'], configurationConsentSpec);
  assert.strictEqual(ok.error, null);
  assert.deepStrictEqual([...ok.keys].sort(), ['connectionReference:contoso_sp:connectionId', 'environmentVariableValue:contoso_apibase:value', 'isSecured:new_ticket.new_salary']);
  assert.strictEqual(ok.adopt.size + ok.overwrite.size, 0);
  for (const [key, why] of [
    ['connectionReference:contoso_nope:connectionId', /'connectionReference:contoso_nope:connectionId' names a configuration item the spec does not declare/],
    ['environmentVariableValue:contoso_ApiBase:bogus', /'environmentVariableValue:contoso_ApiBase:bogus' is not <kind>:<declared key>:<field> for a field a configuration change can consent to/],
  ]) {
    const r = authorizationKeys(['--authorize', key, '--authorize', 'tableFlags:new_ticket'], configurationConsentSpec);
    assert.match(r.error, why, key);
    assert.deepStrictEqual([...r.keys], ['tableFlags:new_ticket'], `${key}: the other token is still read`);
  }
  // A spec that declares no configuration item: an old token reads exactly as before, and a configuration token names nothing.
  assert.deepStrictEqual([...authorizationKeys(['--authorize', 'tableFlags:new_ticket'], consentSpec).keys], ['tableFlags:new_ticket']);
  assert.match(authorizationKeys(['--authorize', 'connectionReference:contoso_sp:connectionId'], consentSpec).error, /names a configuration item the spec does not declare/);
});

test('--deployment-settings: an unreadable file, bad JSON or a bad entry stops the build before anything runs, and nothing from the file is printed', async () => {
  const { loadCli } = require('./helpers/cli-harness.js');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'deployment-settings-'));
  const SECRET = 'S3cr3t-Planted-In-The-File-77';
  try {
    const specPath = path.join(dir, 'app-spec.json');
    fs.writeFileSync(specPath, JSON.stringify({
      ...desk,
      environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string' }],
      connectionReferences: [{ logicalName: 'contoso_sp', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline' }],
    }), 'utf8');
    fs.writeFileSync(path.join(dir, 'badjson.json'), `{ "EnvironmentVariables": [ { "SchemaName": "contoso_ApiBase", "Value": "${SECRET}" ,, ] }`, 'utf8');
    fs.writeFileSync(path.join(dir, 'badentry.json'), JSON.stringify({ ConnectionReferences: [{ LogicalName: 'contoso_sp', ConnectionId: SECRET, ConnectorId: '/providers/Microsoft.PowerApps/apis/shared_office365' }] }), 'utf8');
    for (const [file, why] of [
      ['nope.json', /✗ --deployment-settings: cannot read .*nope\.json \(ENOENT\)/],
      ['badjson.json', /✗ --deployment-settings: .*badjson\.json is not valid JSON/],
      ['badentry.json', /✗ --deployment-settings: .*\(contoso_sp\) ConnectorId does not match/],
    ]) {
      const reached = [];
      const cli = loadCli(path.join(__dirname, '..', 'build-model-app.js'), {
        argv: ['--env', 'https://contoso.crm.dynamics.com', '--spec', `@${specPath}`, '--apply', '--deployment-settings', path.join(dir, file)],
        env: { PATH: path.dirname(process.execPath), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
        requires: { './lib/maker-sdk.js': { createMakerSdk: () => { reached.push('sdk'); return {}; }, createNodeWorkspaceStorage: () => { reached.push('workspace'); return {}; } } },
      });
      await assert.rejects(cli.main(), (e) => e.exitCode === 1, file);
      assert.match(cli.stderrText(), why, file);
      assert.ok(!`${cli.stdoutText()}${cli.stderrText()}`.includes(SECRET), `${file}: nothing from the file is printed`);
      assert.deepStrictEqual(reached, [], file);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('--deployment-settings without a value is refused by the flag contract before anything runs', async () => {
  const { loadCli } = require('./helpers/cli-harness.js');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'deployment-settings-'));
  try {
    const specPath = path.join(dir, 'app-spec.json');
    fs.writeFileSync(specPath, JSON.stringify(desk), 'utf8');
    const reached = [];
    const cli = loadCli(path.join(__dirname, '..', 'build-model-app.js'), {
      argv: ['--env', 'https://contoso.crm.dynamics.com', '--spec', `@${specPath}`, '--apply', '--deployment-settings'],
      env: { PATH: path.dirname(process.execPath), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
      requires: { './lib/maker-sdk.js': { createMakerSdk: () => { reached.push('sdk'); return {}; }, createNodeWorkspaceStorage: () => { reached.push('workspace'); return {}; } } },
    });
    await assert.rejects(cli.main(), (e) => e.exitCode === 1);
    assert.match(cli.stderrText(), /deployment-settings/);
    assert.deepStrictEqual(reached, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('--authorize: a key the spec does not declare is refused before anything runs', async () => {
  const { loadCli } = require('./helpers/cli-harness.js');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'authorize-'));
  try {
    const specPath = path.join(dir, 'app-spec.json');
    fs.writeFileSync(specPath, JSON.stringify(desk), 'utf8');
    const reached = [];
    const cli = loadCli(path.join(__dirname, '..', 'build-model-app.js'), {
      argv: ['--env', 'https://contoso.crm.dynamics.com', '--spec', `@${specPath}`, '--apply', '--authorize', 'isSecured:new_ticket.new_priority'],
      env: { PATH: path.dirname(process.execPath), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
      requires: { './lib/maker-sdk.js': { createMakerSdk: () => { reached.push('sdk'); return {}; }, createNodeWorkspaceStorage: () => { reached.push('workspace'); return {}; } } },
    });
    await assert.rejects(cli.main(), (e) => e.exitCode === 1);
    assert.match(cli.stderrText(), /--authorize: 'isSecured:new_ticket\.new_priority' consents to a change the spec does not declare/);
    assert.deepStrictEqual(reached, []);
    assert.strictEqual(fs.existsSync(path.join(dir, '.maker-workspace')), false, 'refused before the workspace is made');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('--authorize: the consented keys reach the engine, and a build without them hands it none', async () => {
  const { sdk } = mockSdk();
  const runOpts = [];
  const keys = new Set(['isSecured:new_ticket.new_salary']);
  await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, authorizedDestructive: keys }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => quietState, runBuild: successfulRunBuild(runOpts) });
  assert.strictEqual(runOpts[0].authorizedDestructive, keys);
  await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => quietState, runBuild: successfulRunBuild(runOpts) });
  assert.strictEqual(runOpts[1].authorizedDestructive, undefined, '--allow-destructive is not consent to a schema change');
});

test('create port: the engine gets the pass-through create port, or the one the caller hands in', async () => {
  const { sdk } = mockSdk();
  const runOpts = [];
  await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => quietState, runBuild: successfulRunBuild(runOpts) });
  const port = runOpts[0].creates;
  assert.strictEqual(typeof (port && port.run), 'function', 'a field security profile has a port to be created through');
  const calls = [];
  const answer = await port.run({ kind: 'fieldSecurityProfile', key: 'hr', identity: { name: 'HR' }, childKeys: ['new_ticket.new_salary'] }, async (ids) => { calls.push(ids); return 'sent'; });
  assert.deepStrictEqual(calls, [{ id: answer.id, childIds: answer.childIds }], 'the create runs once, with the ids the port minted');
  assert.deepStrictEqual([answer.outcome, answer.result, Object.keys(answer.childIds)], ['created', 'sent', ['new_ticket.new_salary']]);
  const own = { run: async () => ({ outcome: 'unknown' }) };
  await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => quietState, runBuild: successfulRunBuild(runOpts), creates: own });
  assert.strictEqual(runOpts[1].creates, own);
});

test('destructive gate: prune:false form removal is not refused and reaches runBuild', async () => {
  const { sdk } = mockSdk();
  const def = Object.assign(formOf(['new_name']), { __explicitLayout: true, __prune: false, __primaryField: 'new_name' });
  const deployedForm = formOf(['new_name', 'new_priority']);
  const state = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm, def }], sitemap: null };
  const runOpts = [];
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => state, runBuild: successfulRunBuild(runOpts) });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(runOpts.length, 1, 'runBuild was reached');
});

test('destructive gate: refusal writes the approval record without changing the refusal message', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('refusal-record');
  try {
    const def = Object.assign(formOf(['new_name']), { __explicitLayout: true, __primaryField: 'new_name' });
    const deployedForm = formOf(['new_name', 'new_priority']);
    const state = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm, def }], sitemap: { deployedTargets: ['entity:new_customer', 'entity:new_ticket'], wantTargets: ['entity:new_customer'] } };
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, workspaceDir }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => state, runBuild: successfulRunBuild() });
    assert.strictEqual(r.ok, false);
    assert.ok(r.errors.some((e) => e.includes('refusing 2 destructive operation(s) without --allow-destructive:\n  • form "Ticket" (new_ticket) — removes field(s): new_priority\n  • app sitemap — drops navigation target(s): entity:new_ticket')), 'refusal text stays the maker-facing list');
    const record = readApprovalRecord(workspaceDir);
    assert.strictEqual(record.schemaVersion, 1);
    assert.deepStrictEqual(record.formRemovals, { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } });
    assert.deepStrictEqual(record.sitemapRemovals, ['entity:new_ticket']);
    assert.match(record.generatedAt, /^\d{4}-\d{2}-\d{2}T/);
    // The run id makes two builds' records differ even when they list the same removals in the same
    // millisecond, which is what lets a build tell its own record from another's by content.
    assert.match(record.runId, /^[0-9a-f-]{36}$/);
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: approved unchanged removals proceed with an authorized map and consume the record', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('approved-unchanged');
  try {
    writeApprovalRecord(workspaceDir, { schemaVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', formRemovals: { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } }, sitemapRemovals: [] });
    const def = Object.assign(formOf(['new_name']), { __explicitLayout: true, __primaryField: 'new_name' });
    const deployedForm = formOf(['new_name', 'new_priority']);
    const state = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm, def }], sitemap: null };
    const runOpts = [];
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => state, runBuild: successfulRunBuild(runOpts) });
    assert.strictEqual(r.ok, true);
    assert.ok(runOpts[0].authorizedFormRemovals instanceof Map, 'authorized removals are passed to the engine');
    assert.deepStrictEqual([...runOpts[0].authorizedFormRemovals.get('form-1')], ['new_priority']);
    assert.strictEqual(fs.existsSync(approvalRecordPath(workspaceDir)), false, 'record consumed only after success');
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: a newly discovered field removal after approval halts and refreshes the record', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('new-field');
  try {
    writeApprovalRecord(workspaceDir, { schemaVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', formRemovals: { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } }, sitemapRemovals: [] });
    const def = Object.assign(formOf(['new_name']), { __explicitLayout: true, __primaryField: 'new_name' });
    const deployedForm = formOf(['new_name', 'new_priority', 'new_newmakerfield']);
    const state = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm, def }], sitemap: null };
    let ran = false;
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => state, runBuild: async () => { ran = true; return { ok: true }; } });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(ran, false, 'halted before runBuild');
    assert.ok(r.errors.some((e) => /new_newmakerfield/.test(e) && !/new_priority/.test(e)), 'only the new field is listed');
    assert.deepStrictEqual(readApprovalRecord(workspaceDir).formRemovals['form-1'].fields, ['new_priority', 'new_newmakerfield']);
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: a newly discovered sitemap drop after approval halts and refreshes the record', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('new-sitemap');
  try {
    writeApprovalRecord(workspaceDir, { schemaVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', formRemovals: {}, sitemapRemovals: ['entity:new_ticket'] });
    const state = { collision: { appExists: true, appUnique: 'new_supportdesk' }, forms: [], sitemap: { deployedTargets: ['entity:new_customer', 'entity:new_ticket', 'url:https://contoso.example/help'], wantTargets: ['entity:new_customer'] } };
    let ran = false;
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => state, runBuild: async () => { ran = true; return { ok: true }; } });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(ran, false, 'halted before runBuild');
    assert.ok(r.errors.some((e) => /url:https:\/\/contoso\.example\/help/.test(e) && !/entity:new_ticket/.test(e)), 'only the new sitemap drop is listed');
    assert.deepStrictEqual(readApprovalRecord(workspaceDir).sitemapRemovals, ['entity:new_ticket', 'url:https://contoso.example/help']);
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: an unreadable approval record fails closed', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('bad-record');
  try {
    fs.writeFileSync(approvalRecordPath(workspaceDir), '{not json', 'utf8');
    const def = Object.assign(formOf(['new_name']), { __explicitLayout: true, __primaryField: 'new_name' });
    const state = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm: formOf(['new_name', 'new_priority']), def }], sitemap: null };
    let ran = false;
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => state, runBuild: async () => { ran = true; return { ok: true }; } });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(ran, false, 'halted before runBuild');
    assert.ok(r.errors.some((e) => /destructive-approval\.json/.test(e) && /delete it|re-run without --allow-destructive/.test(e)));
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: --allow-destructive without a record proceeds but still fences this run', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('no-record');
  try {
    const def = Object.assign(formOf(['new_name']), { __explicitLayout: true, __primaryField: 'new_name' });
    const deployedForm = formOf(['new_name', 'new_priority']);
    const state = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm, def }], sitemap: null };
    const runOpts = [];
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => state, runBuild: successfulRunBuild(runOpts) });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual([...runOpts[0].authorizedFormRemovals.get('form-1')], ['new_priority']);
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: a successful apply that kept an unauthorized field preserves a prior approval record', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('kept-field-prior-record');
  try {
    writeApprovalRecord(workspaceDir, { schemaVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', formRemovals: { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } }, sitemapRemovals: [] });
    const def = Object.assign(formOf(['new_name']), { __explicitLayout: true, __primaryField: 'new_name' });
    const approvedState = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm: formOf(['new_name', 'new_priority']), def }], sitemap: null };
    const logs = [];
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, {
      sdk,
      provisionSdk: sdk,
      discoverOpDiffState: async () => approvedState,
      log: (m) => logs.push(m),
      runBuild: async () => ({ ok: true, created: {}, skipped: { layout: [], unauthorizedRemovals: [{ formId: 'form-1', form: 'Ticket', field: 'new_midrun' }] } }),
    });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(readApprovalRecord(workspaceDir).formRemovals, { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } });
    assert.ok(logs.some((l) => /new_midrun/.test(l) && /next run will ask/.test(l)), 'log names the kept field and next review');

    const laterState = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm: formOf(['new_name', 'new_priority', 'new_midrun']), def }], sitemap: null };
    let ran = false;
    const rerun = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => laterState, runBuild: async () => { ran = true; return { ok: true }; } });
    assert.strictEqual(rerun.ok, false);
    assert.strictEqual(ran, false, 'next run halts before writes');
    assert.ok(rerun.errors.some((e) => /new_midrun/.test(e) && !/new_priority/.test(e)), 'only the kept field is newly listed');
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: a successful blanket apply that kept an unauthorized field creates an approval record', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('kept-field-blanket');
  try {
    const def = Object.assign(formOf(['new_name']), { __explicitLayout: true, __primaryField: 'new_name' });
    const approvedState = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm: formOf(['new_name', 'new_priority']), def }], sitemap: null };
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, {
      sdk,
      provisionSdk: sdk,
      discoverOpDiffState: async () => approvedState,
      runBuild: async () => ({ ok: true, created: {}, skipped: { layout: [], unauthorizedRemovals: [{ formId: 'form-1', form: 'Ticket', field: 'new_midrun' }] } }),
    });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(readApprovalRecord(workspaceDir).formRemovals, { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } });

    const laterState = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm: formOf(['new_name', 'new_priority', 'new_midrun']), def }], sitemap: null };
    let ran = false;
    const rerun = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => laterState, runBuild: async () => { ran = true; return { ok: true }; } });
    assert.strictEqual(rerun.ok, false);
    assert.strictEqual(ran, false, 'next run halts before writes');
    assert.ok(rerun.errors.some((e) => /new_midrun/.test(e) && !/new_priority/.test(e)), 'the kept field is shown before it can be removed');
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: a failed blanket apply leaves the gate-time approval record for the next run', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('failed-blanket-record');
  try {
    const def = Object.assign(formOf(['new_name']), { __explicitLayout: true, __primaryField: 'new_name' });
    const approvedState = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm: formOf(['new_name', 'new_priority']), def }], sitemap: null };
    await assert.rejects(buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, {
      sdk,
      provisionSdk: sdk,
      discoverOpDiffState: async () => approvedState,
      runBuild: async () => { throw new Error('forms failed after keeping new_midrun'); },
    }), /forms failed/);
    assert.deepStrictEqual(readApprovalRecord(workspaceDir).formRemovals, { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } });

    const laterState = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm: formOf(['new_name', 'new_priority', 'new_midrun']), def }], sitemap: null };
    let ran = false;
    const rerun = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => laterState, runBuild: async () => { ran = true; return { ok: true }; } });
    assert.strictEqual(rerun.ok, false);
    assert.strictEqual(ran, false, 'next run halts before writes');
    assert.ok(rerun.errors.some((e) => /new_midrun/.test(e) && !/new_priority/.test(e)), 'newly live field is shown before it can be removed');
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: retry keeps the same gate-time form fence when a later form id appears', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('retry-new-form-id');
  try {
    const def = Object.assign(formOf(['new_name']), { __explicitLayout: true, __primaryField: 'new_name' });
    const state = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm: formOf(['new_name', 'new_priority']), def }], sitemap: null };
    let attempts = 0;
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, {
      sdk,
      provisionSdk: sdk,
      discoverOpDiffState: async () => state,
      runBuild: async (spec, runOpts) => {
        attempts += 1;
        assert.ok(runOpts.authorizedFormRemovals instanceof Map, 'the retry receives the gate-time fence');
        assert.deepStrictEqual([...runOpts.authorizedFormRemovals.keys()], ['form-1']);
        if (attempts === 1) {
          const err = new Error('HTTP 503 while publishing after creating a form');
          err.statusCode = 503;
          throw err;
        }
        return { ok: true, created: {}, skipped: { layout: [], unauthorizedRemovals: [{ formId: 'form-2', form: 'Ticket', field: 'new_midretry' }] } };
      },
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(attempts, 2, 'transient retry ran');
    assert.deepStrictEqual(readApprovalRecord(workspaceDir).formRemovals, { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } });
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: a data-stage apply does not consume an approval record', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('partial-keeps-record');
  try {
    writeApprovalRecord(workspaceDir, { schemaVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', formRemovals: { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } }, sitemapRemovals: [] });
    const def = Object.assign(formOf(['new_name']), { __explicitLayout: true, __primaryField: 'new_name' });
    const approvedState = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm: formOf(['new_name', 'new_priority']), def }], sitemap: null };
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir, phases: ['solution', 'data-model', 'sample-data'] }, {
      sdk, provisionSdk: sdk, discoverOpDiffState: async () => approvedState, runBuild: successfulRunBuild(),
    });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(readApprovalRecord(workspaceDir).formRemovals['form-1'].fields, ['new_priority']);

    const laterState = { collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm: formOf(['new_name', 'new_priority', 'new_midrun']), def }], sitemap: null };
    let ran = false;
    const rerun = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => laterState, runBuild: async () => { ran = true; return { ok: true }; } });
    assert.strictEqual(rerun.ok, false);
    assert.strictEqual(ran, false, 'full run halts before writes');
    assert.ok(rerun.errors.some((e) => /new_midrun/.test(e) && !/new_priority/.test(e)), 'new field is still reviewed after the partial run');
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

// --- The record binds the run that showed it, and only that run consumes it ------------------------
const ticketState = (fields, def) => ({ collision: { appExists: false, solutionExists: false }, forms: [{ formId: 'form-1', label: 'form "Ticket" (new_ticket)', deployedForm: formOf(fields), def }], sitemap: null });
const ticketDef = () => Object.assign(formOf(['new_name']), { __explicitLayout: true, __primaryField: 'new_name' });
// Another build's record, as that build would write it, with its own run id.
const OTHER_RECORD = JSON.stringify({ schemaVersion: 1, generatedAt: '2026-01-02T00:00:00.000Z', runId: 'another-build', formRemovals: { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } }, sitemapRemovals: [] }, null, 2) + '\n';
const rawRecord = (dir) => fs.readFileSync(approvalRecordPath(dir), 'utf8');

test('destructive gate: a failed approved apply with nothing to remove still binds the retry to that empty list', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('failed-empty-list');
  try {
    const def = ticketDef();
    await assert.rejects(buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, {
      sdk, provisionSdk: sdk, discoverOpDiffState: async () => ticketState(['new_name'], def),
      runBuild: async () => { throw new Error('app-shell failed after the forms phase kept new_midrun'); },
    }), /app-shell failed/);
    const recorded = readApprovalRecord(workspaceDir);
    assert.deepStrictEqual([recorded.formRemovals, recorded.sitemapRemovals], [{}, []], 'the empty gate-time list is recorded before any write');

    let ran = false;
    const rerun = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, {
      sdk, provisionSdk: sdk, discoverOpDiffState: async () => ticketState(['new_name', 'new_midrun'], def), runBuild: async () => { ran = true; return { ok: true }; },
    });
    assert.strictEqual(rerun.ok, false);
    assert.strictEqual(ran, false, 'the retry halts before writes');
    assert.ok(rerun.errors.some((e) => /new_midrun/.test(e)), 'the field the failed run kept is shown before it can be removed');
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: a successful approved apply with nothing to remove leaves no record behind', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('empty-list-consumed');
  try {
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, {
      sdk, provisionSdk: sdk, discoverOpDiffState: async () => ticketState(['new_name'], ticketDef()), runBuild: successfulRunBuild(),
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(fs.existsSync(approvalRecordPath(workspaceDir)), false);
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: an approved data-stage apply with nothing to remove writes no record', async () => {
  // The data stage runs no prune pass, so it can keep nothing, and an empty record would only make the
  // next full apply ask again about removals nobody was ever shown.
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('data-stage-empty');
  try {
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir, phases: ['solution', 'data-model', 'sample-data'] }, {
      sdk, provisionSdk: sdk, discoverOpDiffState: async () => ticketState(['new_name'], ticketDef()), runBuild: successfulRunBuild(),
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(fs.existsSync(approvalRecordPath(workspaceDir)), false);
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: a successful plain apply consumes the record it started with', async () => {
  // A maker who was refused, then changed the spec so that nothing is removed, rebuilds without
  // --allow-destructive. The old list no longer describes anything, so it goes.
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('plain-consumes-seen');
  try {
    writeApprovalRecord(workspaceDir, { schemaVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', formRemovals: { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } }, sitemapRemovals: [] });
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, workspaceDir }, {
      sdk, provisionSdk: sdk, discoverOpDiffState: async () => ticketState(['new_name'], ticketDef()), runBuild: successfulRunBuild(),
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(fs.existsSync(approvalRecordPath(workspaceDir)), false);
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: a finishing build leaves a record another build wrote while it ran', async () => {
  // Two builds share a workspace. This one started with nothing to remove; meanwhile another build,
  // with an edited spec, refused and recorded its list. Consuming that record would leave the other
  // build's approved re-run bound to nothing.
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('other-build-record');
  try {
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, workspaceDir }, {
      sdk, provisionSdk: sdk, discoverOpDiffState: async () => ticketState(['new_name'], ticketDef()),
      runBuild: async () => { fs.writeFileSync(approvalRecordPath(workspaceDir), OTHER_RECORD, 'utf8'); return { ok: true, created: {}, skipped: { layout: [] } }; },
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(rawRecord(workspaceDir), OTHER_RECORD, "the other build's record is left exactly as written");
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: a finishing build that kept a field does not overwrite a record another build wrote', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('kept-other-record');
  try {
    const logs = [];
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, {
      sdk, provisionSdk: sdk, log: (m) => logs.push(m), discoverOpDiffState: async () => ticketState(['new_name', 'new_priority'], ticketDef()),
      runBuild: async () => {
        fs.writeFileSync(approvalRecordPath(workspaceDir), OTHER_RECORD, 'utf8');
        return { ok: true, created: {}, skipped: { layout: [], unauthorizedRemovals: [{ formId: 'form-1', form: 'Ticket', field: 'new_midrun' }] } };
      },
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(rawRecord(workspaceDir), OTHER_RECORD, "the other build's record is not replaced");
    assert.ok(logs.some((l) => /another build/.test(l)), 'the log says why the record was left alone');
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: an approved build halts before any write when the record changed after it was read', async () => {
  // This build compared its removals with the record it read. If another build replaces that record
  // before this one persists its own, the comparison no longer means anything.
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('record-changed');
  try {
    writeApprovalRecord(workspaceDir, { schemaVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', formRemovals: { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } }, sitemapRemovals: [] });
    let ran = false;
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, {
      sdk, provisionSdk: sdk,
      discoverOpDiffState: async () => { fs.writeFileSync(approvalRecordPath(workspaceDir), OTHER_RECORD, 'utf8'); return ticketState(['new_name', 'new_priority'], ticketDef()); },
      runBuild: async () => { ran = true; return { ok: true }; },
    });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(ran, false, 'nothing is written');
    assert.ok(r.errors.some((e) => /changed while this build was starting/.test(e)), JSON.stringify(r.errors));
    assert.strictEqual(rawRecord(workspaceDir), OTHER_RECORD);
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: a record the build cannot lock is left in place, and an approved build halts', async () => {
  // The record's check and change happen under the workspace lease. A lease another writer holds
  // (the test holds it here) means the record may be changing under this build. The builds borrow a build lease taken
  // before the workspace lease is held: a build that takes its own takes the workspace lease first, at its start.
  const { acquireLease, releaseLease } = require('../lib/apply-snapshot-store.js');
  const { withAppBuildLease } = require('../lib/app-operation-lease.js');
  const { appUniqueName } = require('../lib/sdk-build.js');
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('lease-held');
  try {
    await withAppBuildLease({ workspaceDir, appUniqueName: appUniqueName(desk) }, async (buildLease) => {
      const lease = acquireLease(workspaceDir);
      assert.strictEqual(lease.ok, true);
      try {
        writeApprovalRecord(workspaceDir, { schemaVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', formRemovals: { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } }, sitemapRemovals: [] });
        const before = rawRecord(workspaceDir);
        const logs = [];
        const plain = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, workspaceDir, buildLease }, {
          sdk, provisionSdk: sdk, sleep: async () => {}, log: (m) => logs.push(m), discoverOpDiffState: async () => ticketState(['new_name'], ticketDef()), runBuild: successfulRunBuild(),
        });
        assert.strictEqual(plain.ok, true, 'the build itself still succeeds');
        assert.strictEqual(rawRecord(workspaceDir), before, 'the record is not consumed without the lease');
        assert.ok(logs.some((l) => /could not lock/.test(l)), 'the log says the record was left');

        let ran = false;
        const approved = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir, buildLease }, {
          sdk, provisionSdk: sdk, sleep: async () => {}, discoverOpDiffState: async () => ticketState(['new_name', 'new_priority'], ticketDef()), runBuild: async () => { ran = true; return { ok: true }; },
        });
        assert.strictEqual(approved.ok, false);
        assert.strictEqual(ran, false, 'an approved build does not mutate without recording what it may remove');
        assert.ok(approved.errors.some((e) => /could not lock the workspace/.test(e)), JSON.stringify(approved.errors));
        assert.strictEqual(rawRecord(workspaceDir), before);
      } finally {
        releaseLease(lease);
      }
    });
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

// Fail on one file only, for the duration of `fn`: the build's other reads and writes are real.
async function withFsFault(method, isTarget, code, fn) {
  const original = fs[method];
  fs[method] = function faulty(target, ...rest) {
    if (isTarget(String(target), ...rest)) { const err = new Error(`${code}: injected on ${path.basename(String(target))}`); err.code = code; throw err; }
    return original.call(this, target, ...rest);
  };
  try { return await fn(); } finally { fs[method] = original; }
}
const isApprovalFile = (p) => path.basename(p) === 'destructive-approval.json';

test('destructive gate: a record that cannot be read is never consumed, even when it was unreadable at the start too', async () => {
  // Two unreadable reads say nothing about whether the file is the same one: it may have been replaced
  // in between. Only a record whose bytes this build read and matched is its to consume.
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('unreadable-record');
  try {
    writeApprovalRecord(workspaceDir, { schemaVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', formRemovals: {}, sitemapRemovals: [] });
    const logs = [];
    const r = await withFsFault('readFileSync', isApprovalFile, 'EACCES', () => buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, workspaceDir }, {
      sdk, provisionSdk: sdk, log: (m) => logs.push(m), discoverOpDiffState: async () => ticketState(['new_name'], ticketDef()), runBuild: successfulRunBuild(),
    }));
    assert.strictEqual(r.ok, true, 'a plain build is not stopped by an unreadable record');
    assert.strictEqual(fs.existsSync(approvalRecordPath(workspaceDir)), true, 'the unreadable record is left');
    assert.ok(logs.some((l) => /could not be read/.test(l)), 'the log says why it was left');
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: an approved build halts when the record becomes unreadable before its list is recorded', async () => {
  // Read fine at the start (and compared), unreadable by the time this build would replace it: what is
  // on disk may no longer be what it compared with, and it must not be written over blind.
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('record-turns-unreadable');
  const original = fs.readFileSync;
  let fault = false;
  fs.readFileSync = function faulty(target, ...rest) {
    if (fault && isApprovalFile(String(target))) { const err = new Error('EACCES: injected'); err.code = 'EACCES'; throw err; }
    return original.call(this, target, ...rest);
  };
  try {
    writeApprovalRecord(workspaceDir, { schemaVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', formRemovals: { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } }, sitemapRemovals: [] });
    const before = original.call(fs, approvalRecordPath(workspaceDir), 'utf8');
    let ran = false;
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, {
      sdk, provisionSdk: sdk,
      discoverOpDiffState: async () => { fault = true; return ticketState(['new_name', 'new_priority'], ticketDef()); },
      runBuild: async () => { ran = true; return { ok: true }; },
    });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(ran, false, 'nothing runs unbound');
    assert.ok(r.errors.some((e) => /could not be read while this build was starting/.test(e)), JSON.stringify(r.errors));
    fs.readFileSync = original;
    assert.strictEqual(fs.readFileSync(approvalRecordPath(workspaceDir), 'utf8'), before, 'the record is not written over');
  } finally {
    fs.readFileSync = original;
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: an approved build halts before any write when its list cannot be recorded', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('record-write-fails');
  try {
    let ran = false;
    const r = await withFsFault('renameSync', (from, to) => isApprovalFile(String(to)), 'ENOSPC', () => buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, {
      sdk, provisionSdk: sdk, discoverOpDiffState: async () => ticketState(['new_name', 'new_priority'], ticketDef()), runBuild: async () => { ran = true; return { ok: true }; },
    }));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(ran, false, 'nothing runs unbound');
    assert.ok(r.errors.some((e) => /could not record what this run may remove/.test(e) && /ENOSPC/.test(e)), JSON.stringify(r.errors));
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('destructive gate: --allow-destructive lets the same build proceed', async () => {
  const { sdk, calls } = mockSdk();
  const def = Object.assign(formOf(['new_name']), { __explicitLayout: true, __primaryField: 'new_name' });
  const deployedForm = formOf(['new_name', 'new_priority']);
  const state = { collision: { appExists: false }, forms: [{ label: 'form "Ticket" (new_ticket)', deployedForm, def }], sitemap: null };
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => state });
  assert.notStrictEqual(r.ok, false);
  assert.ok(calls.some((c) => c[0] === 'createSolution'), 'proceeded past the gate into the build');
});

test('destructive gate: build halts on a dropped sitemap target without --allow-destructive', async () => {
  // Integration coverage that the sitemap-removal classifier is wired through buildModelApp (op-diff.test
  // covers the classifier in isolation; this proves the gate actually halts the build).
  const { sdk, calls } = mockSdk();
  const state = { collision: { appExists: true, appUnique: 'new_supportdesk' }, forms: [], sitemap: { deployedTargets: ['entity:new_customer', 'entity:new_ticket'], wantTargets: ['entity:new_customer'] } };
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: false }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => state });
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.some((e) => /allow-destructive/.test(e) && /new_ticket/.test(e)), 'names the dropped nav target');
  assert.ok(!calls.some((c) => c[0] === 'createSolution'), 'halted before any write');
});

test('destructive gate: "exact" Main forms on an existing app halts without --allow-destructive and runs with it', async () => {
  const spec = JSON.parse(JSON.stringify(desk));
  spec.minimumPluginVersion = '2.21.0';
  spec.app.mainForms = { new_ticket: ['Ticket'] };
  spec.app.mainFormsOnUpdate = 'exact';
  const state = { collision: { appExists: true, appUnique: 'new_supportdesk' }, forms: [] };
  const { sdk, calls } = mockSdk();
  const refused = await buildModelApp(spec, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: false }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => state });
  assert.strictEqual(refused.ok, false);
  assert.ok(refused.errors.some((e) => /allow-destructive/.test(e) && /app Main forms of new_ticket — removes other Main forms of new_ticket from the app's membership; no form is deleted/.test(e)), refused.errors.join('\n'));
  assert.ok(!calls.some((c) => c[0] === 'createSolution'), 'halted before any write');
  let engineOpts;
  const allowed = await buildModelApp(spec, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true }, {
    sdk, provisionSdk: sdk, discoverOpDiffState: async () => state,
    runBuild: async (_spec, options) => { engineOpts = options; return { ok: true }; },
  });
  assert.notStrictEqual(allowed.ok, false, (allowed.errors || []).join('\n'));
  assert.strictEqual(engineOpts && engineOpts.allowDestructive, true, 'the engine is told the removal is authorized');
});

test('dry run summary: an exact Main-form removal is counted as one, never as a step that was not probed', async () => {
  const removal = { phase: 'app-shell', label: "app Main forms of new_ticket (exact): removes other Main forms of new_ticket from the app's membership; no form is deleted — needs --allow-destructive",
    op: 'app-main-forms-removal', destructive: true, description: "removes other Main forms of new_ticket from the app's membership; no form is deleted", publication: { kind: 'app', app: 'new_supportdesk' } };
  const summaryOf = async (livePlan, planItems) => {
    const logs = [];
    await buildModelApp(desk, { apply: false, env: 'https://x', profile: 'structural' }, { log: (m) => logs.push(m), runBuild: async () => ({ ok: true, dryRun: true, livePlan, plan: [], planItems }) });
    return logs.find((l) => /dry run —/.test(l));
  };
  const app = { phase: 'app-shell', label: 'app module "Support Desk" + sitemap', state: 'reuse' };
  assert.match(await summaryOf(true, [app, removal]), /0 to create, 1 already present, 1 would take Main forms out of the app \(--allow-destructive\) \(2 steps\)/);
  assert.match(await summaryOf(false, [{ ...app, state: undefined }, removal]), /2 steps, spec-only \(no live probe; --no-live-plan\), 1 would take Main forms out of the app \(--allow-destructive\)\./);
  // A new app loses nothing: listed, but not counted as a removal.
  assert.match(await summaryOf(true, [{ ...app, state: 'create' }, { ...removal, destructive: false }]), /1 to create, 0 already present \(2 steps\)/);
});

test('safety gate is FAIL-CLOSED: a discovery error halts the build (no unauthorized write)', async () => {
  // The core fail-closed invariant (design §11): if preflight discovery throws (transient 429/timeout/
  // auth), we cannot verify the apply is non-destructive, so the build must REFUSE to write rather than
  // swallow the error and proceed — which would silently disable the gate exactly when the env is unhealthy.
  const { sdk, calls } = mockSdk();
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => { throw new Error('429 EntityCustomization lock'); } });
  assert.strictEqual(r.ok, false);
  assert.ok(r.errors.some((e) => /could not run/.test(e) && /allow-destructive/.test(e)), 'explains it could not verify safety and names the escape hatch');
  assert.ok(!calls.some((c) => c[0] === 'createSolution'), 'halted before any write');
});

test('safety gate: --allow-destructive lets a build proceed even when discovery fails', async () => {
  // With destruction already authorized, a discovery failure is moot (the gate would not block anything),
  // so the build proceeds rather than being blocked by an unrelated transient read error.
  const { sdk, calls } = mockSdk();
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true }, { sdk, provisionSdk: sdk, discoverOpDiffState: async () => { throw new Error('429 transient'); } });
  assert.notStrictEqual(r.ok, false, 'not blocked by the discovery failure when already authorized');
  assert.ok(calls.some((c) => c[0] === 'createSolution'), 'proceeded into the build');
});

test('safety gate: an existing approval record plus discovery failure halts even with --allow-destructive', async () => {
  const { sdk } = mockSdk();
  const workspaceDir = makeTestWorkspace('record-discovery-failure');
  try {
    writeApprovalRecord(workspaceDir, { schemaVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', formRemovals: { 'form-1': { label: 'form "Ticket" (new_ticket)', fields: ['new_priority'] } }, sitemapRemovals: [] });
    let ran = false;
    const r = await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0, allowDestructive: true, workspaceDir }, {
      sdk,
      provisionSdk: sdk,
      discoverOpDiffState: async () => { throw new Error('429 transient'); },
      runBuild: async () => { ran = true; return { ok: true }; },
    });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(ran, false, 'halted before runBuild');
    assert.ok(r.errors.some((e) => /cannot be compared with the approved list|live removals/i.test(e)));
    assert.deepStrictEqual(readApprovalRecord(workspaceDir).formRemovals['form-1'].fields, ['new_priority']);
  } finally {
    cleanupTestWorkspace(workspaceDir);
  }
});

test('collision preflight: warns and journals when the app already exists', async () => {
  const { sdk } = mockSdk();
  sdk.queryRecords = async (set) => (set === 'organization' ? [{ languagecode: 1033 }] : set === 'appmodule' ? [{ appmoduleid: 'app-x' }] : set === 'solution' ? [] : [{ publisherid: 'pub-1' }]);
  const logs = [];
  const events = [];
  const journal = { path: 'x', record: (e) => events.push(e), close: () => {} };
  await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk, journal, log: (m) => logs.push(m) });
  assert.ok(logs.some((l) => /already exist/.test(l)), 'collision warning logged');
  assert.ok(events.some((e) => e.status === 'collision'), 'collision journaled');
});

test('collision preflight: silent when nothing collides', async () => {
  const { sdk } = mockSdk();
  const logs = [];
  await buildModelApp(desk, { apply: true, env: 'https://x', retryDelayMs: 0 }, { sdk, provisionSdk: sdk, log: (m) => logs.push(m) });
  assert.ok(!logs.some((l) => /already exist/.test(l)), 'no false-positive collision warning');
});

test('discoverOpDiffState skips deployed form reads when prune:false means nothing can be removed', async () => {
  const provision = {
    queryRecords: async (set) => (set === 'solution' || set === 'appmodule' ? [] : [{ publisherid: 'pub-1' }]),
    findArtifact: async () => { throw new Error('should not resolve a prune:false form'); },
    fetchArtifact: async () => { throw new Error('should not fetch a prune:false form'); },
    getArtifact: async () => { throw new Error('should not read a prune:false form'); },
  };
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'new' },
    app: { name: 'A' },
    entities: [{ schemaName: 'new_ticket', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
    forms: [{ entity: 'new_ticket', name: 'Ticket', layout: 'explicit', prune: false, tabs: [{ sections: [{ fields: ['new_name'] }] }] }],
    appShell: { areas: [] },
  };
  const state = await discoverOpDiffState(spec, provision);
  assert.deepStrictEqual(state.forms, []);
});

test('discoverOpDiffState resolves an explicit-layout form by (entity, name, TYPE) — no name-ambiguity halt on same-named Main/QuickView/Card', async () => {
  // The reported bug: a table with same-named Main + Quick View + Card forms made the name-only lookup
  // match multiple rows → AmbiguousArtifactError → the preflight halted. The type-scoped query must
  // return exactly the Main form and let discovery proceed.
  const formQueries = [];
  const provision = {
    queryRecords: async (set, o) => {
      const filter = (o && o.filter) || '';
      if (set === 'solution' || set === 'appmodule') return []; // no collision
      if (set === 'systemform') {
        formQueries.push(filter);
        // A name-ONLY query would (like the live env) match 3 same-named forms; the TYPE-scoped query
        // returns exactly one. Assert the caller scoped by type, then return the single Main row.
        assert.match(filter, /type eq 2/, 'form resolution scopes by type (Main=2), not name alone');
        return [{ formid: 'main-form-1' }];
      }
      return [{ publisherid: 'pub-1' }];
    },
    fetchArtifact: async () => ({ id: 'main-form-1' }),
    getArtifact: async () => { await Promise.resolve(); return { id: 'main-form-1', tabs: [] }; },
  };
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'zava' },
    app: { name: 'Zava' },
    entities: [{ schemaName: 'zava_javavendor', primaryAttribute: { schemaName: 'zava_name' }, columns: [] }],
    // Explicit-layout Main form named "Information" (the same name as the auto Quick View / Card forms).
    forms: [{ entity: 'zava_javavendor', name: 'Information', formType: 'Main', layout: 'explicit', tabs: [{ name: 't', sections: [{ name: 's', fields: ['zava_name'] }] }] }],
    appShell: { areas: [] },
  };
  const state = await discoverOpDiffState(spec, provision);
  assert.strictEqual(state.forms.length, 1, 'the Main form resolved (discovery did not halt on a name collision)');
  assert.ok(formQueries.length >= 1 && /name eq 'Information'/.test(formQueries[0]), 'resolved by (entity, name, type)');
});

test('apply refuses ANY partial phase range except the full build or exactly --stage data', async () => {
  const spec = { solution: { uniqueName: 'S', publisherPrefix: 'new' }, app: { name: 'A' }, entities: [{ schemaName: 'new_x', primaryAttribute: { schemaName: 'new_name' }, columns: [] }], pages: [{ key: 'p', name: 'P', source: { kind: 'tsx', codeFile: 'p.tsx' } }], appShell: { areas: [] } };
  for (const phases of [['pages'], ['views', 'charts'], ['app-shell', 'pages', 'ai-features']]) {
    const r = await buildModelApp(spec, { apply: true, phases }, { log: () => {} });
    assert.strictEqual(r.ok, false, `should reject apply with phases=${phases}`);
    assert.ok(/partial|full build|stage data/i.test(r.errors.join(' ')));
  }
});

test('partial-apply exception: a changed-only pages-only fast apply is NOT refused (fastApply seam); other partials still are', async () => {
  const spec = { solution: { uniqueName: 'S', publisherPrefix: 'new' }, app: { name: 'A' }, entities: [{ schemaName: 'new_x', primaryAttribute: { schemaName: 'new_name' }, columns: [] }], pages: [{ key: 'p', name: 'P', source: { kind: 'tsx', codeFile: 'p.tsx' } }], appShell: { areas: [] } };
  // pages-only WITH the changed-only fastApply seam is the ONE sanctioned partial range — the partial-apply guard must
  // let it through (a stub runBuild proves it reached the build, not the gate rejection).
  const okDeps = { log: () => {}, runBuild: async () => ({ ok: true, dryRun: false, created: { app: 'app-1' } }) };
  const rOk = await buildModelApp(spec, { apply: true, phases: ['pages'], changedOnly: { fastApply: true, resolvedAppId: 'app-1', skipSitemapFinalize: true } }, okDeps);
  assert.strictEqual(rOk.ok, true, 'the changed-only pages-only fast apply must pass the partial-apply guard');
  // The SAME seam does NOT whitelist an arbitrary partial range (only exactly ['pages']).
  const rBad = await buildModelApp(spec, { apply: true, phases: ['views', 'pages'], changedOnly: { fastApply: true } }, { log: () => {} });
  assert.strictEqual(rBad.ok, false, 'the fastApply seam must not whitelist a non-pages partial range');
});

// ---------------------------------------------------------------------------
// Mandatory fail-closed page verify gate
// ---------------------------------------------------------------------------

const { PHASES, STAGES } = require('../../engine/support/stages.js');

// A minimal page-bearing spec (implemented tsx pages). Used in the mandatory gate tests.
function pageBearingSpec() {
  return {
    solution: { uniqueName: 'S', publisherPrefix: 'new' },
    app: { name: 'A' },
    schemaVersion: 2,
    entities: [{ schemaName: 'new_x', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
    pages: [{ key: 'p', name: 'P', source: { kind: 'tsx', codeFile: 'p.tsx' } }],
    appShell: { areas: [{ label: 'M', groups: [{ label: 'G', subAreas: [{ page: 'p', title: 'P' }] }] }] },
  };
}

test('page verify is MANDATORY even without --verify: a failing page verify exits non-zero', async () => {
  // The build is apply:true, phases:PHASES (full build) with a page-bearing spec. Even without
  // opts.verify:true, the gate must run because the pages phase is applied.
  const deps = {
    log: () => {},
    runBuild: async () => ({ ok: true, dryRun: false, created: { app: 'app-1' } }),
    verify: async () => ({ ok: false, checks: [{ kind: 'page', name: 'P' }], missing: [{ kind: 'page', name: 'P' }] }),
  };
  const r = await buildModelApp(pageBearingSpec(), { apply: true, phases: PHASES, verify: false }, deps);
  assert.strictEqual(r.verify.ok, false, 'page verify ran and failed despite --verify not being set');
});

test('page verify is FAIL-CLOSED: a verify that throws is fatal for a page-bearing spec (unableToRun)', async () => {
  // An enumeration/download failure in the verifier MUST produce r.verify={ok:false,unableToRun:true}
  // — not a warning that leaves r.verify undefined.
  const deps = {
    log: () => {},
    runBuild: async () => ({ ok: true, dryRun: false, created: { app: 'app-1' } }),
    verify: async () => { throw new Error('page enumeration failed during verify'); },
  };
  const r = await buildModelApp(pageBearingSpec(), { apply: true, phases: PHASES, verify: false }, deps);
  assert.strictEqual(r.verify.ok, false);
  assert.ok(r.verify.unableToRun, 'an unrunnable verify is fatal for pages');
});

test('page verify is FAIL-CLOSED: a page-bearing spec with NO verifier wired is unable-to-run', async () => {
  // No deps.verify at all — the gate must not silently skip for a page-bearing spec.
  const deps = {
    log: () => {},
    runBuild: async () => ({ ok: true, dryRun: false, created: { app: 'app-1' } }),
  };
  const r = await buildModelApp(pageBearingSpec(), { apply: true, phases: PHASES, verify: false }, deps);
  assert.strictEqual(r.verify.ok, false);
  assert.ok(r.verify.unableToRun);
});

test('--stage data apply of a page-bearing spec does NOT trigger mandatory page verify', async () => {
  // pages phase is NOT included in STAGES.data → mandatory verify must NOT be triggered.
  // A build that fails verify with r.verify.ok===false would mean the gate fired; we assert it did not.
  const deps = {
    log: () => {},
    runBuild: async () => ({ ok: true, dryRun: false, created: {} }),
    // No deps.verify wired — if the gate fires it would set r.verify.ok:false, so we can detect it.
  };
  const r = await buildModelApp(pageBearingSpec(), { apply: true, phases: STAGES.data, verify: false }, deps);
  assert.ok(!r.verify, '--stage data apply must NOT set r.verify when no pages phase ran');
  assert.strictEqual(r.ok, true, 'the build itself succeeded');
});

test('unableToRun is propagated from verifySpec into r.verify', async () => {
  // verifySpec can itself return unableToRun:true (reader-incapacity). The build gate must
  // propagate that flag into r.verify so callers can distinguish reader-incapacity from a
  // normal failed check.
  const deps = {
    log: () => {},
    runBuild: async () => ({ ok: true, dryRun: false, created: { app: 'app-1' } }),
    verify: async () => ({ ok: false, checks: [{ kind: 'page-verify', name: 'pages', present: false }], missing: [{ kind: 'page-verify', name: 'pages' }], unableToRun: true }),
  };
  const r = await buildModelApp(pageBearingSpec(), { apply: true, phases: PHASES, verify: false }, deps);
  assert.strictEqual(r.verify.ok, false);
  assert.strictEqual(r.verify.unableToRun, true, 'unableToRun propagated from verifySpec result');
});

// -- verify wiring -----------------------------------------------------------------------------
// The failure mode being guarded is SILENT: verify-spec skips the role-privileges check unless BOTH
// `rolePrivileges` and `entityPrivileges` readers are present, so a build that under-wires them
// reports a clean `--apply --verify` PASS having never checked what any persona role actually grants.
// Found live — the standalone verifier ran 10 checks against the same app where the build's inline
// verify ran 8.
//
// This used to assert that the wiring line mentioned `httpClient` and `envUrl`, which the
// `entityPrivileges` reader needed to compose its own absolute `EntityDefinitions(...)` request. That
// read now goes through the SDK's `getEntityPrivileges`, so those two arguments are gone — and a test
// pinned to them would have failed for a change that STRENGTHENED what it guards. The assertions
// below are re-pointed at the invariant rather than the mechanism: build the reader from the exact
// options the build passes and check that neither privilege reader is missing.
test('build --verify wires readers that verify-spec will NOT skip role-privileges over', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'build-model-app.js'), 'utf8');
  // Matched on the wiring, not the exact arity: the deps.verify lambda gained a second parameter so
  // the build can hand verify the artifacts this ENVIRONMENT could not host (an environment-gated
  // business-rule skip must not read as "not deployed"). Pinning `(s)` exactly made this test fail
  // for a change that did not touch what it is actually guarding. The lambda now makes (and disposes)
  // the page backend around that call, so the line is found by what it calls. The reader itself is made by
  // inlineVerifyReader from the whole makeSdk result (`made`), so a reader makeSdk hands back cannot be left
  // out at this line.
  const call = src.split(/\r?\n/).find((l) => /verifySpec\(\s*s\s*,\s*inlineVerifyReader\(made,/.test(l));
  assert.ok(call, 'expected the deps.verify wiring line');
  // The second argument must actually be forwarded, or the environment-skip list is silently
  // dropped and verify keeps failing on rules the build already reported it could not create.
  assert.match(call, /verifySpec\(\s*s\s*,[\s\S]*\)\s*,\s*verifyOpts\s*\)/,
    'the caller-supplied verify options must reach verifySpec');
  const helper = src.slice(src.indexOf('function inlineVerifyReader'), src.indexOf('\n}\n', src.indexOf('function inlineVerifyReader')));
  assert.match(helper, /readerFor\(made\.provisionSdk,/, 'verify must read through the provisioning SDK');

  // The substantive half: the real helper, fed what makeSdk returns, must yield BOTH privilege readers. A
  // source match alone would keep passing if `entityPrivileges` were made conditional again on something
  // the build does not supply. A bare object is enough: every base reader is a lazy closure, so this asserts
  // PRESENCE, which is exactly what verify-spec's method-presence gate tests.
  const { inlineVerifyReader } = require('../build-model-app.js');
  const reader = inlineVerifyReader({ provisionSdk: {}, isolatedReader: {} }, { app: { uniqueName: 'contoso_app' } }, { genpage: {}, workspaceDir: __dirname });
  for (const name of ['rolePrivileges', 'entityPrivileges']) {
    assert.strictEqual(typeof reader[name], 'function',
      `verify-spec silently skips role-privileges without '${name}'`);
  }
});

test('makeSdk\u2019s return shape and main\u2019s destructure stay in agreement', () => {
  // A mismatch here is silent: destructuring a key the factory stopped returning yields `undefined`,
  // and the first symptom is a TypeError deep in an apply run. Compared as SETS rather than pinned to
  // a specific key list, so this keeps guarding the invariant as the shape legitimately changes — it
  // previously asserted the literal `{ sdk, provisionSdk, httpClient, cleanup }`, and `httpClient` was
  // removed when the raw-client escape hatch was retired in favour of `sdk.getEntityPrivileges`.
  // makeSdk lives in the old build host, kept as the test seam (helpers/old-route-host.js), which hands its result back as `made`.
  const src = fs.readFileSync(path.join(__dirname, '..', 'build-model-app.js'), 'utf8');
  const host = fs.readFileSync(path.join(__dirname, 'helpers', 'old-route-host.js'), 'utf8');
  const returned = /return \{ ([^}]*) \};/.exec(host.slice(host.indexOf('function makeSdk')));
  assert.ok(returned, 'expected makeSdk to return an object literal');
  // `await` is optional in the pattern: `makeSdk` became async when the SDK's workspace calls did,
  // and this guard is about the KEY SETS agreeing, not about how the promise is unwrapped. main keeps
  // the whole result as `made` (the inline verify reader takes all of it) and destructures the rest, so
  // the keys it uses are the destructured ones plus those inlineVerifyReader reads off `made`.
  assert.match(host, /const made = await makeSdk\(/, 'expected the host to keep makeSdk()\u2019s result');
  // On the engine route the Built carries no `made` (its SDKs live in the root's leases): main defaults it to an inert one.
  assert.match(src, /const \{ made(?: = ENGINE_MADE)?, [^}]*\} = built;/, 'expected main to keep the host\u2019s `made`');
  const destructured = /const \{ ([^}]*) \} = made;/.exec(src);
  assert.ok(destructured, 'expected main to destructure makeSdk()\u2019s result');
  const helper = src.slice(src.indexOf('function inlineVerifyReader'), src.indexOf('\n}\n', src.indexOf('function inlineVerifyReader')));
  const names = (s) => s.split(',').map((x) => x.trim()).filter(Boolean).sort();
  const used = [...new Set([...names(destructured[1]), ...[...helper.matchAll(/made\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1])])].sort();
  assert.deepStrictEqual(used, names(returned[1]),
    'main destructures keys makeSdk does not return (or ignores ones it does)');
});

// The build's verify read each dashboard through an isolated reader made with no client, so it created one of its
// own — and a second Azure CLI token acquisition — beside the build's. makeSdk builds the reader around its own
// client, and the verify wiring uses that reader.
test('the build verifies dashboards through makeSdk\u2019s isolated reader, sharing the build\u2019s client', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'build-model-app.js'), 'utf8');
  const host = fs.readFileSync(path.join(__dirname, 'helpers', 'old-route-host.js'), 'utf8');
  const body = host.slice(host.indexOf('async function makeSdk'), host.indexOf('return { sdk, provisionSdk'));
  assert.match(body, /const writeGate = managedCreateGate \? require\('\.\.\/\.\.\/lib\/managed-create-transport\.js'\)\.composeWriteGates\(workflowEffectGate, managedCreateGate\) : workflowEffectGate;/, 'the workflow effect gate alone unless protected configuration\u2019s managed create gate was made, and then both, composed into the one slot');
  assert.match(body, /const gatedSocket = \(socket\) => \(publicationBarrier \? publicationBarrier\.gateRequest\(sendObserver \? sendObserver\.wrap\(socket\) : socket\) : socket\);/, 'the run\u2019s socket, behind the publication barrier\u2019s send gate with the managed attempts\u2019 send observer inside it when the build has them');
  assert.match(body, /const httpClient = createAzHttpClient\(env, \{ throttle, sendOnce: captured\.sendOnce, request: gatedSocket\(transport\.request\), \.\.\.\(writeGate \? \{ workflowEffectGate: writeGate \} : \{\}\) \}\);/, 'one client, made with the run\u2019s throttle budget on the run\u2019s Node socket, that sends a translation export, and a configuration write, once and checks every publish at the publication barrier\u2019s send gate, with the managed attempts\u2019 send observer inside the gate, and screens a declared workflow write (and a protected configuration create) with the build\u2019s write gate only when it has one');
  assert.match(body, /isolatedReaderFor\(env, \{ httpClient \}\)/, 'the reader is made around the build\u2019s own client');
  const wiring = src.slice(src.indexOf('verify: async (s, verifyOpts) =>'));
  assert.match(wiring.split(/\r?\n/).find((l) => /verifySpec\(/.test(l)), /inlineVerifyReader\(made, /, 'verify takes the readers makeSdk returned');
  const helper = src.slice(src.indexOf('function inlineVerifyReader'), src.indexOf('\n}\n', src.indexOf('function inlineVerifyReader')));
  assert.match(helper, /isolatedReader: made\.isolatedReader/, 'including the isolated reader');
  assert.strictEqual((src.match(/isolatedReaderFor\(/g) || []).length + (host.match(/isolatedReaderFor\(/g) || []).length, 1, 'no second reader, and so no second client, is made');
});

// #447 follow-up: an LCID reaches Dataverse as a label LanguageCode, so a value that merely SURVIVES
// a `Number()` cast is not good enough. `Number(true) === 1` and `Number([1033]) === 1033` both pass
// a naive positive-integer check, so a spec containing `"languageCode": true` would have built every
// label with the invalid LCID 1 and failed deep in the data-model phase with an opaque Dataverse 400.
test('languageCode rejects non-numeric JSON types instead of coercing them to a bogus LCID', () => {
  const base = { app: { name: 'A' }, entities: [], solution: { uniqueName: 'x', publisherPrefix: 'new' } };
  const bad = [true, [1033], '1e3', '12.5', {}, 1033.5, -1, 0];
  for (const v of bad) {
    const r = validateAppSpec({ ...base, languageCode: v });
    assert.ok(
      (r.errors || []).some((e) => /languageCode must be a positive integer LCID/.test(e)),
      `languageCode=${JSON.stringify(v)} must be REJECTED (Number() would coerce it to ${Number(v)})`
    );
  }
  // A real number and the string form the CLI always produces must still be accepted.
  for (const v of [1033, 1031, '1031', ' 1033 ']) {
    const r = validateAppSpec({ ...base, languageCode: v });
    assert.ok(!(r.errors || []).some((e) => /languageCode/.test(e)), `languageCode=${JSON.stringify(v)} must be accepted`);
  }
});

test('resolveLanguageCode does not accept a coerced non-numeric override', async () => {
  // `true` must NOT win over a valid spec value; it is not a language.
  const lc = await resolveLanguageCode({ provision: {}, spec: { languageCode: 1031 }, languageCode: true });
  assert.strictEqual(lc, 1031, 'a boolean override must be ignored, not coerced to LCID 1');
  await assert.rejects(async () => { await resolveLanguageCode({ provision: {}, spec: { languageCode: true } }); }, unresolvedLanguage(), 'a boolean spec value must fall through, not become LCID 1');
});

test('parseLanguageCode (CLI) rejects the same coercible values', () => {
  for (const v of ['abc', '0', '-1', '1e3', '12.5']) {
    assert.throws(() => parseLanguageCode(v), /positive integer LCID/, `--language-code ${v} must throw`);
  }
  assert.strictEqual(parseLanguageCode('1031'), 1031);
  assert.strictEqual(parseLanguageCode(undefined), undefined);
});

// The standalone verifier takes the build's flag (verify-model-app.js) and must mean what the build means by it: the same spellings, the same
// refusal of a pair that disagrees, the same notion of a valid LCID and the same message. Asserted against the build's own parser so the two
// cannot drift.
test('readLanguageCodeFlag reads --language-code / --languageCode exactly as the build does', () => {
  const { readLanguageCodeFlag } = require(path.join(__dirname, '..', 'lib', 'dataverse-auth.js'));
  assert.strictEqual(readLanguageCodeFlag({}), undefined, 'no flag, no language');
  assert.strictEqual(readLanguageCodeFlag({ 'language-code': '1036' }), 1036);
  assert.strictEqual(readLanguageCodeFlag({ languageCode: '1036' }), 1036);
  assert.strictEqual(readLanguageCodeFlag({ 'language-code': ' 1036 ', languageCode: '1036' }), 1036, 'a pair that agrees (as the build compares them) is one value');
  assert.throws(() => readLanguageCodeFlag({ 'language-code': '1031', languageCode: '1036' }), /--language-code '1031' and --languageCode '1036' disagree — pass only one/);
  for (const v of ['abc', '0', '-1', '1e3', '12.5', '65536', '', 'de-DE']) {
    assert.throws(() => readLanguageCodeFlag({ 'language-code': v }), /--language-code \/ --languageCode must be digits only, a positive integer LCID up to 65535/, `${JSON.stringify(v)}`);
    // …with the build's own message, word for word.
    let build; let verify;
    try { parseLanguageCode(v); } catch (e) { build = e.message; }
    try { readLanguageCodeFlag({ 'language-code': v }); } catch (e) { verify = e.message; }
    assert.strictEqual(verify, build, `the same refusal for ${JSON.stringify(v)}`);
  }
  for (const v of ['1', '1031', '65535', ' 1033 ']) assert.strictEqual(readLanguageCodeFlag({ languageCode: v }), parseLanguageCode(v), `${JSON.stringify(v)} is the same LCID to both`);
});

// #447 follow-up: 1033 is the exact value that breaks a non-English org, so EVERY path that cannot
// name the base language must stop. An empty result set or a null languagecode once returned 1033
// silently and the build then died on a DateTime/Memo column with an opaque Dataverse 400.
test('every unresolved base language refuses, typed, not just the read-threw path', async () => {
  const cases = [
    ['no reader supplied', {}],
    ['empty result set', { queryRecords: async () => [] }],
    ['null languagecode', { queryRecords: async () => [{ languagecode: null }] }],
    ['non-LCID languagecode', { queryRecords: async () => [{ languagecode: 'de-DE' }] }],
  ];
  for (const [name, provision] of cases) {
    await assert.rejects(async () => { await resolveLanguageCode({ provision, spec: {}, warn: () => {} }); }, unresolvedLanguage(/base language/), name);
  }
  const threw = { queryRecords: async () => { throw new Error('boom'); } };
  await assert.rejects(async () => { await resolveLanguageCode({ provision: threw, spec: {}, warn: () => {} }); }, unreadableLanguage('the environment', 'boom'), 'read threw');
});

test('a successful org read does NOT warn', async () => {
  const warnings = [];
  const lc = await resolveLanguageCode({
    provision: { queryRecords: async () => [{ languagecode: 1031 }] },
    spec: {},
    warn: (m) => warnings.push(m),
  });
  assert.strictEqual(lc, 1031);
  assert.deepStrictEqual(warnings, [], 'the happy path must be silent');
});

test('the org language read asks for the right column and a single row', async () => {
  // Pins the query itself, not just its result: a wrong $select would surface live as an HTTP 400
  // reported only as an unresolved language -- a regression a result-only assertion cannot see.
  let seen = null;
  await resolveLanguageCode({
    provision: { queryRecords: async (set, opts) => { seen = { set, opts }; return [{ languagecode: 1031 }]; } },
    spec: {},
  });
  assert.strictEqual(seen.set, 'organization', 'logical name (the SDK resolves the entity set itself)');
  assert.deepStrictEqual(seen.opts.select, ['languagecode']);
  assert.strictEqual(seen.opts.top, 1);
});

// #447 follow-up: the unit tests above call resolveLanguageCode() directly with a `warn`, which
// proves the FUNCTION warns but says nothing about whether the CLI is wired to it. The chain is
// build-model-app `deps.warn` -> runBuild `opts.warn` -> provisionDataModel -> resolveLanguageCode,
// and a break anywhere in it silently costs the user the only diagnostic they get before an opaque
// Dataverse 400. This asserts the whole chain end to end through the public buildModelApp entry.
test('an unreadable base language stops the build through the CLI path, before any table is written', async () => {
  const { sdk, calls } = mockSdk();
  sdk.queryRecords = async (set) => {
    if (set === 'organization') throw new Error('org read blocked');
    if (set === 'solution') return [];
    return [{ publisherid: 'pub-1' }];
  };
  let outcome;
  try { outcome = await buildModelApp(desk, { apply: true, env: 'https://x' }, { sdk, warn: () => {} }); } catch (err) { outcome = err; }
  const words = outcome instanceof Error ? `${outcome.code} ${outcome.message}` : JSON.stringify(outcome);
  assert.ok(!(outcome && outcome.ok === true), 'a build whose label language is unknown must not report success');
  assert.ok(unreadableLanguage('the environment', 'org read blocked')(outcome), words);
  assert.ok(!calls.some((c) => ['createTable', 'createColumn', 'createRelationship'].includes(c[0])), 'no schema is written');
});

test('a healthy org language read produces no warning through the CLI path', async () => {
  const { sdk, calls } = mockSdk();
  sdk.queryRecords = async (set) => {
    if (set === 'organization') return [{ languagecode: 1031 }];
    if (set === 'solution') return [];
    return [{ publisherid: 'pub-1' }];
  };
  const warnings = [];
  const r = await buildModelApp(desk, { apply: true, env: 'https://x' }, { sdk, warn: (m) => warnings.push(m) });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(warnings, [], 'the happy path must not warn');
  assert.ok(calls.some((c) => c[0] === 'createColumn' && c[2] && c[2].languageCode === 1031));
});

// An LCID is a 16-bit value, so anything above 0xFFFF cannot be one. Without an upper bound these
// cleared the positive-integer check and reached the wire, failing in exactly the opaque way the
// normalizer's own comment claims it prevents.
test('normalizeLanguageCode bounds the LCID to 16 bits', () => {
  for (const bad of [65536, 1e20, Number.MAX_SAFE_INTEGER, '65536', '99999']) {
    assert.strictEqual(normalizeLanguageCode(bad), null, `${bad} is above 0xFFFF and must be rejected`);
  }
  assert.strictEqual(normalizeLanguageCode(65535), 65535, 'the boundary itself is valid');
  assert.strictEqual(normalizeLanguageCode(1033), 1033);
});

// "You gave me nothing" and "you gave me something I could not use" are different facts. Only the
// second means the caller believes they pinned a language and is wrong, so it must not be silent.
test('a supplied-but-invalid language override is reported, not silently discarded', async () => {
  const warnings = [];
  const lc = await resolveLanguageCode({ provision: { queryRecords: async () => [{ languagecode: 1031 }] }, spec: {}, languageCode: 'de-DE', warn: (m) => warnings.push(m) });
  assert.strictEqual(lc, 1031, 'still falls through to the next source rather than failing the build');
  assert.ok(warnings.some((w) => /ignoring --language-code 'de-DE'/.test(w)), 'the discarded value is named: ' + JSON.stringify(warnings));

  const w2 = [];
  await resolveLanguageCode({ provision: { queryRecords: async () => [{ languagecode: 1031 }] }, spec: { languageCode: '1O33' }, warn: (m) => w2.push(m) });
  assert.ok(w2.some((w) => /ignoring languageCode '1O33'/.test(w)), 'a bad spec value is named too: ' + JSON.stringify(w2));

  // Absent must stay silent — only the org-discovery fallback warning applies there.
  const w3 = [];
  await resolveLanguageCode({ provision: { queryRecords: async () => [{ languagecode: 1031 }] }, spec: {}, warn: (m) => w3.push(m) });
  assert.deepStrictEqual(w3, [], 'omitting the override is not a problem and must not warn');
});

// #456: the two flag spellings are aliases, so passing both with DIFFERENT values means the user
// believes one is in effect and is wrong about which. `a ?? b` silently prefers the kebab form and
// discards the other, producing a build nobody asked for with no indication why.
test('a conflicting --language-code / --languageCode pair is rejected, not silently resolved', () => {
  const { readAliasedFlag } = require(path.join(__dirname, '..', 'lib', 'dataverse-auth.js'));
  assert.throws(
    () => readAliasedFlag({ 'language-code': '1031', languageCode: '1036' }, 'language-code', 'languageCode'),
    /disagree/,
    'two different values must be an error'
  );
  // Agreeing duplicates are harmless, and either alone is fine.
  assert.strictEqual(readAliasedFlag({ 'language-code': '1031', languageCode: '1031' }, 'language-code', 'languageCode'), '1031');
  assert.strictEqual(readAliasedFlag({ 'language-code': '1031' }, 'language-code', 'languageCode'), '1031');
  assert.strictEqual(readAliasedFlag({ languageCode: '1036' }, 'language-code', 'languageCode'), '1036');
  assert.strictEqual(readAliasedFlag({}, 'language-code', 'languageCode'), undefined);
  // Surrounding whitespace is never meaningful in a shell argument, so a pair that differs only by
  // padding is the SAME request and must not be rejected. The un-trimmed value is still what gets
  // returned — normalizing is the caller's job.
  assert.strictEqual(readAliasedFlag({ 'language-code': ' 1031 ', languageCode: '1031' }, 'language-code', 'languageCode'), ' 1031 ');
  // But value-domain equivalence stays a conflict: this helper is domain-agnostic and cannot know
  // that '01031' and '1031' mean the same LCID (for an id flag, '007' and '7' would not). A loud
  // error the user fixes in seconds beats a silent guess at which spelling wins.
  assert.throws(
    () => readAliasedFlag({ 'language-code': '1031', languageCode: '01031' }, 'language-code', 'languageCode'),
    /disagree/,
    'leading zeros are not collapsed — the helper has no value domain to collapse them in'
  );
});

// #456 item 1: an EXPLICIT language override that the organization has not provisioned must fail
// fast and say so.
//
// Live-verified premise, against a 1033-only org writing labels at LanguageCode 1036:
//   * EntityDefinitions create      -> HTTP 204, label silently stored at 1033
//   * GlobalOptionSetDefinitions    -> HTTP 204, label silently stored at 1033
//   * DateTime / Memo column create -> HTTP 400 "The language code 1036 is not a valid language
//                                      for this organization"
// So without this guard the build neither fails cleanly nor succeeds: it creates the table with
// silently wrong labels and then dies on the first DateTime or Memo column, phases away from the
// flag that caused it, leaving a half-provisioned data model.
//
// Only explicit overrides are checked. The org's own base language is provisioned by definition,
// so probing it would cost a round trip to learn nothing.
test('an explicit --language-code that is not provisioned halts, naming the provisioned set', async () => {
  const provisionedLanguages = async () => [1033, 1031];
  await assert.rejects(
    () => resolveLanguageCode({ provision: {}, spec: {}, languageCode: 1036, provisionedLanguages }),
    (err) => {
      assert.match(err.message, /1036 is not provisioned/, 'names the rejected LCID');
      assert.match(err.message, /1033, 1031/, 'names what IS provisioned so the user can pick one');
      assert.match(err.message, /--language-code/, 'names the input that caused it');
      // The message must describe what Dataverse ACTUALLY does. It is inconsistent -- some writes are
      // silently coerced to the base language, DateTime/Memo columns are rejected -- and a message
      // claiming only one of those sends the user looking for the wrong symptom.
      assert.match(err.message, /silently stored under the organization's base language/,
        'explains the silent-coercion half');
      assert.match(err.message, /DateTime and Memo columns are rejected/,
        'explains the hard-failure half');
      assert.match(err.message, /stop partway through the columns/,
        'warns that the failure leaves a half-provisioned data model');
      assert.strictEqual(err.name, 'BuildHalt');
      return true;
    }
  );
});

test('a spec languageCode that is not provisioned halts too, labelled as the spec field', async () => {
  const provisionedLanguages = async () => [1033];
  await assert.rejects(
    () => resolveLanguageCode({ provision: {}, spec: { languageCode: 1036 }, provisionedLanguages }),
    (err) => {
      // The label must distinguish the two explicit sources -- telling someone to change a flag they
      // never passed sends them looking in the wrong place.
      assert.match(err.message, /^languageCode 1036 is not provisioned/, 'labelled as the spec field, not the flag');
      return true;
    }
  );
});

test('an explicit language that IS provisioned passes through untouched', async () => {
  const lc = await resolveLanguageCode({
    provision: {}, spec: {}, languageCode: 1031,
    provisionedLanguages: async () => [1033, 1031],
  });
  assert.strictEqual(lc, 1031);
});

test('the org base language is never probed -- it is provisioned by definition', async () => {
  // A round trip that cannot change the answer is pure latency on the common path, where no override
  // was given at all.
  let probed = 0;
  const lc = await resolveLanguageCode({
    provision: { queryRecords: async () => [{ languagecode: 1031 }] },
    spec: {},
    provisionedLanguages: async () => { probed += 1; return [1033]; },
  });
  assert.strictEqual(lc, 1031, 'the org language is still resolved');
  assert.strictEqual(probed, 0, 'no provisioned-languages probe on the no-override path');
});

// The probe is a diagnostic: it exists to turn a silently-ignored override into a clear message. If
// it cannot answer, the build must proceed EXACTLY as it did before -- a diagnostic that can fail a
// build is worse than no diagnostic.
test('a failing or unhelpful provisioned-languages probe never blocks the build', async () => {
  const cases = [
    ['throws', async () => { throw new Error('403 forbidden'); }],
    ['null', async () => null],
    ['empty list', async () => []],
    ['non-array', async () => ({ RetrieveProvisionedLanguages: [1033] })],
    ['absent', undefined],
    ['not a function', 1033],
  ];
  for (const [name, provisionedLanguages] of cases) {
    const lc = await resolveLanguageCode({ provision: {}, spec: {}, languageCode: 1036, provisionedLanguages });
    assert.strictEqual(lc, 1036, `probe "${name}" must not block; got ${lc}`);
  }
});

// readProvisionedLanguages is the transport half, and its single most dangerous failure mode is
// reading a non-2xx envelope as "zero languages provisioned" -- indistinguishable from a real empty
// list, and it would reject every otherwise-valid LCID. dataverseRequest resolves { status, data }
// for EVERY response rather than throwing, so the status gate is the only thing preventing that.
test('readProvisionedLanguages returns null (not []) for a non-2xx response', async () => {
  // Live-verified 200 shape:
  //   { status: 200, data: { '@odata.context': '...', RetrieveProvisionedLanguages: [1033] } }
  const responses = {
    ok: { status: 200, data: { '@odata.context': 'x', RetrieveProvisionedLanguages: [1033, 1031] } },
    forbidden: { status: 403, data: { error: { code: '0x80072560', message: 'no access' } } },
    notFound: { status: 404, data: { error: { message: 'Resource not found' } } },
    serverError: { status: 500, data: 'Internal Server Error' },
    empty200: { status: 200, data: {} },
    // Status is authoritative, NOT payload shape. This case is the only one the status gate alone
    // decides -- every other error body simply lacks the key, so the shape check below would have
    // caught it anyway. Asserting it keeps the gate from being refactored away as "redundant".
    forbiddenButShaped: { status: 403, data: { RetrieveProvisionedLanguages: [1033] } },
  };
  const call = (key) => readProvisionedLanguages('https://contoso.crm.dynamics.com', async () => responses[key]);

  assert.deepStrictEqual(await call('ok'), [1033, 1031]);
  for (const bad of ['forbidden', 'notFound', 'serverError']) {
    assert.strictEqual(await call(bad), null, `HTTP error "${bad}" must read as unknown, never as an empty list`);
  }
  assert.strictEqual(
    await call('forbiddenButShaped'), null,
    'a non-2xx must be rejected on STATUS even when the body happens to carry a well-shaped array'
  );
  assert.strictEqual(await call('empty200'), null, 'a 200 with no payload is also "unknown"');
  // A transport that throws is unknown too -- never a build failure.
  assert.strictEqual(
    await readProvisionedLanguages('https://contoso.crm.dynamics.com', async () => { throw new Error('ENOTFOUND'); }),
    null
  );
});

// The OTHER way this diagnostic can break a build, and the more dangerous one because the status
// gate above does not touch it: a 2xx whose ARRAY carries values that are not LCIDs.
//
// `Number(null)` and `Number('')` are both 0 -- finite, so a `Number.isFinite` filter kept them.
// The result was a NON-EMPTY list of garbage, and `checkProvisioned` treats any non-empty list as
// authoritative (`entity-provision.js`: `if (!Array.isArray(list) || !list.length) return lcid`).
// So a malformed payload rejected every genuinely valid LCID and HALTED the build -- the exact
// inverse of the fail-soft contract this function documents.
test('readProvisionedLanguages never returns a non-empty list of non-LCIDs (it would halt builds)', async () => {
  const call = (payload) => readProvisionedLanguages(
    'https://contoso.crm.dynamics.com',
    async () => ({ status: 200, data: { RetrieveProvisionedLanguages: payload } })
  );

  // Each of these previously produced a truthy, non-empty array and would have halted a 1033 build.
  // `Number()` coerces all of them into something that looks like an LCID: `true`->1, `[1033]`->1033,
  // `'1e3'`->1000, `null`/`''`->0. The repo already documents why bare Number() is wrong for this
  // (app-spec.js normalizeLanguageCode); the probe now uses that same normalizer.
  for (const payload of [[null], [''], [-1], [0], [1.5], [Number.NaN], [{}], [[]], ['abc'],
    [true], [false], [[1033]], ['1e3'], ['0x40D'], [' '], ['1033abc'], [null, undefined]]) {
    assert.strictEqual(await call(payload), null,
      `payload ${JSON.stringify(payload)} yields nothing trustworthy, which is "unknown" (null)`);
  }
  // An org always has at least its base language, so an empty array is a payload we did not
  // understand -- "unknown", not "zero languages provisioned" (which would reject every LCID).
  assert.strictEqual(await call([]), null);

  // ALL-OR-NOTHING. A PARTIALLY malformed payload must NOT be silently reduced to the elements we
  // could parse: `checkProvisioned` treats any non-empty list as COMPLETE, so handing it a shorter
  // list makes it reject languages the org may actually have. An earlier version of this test
  // asserted the opposite -- it codified `[1033, null, 1031, 'x'] -> [1033, 1031]` as correct, which
  // is exactly the silent-truncation bug.
  assert.strictEqual(await call([1033, null, 1031, 'x']), null,
    'one unparseable element makes the WHOLE payload untrustworthy');
  assert.strictEqual(await call([1031, null]), null);
  assert.strictEqual(await call([1033, true]), null);

  // Clean payloads still parse, including the numeric-string form and the boundary value.
  assert.deepStrictEqual(await call([1033, 1031]), [1033, 1031]);
  assert.deepStrictEqual(await call(['1033']), [1033]);
  assert.deepStrictEqual(await call([65535]), [65535]);
  // Above the bound the plugin enforces (see normalizeLanguageCode) -- a policy limit shared with
  // the App Spec and the CLI flag, not a claim about the width of a Windows LCID.
  assert.strictEqual(await call([65536]), null);
});

// END-TO-END on the consumer: prove the fail-soft contract at the level that actually matters --
// a build must not halt because the diagnostic returned nonsense. Asserting only on
// readProvisionedLanguages would leave the coupling to checkProvisioned untested.
test('a garbage provisioned-languages payload cannot halt a build', async () => {
  const { resolveLanguageCode } = require(path.join(__dirname, '..', 'lib', 'entity-provision.js'));
  const garbage = async () => readProvisionedLanguages(
    'https://contoso.crm.dynamics.com',
    async () => ({ status: 200, data: { RetrieveProvisionedLanguages: [null, ''] } })
  );
  const lc = await resolveLanguageCode({ provision: {}, spec: {}, languageCode: 1033, provisionedLanguages: garbage });
  assert.strictEqual(lc, 1033, 'an unreadable probe must let the explicit LCID through, not reject it');

  // Control: a REAL list that genuinely lacks the LCID must still halt. If this stopped throwing,
  // the fix above would have disabled the check rather than hardened it.
  const real = async () => [1031, 1036];
  await assert.rejects(
    () => resolveLanguageCode({ provision: {}, spec: {}, languageCode: 1033, provisionedLanguages: real }),
    /1033 is not provisioned/,
    'a genuine provisioned list must still be authoritative'
  );
});

// AGENTS.md convention: test the reader ITSELF, not only an injected stub. A stub that ignores its
// arguments would keep passing if the verb or the function name were mistyped -- and because the
// check is fail-soft, that typo would degrade every build to "cannot verify, proceeding" in
// silence, which is indistinguishable from an org that legitimately returns nothing. That is the
// exact failure mode this guard exists to prevent, so it must not be reachable through the guard.
test('readProvisionedLanguages calls the unbound function by name with GET', async () => {
  const calls = [];
  const out = await readProvisionedLanguages('https://contoso.crm.dynamics.com/', async (...args) => {
    calls.push(args);
    return { status: 200, data: { RetrieveProvisionedLanguages: [1033] } };
  });
  assert.deepStrictEqual(out, [1033]);
  assert.strictEqual(calls.length, 1, 'exactly one round trip');
  const [envUrl, method, apiPath] = calls[0];
  assert.strictEqual(envUrl, 'https://contoso.crm.dynamics.com/', 'the caller-supplied env url is passed through untouched');
  assert.strictEqual(method, 'GET', 'RetrieveProvisionedLanguages is a FUNCTION, not an action -- POST would 405');
  assert.strictEqual(apiPath, 'RetrieveProvisionedLanguages',
    'unbound function name, no entity-set prefix and no $-query -- a typo here fails open and silently disables the guard');
});

// The wiring, not just the function. `deps.provisionedLanguages` crosses three seams before it
// reaches the check -- build-model-app deps -> runSdkBuild opts -> provisionDataModel -> resolve --
// and a break at any one of them silently restores the old broken behaviour with every unit test
// above still green. This is the same reason the `deps.warn` wiring test exists.
test('an unprovisioned --language-code halts the real buildModelApp path (wiring, not just the unit)', async () => {
  const { sdk } = mockSdk();
  sdk.queryRecords = async (set) => {
    if (set === 'organization') return [{ languagecode: 1033 }];
    if (set === 'solution') return [];
    return [{ publisherid: 'pub-1' }];
  };
  let probed = 0;
  const r = await buildModelApp(
    desk,
    { apply: true, env: 'https://x', languageCode: 1036 },
    { sdk, warn: () => undefined, provisionedLanguages: async () => { probed += 1; return [1033]; } }
  ).then((x) => x, (e) => e);

  assert.strictEqual(probed, 1, 'deps.provisionedLanguages must actually reach the data-model phase');
  const message = (r && r.message) || (r && r.error) || JSON.stringify(r);
  assert.match(String(message), /1036 is not provisioned/,
    `the halt must surface from the real build path; got: ${JSON.stringify(r)}`);
});

// Same wiring, other entry point: provision-entities.js is the genpage data-model path and builds
// its own deps object, so it can regress independently of build-model-app.js.
test('an unprovisioned languageCode halts the real provisionEntities path too', async () => {
  const { provisionEntities } = require(path.join(__dirname, '..', 'provision-entities.js'));
  const input = {
    solution: { uniqueName: 'Default', publisherPrefix: 'cr' },
    entities: [{ schemaName: 'cr_a', displayName: 'A', pluralName: 'As', primaryAttribute: { schemaName: 'cr_name' }, columns: [] }],
    relationships: [],
    languageCode: 1036,
  };
  const provision = {
    queryRecords: async (set) => (set === 'organization' ? [{ languagecode: 1033 }] : [{ solutionid: 's', publisherid: 'p' }]),
    createPublisher: async () => ({ id: 'p' }),
    createSolution: async () => ({ id: 's' }),
  };
  let probed = 0;
  const r = await provisionEntities(input, { apply: true }, {
    sdk: mockSdk().sdk, provision, warn: () => undefined,
    provisionedLanguages: async () => { probed += 1; return [1033]; },
  }).then((x) => x, (e) => e);

  assert.strictEqual(probed, 1, 'deps.provisionedLanguages must reach the genpage data-model path');
  const message = (r && r.message) || (r && r.error) || JSON.stringify(r);
  assert.match(String(message), /1036 is not provisioned/,
    `the halt must surface from provisionEntities; got: ${JSON.stringify(r)}`);
});

// `readOrgLanguageCode` is the #455 counterpart to `readProvisionedLanguages`: it answers "what is
// this organization's base language" at TRANSPORT level, because `MakerSdkOptions.languageCode` is a
// construction-time option and the SDK that would normally read it does not exist yet.
//
// Its dangerous failure mode is the same one, and it is worth stating: `dataverseRequest` resolves
// { status, data } for EVERY HTTP response rather than throwing, so without a status gate an error
// envelope parses as "no rows" and silently becomes the 1033 fallback — the exact wrong answer in
// the non-English org this whole line of work exists for.
test('readOrgLanguageCode returns null (not a fallback) for a non-2xx response', async () => {
  const { readOrgLanguageCode } = require(path.join(__dirname, '..', 'lib', 'dataverse-auth.js'));
  // Live-verified 200 shape:
  //   { status: 200, data: { '@odata.context': '...', value: [ { languagecode: 1033, organizationid: '…' } ] } }
  const responses = {
    ok: { status: 200, data: { value: [{ '@odata.etag': 'W/"1"', languagecode: 1031, organizationid: 'x' }] } },
    forbidden: { status: 403, data: { error: { message: 'no access' } } },
    unauthorized: { status: 401, data: null },
    serverError: { status: 500, data: 'Internal Server Error' },
    empty: { status: 200, data: { value: [] } },
    noValue: { status: 200, data: {} },
    // A 4xx whose body happens to be well-shaped: decided by STATUS alone, like the sibling reader.
    forbiddenButShaped: { status: 403, data: { value: [{ languagecode: 1031 }] } },
  };
  const call = (k) => readOrgLanguageCode('https://contoso.crm.dynamics.com', async () => responses[k]);

  assert.strictEqual(await call('ok'), 1031, 'the base language is read from value[0].languagecode');
  for (const bad of ['forbidden', 'unauthorized', 'serverError', 'empty', 'noValue']) {
    assert.strictEqual(await call(bad), null, `"${bad}" must read as unknown, never as a language`);
  }
  assert.strictEqual(await call('forbiddenButShaped'), null,
    'a non-2xx is rejected on STATUS even when the body carries a usable row');
  assert.strictEqual(
    await readOrgLanguageCode('https://contoso.crm.dynamics.com', async () => { throw new Error('ENOTFOUND'); }),
    null, 'a throwing transport is unknown too — never a build failure'
  );
});

test('readOrgLanguageCode rejects values that are not real LCIDs', async () => {
  // An LCID is a 16-bit value. A malformed or out-of-range number reaching the SDK constructor would
  // stamp every FormXML label with a language Dataverse cannot serve, so garbage must read as
  // "unknown" and fall back, not be passed through.
  const { readOrgLanguageCode } = require(path.join(__dirname, '..', 'lib', 'dataverse-auth.js'));
  const at = (languagecode) => readOrgLanguageCode('https://x', async () => ({ status: 200, data: { value: [{ languagecode }] } }));
  for (const bad of [0, -1, 65536, 1e9, null, undefined, 'de-DE', '', NaN, 1033.5, {}, []]) {
    assert.strictEqual(await at(bad), null, `languagecode=${JSON.stringify(bad)} must be rejected`);
  }
  // Numeric strings are accepted — Dataverse has returned both shapes for Number-typed columns.
  assert.strictEqual(await at('1036'), 1036, 'a numeric string is a valid LCID');
  assert.strictEqual(await at(65535), 65535, 'the 16-bit boundary is valid');
});

test('readOrgLanguageCode queries the PLURAL entity set', async () => {
  // The singular `organization` 404s on the Web API — a live-verified trap that already cost this
  // project once. A stub that ignores its arguments would never catch the regression, so assert the
  // request itself.
  const { readOrgLanguageCode } = require(path.join(__dirname, '..', 'lib', 'dataverse-auth.js'));
  const calls = [];
  await readOrgLanguageCode('https://contoso.crm.dynamics.com', async (...args) => {
    calls.push(args);
    return { status: 200, data: { value: [{ languagecode: 1033 }] } };
  });
  assert.strictEqual(calls.length, 1, 'exactly one round trip');
  const [envUrl, method, apiPath] = calls[0];
  assert.strictEqual(envUrl, 'https://contoso.crm.dynamics.com');
  assert.strictEqual(method, 'GET');
  assert.match(apiPath, /^organizations\?/, 'PLURAL entity set — the singular form 404s');
  assert.match(apiPath, /\$select=languagecode/, 'projects only the column it needs');
  assert.match(apiPath, /\$top=1/, 'one row is enough; there is exactly one organization row');
});

// The BLOCKER this file exists to prevent: `buildModelApp` builds a FRESH literal for `runBuild`
// rather than spreading `opts`, so a field added to `opts` in `main()` is silently dropped unless it
// is forwarded by hand. `preResolvedLanguageCode` was, in exactly that way, and nothing caught it —
// the only other test touching it calls `provisionDataModel` directly, bypassing this seam entirely.
//
// Why the drop matters rather than merely wasting a round trip: without the pre-resolved value the
// data-model phase re-resolves with a second org read. On a transient failure of that read (429, socket
// timeout, token refresh mid-flight) it once fell back to 1033 while the SDK was already baked at the
// resolved LCID — a split-language app, which is the precise failure this threading exists to prevent —
// and it now stops a build the first read had already cleared.
test('buildModelApp forwards preResolvedLanguageCode to the build (the literal drops what it does not name)', async () => {
  const seen = [];
  const r = await buildModelApp(
    desk,
    // Deliberately CONTRADICTORY: if the pre-resolved value is forwarded it wins outright. If it is
    // dropped, the spec/flag value or the org read decides — and the assertion below names which.
    { apply: true, env: 'https://x', languageCode: 1031, preResolvedLanguageCode: 3082 },
    {
      sdk: (() => {
        const { sdk } = mockSdk();
        sdk.queryRecords = async (set) => {
          if (set === 'organization') return [{ languagecode: 1036 }];
          if (set === 'solution') return [];
          return [{ publisherid: 'pub-1' }];
        };
        const origColumn = sdk.createColumn;
        sdk.createColumn = async (l, o) => { seen.push(o); return origColumn ? origColumn(l, o) : { logicalName: 'x', metadataId: 'c' }; };
        return sdk;
      })(),
      warn: () => undefined,
    }
  );
  assert.ok(r.ok, JSON.stringify(r.errors || []));
  const withLang = seen.filter((o) => o && o.languageCode !== undefined);
  assert.ok(withLang.length > 0, 'the build created label-bearing columns');
  for (const o of withLang) {
    assert.strictEqual(o.languageCode, 3082,
      'the PRE-RESOLVED language must reach the data-model phase — 1031 means the flag won, 1036 means the org read won, undefined means the literal dropped it');
  }
});

// The stale-warning regression. `--language-code` used to be consumed only by `data-model`, so the
// warning said so. Since #455 the SDK also stamps forms, dashboards and sitemap titles, and a
// warning that tells a user their flag was ignored — while the build is faithfully applying it — is
// worse than no warning, because it stops them investigating a real problem.
test('--language-code only warns "no effect" for phases that genuinely create no labels', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'build-model-app.js'), 'utf8');
  const m = /const LANGUAGE_CONSUMING_PHASES = \[([^\]]+)\]/.exec(src);
  assert.ok(m, 'the phase list is declared as a named constant, not inlined into the condition');
  const listed = m[1].split(',').map((s) => s.trim().replace(/['"]/g, '')).filter(Boolean);
  for (const phase of ['data-model', 'forms', 'dashboards', 'app-shell']) {
    assert.ok(listed.includes(phase),
      `'${phase}' stamps an authoring language and must not be reported as unaffected by --language-code`);
  }
  // Phases that create no labels must NOT be listed, or the warning never fires when it should.
  for (const phase of ['publish', 'sample-data', 'pages']) {
    assert.ok(!listed.includes(phase), `'${phase}' creates no labels and must not suppress the warning`);
  }
});

test('the verify options carry the ACTUAL phase list, not a constant', () => {
  // The previous assertion was `'phases' in receivedOpts`, which any value satisfies — including a
  // hardcoded constant or an explicit undefined. So the --changed-only fast path
  // could be broken again with the suite green by replacing `opts.phases` with a literal.
  //
  // Asserted on the SOURCE because the value has to be the caller's own `opts.phases`: a test that
  // merely passes a phase list through would still accept `phases: PHASES`.
  const src = fs.readFileSync(path.join(__dirname, '..', 'build-model-app.js'), 'utf8');
  assert.match(src, /deps\.verify\(spec, \{ environmentSkipped: r\.skipped, phases: opts\.phases(, baselineSpec: opts\.baselineSpec)?(, languageCode: opts\.languageCode, preResolvedLanguageCode: opts\.preResolvedLanguageCode)?(, appDir: opts\.appDir)?(, configurationBindings: opts\.configurationBindings)?(, managedManifest)? \}\)/,
    'verify must receive the invocation\'s OWN phases — a constant re-breaks the --changed-only fast path');
});

test('a phase-limited build forwards its phase subset to verify', async () => {
  // The behavioural half: drive a real phase-limited build and confirm the subset arrives.
  // `--stage data` is used because `--apply` refuses arbitrary partial ranges — only a full build,
  // exactly `STAGES.data`, or the `--changed-only` pages fast apply are sanctioned (design §14), and
  // a refused build never reaches verify at all.
  const { STAGES } = require('../../engine/support/stages.js');
  const { sdk } = mockSdk();
  let receivedOpts = null;
  const verify = async (s, o) => { receivedOpts = o; return { ok: true, checks: [], missing: [] }; };
  await buildModelApp(desk, { apply: true, env: 'https://x', verify: true, phases: STAGES.data }, { sdk, verify });
  assert.ok(receivedOpts, 'verify must run');
  assert.deepStrictEqual(receivedOpts.phases, STAGES.data,
    'verify cannot tell which checks are inapplicable without the real phase list');
});

test('verify NARRATES an environment-gated skip — a green PASS must never hide one', async () => {
  // The guarantee that makes "not a check at all" safe rather than a lie. Without this line a gated
  // build prints "✓ verify PASS (14/14 present)" with no hint that a declared rule was never checked,
  // and the JSON result carries no trace either.
  const { sdk } = mockSdk();
  const cap = logCapture();
  const verify = async () => ({
    ok: true, checks: [{ kind: 'entity', name: 'a', present: true }], missing: [],
    environmentSkipped: ['business-rule:new_ticket.Lock notes'],
  });
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', verify: true }, { sdk, verify, log: cap.log });
  assert.match(cap.logs.join('\n'), /not applicable on this environment/, 'the human channel');
  assert.match(cap.logs.join('\n'), /business-rule:new_ticket\.Lock notes/, 'and it must NAME what was skipped');
  assert.deepStrictEqual(r.verify.environmentSkipped, ['business-rule:new_ticket.Lock notes'],
    'the machine channel — this is what emitResult serializes');
});

test('a phase-skipped check is narrated DIFFERENTLY from an environment-gated one', async () => {
  // Both used to share one message. On a HEALTHY environment every --changed-only fast apply runs
  // `phases: ['pages']`, so every business rule was reported as "not applicable on this environment"
  // — telling an operator whose environment works fine that it does not. Wrong 100% of the time on
  // the normal fast-apply path.
  const { sdk } = mockSdk();
  const cap = logCapture();
  const verify = async () => ({
    ok: true, checks: [{ kind: 'entity', name: 'a', present: true }], missing: [],
    phaseSkipped: ['business-rule:new_ticket.Lock notes'],
  });
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', verify: true }, { sdk, verify, log: cap.log });
  assert.match(cap.logs.join('\n'), /phase did not run/, 'it must say the PHASE did not run');
  assert.doesNotMatch(cap.logs.join('\n'), /not applicable on this environment/,
    'and must NOT blame the environment, which is working fine');
  assert.deepStrictEqual(r.verify.phaseSkipped, ['business-rule:new_ticket.Lock notes']);
});

// A build run with `--language-code` writes its form labels in that language, which need not be the organization's. The build already knows
// which — the flag, and what its SDK was made for — so it tells verify, which would otherwise hold a correctly published caption to the
// organization's language and call it missing: a false `verify FAIL` for the build that had just written it.
test('the build hands verify the language it wrote its labels in', async (t) => {
  const { sdk } = mockSdk();
  let received = null;
  const verify = async (s, o) => { received = o; return { ok: true, checks: [], missing: [] }; };
  await buildModelApp(desk, { apply: true, env: 'https://x', verify: true, languageCode: 1036, preResolvedLanguageCode: 1036 }, { sdk, verify });
  assert.strictEqual(received.languageCode, 1036, 'the --language-code the build was given');
  assert.strictEqual(received.preResolvedLanguageCode, 1036, 'and the language its SDK was made for, which is what every label was written in');
  // A build that resolved its language itself (the organization's, with no flag) hands over what it resolved.
  await buildModelApp(desk, { apply: true, env: 'https://x', verify: true, preResolvedLanguageCode: 1031 }, { sdk, verify });
  assert.strictEqual(received.languageCode, undefined);
  assert.strictEqual(received.preResolvedLanguageCode, 1031);
  // The rest of the options are exactly what they were, and the app folder, from which verify reads a web resource's contentPath to
  // compare its deployed content, and the workspace's managed manifest (read afresh after the build, as the standalone verify reads it).
  assert.deepStrictEqual(Object.keys(received).sort(), ['appDir', 'baselineSpec', 'configurationBindings', 'environmentSkipped', 'languageCode', 'managedManifest', 'phases', 'preResolvedLanguageCode']);
  // A folder of the test's own: a build with an app folder and no workspace takes its build lease in <appDir>/.maker-workspace, and the
  // samples folder (what this once passed) is walked by other tests running at the same time.
  const appDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'verify-appdir-'));
  t.after(() => fs.rmSync(appDir, { recursive: true, force: true }));
  await buildModelApp(desk, { apply: true, env: 'https://x', verify: true, appDir }, { sdk, verify });
  assert.strictEqual(received.appDir, appDir, 'the folder the build read the spec\'s sources from');
});

test('verify NARRATES what it could not verify beside its PASS — it is neither a pass nor a failure — and the result carries it', async () => {
  const { sdk } = mockSdk();
  const cap = logCapture();
  const unverified = ['form-labels:new_ticket.Main (the label of tab \'tab_main\' was not compared: the language the build wrote it in could not be established (503). Pass --language-code <lcid> or set "languageCode" in the spec to compare it)'];
  const verify = async () => ({ ok: true, checks: [{ kind: 'entity', name: 'a', present: true }], missing: [], unverified });
  const r = await buildModelApp(desk, { apply: true, env: 'https://x', verify: true }, { sdk, verify, log: cap.log });
  assert.match(cap.logs.join('\n'), /✓ verify PASS \(1\/1 present\)/, 'what was checked passed');
  assert.match(cap.logs.join('\n'), /⊘ 1 check could not be verified — it is neither passed nor failed/, 'the human channel says so');
  assert.ok(cap.logs.some((l) => l.includes(unverified[0])), 'and names what, with the reason');
  assert.strictEqual(r.verify.ok, true, 'it is not a failure');
  assert.deepStrictEqual(r.verify.unverified, unverified, 'the machine channel — this is what emitResult serializes');
});

// A build run in a language the environment's form read does not show: live, Spanish (3082) captions in an organization whose base language is English
// (1033), read back with the form's labels in English only. The build wrote what the spec says; its own verify cannot read it back, and says so — the
// captions are listed unverified, neither passed nor failed, and the build is not reported as a partial one.
test('the build\'s own verify of a form whose read carries no label in the language it wrote ends PASS — the captions are narrated unverified, not failed', async () => {
  const spanish = {
    solution: { uniqueName: 'FormProbe', displayName: 'Form Probe', publisherPrefix: 'new' },
    app: { name: 'Form Probe', uniqueName: 'new_formprobe' },
    entities: [{ schemaName: 'new_ticket', displayName: 'Ticket', existing: true, primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [] }],
    forms: [{ entity: 'new_ticket', name: 'Main', formType: 'Main', layout: 'explicit', prune: false, notes: false,
      tabs: [{ name: 'tab_main', label: 'Resumen', sections: [{ name: 'sec_main', label: 'Detalles', columns: 1, fields: ['new_name'] }] }] }],
  };
  // What the read returns: every label in 1033.
  const formxml = '<form><tabs><tab id="{1}" name="tab_main" expanded="true" visible="true"><labels><label description="Overview" languagecode="1033" /></labels><columns><column width="100%"><sections>'
    + '<section id="{2}" name="sec_main" showlabel="true" visible="true" columns="1"><labels><label description="Basics" languagecode="1033" /></labels><rows><row><cell id="{3}"><control id="new_name" classid="{4273EDBD-AC1D-40D3-9FB2-095C621B552D}" datafieldname="new_name" /></cell></row></rows></section>'
    + '</sections></column></columns></tab></tabs><DisplayConditions Order="0" FallbackForm="true"><Everyone /></DisplayConditions></form>';
  const reader = {
    findTable: async () => ({ logicalName: 'new_ticket' }),
    findColumns: async () => [{ logicalName: 'new_name' }],
    sitemapXml: async () => '',
    queryRecords: async (set) => (set === 'systemform' ? [{ formid: 'f1', name: 'Main', objecttypecode: 'new_ticket', type: 2, isdefault: true }] : []),
    formTopology: async () => formxml,
  };
  const cap = logCapture();
  const r = await buildModelApp(spanish, { apply: true, verify: true, env: 'https://contoso.crm.dynamics.com', languageCode: 3082, preResolvedLanguageCode: 3082 }, {
    log: cap.log,
    // The build itself is not what this test is about: its verification step runs for real, over the form that build wrote.
    runBuild: async () => ({ ok: true, dryRun: false, created: {}, skipped: {} }),
    verify: (s, options) => verifySpec(s, reader, options),
  });
  const logs = cap.logs.join('\n');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.verify.ok, true, `no caption is reported missing: ${JSON.stringify(r.verify.missing)}`);
  assert.deepStrictEqual(r.verify.missing, []);
  assert.strictEqual(r.verify.present, r.verify.total, 'every check that was made passed');
  assert.deepStrictEqual(r.verify.unverified, ['form-labels:new_ticket.Main (the labels of tab \'tab_main\', section \'sec_main\' in language 3082 were not compared: '
    + 'the environment\'s form read returns labels only in 1033, so labels written in 3082 cannot be read back from it. Check them in Power Apps with that language, or verify in a language the read carries)'], 'the machine channel');
  assert.match(logs, /✓ verify PASS/);
  assert.match(logs, /⊘ 1 check could not be verified — it is neither passed nor failed/, 'the human channel says so');
  assert.ok(cap.logs.some((l) => l.includes(r.verify.unverified[0])), 'and names what, with the reason');
  assert.doesNotMatch(logs, /form-topology/, 'the captions are not reported as a failed check');
});

// #587 item 3 — a plain `--apply` called invalidateSnapshot but DISCARDED its `{ ok, reason }`
// result and swallowed any throw, under a "never block a build" rationale. That is not cosmetic:
// the snapshot is what a later `--changed-only` run trusts to decide what it may SKIP, so an
// eligible snapshot surviving a full apply lets that run certify pre-apply state and skip work this
// apply just made necessary. Halting costs a retry; continuing costs a silently incomplete deploy.
//
// The first version of this test was SOURCE-LEVEL, and proved worthless:
// both `if (false && …)` and a catch manufacturing `{ ok: true }` left all 74 tests green. The
// guard is now an exported function, so it is tested by BEHAVIOUR instead.
test('#587 the snapshot guard refuses every outcome that is not a definite success', () => {
  const calls = [];
  const storeReturning = (value) => ({
    invalidateSnapshot: (dir) => { calls.push(dir); if (typeof value === 'function') return value(); return value; },
  });

  // The only accepted outcome, including the "nothing to invalidate" case an ordinary first build
  // produces — so this is not a blanket refusal.
  assert.deepStrictEqual(
    assertSnapshotInvalidated(storeReturning({ ok: true, generation: 'g1' }), 'WS'),
    { ok: true, generation: 'g1' });
  assert.deepStrictEqual(
    assertSnapshotInvalidated(storeReturning({ ok: true, reason: 'no snapshot to invalidate', generation: null }), 'WS').ok,
    true);
  assert.deepStrictEqual(calls, ['WS', 'WS'], 'the workspace dir must be passed through');

  // Everything else must halt BEFORE the mutation engine runs.
  for (const [label, value] of [
    ['lease contention', { ok: false, reason: 'workspace lease held by pid 123' }],
    ['a thrown error', () => { throw new Error('EACCES: permission denied'); }],
    ['undefined', undefined],
    ['null', null],
    ['a malformed return', { status: 'fine' }],
    ['ok as a truthy non-true', { ok: 'yes' }],
  ]) {
    assert.throws(
      () => assertSnapshotInvalidated(storeReturning(value), 'WS'),
      /refusing to apply/,
      `${label} must halt the apply`);
  }

  // The reason reaches the operator — "it failed" without saying why is not actionable when the
  // realistic cause is another run holding the lease.
  assert.throws(
    () => assertSnapshotInvalidated(storeReturning({ ok: false, reason: 'workspace lease held by pid 123' }), 'WS'),
    /workspace lease held by pid 123/);
});

// …and the WIRING, which a behavioural test of the function alone cannot cover: main() must
// actually call it, and only when applying.
test('#587 a plain --apply calls the snapshot guard before building', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'build-model-app.js'), 'utf8');
  const i = src.indexOf('r = await buildModelApp(spec, opts, deps);');
  assert.ok(i > -1, 'the build call must still be findable for this check to mean anything');
  const before = src.slice(Math.max(0, i - 1500), i);
  assert.match(before, /if \(opts\.apply\) assertSnapshotInvalidated\(applySnapshotStore, workspaceDir\);/,
    'the guard must run, gated on apply, immediately before the mutation engine');
});

test('main changed-only full-fast-noop cycle uses the real flow', async () => {
  const os = require('node:os');
  const { loadCli } = require('./helpers/cli-harness.js');
  const { oldRouteSeam } = require('./helpers/old-route-seam.js');
  const { makeSimpleMockSdk } = require('./helpers/mock-sdk.js');
  const { withPageType, PAGE_TYPE } = require('./helpers/page-component-type.js');
  const snapshotStore = require('../lib/apply-snapshot-store.js');
  const { sha256 } = require('../lib/hash.js');
  const genpageSdk = require('../lib/genpage-sdk.js');
  const scriptsDir = path.join(__dirname, '..');
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'main-changed-only-'));
  const workspaceDir = path.join(appDir, '.maker-workspace');
  const specPath = path.join(appDir, 'app-spec.json');
  const env = 'https://contoso.crm.dynamics.com';
  const orgId = '11111111-0000-4000-8000-000000000001';
  const appIds = ['22222222-0000-4000-8000-000000000001', '22222222-0000-4000-8000-000000000002', '22222222-0000-4000-8000-000000000003'];
  const appUniqueValue = '33333333-0000-4000-8000-000000000001';
  const sitemapId = '44444444-0000-4000-8000-000000000001';
  const pageIds = {
    Overview: '55555555-0000-4000-8000-000000000001',
    Detail: '55555555-0000-4000-8000-000000000002',
  };
  const spec = {
    ...pageBearingSpec(),
    solution: { uniqueName: 'ChangedOnlySln', publisherPrefix: 'contoso' },
    app: { name: 'Renamed App', uniqueName: 'contoso_liveidentity' },
    entities: [{ schemaName: 'contoso_item', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
    pages: [
      { key: 'overview', name: 'Overview', navigatesTo: [{ targetKey: 'detail' }], source: { kind: 'tsx', codeFile: 'overview.tsx' } },
      { key: 'detail', name: 'Detail', source: { kind: 'tsx', codeFile: 'detail.tsx' } },
    ],
    // A new app is created with its navigation minus the pages, and Dataverse refuses a navigation with nothing left
    // (lib/app-navigation.js), so the first run builds an app that has an entry that is not a page beside its pages.
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Pages', subAreas: [{ page: 'overview' }, { page: 'detail' }, { url: 'https://contoso.example/help', title: 'Help' }] }] }] },
  };
  const state = { orgId, app: null, creates: 0, table: null, resources: new Map(), pages: new Map(), failDownload: false, left: [] };
  const { sdk } = makeSimpleMockSdk();
  const writes = [];
  const uploads = [];
  const whoAmI = [];
  const sdkTempDirs = [];
  // What the last run printed on stderr (see runMain).
  let lastStderr = '';
  const createArtifact = sdk.createArtifact;
  sdk.createArtifact = (type, def) => {
    if (type !== 'app') return createArtifact(type, def);
    state.app = { ...jclone(def), id: appIds[state.creates++] };
    return jclone(state.app);
  };
  sdk.initWorkspace = async () => {};
  sdk.listArtifacts = async () => state.app ? [{ id: state.app.id, isDirty: false }] : [];
  sdk.findArtifact = async (type, identity) => {
    assert.strictEqual(type, 'app');
    assert.strictEqual(identity.uniqueName, spec.app.uniqueName, 'rebuild resolves the immutable app name');
    return state.app && state.app.id;
  };
  sdk.fetchArtifact = async (type, id) => {
    assert.strictEqual(type, 'app');
    assert.strictEqual(id, state.app.id);
    return jclone(state.app);
  };
  sdk.getArtifact = async (type, id) => {
    assert.strictEqual(type, 'app');
    assert.strictEqual(id, state.app.id);
    return jclone(state.app);
  };
  sdk.updateElement = async (type, id, pointer, value) => {
    assert.strictEqual(type, 'app');
    assert.strictEqual(id, state.app.id);
    jpSet(state.app, pointer, jclone(value));
    return jclone(state.app);
  };
  sdk.createTable = async (o) => {
    state.table = { logicalName: o.schemaName.toLowerCase(), entitySetName: `${o.schemaName.toLowerCase()}s`, isCustom: true };
    return state.table;
  };
  sdk.findTables = async () => state.table ? [state.table] : [];
  sdk.findColumns = async () => [{ logicalName: 'contoso_name' }];
  sdk.createWebResource = async (o) => {
    const row = { webresourceid: `wr-${state.resources.size + 1}`, name: o.name, content: Buffer.from(o.content || '', 'utf8').toString('base64') };
    state.resources.set(o.name, row);
    return { id: row.webresourceid, name: row.name };
  };
  sdk.updateWebResource = async (id, o) => {
    const row = [...state.resources.values()].find((r) => r.webresourceid === id);
    assert.ok(row, `web resource ${id} exists`);
    row.content = Buffer.from(o.content, 'utf8').toString('base64');
  };
  // The page table's component type is answered first: the build's pages join the spec's solution (engine/features/pages/solution.js).
  sdk.dataverse = { get: withPageType(async (url) => {
    // The shared-page scan lists the apps that were never published: the one app here is published, so it is the only row.
    if (url.startsWith('/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()')) {
      return { status: 200, body: { value: state.app ? [{ appmoduleid: state.app.id, appmoduleidunique: appUniqueValue, uniquename: spec.app.uniqueName, componentstate: 0 }] : [] } };
    }
    assert.match(url, /^\/EntityDefinitions\(LogicalName='/);
    return state.table && !url.includes("LogicalName='entity'")
      ? { status: 200, body: { LogicalName: state.table.logicalName, EntitySetName: state.table.entitySetName } }
      : { status: 404, body: {} };
  }) };
  sdk.queryRecords = async (set, o = {}) => {
    const filter = o.filter || '';
    if (set === 'appmodule') {
      if (filter) assert.strictEqual(filter, `uniquename eq '${spec.app.uniqueName}'`);
      return state.app ? [{ appmoduleid: state.app.id, appmoduleidunique: appUniqueValue, uniquename: spec.app.uniqueName }] : [];
    }
    if (set === 'appmodulecomponent') {
      assert.match(filter, new RegExp(`_appmoduleidunique_value eq ${appUniqueValue}`));
      return /componenttype eq 62/.test(filter) ? [{ objectid: sitemapId, componenttype: 62 }] : [];
    }
    if (set === 'sitemap') {
      if (/sitemapnameunique eq/.test(filter)) return [{ sitemapid: sitemapId }];
      assert.strictEqual(filter, `sitemapid eq ${sitemapId}`);
      // Render the page membership from the real engine's app definition, not from the desired spec.
      const subareas = state.app.siteMap.areas.flatMap((a) => a.groups.flatMap((g) => g.subAreas || []));
      return [{ sitemapxml: `<SiteMap><Area><Group>${subareas.filter((s) => s.genPageId).map((s) => `<SubArea GenPageId="${s.genPageId}"/>`).join('')}</Group></Area></SiteMap>` }];
    }
    if (set === 'webresource') {
      const name = (filter.match(/name eq '([^']+)'/) || [])[1];
      const row = state.resources.get(name);
      return row ? [row] : [];
    }
    if (set === 'uxagentproject') {
      return [...state.pages.values()].filter((p) => filter.includes(`uxagentprojectid eq ${p.pageId.toLowerCase()}`))
        .map((p) => ({ uxagentprojectid: p.pageId, name: p.name }));
    }
    if (set === 'publisher') return [{ publisherid: 'publisher-1' }];
    return [];
  };
  for (const method of Object.keys(sdk).filter((name) => /^(create|update|push|publish|add|remove|set|enrich|seed)/.test(name))) {
    const original = sdk[method];
    sdk[method] = (...args) => { writes.push({ method, args }); return original(...args); };
  }
  // The page backend the build and verify make (lib/genpage-sdk.js `makeGenpageSdk`), over the pages this fake environment holds: a write records what it was sent, and a read answers the page
  // as the last write left it — or fails, as a verification read that cannot reach the service does. Every backend made through the seam is kept, to see that each was disposed.
  const backends = [];
  const answer = (o, pageId) => ({ pageId, name: o.name, publish: { kind: 'verified', detail: '' }, warnings: [] });
  const makeBackend = () => {
    const backend = {
      disposed: false,
      enumerateEnv: async () => {
        const pages = [...state.pages.values()].map((p) => ({ pageId: p.pageId, name: p.name }));
        return { ok: true, ids: pages.map((p) => p.pageId.toLowerCase()), pages };
      },
      create: async (o) => {
        const pageId = pageIds[o.name];
        uploads.push({ name: o.name, pageId, requestedId: null, code: o.source });
        state.pages.set(pageId, { pageId, name: o.name, code: o.source });
        return answer(o, pageId);
      },
      update: async (id, o) => {
        uploads.push({ name: o.name, pageId: id, requestedId: id, code: o.source });
        state.pages.set(id, { pageId: id, name: o.name, code: o.source });
        return answer(o, id);
      },
      read: async (id) => {
        if (state.failDownload) throw new Error('offline verification download failed');
        const page = state.pages.get(id);
        return { id, name: page.name, source: page.code, dataSources: [], conversation: [] };
      },
      dispose: () => { backend.disposed = true; return { left: state.left }; },
    };
    backends.push(backend);
    return backend;
  };
  const genpageModule = { ...genpageSdk, makeGenpageSdk: (url) => {
    assert.strictEqual(url, env);
    return makeBackend();
  } };
  // Only transport/SDK construction is fake: main, buildModelApp, engine, verifier, flow and snapshot
  // store remain real. Loading the engine with the page-backend seam avoids replacing the build with a stub.
  // The writer binds the backend factory where the pages phase lives (lib/build-writer/pages.js), so the stand-in is installed at the backend's
  // own module and the whole writer is loaded again over it.
  const engine = require('./helpers/fresh-writer.js').loadWriterFresh(undefined, { stubs: { [require.resolve('../lib/genpage-sdk.js')]: genpageModule } });
  const previousPath = process.env.PATH;
  process.env.PATH = path.dirname(process.execPath);
  const assertCleaned = () => {
    for (const dir of sdkTempDirs) assert.strictEqual(fs.existsSync(dir), false, `temporary workspace removed: ${dir}`);
    assert.deepStrictEqual(backends.filter((b) => !b.disposed).length, 0, 'every page backend the run made was disposed — each holds a workspace of page sources');
    assert.strictEqual(fs.existsSync(snapshotStore.leasePath(workspaceDir)), false, 'snapshot lease released');
    assert.strictEqual(fs.existsSync(path.join(workspaceDir, '.pageref-deploy')), false, 'no page staging folder is made');
  };
  const runMain = async (exitCode = 0) => {
    writes.length = uploads.length = 0;
    const authCli = loadCli(path.join(scriptsDir, 'lib', 'dataverse-auth.js'));
    const auth = {
      ...authCli.exports,
      preflightAuth: async (url, opts) => {
        assert.strictEqual(url, env);
        // The build only uses the verdict, so it must not pay the success-path `az account show`.
        assert.strictEqual(opts && opts.identityOnSuccess, false);
        return { ok: true };
      },
      readOrgLanguageCode: async (url) => { assert.strictEqual(url, env); return 1033; },
      dataverseRequest: async (...args) => {
        // The read goes out on the run's Node socket: no body, and options that carry the socket.
        assert.deepStrictEqual(args.slice(0, 4), [env, 'GET', 'WhoAmI', undefined]);
        assert.strictEqual(typeof args[4].request, 'function');
        whoAmI.push(state.orgId);
        return { status: 200, data: { OrganizationId: state.orgId } };
      },
      emitResult: (ok, result) => { assertCleaned(); authCli.exports.emitResult(ok, result); },
    };
    const entityProvision = loadCli(path.join(scriptsDir, 'lib', 'entity-provision.js'), { requires: { './dataverse-auth.js': auth } }).exports;
    const cli = loadCli(path.join(scriptsDir, 'build-model-app.js'), {
      argv: ['--env', env, '--spec', '@' + specPath, '--apply', '--changed-only'],
      env: { PATH: path.dirname(process.execPath), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
      requires: {
        './lib/dataverse-auth.js': auth,
        './lib/entity-provision.js': entityProvision,
        './lib/sdk-build.js': engine,
        './lib/genpage-sdk.js': genpageModule,
        './lib/sdk-http-client.js': { createAzHttpClient: () => ({}), SQL_DEADLOCK_VICTIM: /Sql Number: 1205/ },
        './lib/maker-sdk.js': {
          createNodeWorkspaceStorage: (dir) => { if (dir !== workspaceDir) sdkTempDirs.push(dir); return { dir }; },
          createMakerSdk: (o) => { assert.strictEqual(o.instanceUrl, env); assert.strictEqual(o.languageCode, 1033); return sdk; },
        },
        ...oldRouteSeam('its doubles replace the entry\'s SDK and HTTP client factories, which the engine host does not use'),
      },
    });
    await assert.rejects(cli.main(), (e) => e.exitCode === exitCode, cli.stderrText());
    assert.strictEqual(authCli.exitCode, exitCode, 'the real emitter uses effective build/verify success');
    assertCleaned();
    lastStderr = cli.stderrText();
    return JSON.parse(authCli.stdoutText());
  };
  try {
    const overviewCode = 'export default function Overview(){ Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_detail" }); return null; }';
    fs.writeFileSync(specPath, JSON.stringify(spec), 'utf8');
    fs.writeFileSync(path.join(appDir, 'overview.tsx'), overviewCode, 'utf8');
    fs.writeFileSync(path.join(appDir, 'detail.tsx'), 'export default function Detail(){ return null; }', 'utf8');
    const full = await runMain();
    assert.strictEqual(full.ok, true);
    assert.strictEqual(full.verify.ok, true);
    assert.strictEqual(full.changedOnly.decision, 'full');
    assert.deepStrictEqual(uploads.map((u) => u.name).sort(), ['Detail', 'Overview']);
    assert.ok(writes.some((w) => w.method === 'createTable'), 'first apply runs the data model');
    const baseline = snapshotStore.readSnapshot(workspaceDir);
    assert.strictEqual(baseline.eligible, true, 'a verified fresh full apply establishes eligibility');
    assert.strictEqual(baseline.orgId, orgId);
    assert.strictEqual(baseline.envUrl, env);
    assert.strictEqual(baseline.appUniqueName, spec.app.uniqueName);
    assert.strictEqual(baseline.appId, appIds[0]);
    assert.deepStrictEqual(baseline.debt, []);
    assert.deepStrictEqual(Object.keys(baseline.artifacts.pages).sort(), ['detail', 'overview']);
    assert.strictEqual(baseline.artifacts.pages.detail.pageId, pageIds.Detail);
    assert.strictEqual(whoAmI.length, 2, 'main resolves fresh identity before and after the full build');

    const changedCode = overviewCode.replace('return null;', 'const revised = true; return null;');
    const deployedCode = changedCode.replace('"PAGEREF_detail"', JSON.stringify(pageIds.Detail));
    fs.writeFileSync(path.join(appDir, 'overview.tsx'), changedCode, 'utf8');
    const fast = await runMain();
    assert.strictEqual(fast.ok, true);
    assert.strictEqual(fast.changedOnly.decision, 'fast');
    assert.strictEqual(fast.verify.ok, true);
    assert.deepStrictEqual(fast.changedOnly.pageKeys, ['overview']);
    assert.deepStrictEqual(uploads, [{ name: 'Overview', pageId: pageIds.Overview, requestedId: pageIds.Overview, code: deployedCode }]);
    // Each page is re-asserted in the spec's solution, as the manifest is: the one the fast apply writes, and the one it leaves as it is (sdk-build.js, the page manifest
    // step), which gets the add and no write. This double keeps no solution, so none of them is found there and each is added.
    assert.ok(writes.every((w) => w.method === 'updateWebResource' || (w.method === 'addSolutionComponent' && (w.args[0].componentType === 61
      || (w.args[0].componentType === PAGE_TYPE && [pageIds.Overview, pageIds.Detail].includes(w.args[0].componentId))))),
      `fast apply writes only the page manifest and the solution membership of the app's pages, never the data model or sitemap: ${JSON.stringify(writes)}`);
    assert.deepStrictEqual(writes.filter((w) => w.method === 'addSolutionComponent' && w.args[0].componentType === PAGE_TYPE).map((w) => [w.args[0].componentId, w.args[0].addRequiredComponents]),
      [[pageIds.Overview, true], [pageIds.Detail, true]], 'both pages are in the spec\'s solution, with their files: the changed one as it is written, the other once the pages are');
    const eligible = snapshotStore.readSnapshot(workspaceDir);
    assert.strictEqual(eligible.eligible, true);
    assert.notStrictEqual(eligible.generation, baseline.generation);
    assert.strictEqual(eligible.artifacts.pages.overview.sourceSha, sha256(changedCode));
    assert.strictEqual(eligible.artifacts.pages.overview.deployedSha, sha256(deployedCode), 'snapshot records the actual nav-resolved upload, not the canonical source hash');
    assert.deepStrictEqual(eligible.artifacts.pages.detail, baseline.artifacts.pages.detail, 'unchanged page identity and hashes survive');

    const snapshotBytes = fs.readFileSync(snapshotStore.snapshotPath(workspaceDir));
    const noop = await runMain();
    assert.strictEqual(noop.ok, true);
    assert.strictEqual(noop.noop, true);
    assert.strictEqual(noop.changedOnly.decision, 'noop');
    assert.deepStrictEqual(writes, [], 'NOOP makes no SDK writes');
    assert.deepStrictEqual(uploads, [], 'NOOP makes no page writes');
    assert.deepStrictEqual(fs.readFileSync(snapshotStore.snapshotPath(workspaceDir)), snapshotBytes, 'NOOP leaves the snapshot byte-identical');

    fs.writeFileSync(path.join(appDir, 'overview.tsx'), changedCode + '\n', 'utf8');
    state.failDownload = true;
    const failedVerify = await runMain(1);
    assert.strictEqual(failedVerify.ok, true, 'the upload succeeded, but verification did not');
    assert.strictEqual(failedVerify.changedOnly.decision, 'fast');
    assert.strictEqual(failedVerify.verify.ok, false);
    assert.ok(failedVerify.verify.missing.some((m) => /offline verification download failed/.test(m)));
    assert.strictEqual(snapshotStore.readSnapshot(workspaceDir).eligible, false, 'failed verification cannot re-bless the baseline');
    state.failDownload = false;
    fs.writeFileSync(path.join(appDir, 'overview.tsx'), changedCode, 'utf8');

    for (const identity of ['foreign-org', 'foreign-app', 'deleted']) {
      snapshotStore.writeSnapshotAtomic(workspaceDir, eligible);
      state.orgId = identity === 'foreign-org' ? '11111111-0000-4000-8000-000000000002' : orgId;
      if (identity === 'foreign-app') state.app.id = appIds[2];
      if (identity === 'deleted') state.app = null;
      // A page workspace each backend could not remove: the pages phase's own backend and the inline verify's each say so (dispose() answers `{ left }`), and the run still succeeds.
      state.left = ['C:\\temp\\genpage-x1y2z3'];
      const fallback = await runMain();
      state.left = [];
      assert.strictEqual(lastStderr.split('page source may be left on disk: C:\\temp\\genpage-x1y2z3').length - 1, 2, `${identity}: said by the pages phase's backend and by the inline verify's`);
      assert.strictEqual(fallback.ok, true);
      assert.strictEqual(fallback.changedOnly.decision, 'full', `${identity} identity cannot NOOP`);
      assert.strictEqual(fallback.verify.ok, true);
      assert.match(fallback.changedOnly.reason, identity === 'foreign-org' ? /orgId/ : identity === 'foreign-app' ? /appId/ : /app not found live/);
      assert.deepStrictEqual(uploads.map((u) => u.name).sort(), ['Detail', 'Overview'], 'identity fallback runs all pages');
      assert.ok(writes.some((w) => w.method === 'updateElement' && w.args[2] === '/siteMap'), 'identity fallback performs a full sitemap build');
      assert.strictEqual(fallback.created.app, identity === 'foreign-org' ? appIds[0] : identity === 'foreign-app' ? appIds[2] : appIds[1]);
      assert.strictEqual(snapshotStore.readSnapshot(workspaceDir).eligible, identity === 'deleted', 'only the proven fresh replacement is eligible');
    }
  } finally {
    process.env.PATH = previousPath;
    for (const dir of sdkTempDirs) fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(appDir, { recursive: true, force: true });
  }
  assert.strictEqual(fs.existsSync(appDir), false, 'the test removes its durable temporary state too');
});

// --- --preview-push: what the dry run prints of the push preview (lib/push-preview.js), and what the engine is handed ---
const previewDryRun = async (pushPreview, { opts = {}, deps = {} } = {}) => {
  const logs = [];
  const handed = [];
  const r = await buildModelApp(desk, { apply: false, env: 'https://x', previewPush: true, ...opts }, {
    log: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)),
    runBuild: async (s, o) => { handed.push(o); return { ok: true, dryRun: true, livePlan: true, planItems: [{ phase: 'forms', label: 'form', state: 'reuse' }], plan: ['form [reuse]'], ...(pushPreview ? { pushPreview } : {}) }; },
    ...deps,
  });
  return { r, out: logs.join('\n'), handed };
};

test('--preview-push: an item the build has no typed change for, and one a batch did not answer, are printed by their reasons — never as ready', async () => {
  const { out } = await previewDryRun({
    ok: true, previews: [], notPrepared: [], requiresSchema: [],
    notEvaluated: [{ key: 'item:0', reason: 'noTypedTarget' }, { key: 'form:new_ticket:Ticket', reason: 'notInBatch' }, { key: 'view:new_ticket:Open', reason: 'somethingNew' }],
    allEvaluated: false, summary: { ready: 0, refused: 0, unknown: 0, requiresSchema: 0, notPrepared: 0, notEvaluated: 3 }, writeAttempts: 0,
    disclaimer: 'A preview reads only.',
  });
  assert.match(out, /push preview — 0 ready, 0 refused, 0 unknown, 0 schema step\(s\), 0 not prepared, 3 not evaluated/);
  assert.match(out, /item:0 — not evaluated: noTypedTarget \(the build has no typed change for it to preview\)/);
  assert.match(out, /form:new_ticket:Ticket — not evaluated: notInBatch \(the batch preview did not answer it \(no local edit\), so it was not previewed\)/);
  assert.match(out, /view:new_ticket:Open — not evaluated: somethingNew/, 'a reason it does not know is printed by its code');
  assert.match(out, /the preview did not evaluate every planned change; see the items above/);
  assert.match(out, /A preview reads only\./, 'the disclaimer is always printed');
  assert.doesNotMatch(out, /item:0 — (ready|noChange)/);
});

test('--preview-push: refusals, warnings, an item not prepared and a write that was refused are printed by their codes', async () => {
  const { out } = await previewDryRun({
    ok: false,
    previews: [
      { key: 'form:new_ticket:Ticket', type: 'form', outcome: 'ready', action: 'update', refusals: [], warnings: [] },
      { key: 'view:new_ticket:Open', type: 'view', outcome: 'refused', action: 'update', refusals: [{ code: 'MANAGED_LAYER' }], warnings: [{ code: 'STALE' }] },
    ],
    notPrepared: [{ key: 'app::0', type: 'app', code: 'NOT_FOUND', statusCode: 404, message: 'the artifact could not be read' }],
    requiresSchema: [], notEvaluated: [], allEvaluated: false,
    summary: { ready: 1, refused: 1, unknown: 0, requiresSchema: 0, notPrepared: 1, notEvaluated: 0 }, writeAttempts: 1, disclaimer: 'd',
  });
  assert.match(out, /view:new_ticket:Open — refused \(refused: MANAGED_LAYER; warnings: STALE\)/);
  assert.doesNotMatch(out, /form:new_ticket:Ticket/, 'a ready preview is counted, not listed');
  assert.match(out, /app::0 — not prepared: NOT_FOUND \(HTTP 404\) — the artifact could not be read/);
  assert.match(out, /1 write request\(s\) were attempted and refused before sending: this preview is not trustworthy/);
});

test('--preview-push: a preview that failed with a 403 prints its code and HTTP status, and none of the service\'s words', async () => {
  const { findingOf } = require('../../engine/support/readonly-operations.js');
  const SENTINEL = 'SENTINEL-record-value-41c9';
  const error = findingOf(Object.assign(new Error(`HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.2/systemforms: ${SENTINEL}`), { statusCode: 403 }), 'PREVIEW_FAILED');
  const { out } = await previewDryRun({ ok: false, allEvaluated: false, error });
  assert.match(out, /push preview failed: \S+ \(HTTP 403\)/);
  assert.match(out, /the preview did not evaluate every planned change/);
  assert.ok(!out.includes(SENTINEL), out);
});

test('--preview-push: the engine is handed the flag and the read-only client only on a dry run that asked; otherwise its options are what they were', async () => {
  const client = { get: async () => ({}) };
  const asked = await previewDryRun(null, { deps: { previewHttpClient: client } });
  assert.strictEqual(asked.handed[0].previewPush, true);
  assert.strictEqual(asked.handed[0].httpClient, client);
  assert.doesNotMatch(asked.out, /push preview/, 'no preview in the result, nothing printed');
  const plain = await previewDryRun(null, { opts: { previewPush: undefined }, deps: { previewHttpClient: client } });
  assert.ok(!('previewPush' in plain.handed[0]) && !('httpClient' in plain.handed[0]), Object.keys(plain.handed[0]).join(','));
  assert.deepStrictEqual(Object.keys(plain.handed[0]), Object.keys(asked.handed[0]).filter((k) => k !== 'previewPush' && k !== 'httpClient'));
});
