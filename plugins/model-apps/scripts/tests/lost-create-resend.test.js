'use strict'; // @test area=build layer=root kind=behaviour
// A create of a declared view or dashboard whose answer is lost after it may have reached the organisation is not sent a second
// time — on either route, the real command over an in-memory organisation with only the transport and the token replaced (today's
// route, helpers/build-command-capture.js), or the real entry, main(), on the production root over an in-memory socket (the engine
// route, helpers/engine-entry-route.js). The run stops with the create owed and says so ("The create did not return a usable answer.
// The row may exist; no second create was sent."); a reopen reads the row by the id the build reserved and binds it only with the
// maker's adoption, never by sending the create again over a row the organisation may already hold.
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert');
const { appFolder } = require('./helpers/build-command-harness.js');
const entry = require('./helpers/engine-entry-route.js');
const { useOldRouteSeam } = require('./helpers/old-route-seam.js');
useOldRouteSeam('on the engine host its first failure is: a create of a view or a dashboard whose answer was lost - a reset before any answer, or a gateway 502 - is sent once on ...');
const { RESUME_ARGV, todayRun, mainRun, bindingStore, PROJECT } = entry;
const org = require('./helpers/route-oracle-org.js');
const { authorizeFlag } = require('../lib/cli-failure.js');

const LOST = 'The create did not return a usable answer. The row may exist; no second create was sent.';

// `refusedAtArgs`: a command line refused as it is read stops before the production root is entered.
async function engineRun(t, spec, { folder, orgOf, answer, argv = RESUME_ARGV, refusedAtArgs = false }) {
  const r = await mainRun(t, spec, { folder, orgOf, argv, answer: answer ? (req, text) => answer(req, text, 'engine') : null });
  assert.strictEqual(r.fixture.log.roots.length, refusedAtArgs ? 0 : 1, 'the run went through the production root exactly when its command line was accepted');
  return { exit: r.settled.exitCode === undefined ? 1 : r.settled.exitCode, stderr: r.run.cli.stderrText(), wire: r.route.wire };
}
const ROUTES = { engine: engineRun, today: (t, spec, o) => todayRun(spec, o) };
const OTHER = { engine: 'today', today: 'engine' };

// The languages a new dashboard's tiles are captioned in, which the organisation does not model: its base language only.
//   GET /api/data/v9.2/RetrieveProvisionedLanguages  ->  { "RetrieveProvisionedLanguages": [1033] }
const LANGUAGES = (req) => (req.method === 'GET' && /\/RetrieveProvisionedLanguages$/.test(req.url)
  ? { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ RetrieveProvisionedLanguages: [1033] }) } : null);
const read = async (orgOf, url) => {
  const res = await orgOf.request({ method: 'GET', url: `${orgOf.origin}/api/data/v9.0/${url}`, headers: {} });
  return res.statusCode === 200 ? JSON.parse(res.body) : null;
};
const FAMILIES = {
  view: {
    dir: 'views', adopt: 'adopt:view:contoso_project/Open Projects', create: /\/savedqueries(\?|$)/, idOf: (body) => JSON.parse(body).savedqueryid,
    spec: () => org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', entities: [PROJECT],
      views: [{ entity: 'contoso_project', name: 'Open Projects', reconcile: 'declared', columns: ['contoso_name', 'contoso_status'] }] }),
    // The organisation's own answer for the reserved row, read by its id: the row, or nothing (a 404).
    rows: async (orgOf, id) => ((await read(orgOf, `savedqueries(${id})?$select=savedqueryid,name`)) ? 1 : 0),
  },
  dashboard: {
    dir: 'dashboards', adopt: 'adopt:dashboard:status board', create: /\/systemforms(\?|$)/, idOf: (body) => JSON.parse(body).formid,
    spec: () => org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1',
      dashboards: [{ name: 'Status board', reconcile: 'declared', tiles: [{ key: 'status', type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }] }),
    rows: async (orgOf, id) => ((await read(orgOf, 'systemforms?$select=formid,name&$filter=type%20eq%200')).value.filter((d) => d.formid === id).length),
  },
};
// How the first create's answer is lost, as each route's socket reports it: the connection reset before any answer (the engine
// socket destroyed; today's transport answering { error, code } as lib/dataverse-auth.js makeRequest does), or a gateway's 502.
const CUTS = {
  'reset before headers': { engine: { reset: true }, today: { error: 'socket hang up', code: 'ECONNRESET' } },
  'a gateway 502': { engine: { statusCode: 502, headers: {}, body: 'Bad Gateway' }, today: { statusCode: 502, headers: {}, body: 'Bad Gateway' } },
  'a 503 with Retry-After': { engine: { statusCode: 503, headers: { 'Retry-After': '1' }, body: 'Service Unavailable' }, today: { statusCode: 503, headers: { 'retry-after': '1' }, body: 'Service Unavailable' } },
  'a gateway 504': { engine: { statusCode: 504, headers: {}, body: 'Gateway Timeout' }, today: { statusCode: 504, headers: {}, body: 'Gateway Timeout' } },
  // The client's own clock ended the wait: the engine socket's idle timer fires; today's transport answers as makeRequest does.
  'a local timeout': { engine: { idleTimeout: true }, today: { error: 'Request timed out' } },
  // The status arrived and the body was cut: the engine socket reads a chunk that never ends; today's transport says so itself.
  'cut after headers': {
    engine: { raw: 'HTTP/1.1 201 Created\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n' },
    today: { error: 'Response aborted before it completed', code: 'ECONNRESET', incompleteResponse: true, statusCode: 201 },
  },
  // A connection lost in a way the client does not take as a lost answer, so nothing marks it (engine/transport/answer-evidence.js
  // createAnswerLost): today's older socket reports a broken pipe. The engine socket marks every reset after the send, so it leaves
  // no transient loss unmarked.
  'an unmarked loss': { today: { error: 'write EPIPE', code: 'EPIPE' } },
};
function loseFirstCreate(fam, orgOf, cut, applied) {
  const sent = [];
  const answer = async (req, text, route) => {
    const languages = LANGUAGES(req);
    if (languages) return languages;
    if (req.method !== 'POST' || !fam.create.test(req.url)) return null;
    sent.push(text);
    if (sent.length > 1) return null;
    if (applied) await orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text });
    return CUTS[cut][route === 'engine' ? 'engine' : 'today'];
  };
  return { answer, sent };
}
const createsOn = (fam, wire) => wire.filter((w) => w.method === 'POST' && fam.create.test(w.url));
const owed = (folder) => bindingStore(folder).attempts.map((a) => [a.family, a.phase]);

async function lostCreate(t, family, route, cut, applied) {
  const fam = FAMILIES[family];
  const app = fam.spec();
  const folder = appFolder(app);
  const orgOf = org.makeOrg();
  const lose = loseFirstCreate(fam, orgOf, cut, applied);
  const left = await ROUTES[route](t, app, { folder, orgOf, answer: lose.answer });
  const what = `${family} ${route} ${cut} ${applied ? 'applied' : 'not applied'}`;
  assert.notStrictEqual(left.exit, 0, `${what}: the run stops at the create`);
  assert.strictEqual(lose.sent.length, 1, `${what}: one create reached the organisation's socket`);
  assert.strictEqual(createsOn(fam, left.wire).length, 1, `${what}: one create on the wire`);
  const id = fam.idOf(lose.sent[0]);
  assert.match(id, /^[0-9a-f-]{36}$/, `${what}: the create names the row the build reserved`);
  assert.strictEqual(await fam.rows(orgOf, id), applied ? 1 : 0, `${what}: the organisation holds the row exactly when it applied the create`);
  assert.deepStrictEqual(owed(folder), [[family, 'sending']], `${what}: the store keeps the create owed`);
  assert.doesNotMatch(left.stderr, /nothing was written/, `${what}: the stop never says nothing was written`);
  return { fam, app, folder, orgOf, left, id, what };
}

test(`a create of a view or a dashboard whose answer was lost — a reset before any answer, or a gateway 502 — is sent once on either route, applied or not: "${LOST}"`, async (t) => {
  for (const family of Object.keys(FAMILIES)) {
    for (const route of Object.keys(ROUTES)) {
      for (const cut of ['reset before headers', 'a gateway 502']) {
        for (const applied of [true, false]) {
          const { left, what } = await lostCreate(t, family, route, cut, applied);
          if (family === 'view') assert.ok(left.stderr.includes(LOST), `${what}: the stop says the row may exist and no second create was sent: ${left.stderr.slice(-900)}`);
        }
      }
    }
  }
});

test('neighbour: a create whose answer was cut after its status was already sent once, on either route', async (t) => {
  for (const family of Object.keys(FAMILIES)) for (const route of Object.keys(ROUTES)) await lostCreate(t, family, route, 'cut after headers', true);
});

test('a reopen on the other route reads the reserved row and binds it only with the maker\'s adoption: no replay, one row', async (t) => {
  for (const family of Object.keys(FAMILIES)) {
    for (const route of Object.keys(ROUTES)) {
      const { fam, app, folder, orgOf, id, what } = await lostCreate(t, family, route, 'reset before headers', true);
      const reopen = (argv) => ROUTES[OTHER[route]](t, app, { folder, orgOf, answer: LANGUAGES, argv });
      if (family === 'dashboard') {
        // A dashboard's copy is the lost create's own draft: without the consent the reopen stops and names it.
        const asks = await reopen(RESUME_ARGV);
        assert.notStrictEqual(asks.exit, 0, `${what} → reopen without consent: it stops`);
        assert.ok(asks.stderr.includes('could not confirm that create') && asks.stderr.includes(authorizeFlag(fam.adopt)), `${what} → reopen without consent: it names the consent to give: ${asks.stderr.slice(-900)}`);
        assert.strictEqual(createsOn(fam, asks.wire).length, 0, `${what} → reopen without consent: nothing created`);
        assert.deepStrictEqual(owed(folder), [[family, 'sending']], `${what} → reopen without consent: the create is still owed`);
        // The consent adopts the row with the copy kept (dashboard-lost-create-recovery.test.js holds the other refusals).
        const held = await reopen([...RESUME_ARGV, '--authorize', fam.adopt]);
        assert.strictEqual(held.exit, 0, `${what} → reopen with consent: ${held.stderr.slice(-900)}`);
        assert.strictEqual(createsOn(fam, held.wire).length, 0, `${what} → reopen with consent: nothing created`);
        assert.strictEqual(await fam.rows(orgOf, id), 1, `${what} → reopen with consent: one row`);
        assert.ok(fs.existsSync(path.join(folder.workspaceDir, fam.dir, `${id}.json`)), `${what} → reopen with consent: the copy is kept`);
        assert.deepStrictEqual(bindingStore(folder).attempts, [], `${what} → reopen with consent: nothing is owed`);
        assert.deepStrictEqual(bindingStore(folder).groups.filter((g) => g.family === family).map((g) => g.root && g.root.id), [id], `${what} → reopen with consent: bound at the reserved row`);
        continue;
      }
      // The workspace copy the stopped create left holds a view's reopen, whatever the maker consents to.
      const held = await reopen([...RESUME_ARGV, '--authorize', fam.adopt]);
      assert.notStrictEqual(held.exit, 0, `${what} → reopen: the copy left behind holds it`);
      assert.match(held.stderr, /create-completion-required/, `${what} → reopen: the copy left behind holds it`);
      assert.strictEqual(createsOn(fam, held.wire).length, 0, `${what} → reopen: nothing created`);
      // The maker discards that copy, as the stop tells them; the organisation is not touched.
      fs.rmSync(path.join(folder.workspaceDir, fam.dir, `${id}.json`));
      const asks = await reopen(RESUME_ARGV);
      assert.notStrictEqual(asks.exit, 0, `${what} → reopen without consent: it stops`);
      assert.match(asks.stderr, /managed-adoption-required/, `${what} → reopen without consent: it asks for the adoption`);
      // It names the consent to give: a view prints the flag itself; a dashboard the approval it grants (dashboard:<key>).
      const consent = family === 'view' ? authorizeFlag(fam.adopt) : `(${fam.adopt.slice('adopt:'.length)})`;
      assert.ok(asks.stderr.includes(consent), `${what} → reopen without consent: it names the consent to give: ${asks.stderr.slice(-900)}`);
      assert.strictEqual(createsOn(fam, asks.wire).length, 0, `${what} → reopen without consent: nothing created`);
      assert.deepStrictEqual(owed(folder), [[family, 'sending']], `${what} → reopen without consent: the create is still owed`);
      const adopted = await reopen([...RESUME_ARGV, '--authorize', fam.adopt]);
      assert.strictEqual(adopted.exit, 0, `${what} → reopen with consent: ${adopted.stderr.slice(-900)}`);
      assert.strictEqual(createsOn(fam, adopted.wire).length, 0, `${what} → reopen with consent: nothing created`);
      assert.strictEqual(await fam.rows(orgOf, id), 1, `${what} → reopen with consent: one row`);
      const after = bindingStore(folder);
      assert.deepStrictEqual(after.attempts, [], `${what} → reopen with consent: nothing is owed`);
      assert.deepStrictEqual(after.groups.filter((g) => g.family === family).map((g) => g.root && g.root.id), [id], `${what} → reopen with consent: bound at the reserved row`);
    }
  }
});

// A view key with a space and an apostrophe: the stop prints the exact flag to pass, quoted for the shell. A reopen with no grant,
// or a grant that is not the view's, stops before anything joins the solution; the matching grant binds the row only once its
// read by id proves it is the view the build declared.
test('the view adoption halt prints the flag that grants it; a missing or wrong grant refuses before membership, the matching one binds after proof', async (t) => {
  const NAME = "Owner's Open Projects";
  const KEY = `contoso_project/${NAME}`;
  const fam = { ...FAMILIES.view, spec: () => org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', entities: [PROJECT],
    views: [{ entity: 'contoso_project', name: NAME, reconcile: 'declared', columns: ['contoso_name', 'contoso_status'] }] }) };
  const flag = authorizeFlag(`adopt:view:${KEY}`);
  assert.strictEqual(flag, `--authorize "adopt:view:${KEY}"`);
  const members = (wire) => wire.filter((w) => w.method === 'POST' && /AddSolutionComponent/.test(w.url)).length;
  for (const route of Object.keys(ROUTES)) {
    const saved = FAMILIES.view;
    FAMILIES.view = fam;
    let lost;
    try { lost = await lostCreate(t, 'view', route, 'reset before headers', true); } finally { FAMILIES.view = saved; }
    const { app, folder, orgOf, id, what } = lost;
    fs.rmSync(path.join(folder.workspaceDir, 'views', `${id}.json`));
    const reopen = (argv, refusedAtArgs) => ROUTES[OTHER[route]](t, app, { folder, orgOf, answer: LANGUAGES, argv, refusedAtArgs });
    for (const [grant, argv] of [['no grant', RESUME_ARGV], ['another view\'s grant', [...RESUME_ARGV, '--authorize', `adopt:view:contoso_project/Open Projects`]],
      ['another family\'s grant', [...RESUME_ARGV, '--authorize', `adopt:dashboard:${KEY}`]]]) {
      const asks = await reopen(argv, grant !== 'no grant');
      assert.notStrictEqual(asks.exit, 0, `${what} → ${grant}: it stops`);
      // A grant for something the spec does not declare is refused as the command line is read; no grant at all asks for this one.
      if (grant === 'no grant') {
        assert.match(asks.stderr, /managed-adoption-required/, `${what} → ${grant}`);
        assert.ok(asks.stderr.includes(`(${flag})`), `${what} → ${grant}: it prints the flag to pass: ${asks.stderr.slice(-900)}`);
      } else assert.match(asks.stderr, /--authorize: '.*' approves an artifact the spec does not declare/, `${what} → ${grant}`);
      assert.deepStrictEqual([createsOn(fam, asks.wire).length, members(asks.wire)], [0, 0], `${what} → ${grant}: nothing created, nothing joins the solution`);
      assert.deepStrictEqual(owed(folder), [['view', 'sending']], `${what} → ${grant}: the create is still owed`);
    }
    // The flag as printed, its value passed as one argument.
    const adopted = await reopen([...RESUME_ARGV, '--authorize', `adopt:view:${KEY}`]);
    assert.strictEqual(adopted.exit, 0, `${what} → the matching grant: ${adopted.stderr.slice(-900)}`);
    assert.strictEqual(createsOn(fam, adopted.wire).length, 0, `${what} → the matching grant: nothing created`);
    const proof = adopted.wire.findIndex((w) => w.method === 'GET' && w.url.includes(`savedqueries(${id})`));
    const joined = adopted.wire.findIndex((w) => w.method === 'POST' && /AddSolutionComponent/.test(w.url));
    assert.ok(proof !== -1 && (joined === -1 || proof < joined), `${what} → the matching grant: the row was read by its id before anything joined the solution`);
    assert.deepStrictEqual(bindingStore(folder).groups.filter((g) => g.family === 'view').map((g) => g.root && g.root.id), [id], `${what} → bound at the reserved row`);
  }
});

test('neighbour: a reopen that reads the reserved row as absent creates it once, at the id the build reserved', async (t) => {
  for (const family of Object.keys(FAMILIES)) {
    for (const route of Object.keys(ROUTES)) {
      const { fam, app, folder, orgOf, id, what } = await lostCreate(t, family, route, 'reset before headers', false);
      fs.rmSync(path.join(folder.workspaceDir, fam.dir, `${id}.json`));
      const reopened = await ROUTES[OTHER[route]](t, app, { folder, orgOf, answer: LANGUAGES });
      assert.strictEqual(reopened.exit, 0, `${what} → reopen: ${reopened.stderr.slice(-900)}`);
      const creates = createsOn(fam, reopened.wire);
      assert.deepStrictEqual(creates.map((w) => fam.idOf(w.body)), [id], `${what} → reopen: one create, at the reserved id`);
      assert.strictEqual(await fam.rows(orgOf, id), 1, `${what} → reopen: one row`);
      assert.deepStrictEqual(bindingStore(folder).attempts, [], `${what} → reopen: nothing is owed`);
    }
  }
});

// An ORDINARY form or view — one the spec does not declare with `reconcile: "declared"` — is created by the SDK at an id it mints
// itself. When that create's answer is lost, the client never sends it again and marks the failure as a lost create answer; the SDK
// then decides. A form stops with the id it sent and the draft kept, reading nothing (an unpublished form's read cannot prove the row
// is the one sent); a view is read once at its id and adopted only when the read proves it exactly the view sent, else it stops the
// same way. Either way exactly one create reached the organisation.
// The build's own advice for a form whose create may stand (lib/push-outcome.js unansweredCreateHalt), whichever SDK worded the stop:
// the id it sent, that nothing was sent again, and the spec field that binds to that row — once on each line that tells the stop (the
// command line says it at the form's step and again in its summary).
const PIN_ADVICE = 'If it is your form, set `forms[].formId` to this ID and run the build again.';
// Each telling line is the SDK's own stop (its first sentence), never the build's fallback for a plain ConnectionError ("The form create
// for '<name>' lost its connection …"), which would mean the SDK stopped typing the lost create. Today's bundle's words are pinned whole.
const SDK_LOST = 'The form create returned no usable answer.';
const TODAY_FORM_LOST = (id) => `${SDK_LOST} The form may exist at ${id}; no second create was sent. Keep the draft. Check that ID before rerunning. ${PIN_ADVICE}`;
const ON_TRIAL = !!process.env.MODEL_APPS_TRIAL_SDK_VENDOR;
const advisesPin = (text, id) => {
  const told = text.split('\n').filter((line) => line.includes(`The form may exist at ${id}; no second create was sent.`));
  return told.length > 0 && told.every((line) => line.includes(SDK_LOST) && line.split(PIN_ADVICE).length === 2) && (ON_TRIAL || told.every((line) => line.includes(TODAY_FORM_LOST(id))));
};
// The view's stop keeps the id it sent for the maker's rerun (see the rerun tests below).
const VIEW_LOST = (id) => `The create of view 'Open Projects' returned no usable answer; a read of that ID did not prove it was the view sent. It may exist at ${id}; no second create was sent. Keep this workspace and the view definition unchanged, then run the build again. It will use the same ID, not create another view with a new ID.`;
const ORDINARY = {
  form: {
    create: /\/systemforms(\?|$)/, idOf: (body) => JSON.parse(body).formid,
    spec: (formId) => org.spec({ entities: [PROJECT], forms: [{ entity: 'contoso_project', name: 'Project Details', layout: 'explicit', ...(formId ? { formId } : {}),
      tabs: [{ label: 'General', sections: [{ label: 'Details', fields: ['contoso_name'] }] }] }] }),
    // The service fills a new form's presentation and activation state itself; the in-memory organisation is told them with the row.
    applied: (text) => JSON.stringify({ ...JSON.parse(text), formpresentation: 0, formactivationstate: 1 }),
    rows: async (orgOf, id) => ((await read(orgOf, `systemforms?$select=formid&$filter=formid%20eq%20${id}`)).value.length),
  },
  view: {
    create: /\/savedqueries(\?|$)/, idOf: (body) => JSON.parse(body).savedqueryid,
    spec: () => org.spec({ entities: [PROJECT], views: [{ entity: 'contoso_project', name: 'Open Projects', columns: ['contoso_name', 'contoso_status'] }] }),
    applied: (text) => text,
    rows: FAMILIES.view.rows,
  },
};
// `applied`: true (the organisation holds the row when the answer goes back), 'late' (it commits only after: at the next request
// the run sends, or once the run has ended — or, with `holdLate`, only when the caller calls `commitLate`) or false.
// `missRead`: the one read of the sent id the SDK may make answers 404, as if the row were not there yet, whether or not it is.
// `before(folder)`: called once the run's folder exists, before the run.
async function lostOrdinary(t, family, route, cut, applied, { missRead = false, holdLate = false, before = null } = {}) {
  const fam = ORDINARY[family];
  const app = fam.spec();
  const folder = appFolder(app);
  if (before) before(folder);
  const orgOf = org.makeOrg();
  const sent = [];
  let late = null;
  const commitLate = async () => { const pending = late; late = null; if (pending) await orgOf.request(pending); };
  const answer = async (req, text, from) => {
    if (!holdLate) await commitLate();
    const languages = LANGUAGES(req);
    if (languages) return languages;
    if (missRead && sent.length && req.method === 'GET' && req.url.toLowerCase().includes(`(${fam.idOf(sent[0])})`)) return MISSED(fam.idOf(sent[0]));
    if (req.method !== 'POST' || !fam.create.test(req.url) || sent.length > 0) return null;
    sent.push(text);
    const create = { url: req.url, method: req.method, headers: req.headers, body: fam.applied(text) };
    if (applied === true) await orgOf.request(create);
    else if (applied === 'late') late = create;
    return CUTS[cut][from === 'engine' ? 'engine' : 'today'];
  };
  const left = await ROUTES[route](t, app, { folder, orgOf, answer });
  if (!holdLate) await commitLate();
  const what = `ordinary ${family} ${route} ${cut}${missRead ? ' (its read missed)' : ''} ${applied === 'late' ? 'applied late' : applied ? 'applied' : 'not applied'}`;
  assert.strictEqual(sent.length, 1, `${what}: one create reached the organisation's socket`);
  assert.strictEqual(createsOn(fam, left.wire).length, 1, `${what}: one create on the wire`);
  const id = fam.idOf(sent[0]);
  assert.strictEqual(await fam.rows(orgOf, id), applied === true || (applied && !holdLate) ? 1 : 0, `${what}: the organisation holds the row exactly when it applied the create`);
  return { fam, app, folder, orgOf, left, id, what, commitLate, sent: sent[0] };
}
// The organisation's answer to a read of a row it does not hold:
//   GET /api/data/v9.0/savedqueries(<id>)?$select=...  ->  404 { "error": { "code": "0x80040217", "message": "savedquery With Id = <id> Does Not Exist" } }
const MISSED = (id) => ({ statusCode: 404, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040217', message: `savedquery With Id = ${id} Does Not Exist` } }) });
const byIdRead = (wire, id) => wire.filter((w) => w.method === 'GET' && w.url.toLowerCase().includes(`(${id})`));

test('an ordinary form whose create answer was lost stops on either route with the id it sent: one create, no read of that id, the point to pin it', async (t) => {
  for (const route of Object.keys(ROUTES)) {
    for (const cut of ['reset before headers', 'cut after headers']) {
      for (const applied of [true, false]) {
        const { left, id, what } = await lostOrdinary(t, 'form', route, cut, applied);
        assert.notStrictEqual(left.exit, 0, `${what}: the run stops at the form`);
        assert.ok(advisesPin(left.stderr, id), `${what}: ${left.stderr.slice(-900)}`);
        assert.deepStrictEqual(byIdRead(left.wire, id), [], `${what}: nothing reads the row to adopt it`);
      }
    }
  }
});

test('the next run of a form whose answer was lost: a pin of the printed id binds that row when it is there; an absent or wrong pin stops, creating nothing', async (t) => {
  for (const route of Object.keys(ROUTES)) {
    for (const [pin, applied] of [['printed', true], ['printed', false], ['wrong', true]]) {
      const { fam, folder, orgOf, id, what } = await lostOrdinary(t, 'form', route, 'reset before headers', applied);
      const pinned = fam.spec(pin === 'printed' ? id : '0f0f0f0f-0000-4000-8000-000000000001');
      // today's route reads the spec from the folder, the engine's is handed it: both get the pinned one.
      fs.writeFileSync(folder.specPath, JSON.stringify(pinned));
      const next = await ROUTES[OTHER[route]](t, pinned, { folder, orgOf, answer: LANGUAGES });
      const label = `${what} → a run pinned to the ${pin} id`;
      const creates = createsOn(fam, next.wire);
      if (pin === 'printed' && applied) {
        // The kept draft goes once more at the same id, meets the row (a genuine 412) and is adopted only as exactly what was sent.
        assert.strictEqual(next.exit, 0, `${label}: ${next.stderr.slice(-900)}`);
        assert.ok(creates.every((w) => fam.idOf(w.body) === id) && creates.length <= 1, `${label}: never a create at another id`);
        assert.strictEqual(await fam.rows(orgOf, id), 1, `${label}: one row`);
      } else {
        assert.notStrictEqual(next.exit, 0, `${label}: it stops`);
        assert.match(next.stderr, /pinned formId [0-9a-f-]{36} does not exist on this environment/, label);
        assert.deepStrictEqual(creates, [], `${label}: nothing created`);
      }
    }
  }
});

// Without a pin the next run finds the form by its table, type and name, as any run does: absent, it is created once (the build
// drafts it afresh; the copy the stopped run kept is not pushed), so the table still ends with one form of that name.
test('neighbour: the next run of a form whose create was not applied, without a pin, creates it once', async (t) => {
  for (const route of Object.keys(ROUTES)) {
    const { fam, folder, orgOf, what } = await lostOrdinary(t, 'form', route, 'reset before headers', false);
    const next = await ROUTES[OTHER[route]](t, fam.spec(), { folder, orgOf, answer: LANGUAGES });
    assert.strictEqual(next.exit, 0, `${what} → rerun: ${next.stderr.slice(-900)}`);
    assert.strictEqual(createsOn(fam, next.wire).length, 1, `${what} → rerun: one create`);
    const named = await read(orgOf, "systemforms?$select=formid&$filter=name%20eq%20'Project%20Details'");
    assert.strictEqual(named.value.length, 1, `${what} → rerun: one form of that name`);
  }
});

test('an ordinary view whose create answer was lost is adopted on either route when one read of its id proves it, and otherwise stops with that id: one create either way', async (t) => {
  for (const route of Object.keys(ROUTES)) {
    for (const cut of ['reset before headers', 'cut after headers']) {
      for (const applied of [true, false]) {
        const { left, id, what } = await lostOrdinary(t, 'view', route, cut, applied);
        if (applied) {
          assert.strictEqual(left.exit, 0, `${what}: ${left.stderr.slice(-900)}`);
          assert.match(left.stderr, /view Open Projects was already created by an earlier attempt whose answer was lost.*so it was adopted/, what);
        } else {
          assert.notStrictEqual(left.exit, 0, `${what}: the run stops at the view`);
          assert.ok(left.stderr.includes(VIEW_LOST(id)), `${what}: ${left.stderr.slice(-900)}`);
        }
        assert.ok(byIdRead(left.wire, id).length >= 1, `${what}: the row was read at its id`);
      }
    }
  }
});

// A RETURNED answer that says nothing of whether the create ran — a gateway's 502, 503 (whatever its Retry-After asks) or 504 —
// or the client's own timeout, at the create of an ordinary form or view: the client does not send it again, and neither may the
// build's whole-run retry, which drafts the artifact afresh under a NEW id and so makes a second row whenever the first one landed,
// at once or late. The run stops, one create sent, saying what came back, that the row may exist at the id sent, and what to check.
const NAMES = { form: 'Project Details', view: 'Open Projects' };
const CAME = { 'a gateway 502': 'was answered HTTP 502', 'a 503 with Retry-After': 'was answered HTTP 503', 'a gateway 504': 'was answered HTTP 504', 'a local timeout': 'timed out before an answer came back' };
// A view says what came back in its own words, and that the rerun keeps the id (see the rerun tests below).
const UNANSWERED = (family, cut, id) => (family === 'view'
  ? `The create of view 'Open Projects' ${CAME[cut].replace('was answered', 'returned')}. It may exist at ${id}; no second create was sent. Keep this workspace and the view definition unchanged, then run the build again. It will use the same ID, not create another view with a new ID.`
  : `The ${family} create for '${NAMES[family]}' ${CAME[cut]}, so it may have been applied. The ${family} may exist at ${id}; no second create was sent. Keep the draft. Check that ID before rerunning. If it is your form, set \`forms[].formId\` to this ID and run the build again.`);
const named = async (orgOf, family) => (await read(orgOf, family === 'form' ? 'systemforms?$select=formid,name' : 'savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=savedqueryid,name'))
  .value.filter((row) => row.name === NAMES[family]).length;

test('an ordinary form or view whose create was answered 502, 503 or 504, or timed out, stops on either route: one create, no whole-run retry, no second row', async (t) => {
  for (const family of ['view', 'form']) {
    for (const route of Object.keys(ROUTES)) {
      for (const cut of Object.keys(CAME)) {
        for (const applied of [true, 'late', false]) {
          const { left, id, orgOf, what } = await lostOrdinary(t, family, route, cut, applied);
          assert.strictEqual(left.exit, 1, `${what}: the run stops: ${left.stderr.slice(-900)}`);
          assert.ok(left.stderr.includes(UNANSWERED(family, cut, id)), `${what}: ${left.stderr.slice(-1500)}`);
          assert.doesNotMatch(left.stderr, /retrying \(attempt|returned no usable answer/, `${what}: no retry, and the answer is not called missing`);
          assert.strictEqual(await named(orgOf, family), applied ? 1 : 0, `${what}: no second ${family} of that name`);
        }
      }
    }
  }
});

// The maker runs the build again after an ordinary view's create stopped with its outcome unknown. The row may stand there, applied
// at once, late, or not at all — and while it is unpublished a lookup by name does not find it, so a rerun that drafted the view
// afresh made a second one under a new id. The stop now keeps the id it sent in the workspace, and a deliberate rerun sends the very
// draft it kept, once, at that id: an absent row is created, a row already there is met by the platform's 412 and taken only when
// a read proves it exactly the view sent. Either way the table ends with one view of that name, at the original id.
const VIEW_STOPS = {
  'a marked loss whose read missed': { cut: 'reset before headers', missRead: true, answer: 'returned no usable answer; a read of that ID did not prove it was the view sent' },
  'a gateway 502': { answer: 'returned HTTP 502' },
  'a 503 with Retry-After': { answer: 'returned HTTP 503' },
  'a gateway 504': { answer: 'returned HTTP 504' },
  'a local timeout': { answer: 'timed out before an answer came back' },
  // Only today's older socket leaves a transient status-zero loss unmarked (CUTS).
  'an unmarked loss': { answer: 'lost its connection before an answer came back', routes: ['today'] },
};
const SAFE_RERUN = (id, answer) => `The create of view 'Open Projects' ${answer}. It may exist at ${id}; no second create was sent. Keep this workspace and the view definition unchanged, then run the build again. It will use the same ID, not create another view with a new ID.`;
const LOCATORS = (folder) => fs.readdirSync(folder.workspaceDir).filter((f) => /^ordinary-view-create\..*\.json$/.test(f));
// `race`: a create applied late commits only during the rerun — 'before' its create POST reaches the organisation, or 'after' it.
async function stopView(t, route, stop, applied, opts = {}) {
  const s = VIEW_STOPS[stop];
  const first = await lostOrdinary(t, 'view', route, s.cut || stop, applied, { missRead: !!s.missRead, ...opts });
  const { id, left } = first;
  assert.strictEqual(left.exit, 1, `${first.what}: the run stops: ${left.stderr.slice(-900)}`);
  assert.ok(left.stderr.includes(SAFE_RERUN(id, s.answer)), `${first.what}: the stop says the rerun keeps the id: ${left.stderr.slice(-1500)}`);
  assert.strictEqual(byIdRead(left.wire, id).length, s.missRead ? 1 : 0, `${first.what}: only the marked loss is judged by a read of its id`);
  assert.strictEqual(LOCATORS(first.folder).length, 1, `${first.what}: the stop kept the id it sent`);
  return first;
}
async function stopThenRerun(t, route, stop, applied, rerun, { race = null } = {}) {
  const first = await stopView(t, route, stop, applied, { holdLate: !!race });
  const { orgOf, id } = first;
  const creates = [];
  const answer = async (req, text) => {
    const languages = LANGUAGES(req);
    if (languages) return languages;
    if (req.method !== 'POST' || !ORDINARY.view.create.test(req.url)) return null;
    creates.push(text);
    if (race === 'before') await first.commitLate();
    if (race !== 'after') return null;
    const res = await orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text });
    await first.commitLate();
    return res;
  };
  const next = await ROUTES[rerun](t, first.app, { folder: first.folder, orgOf, answer });
  if (race) await first.commitLate();
  const what = `${first.what} → a rerun on ${rerun}${race ? ` (the late commit ${race} its create)` : ''}`;
  assert.strictEqual(next.exit, 0, `${what}: ${next.stderr.slice(-1500)}`);
  assert.ok(creates.length <= 1 && creates.every((b) => ORDINARY.view.idOf(b) === id), `${what}: at most one create, at the original id: ${creates.map((b) => ORDINARY.view.idOf(b))}`);
  assert.strictEqual(await ORDINARY.view.rows(orgOf, id), 1, `${what}: the view stands at the original id`);
  assert.strictEqual(await named(orgOf, 'view'), 1, `${what}: one view of that name, published or not`);
  assert.doesNotMatch(next.stderr, /retrying \(attempt/, `${what}: no whole-run retry`);
  return { first, next, what, creates };
}

for (const [route, rerun] of [['engine', 'engine'], ['today', 'today'], ['engine', 'today'], ['today', 'engine']]) {
  test(`an ordinary view create stopped on ${route} with its outcome unknown — applied, late or not — is continued by a rerun on ${rerun} at the id it sent: one view`, async (t) => {
    for (const [stop, s] of Object.entries(VIEW_STOPS)) {
      if (s.routes && !s.routes.includes(route)) continue;
      for (const applied of [true, 'late', false]) await stopThenRerun(t, route, stop, applied, rerun);
    }
  });
}

test('a create applied late that lands while the rerun sends the kept view, before or after its create: still one view at the original id', async (t) => {
  for (const [route, rerun] of [['engine', 'today'], ['today', 'engine']]) {
    for (const stop of ['a gateway 502', 'a marked loss whose read missed']) {
      for (const race of ['before', 'after']) await stopThenRerun(t, route, stop, 'late', rerun, { race });
    }
  }
});

// The rerun of a stopped view create, with `spec` (today's route reads it from the folder, so it is written there too) and `answer`
// in front of the organisation; every create of a view it sends is noted.
async function rerunView(t, first, rerun, { spec = first.app, answer = LANGUAGES } = {}) {
  fs.writeFileSync(first.folder.specPath, JSON.stringify(spec));
  const creates = [];
  const next = await ROUTES[rerun](t, spec, { folder: first.folder, orgOf: first.orgOf, answer: async (req, text) => {
    if (req.method === 'POST' && ORDINARY.view.create.test(req.url)) creates.push(text);
    return answer(req, text);
  } });
  return { next, creates, what: `${first.what} → a rerun on ${rerun}` };
}
const locatorPath = (folder) => path.join(folder.workspaceDir, LOCATORS(folder)[0]);
// The SDK keeps a drafted view at its id: <workspace>/…/views/<id>.json.
function draftOf(folder, id) {
  const found = [];
  const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.name.toLowerCase() === `${id}.json` && path.basename(dir) === 'views') found.push(p); } };
  walk(folder.workspaceDir);
  assert.strictEqual(found.length, 1, `one kept draft of ${id}: ${found}`);
  return found[0];
}
const REFUSED = (id, why) => `The build stopped the create of view 'Open Projects' at ${id} earlier and kept it for this run, but ${why}`;
const UNRECORDED = (id) => `The build could not record view ID ${id} for a rerun. Do not rerun or reset this workspace. Check this ID in the environment; only continue once its outcome is known.`;
const publishTable = (orgOf) => orgOf.request({ method: 'POST', url: `${orgOf.origin}/api/data/v9.0/PublishXml`, headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ ParameterXml: '<importexportxml><entities><entity>contoso_project</entity></entities></importexportxml>' }) });
const OTHER_VIEW = '0f0f0f0f-0000-4000-8000-0000000000aa';

// What the rerun finds that it cannot send as the stopped create: it stops with the id, sending nothing it cannot prove (only the case
// whose row was changed elsewhere sends the kept create, which the platform's 412 answers and the exact judge refuses), overwriting nothing,
// keeping the record as it was, and never offering to reset the workspace.
test('a rerun that cannot prove the kept view is the stopped create stops with its id: nothing created, changed or bound, the record kept', async (t) => {
  const CASES = {
    'an unreadable record': { change: (f) => fs.writeFileSync(locatorPath(f.folder), '{'), says: () => REFUSED('an unknown ID', 'its record of that create cannot be read') },
    'a record of another app at its path': { change: (f) => { const p = locatorPath(f.folder); fs.writeFileSync(p, JSON.stringify({ ...JSON.parse(fs.readFileSync(p, 'utf8')), appUniqueName: 'contoso_other' })); }, says: () => REFUSED('an unknown ID', 'its record of that create cannot be read') },
    'an edited view definition': { spec: () => org.spec({ entities: [PROJECT], views: [{ entity: 'contoso_project', name: 'Open Projects', columns: ['contoso_name'] }] }), says: (id) => REFUSED(id, 'the view definition changed since that run') },
    'an edited draft': { change: (f) => { const p = draftOf(f.folder, f.id); fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/Open Projects/g, 'Open Projectz')); }, says: (id) => REFUSED(id, 'the draft it kept at that ID is missing, changed or already sent') },
    'a removed draft': { change: (f) => fs.rmSync(draftOf(f.folder, f.id)), says: (id) => REFUSED(id, 'the draft it kept at that ID is missing, changed or already sent') },
    'another view of that name at another id': {
      change: (f) => f.orgOf.seedRow('savedqueries', { ...JSON.parse(f.sent), savedqueryid: OTHER_VIEW }, { published: true }),
      says: (id) => REFUSED(id, `another view named 'Open Projects' exists at ${OTHER_VIEW}`), views: 1,
    },
    'the row at that id changed elsewhere and published': {
      applied: true,
      change: async (f) => {
        const res = await f.orgOf.request({ method: 'PATCH', url: `${f.orgOf.origin}/api/data/v9.0/savedqueries(${f.id})`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fetchxml: JSON.parse(f.sent).fetchxml.replace('</entity>', '<filter><condition attribute="statecode" operator="eq" value="1"/></filter></entity>') }) });
        assert.ok(res.statusCode < 300, `the edit elsewhere applied: ${res.statusCode} ${res.body}`);
        await publishTable(f.orgOf);
      },
      says: (id) => REFUSED(id, 'the row at that ID is not the view that run sent'), sends: 1, views: 1,
    },
  };
  let turn = 0;
  for (const [name, c] of Object.entries(CASES)) {
    const [route, rerun] = turn++ % 2 ? ['today', 'engine'] : ['engine', 'today'];
    const first = await stopView(t, route, 'a gateway 502', c.applied || false);
    await (c.change || (() => {}))(first);
    const before = fs.readFileSync(locatorPath(first.folder));
    const { next, creates, what } = await rerunView(t, first, rerun, { spec: c.spec ? c.spec() : first.app });
    const label = `${what} after ${name}`;
    assert.strictEqual(next.exit, 1, `${label}: it stops: ${next.stderr.slice(-900)}`);
    assert.ok(next.stderr.includes(c.says(first.id)), `${label}: ${next.stderr.slice(-1500)}`);
    assert.doesNotMatch(next.stderr, /clear-workspace|reset/i, `${label}: no advice to reset the workspace`);
    assert.strictEqual(creates.length, c.sends || 0, `${label}: creates sent`);
    assert.ok(creates.every((b) => ORDINARY.view.idOf(b) === first.id), `${label}: never a create at another id`);
    assert.deepStrictEqual(next.wire.filter((w) => w.method === 'PATCH' && /savedqueries|AddSolutionComponent/i.test(w.url)).map((w) => w.url), [], `${label}: nothing overwritten`);
    assert.deepStrictEqual(next.wire.filter((w) => /AddSolutionComponent|PublishXml/.test(w.url)).map((w) => w.url), [], `${label}: nothing added to the solution or published`);
    assert.deepStrictEqual(fs.readFileSync(locatorPath(first.folder)), before, `${label}: the record is kept as it was`);
    assert.strictEqual(await named(first.orgOf, 'view'), c.views || 0, `${label}: no other view of that name`);
  }
});

// A row standing at the kept id under the same name — found by the lookup once it is published — is not proof that it is the stopped create:
// the kept create is still sent once and taken only as the platform's 412 the exact judge proves.
test('a published name hit at the kept id is still proved by sending the kept create once, never taken by its name', async (t) => {
  for (const [route, rerun] of [['engine', 'today'], ['today', 'engine']]) {
    const first = await stopView(t, route, 'a gateway 504', true);
    const published = await publishTable(first.orgOf);
    assert.ok(published.statusCode < 300, `published: ${published.statusCode} ${published.body}`);
    assert.strictEqual((await read(first.orgOf, "savedqueries?$select=savedqueryid&$filter=name%20eq%20'Open%20Projects'")).value.length, 1, 'a plain read by name finds the view');
    const { next, creates, what } = await rerunView(t, first, rerun);
    assert.strictEqual(next.exit, 0, `${what}: ${next.stderr.slice(-900)}`);
    assert.deepStrictEqual(creates.map((b) => ORDINARY.view.idOf(b)), [first.id], `${what}: the kept create, once, at its id`);
    assert.strictEqual(await named(first.orgOf, 'view'), 1, `${what}: one view of that name`);
  }
});

// The kept create lost again: the rerun stops the same way with the record kept, and the third run still sends it at the same id. A rerun that
// sends it but stops before the view is in the solution keeps the record too (as proved), so the next run reconciles that id and never mints.
test('a rerun that stops again — at the kept create, or after it before the solution holds the view — keeps the id for the next run', async (t) => {
  for (const [route, rerun] of [['engine', 'today'], ['today', 'engine']]) {
    for (const second of ['the kept create lost again', 'the solution membership refused']) {
      const first = await stopView(t, route, 'a gateway 502', false);
      let lost = 0;
      const { next, what } = await rerunView(t, first, rerun, { answer: async (req, text) => {
        const languages = LANGUAGES(req);
        if (languages) return languages;
        if (second === 'the kept create lost again' && req.method === 'POST' && ORDINARY.view.create.test(req.url) && !lost++) {
          await first.orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text });
          return CUTS['a gateway 502'][rerun];
        }
        if (second === 'the solution membership refused' && req.method === 'POST' && /AddSolutionComponent/.test(req.url) && !lost++) {
          return { statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040203', message: 'Invalid argument.' } }) };
        }
        return null;
      } });
      const label = `${what}: ${second}`;
      assert.strictEqual(lost, 1, `${label}: the fault was met`);
      assert.strictEqual(next.exit, 1, `${label}: it stops: ${next.stderr.slice(-900)}`);
      if (second === 'the kept create lost again') assert.ok(next.stderr.includes(SAFE_RERUN(first.id, 'returned HTTP 502')), `${label}: ${next.stderr.slice(-1500)}`);
      assert.strictEqual(LOCATORS(first.folder).length, 1, `${label}: the id is still kept`);
      const third = await rerunView(t, first, route);
      assert.strictEqual(third.next.exit, 0, `${label} → a third run: ${third.next.stderr.slice(-900)}`);
      assert.ok(third.creates.every((b) => ORDINARY.view.idOf(b) === first.id), `${label} → a third run: never a create at another id`);
      assert.strictEqual(await ORDINARY.view.rows(first.orgOf, first.id), 1, `${label} → a third run: the view stands at the original id`);
      assert.strictEqual(await named(first.orgOf, 'view'), 1, `${label} → a third run: one view of that name`);
    }
  }
});

// The record cannot be written — its lock held by another build of the workspace — so the stop promises no rerun and keeps nothing.
test('a stop whose record cannot be kept says not to rerun: no record, no promise of the same id', async (t) => {
  const { acquireLease, releaseLease } = require('../lib/apply-snapshot-store.js');
  const probe = await stopView(t, 'engine', 'a gateway 502', false);
  const file = LOCATORS(probe.folder)[0];
  for (const route of Object.keys(ROUTES)) {
    let lease;
    const first = await lostOrdinary(t, 'view', route, 'a gateway 502', true, { before: (folder) => { lease = acquireLease(folder.workspaceDir, { file: `${file}.lock` }); assert.ok(lease.ok, 'the lock is held'); } });
    releaseLease(lease);
    assert.strictEqual(first.left.exit, 1, `${first.what}: ${first.left.stderr.slice(-900)}`);
    assert.ok(first.left.stderr.includes(UNRECORDED(first.id)), `${first.what}: ${first.left.stderr.slice(-1500)}`);
    assert.doesNotMatch(first.left.stderr, /run the build again\. It will use the same ID/, `${first.what}: no promise of a rerun`);
    assert.deepStrictEqual(LOCATORS(first.folder), [], `${first.what}: no record`);
  }
});

// A record is kept per environment, app, solution, table and view name: a build of another view in the same workspace neither reads nor
// changes it, and a healthy build, a form's lost create and a declared view's lost create keep none at all.
test('neighbours: another view, a healthy build, a form and a declared view keep no record and leave the kept one alone', async (t) => {
  const other = org.spec({ entities: [PROJECT], views: [{ entity: 'contoso_project', name: 'Closed Projects', columns: ['contoso_name'] }] });
  for (const route of Object.keys(ROUTES)) {
    const first = await stopView(t, OTHER[route], 'a gateway 502', true);
    const kept = fs.readFileSync(locatorPath(first.folder));
    const { next, creates, what } = await rerunView(t, first, route, { spec: other });
    assert.strictEqual(next.exit, 0, `${what} of another view: ${next.stderr.slice(-900)}`);
    assert.ok(creates.length === 1 && ORDINARY.view.idOf(creates[0]) !== first.id, `${what} of another view: its own create`);
    assert.deepStrictEqual(LOCATORS(first.folder).map((f) => fs.readFileSync(path.join(first.folder.workspaceDir, f))), [kept], `${what} of another view: the record untouched`);
  }
  // A rebuild over an app that exists is run on the engine route only: today's route lists generative pages then, which its double does not answer.
  for (const routes of [['engine', 'engine'], ['today']]) {
    const app = ORDINARY.view.spec();
    const folder = appFolder(app);
    const orgOf = org.makeOrg();
    for (const route of routes) {
      const run = await ROUTES[route](t, app, { folder, orgOf, answer: LANGUAGES });
      assert.strictEqual(run.exit, 0, `a healthy build on ${route}: ${run.stderr.slice(-900)}`);
      assert.deepStrictEqual(fs.readdirSync(folder.workspaceDir).filter((f) => f.startsWith('ordinary-view-create.')), [], `a healthy build on ${route}: no record, no lock`);
    }
    assert.strictEqual(await named(orgOf, 'view'), 1, `healthy builds on ${routes}: one view`);
  }
  for (const route of Object.keys(ROUTES)) {
    const form = await lostOrdinary(t, 'form', route, 'a gateway 502', true);
    assert.deepStrictEqual(LOCATORS(form.folder), [], `${form.what}: no record`);
    const declared = await lostCreate(t, 'view', route, 'a gateway 502', true);
    assert.deepStrictEqual(LOCATORS(declared.folder), [], `${declared.what}: no record`);
  }
});

// What decides it is the answer's TYPE — the SDK's ConnectionError, its status, its transport's code, words or evidence — at the create's own POST, never a
// sentence. Each control keeps the error as it came, so every rule the build had for it (a run again for a deadlock, a name that did not resolve, a create
// proved never dispatched; a stop for a refusal) still applies. A 429 — whatever it carries — is final at the create, worded by what its sends proved.
test('only an answer that says nothing of whether the create ran, at the ordinary create\'s own POST, is made final', () => {
  const { unansweredCreateHalt } = require('../lib/push-outcome.js');
  const { ConnectionError } = require('../lib/maker-sdk.js');
  const { stampAnswerEvidence, markRowCreateFailure, rateLimitedCreate } = require('../../engine/transport/answer-evidence.js');
  const ID = '403fbe3d-1271-4358-9d6e-19aa3438ec94';
  const ENV = 'https://contoso.crm.dynamics.com/api/data/v9.0';
  const VIEW = `${ENV}/savedqueries?$select=savedqueryid`;
  const FORM = `${ENV}/systemforms?$select=formid`;
  const odata = (code, message) => ({ error: { code, message } });
  const lost = (words, extra = {}) => Object.assign(new Error(`Request failed: ${words}`), extra);
  const reset = (url, cause) => new ConnectionError(url, 0, cause.message, cause);
  const final = [
    ['view', 'a 502 with no body', new ConnectionError(VIEW, 502, 'Bad Gateway', 'Bad Gateway'), 'was answered HTTP 502'],
    ['view', 'a 503 the service words itself', new ConnectionError(VIEW, 503, 'An unexpected error occurred.', odata('0x80040216', 'An unexpected error occurred.')), 'was answered HTTP 503'],
    ['view', 'a 503 the customization lock refused', new ConnectionError(VIEW, 503, 'Please try again later.', odata('0x80071151', 'Please try again later.')), 'was answered HTTP 503'],
    ['form', 'a 504', new ConnectionError(FORM, 504, 'Gateway Timeout', 'Gateway Timeout'), 'was answered HTTP 504'],
    ['form', 'a 408', new ConnectionError(FORM, 408, 'Request Timeout', odata('0x80040216', 'Request Timeout')), 'was answered HTTP 408'],
    ['view', 'a 425', new ConnectionError(VIEW, 425, 'Too Early', 'Too Early'), 'was answered HTTP 425'],
    ['form', 'a timeout in the older socket\'s words', reset(FORM, lost('Request timed out')), 'timed out before an answer came back'],
    ['view', 'a timeout with Node\'s code', reset(VIEW, lost('read ETIMEDOUT', { code: 'ETIMEDOUT' })), 'timed out before an answer came back'],
    ['view', 'a reset the client did not mark', reset(VIEW, lost('socket hang up')), 'lost its connection before an answer came back'],
  ];
  for (const [type, what, error, came] of final) {
    const halt = unansweredCreateHalt(error, { type, id: ID, name: 'Open Projects' });
    assert.strictEqual(halt.code, 'ARTIFACT_CREATE_OUTCOME_UNKNOWN', what);
    assert.strictEqual(halt.transient, false, `${what}: final as a type`);
    assert.strictEqual(halt.cause, error, `${what}: the answer is kept as the cause`);
    assert.ok(halt.message.startsWith(`The ${type} create for 'Open Projects' ${came}, so it may have been applied. The ${type} may exist at ${ID}; no second create was sent.`), `${what}: ${halt.message}`);
  }
  // The HTTP client's account of its sends of the create rides on the answer's body (http-client.js deliver): a service protection refusal is
  // proved only when no earlier send of it was left in doubt.
  const SP = () => odata('0x80072322', 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.');
  const sent = (body, history) => Object.defineProperty(body, Symbol.for('power-platform-skills.http-send-history'), { value: history });
  const UNPROVED = (type) => `The create of ${type} 'Open Projects' returned HTTP 429 (Too Many Requests). That answer does not confirm whether the row at ${ID} was created. The build stopped rather than sending the create again. Keep the workspace. Check that ID before rerunning.${type === 'form' ? ' If it is your form, set `forms[].formId` to this ID and run the build again.' : ''}`;
  const REFUSED = 'Dataverse rate-limited this create (HTTP 429). No attempt created the row. Wait before running the build again.';
  const limited = [
    ['view', 'a bare 429', new ConnectionError(VIEW, 429, 'Too Many Requests', 'Too Many Requests'), UNPROVED('view')],
    ['form', 'a 429 the customization lock refused', new ConnectionError(FORM, 429, 'Please try again later.', odata('0x80071151', 'Please try again later.')), UNPROVED('form')],
    ['view', 'a service protection 429 with no account of its sends', new ConnectionError(VIEW, 429, 'Too many requests', SP()), UNPROVED('view')],
    ['view', 'a service protection 429 after a send left in doubt', new ConnectionError(VIEW, 429, 'Too many requests', sent(SP(), { sends: 2, earlierAmbiguous: true })), UNPROVED('view')],
    ['form', 'a service protection 429 sent once, its wait declined', new ConnectionError(FORM, 429, 'Too many requests', sent(SP(), { sends: 1, earlierAmbiguous: false })), REFUSED],
    ['view', 'a service protection 429 every attempt of which was refused', new ConnectionError(VIEW, 429, 'Too many requests', sent(SP(), { sends: 6, earlierAmbiguous: false })), REFUSED],
  ];
  for (const [type, what, error, says] of limited) {
    const halt = unansweredCreateHalt(error, { type, id: ID, name: 'Open Projects' });
    assert.strictEqual(halt.code, 'ARTIFACT_CREATE_OUTCOME_UNKNOWN', what);
    assert.strictEqual(halt.transient, false, `${what}: final as a type`);
    assert.strictEqual(halt.message, says, what);
  }
  const typed = Object.assign(new Error('The view create returned no usable answer.'), { code: 'ARTIFACT_CREATE_OUTCOME_UNKNOWN' });
  const notSent = markRowCreateFailure(lost('socket hang up'), stampAnswerEvidence({ error: 'socket hang up' }, { kind: 'not-sent', cause: 'reset', diagnosed: false }));
  const kept = [
    ['view', 'a 500 deadlock victim', new ConnectionError(VIEW, 500, ' Sql error: Generic SQL error. Sql Number: 1205', odata('0x80044150', 'Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205'))],
    ...[400, 403, 409, 412].map((status) => ['form', `a ${status}`, new ConnectionError(FORM, status, 'refused', odata('0x80040203', 'refused'))]),
    ['view', 'a name that did not resolve', reset(VIEW, lost('getaddrinfo EAI_AGAIN contoso.crm.dynamics.com', { code: 'EAI_AGAIN' }))],
    ['view', 'a connect reset', reset(VIEW, lost('connect ECONNRESET 203.0.113.10:443', { code: 'ECONNRESET' }))],
    ['form', 'a TLS handshake reset', reset(FORM, lost('Client network socket disconnected before secure TLS connection was established', { code: 'ECONNRESET' }))],
    ['form', 'a certificate that does not verify', reset(FORM, lost('unable to verify the first certificate', { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }))],
    ['view', 'no credential', reset(VIEW, lost('The request was not sent: no credential'))],
    ['view', 'a create the port proved never dispatched', reset(VIEW, notSent)],
    ['view', 'the SDK\'s own lost-create stop', typed],
    ['view', 'a read of the same collection', new ConnectionError(`${ENV}/savedqueries?$select=savedqueryid,name&$filter=name eq 'Open Projects'`, 503, 'Service Unavailable', 'Service Unavailable')],
    ['view', 'a 429 at a read of the same collection', new ConnectionError(`${ENV}/savedqueries?$select=savedqueryid,name&$filter=name eq 'Open Projects'`, 429, 'Too Many Requests', 'Too Many Requests')],
    ['view', 'a 429 at a read of the id', new ConnectionError(`${ENV}/savedqueries(${ID})?$select=savedqueryid`, 429, 'Too Many Requests', 'Too Many Requests')],
    ['view', 'a write to the row', new ConnectionError(`${ENV}/savedqueries(${ID})`, 503, 'Service Unavailable', 'Service Unavailable')],
    ['view', 'a create of the other family', new ConnectionError(FORM, 503, 'Service Unavailable', 'Service Unavailable')],
    ['chart', 'a create of a chart', new ConnectionError(`${ENV}/savedqueryvisualizations?$select=savedqueryvisualizationid`, 503, 'Service Unavailable', 'Service Unavailable')],
  ];
  for (const [type, what, error] of kept) {
    assert.strictEqual(unansweredCreateHalt(error, { type, id: ID, name: 'Open Projects' }), null, `${what}: no halt, so the error is kept as it came`);
  }
  // A declared view words its own create's answer from the same rule, with no URL check of its own: a 429 at a read of the collection
  // (the SDK's answer names no method) is never worded as the create's.
  for (const query of ['', `?$select=savedqueryid,name&$filter=name eq 'Open Projects'`, `?$filter=name eq 'Open Projects'`, '?$select=savedqueryid&$top=1']) {
    assert.strictEqual(rateLimitedCreate(new ConnectionError(`${ENV}/savedqueries${query}`, 429, 'Too Many Requests', 'Too Many Requests'), 'view', 'Open Projects', ID), null, `a 429 at a read: ${query}`);
  }
  assert.strictEqual(rateLimitedCreate(new ConnectionError(VIEW, 429, 'Too Many Requests', 'Too Many Requests'), 'view', 'Open Projects', ID).words, UNPROVED('view').split(' Check')[0]);
});
// A build handed no place to keep a view's id — no HTTPS environment origin, or no workspace — keeps no record and promises no rerun at
// that id: an in-process caller of the build (the core both routes run, or the build loop around it) builds an ordinary view as it did
// before the record existed, and a lost answer on its create stops with the id and the advice not to rerun, never a same-id promise.
test('a build with no environment origin or workspace for a view record builds as before: no record, no promise of the same id', async () => {
  const os = require('node:os');
  const { createMakerSdk, createNodeWorkspaceStorage } = require('../lib/sdk-bundle.js');
  const { runSdkBuild } = require('../lib/sdk-build.js');
  const { buildModelApp } = require('./helpers/build-host-for-test.js');
  const { createFakeDataverse } = require('./helpers/fake-dataverse.js');
  const spec = () => ({
    $schemaVersion: '1.0',
    solution: { uniqueName: 'ContosoSD', displayName: 'Contoso SD', publisherPrefix: 'new' },
    app: { name: 'Support Desk', uniqueName: 'new_supportdesk' },
    entities: [{ schemaName: 'new_ticket', displayName: 'Ticket', pluralName: 'Tickets', existing: true, primaryAttribute: { schemaName: 'new_name', displayName: 'Name' }, columns: [{ schemaName: 'new_code', displayName: 'Code', type: 'Text' }] }],
    views: [{ entity: 'new_ticket', name: 'Open Tickets', columns: ['new_name', 'new_code'] }],
  });
  const DOWN = (req) => (req.method === 'POST' && req.path === '/savedqueries' ? 502 : undefined);
  const records = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => /ordinary-view-create\./.test(path.basename(String(f))));
  // The core run in place, and the build loop around it with that core as its run: neither is handed a workspace of its own here.
  const shapes = {
    core: (s, o) => runSdkBuild(s, o),
    loop: (s, { phases, ...o }) => buildModelApp(s, { ...o, retryDelayMs: 0 }, { sdk: o.sdk, provisionSdk: o.sdk, warn: () => {}, log: () => {}, verify: async () => ({ ok: true }),
      discoverOpDiffState: async () => ({ collision: { appExists: false, solutionExists: false }, forms: [], sitemap: null }), runBuild: (s2, o2) => runSdkBuild(s2, { ...o2, phases: ['views'] }) }),
  };
  const scopes = { 'no environment origin': () => ({}), 'a plain-HTTP origin': () => ({ env: 'http://contoso.crm.dynamics.com' }) };
  for (const [shape, run] of Object.entries(shapes)) {
    for (const [what, scope] of Object.entries(scopes)) {
      const label = `${shape}, ${what}`;
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'view-no-scope-'));
      try {
        const fake = createFakeDataverse({ entities: { new_ticket: { attributes: { new_name: 'String', new_code: 'String' } } } });
        const sdkOver = async () => {
          const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(path.join(root, 'sdk')), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: fake.httpClient });
          await sdk.initWorkspace();
          return sdk;
        };
        const opts = async () => ({ sdk: await sdkOver(), apply: true, publish: false, phases: ['views'], appDir: path.join(root, 'app'), warn: () => {}, ...scope() });
        fake.failWritesWhen(DOWN);
        const error = await run(spec(), await opts()).then(() => null, (e) => e);
        assert.ok(error, `${label}: the lost create stops the build`);
        const posts = fake.requests.filter((r) => r.method === 'POST' && r.path === '/savedqueries');
        assert.strictEqual(posts.length, 1, `${label}: one create`);
        const id = posts[0].body.savedqueryid;
        assert.ok(String(error.message).includes(UNRECORDED(id)), `${label}: ${error.message}`);
        assert.doesNotMatch(String(error.message), /It will use the same ID/, `${label}: no promise of the same id`);
        assert.deepStrictEqual(records(root), [], `${label}: no record`);
        fake.failWritesWhen(null);
        await run(spec(), await opts());
        assert.strictEqual(fake.rows('savedqueries').filter((r) => r.data.name === 'Open Tickets').length, 1, `${label}: the healthy rerun creates the view once`);
        assert.deepStrictEqual(records(root), [], `${label}: a healthy build keeps no record`);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
