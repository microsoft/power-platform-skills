'use strict'; // @test area=build layer=unit kind=behaviour
// A create of a form or view answered HTTP 429 — on either route: the real command over an in-memory organisation with only the
// transport and the token replaced (today's route, helpers/build-command-capture.js), or the real entry, main(), on the production
// root over an in-memory socket (the engine route, helpers/engine-entry-route.js). A rate limit says the service did not want the
// request now; it does not say the create never ran. Only Dataverse's service protection codes prove it was refused before it ran
//   429 { "error": { "code": "0x80072322", "message": "Number of requests exceeded the limit of 6000 over time window of 300 seconds." } }
// (https://learn.microsoft.com/power-apps/developer/data-platform/api-limits), so only that answer is sent again, by the transport,
// with the same bytes at the same id. Any other 429 — no body, an HTML page, another code, a Retry-After alone — stops the run with
// one create sent, and so does a 408, a 425 or a 503 that names a lock: the build's whole-run retry drafts a form or an ordinary view
// afresh under a NEW id, so a create that ran would be made twice.
// The older model of the fake, in which a view or chart read back by id before its first publish answers its saved row (the service answers
// 404): what these tests follow a create through rests on that read (helpers/fake-lifecycle-org.js, `neverPublishedReads`).
process.env.FAKE_NEVER_PUBLISHED_READS = 'saved';
const { test } = require('node:test');
const assert = require('node:assert');
const { appFolder } = require('./helpers/build-command-harness.js');
const { RESUME_ARGV, todayRun, mainRun, bindingStore, PROJECT } = require('./helpers/engine-entry-route.js');
const org = require('./helpers/route-oracle-org.js');

const ROUTES = {
  engine: async (t, spec, { folder, orgOf, answer }) => {
    const r = await mainRun(t, spec, { folder, orgOf, argv: RESUME_ARGV, answer });
    // The engine's failure summary is the halt main() settles with, which the CLI prints after the progress (today's prints it itself).
    return { exit: r.settled.exitCode === undefined ? 1 : r.settled.exitCode, stderr: r.run.cli.stderrText(), wire: r.route.wire, summary: r.settled.thrown ? r.settled.thrown.message : '' };
  },
  today: (t, spec, o) => todayRun(spec, o),
};
const OTHER = { engine: 'today', today: 'engine' };

// The languages a new dashboard's tiles are captioned in, which the organisation does not model: its base language only.
//   GET /api/data/v9.2/RetrieveProvisionedLanguages  ->  { "RetrieveProvisionedLanguages": [1033] }
const LANGUAGES = (req) => (req.method === 'GET' && /\/RetrieveProvisionedLanguages$/.test(req.url)
  ? { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ RetrieveProvisionedLanguages: [1033] }) } : null);
const read = async (orgOf, url) => {
  const res = await orgOf.request({ method: 'GET', url: `${orgOf.origin}/api/data/v9.0/${url}`, headers: {} });
  return res.statusCode === 200 ? JSON.parse(res.body) : null;
};
const VIEW_ROWS = async (orgOf) => (await read(orgOf, 'savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=savedqueryid,name')).value.filter((r) => r.name === 'Open Projects').length;
const VIEW_COLUMNS = ['contoso_name', 'contoso_status'];
// An ordinary form or view is created at an id the SDK mints; a declared view at the id the build reserved, held by a pending receipt.
const FAMILIES = {
  view: {
    kind: 'view', create: /\/savedqueries(\?|$)/, idOf: (body) => JSON.parse(body).savedqueryid, applied: (text) => text, rows: VIEW_ROWS,
    spec: () => org.spec({ entities: [PROJECT], views: [{ entity: 'contoso_project', name: 'Open Projects', columns: VIEW_COLUMNS }] }),
    remedy: ' Keep this workspace and the view definition unchanged, then run the build again. It will use the same ID, not create another view with a new ID.',
  },
  form: {
    kind: 'form', create: /\/systemforms(\?|$)/, idOf: (body) => JSON.parse(body).formid, name: 'Project Details',
    spec: () => org.spec({ entities: [PROJECT], forms: [{ entity: 'contoso_project', name: 'Project Details', layout: 'explicit', tabs: [{ label: 'General', sections: [{ label: 'Details', fields: ['contoso_name'] }] }] }] }),
    // The service fills a new form's presentation and activation state itself; the in-memory organisation is told them with the row.
    applied: (text) => JSON.stringify({ ...JSON.parse(text), formpresentation: 0, formactivationstate: 1 }),
    rows: async (orgOf) => (await read(orgOf, 'systemforms?$select=formid,name')).value.filter((r) => r.name === 'Project Details').length,
    remedy: ' Check that ID before rerunning. If it is your form, set `forms[].formId` to this ID and run the build again.',
  },
  'declared view': {
    kind: 'view', create: /\/savedqueries(\?|$)/, idOf: (body) => JSON.parse(body).savedqueryid, applied: (text) => text, rows: VIEW_ROWS, declared: true,
    spec: () => org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', entities: [PROJECT],
      views: [{ entity: 'contoso_project', name: 'Open Projects', reconcile: 'declared', columns: VIEW_COLUMNS }] }),
    remedy: ' Check the table\'s views',
  },
  'declared form': {
    kind: 'form', create: /\/systemforms(\?|$)/, idOf: (body) => JSON.parse(body).formid, name: 'Project Details', declared: true,
    spec: () => org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', entities: [PROJECT],
      forms: [{ entity: 'contoso_project', name: 'Project Details', layout: 'explicit', reconcile: 'declared', tabs: [{ label: 'General', sections: [{ label: 'Details', fields: ['contoso_name'] }] }] }] }),
    applied: (text) => JSON.stringify({ ...JSON.parse(text), formpresentation: 0, formactivationstate: 1 }),
    rows: async (orgOf) => (await read(orgOf, 'systemforms?$select=formid,name')).value.filter((r) => r.name === 'Project Details').length,
    remedy: ' The next run proves it from a fresh read before anything else.',
  },
};
const nameOf = (fam) => fam.name || 'Open Projects';
const UNPROVED = (fam, id) => `The create of ${fam.kind} '${nameOf(fam)}' returned HTTP 429 (Too Many Requests). That answer does not confirm whether the row at ${id} was created. The build stopped rather than sending the create again. Keep the workspace.${fam.remedy}`;
const REFUSED = 'Dataverse rate-limited this create (HTTP 429). No attempt created the row. Wait before running the build again.';

const json = (status, body, headers = {}) => ({ statusCode: status, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const ANSWERS = {
  'a bare 429': { statusCode: 429, headers: {}, body: '' },
  'a 429 with Retry-After': { statusCode: 429, headers: { 'retry-after': '1' }, body: 'Too Many Requests' },
  'an HTML 429': { statusCode: 429, headers: { 'content-type': 'text/html' }, body: '<html><body>Too Many Requests</body></html>' },
  'a 429 the customization lock refused': json(429, { error: { code: '0x80071151', message: 'Cannot start the requested operation because there is another [Import] running at this moment. Please try again later.' } }, { 'retry-after': '1' }),
  'a 429 the service protection limits refused': json(429, { error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }, { 'retry-after': '1' }),
  'a 408': json(408, { error: { code: '0x80040216', message: 'Request Timeout' } }),
  'a 425': { statusCode: 425, headers: {}, body: 'Too Early' },
  'a 503 the customization lock refused': json(503, { error: { code: '0x80071151', message: 'Please try again later.' } }, { 'retry-after': '1' }),
};
const SP429 = 'a 429 the service protection limits refused';
// A stable declared view's refusal is proved not started on its own attempt (stable-view-refused-create.test.js), so it is the one
// definite line naming the view and the id its rerun sends at again, with nothing after it in the progress or the failure summary.
const VIEW_REFUSED = (id) => `view-create-rate-limited — Dataverse rate-limited the create of view 'contoso_project/Open Projects' (HTTP 429); no attempt created the row at ${id}. Wait before running the build again.`;

// Run `family` once on `route`, its create answered by `answers` in turn (one per send; past the end the organisation answers), the
// organisation applying each send first when `applied`. Every create that reaches the socket is noted.
async function createAnswered(t, family, route, answers, { applied = false, folder, orgOf = org.makeOrg() } = {}) {
  const fam = FAMILIES[family];
  const app = fam.spec();
  folder = folder || appFolder(app);
  const sent = [];
  const answer = async (req, text) => {
    const languages = LANGUAGES(req);
    if (languages) return languages;
    if (req.method !== 'POST' || !fam.create.test(req.url)) return null;
    sent.push(text);
    const scripted = answers[sent.length - 1];
    if (!scripted) return null;
    if (applied) await orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: fam.applied(text) });
    return scripted;
  };
  const run = await ROUTES[route](t, app, { folder, orgOf, answer });
  const what = `${family} ${route} ${answers.map((a) => a.statusCode).join(',')} ${applied ? 'applied' : 'not applied'}`;
  const creates = run.wire.filter((w) => w.method === 'POST' && fam.create.test(w.url));
  assert.strictEqual(creates.length, sent.length, `${what}: every create on the wire reached the organisation`);
  return { fam, app, folder, orgOf, run, sent, what, id: sent.length ? fam.idOf(sent[0]) : null };
}
// A read of the create's id once it was sent: the reserved id's own check before the create (a declared view) is not one.
const byIdRead = (wire, id, create) => wire.slice(wire.findIndex((w) => w.method === 'POST' && create.test(w.url))).filter((w) => w.method === 'GET' && w.url.toLowerCase().includes(`(${id})`));

for (const [label, answer] of Object.entries(ANSWERS).filter(([l]) => /429/.test(l) && l !== SP429)) {
  test(`${label} at a form or view create stops on either route, applied or not: "The create of <kind> '<name>' returned HTTP 429 (Too Many Requests). That answer does not confirm whether the row at <id> was created. The build stopped rather than sending the create again. Keep the workspace."`, async (t) => {
    for (const family of Object.keys(FAMILIES)) {
      for (const route of Object.keys(ROUTES)) {
        for (const applied of [true, false]) {
          const { fam, run, sent, what, id, orgOf, folder } = await createAnswered(t, family, route, [answer], { applied });
          assert.strictEqual(run.exit, 1, `${what}: the run stops: ${run.stderr.slice(-1200)}`);
          assert.strictEqual(sent.length, 1, `${what}: one create`);
          assert.ok(run.stderr.includes(UNPROVED(fam, id)), `${what}: ${run.stderr.slice(-1500)}`);
          assert.doesNotMatch(run.stderr, /retrying \(attempt|retries exhausted|did not return a usable answer/i, `${what}: no whole-run retry, nothing called exhausted or missing`);
          assert.deepStrictEqual(byIdRead(run.wire, id, fam.create), [], `${what}: nothing reads the row to adopt it`);
          assert.strictEqual(await fam.rows(orgOf), applied ? 1 : 0, `${what}: no second ${fam.kind}`);
          if (fam.declared) assert.deepStrictEqual(bindingStore(folder).attempts.map((a) => [a.family, a.phase]), [[fam.kind, 'sending']], `${what}: the create stays owed`);
        }
      }
    }
  });
}

test('an ordinary view stopped by a 429 is continued by a rerun on the other route at the id it sent: one view, applied or not', async (t) => {
  for (const route of Object.keys(ROUTES)) {
    for (const applied of [true, false]) {
      const first = await createAnswered(t, 'view', route, [ANSWERS['a bare 429']], { applied });
      assert.strictEqual(first.run.exit, 1, first.what);
      const next = await createAnswered(t, 'view', OTHER[route], [], { folder: first.folder, orgOf: first.orgOf });
      assert.strictEqual(next.run.exit, 0, `${first.what} → rerun: ${next.run.stderr.slice(-1200)}`);
      assert.ok(next.sent.length <= 1 && next.sent.every((b) => FAMILIES.view.idOf(b) === first.id), `${first.what} → rerun: at most one create, at the original id`);
      assert.strictEqual(await VIEW_ROWS(first.orgOf), 1, `${first.what} → rerun: one view`);
    }
  }
});

test('a 429 the service protection limits refused is sent again by the transport, same bytes at the same id, after its wait: one row, on either route', async (t) => {
  for (const family of Object.keys(FAMILIES)) {
    for (const route of Object.keys(ROUTES)) {
      const { fam, run, sent, what, orgOf } = await createAnswered(t, family, route, [ANSWERS[SP429]]);
      assert.strictEqual(run.exit, 0, `${what}: ${run.stderr.slice(-1200)}`);
      assert.strictEqual(sent.length, 2, `${what}: the refused create and its one re-send`);
      assert.strictEqual(sent[1], sent[0], `${what}: the same bytes, at the same id`);
      assert.doesNotMatch(run.stderr, /retrying \(attempt/, `${what}: no whole-run retry`);
      assert.strictEqual(await fam.rows(orgOf), 1, `${what}: one ${fam.kind}`);
    }
  }
});

// The service protection limits asking a wait longer than the run allows itself: the run's budget declines it at once, so the only
// attempt there was is the refused one.
const SP429_LONG = { ...ANSWERS[SP429], headers: { ...ANSWERS[SP429].headers, 'retry-after': '3600' } };
test(`a create the service protection limits refused, whose wait the run's budget declines, stops on either route: "${REFUSED}"`, async (t) => {
  for (const family of Object.keys(FAMILIES)) {
    for (const route of Object.keys(ROUTES)) {
      const { fam, run, sent, what, orgOf, id } = await createAnswered(t, family, route, [SP429_LONG]);
      assert.strictEqual(run.exit, 1, `${what}: the run stops: ${run.stderr.slice(-1200)}`);
      assert.strictEqual(sent.length, 1, `${what}: the refused create, not sent again`);
      if (family === 'declared view') {
        const lines = run.stderr.split('\n');
        const progress = lines.find((l) => l.includes('✗ view "Open Projects"')) || '';
        const summary = route === 'engine' ? run.summary : lines.find((l) => l.startsWith('views failed: ')) || '';
        for (const [where, text] of [['progress', progress], ['summary', summary]]) assert.ok(text.endsWith(VIEW_REFUSED(id)), `${what}: the ${where}: ${text}`);
      } else {
        assert.ok(run.stderr.includes(REFUSED), `${what}: ${run.stderr.slice(-1500)}`);
      }
      assert.doesNotMatch(run.stderr, /retrying \(attempt|retries exhausted|does not confirm/i, `${what}: no whole-run retry; the refusal is not called unconfirmed`);
      assert.strictEqual(await fam.rows(orgOf), 0, `${what}: nothing created`);
    }
  }
});

// The service answered, but not with a refusal that proves the create did not run: a 408 (the responder had no complete request), a 425
// (an early-data refusal, RFC 8470 section 5.2) or a 503 that names a customization lock. Each stops the run with one create sent.
const CAME = { 'a 408': 408, 'a 425': 425, 'a 503 the customization lock refused': 503 };
test('a 408, a 425 or a 503 that names a lock, at a form or ordinary view create, stops on either route: one create, no whole-run retry, no second row', async (t) => {
  for (const [label, status] of Object.entries(CAME)) {
    for (const family of ['view', 'form']) {
      for (const route of Object.keys(ROUTES)) {
        const { fam, run, sent, what, id, orgOf } = await createAnswered(t, family, route, [ANSWERS[label]], { applied: true });
        assert.strictEqual(run.exit, 1, `${what}: the run stops: ${run.stderr.slice(-1200)}`);
        assert.strictEqual(sent.length, 1, `${what}: one create`);
        const said = family === 'view' ? `The create of view 'Open Projects' returned HTTP ${status}. It may exist at ${id}; no second create was sent.${fam.remedy}`
          : `The form create for 'Project Details' was answered HTTP ${status}, so it may have been applied. The form may exist at ${id}; no second create was sent. Keep the draft.${fam.remedy}`;
        assert.ok(run.stderr.includes(said), `${what}: ${run.stderr.slice(-1500)}`);
        assert.doesNotMatch(run.stderr, /retrying \(attempt/, `${what}: no whole-run retry`);
        assert.strictEqual(await fam.rows(orgOf), 1, `${what}: one ${fam.kind}`);
      }
    }
  }
});
