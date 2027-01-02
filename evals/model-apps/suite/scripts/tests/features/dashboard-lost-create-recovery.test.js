'use strict'; // @test area=features layer=entry kind=behaviour
// A declared dashboard whose create reached the organisation and whose answer was lost leaves its workspace copy: the build's own create
// draft. The next build, without the maker's adoption approval, keeps that copy and says what to check and how to adopt; with it, the
// build adopts the row only when the copy is still that draft, the store's create receipt names it, and the row reads present. Each
// build is an OS process of its own (helpers/dashboard-lost-create.js), on either route after either; the route pairs (or chains) of a
// case run side by side (L.each), each over a folder and an organisation of its own.
const { test } = require('node:test');
const assert = require('node:assert');
const L = require('../helpers/dashboard-lost-create.js');

const draftText = (id) => `the workspace copy of dashboard "${L.KEY}" is this build's create draft for ${id}. The build could not confirm that create, so it may have been carried out; no second create was sent. Keep the workspace copy and check dashboard ${id}; if it is the dashboard you want, run the build again with --authorize "adopt:dashboard:${L.KEY}" to adopt it`;

test('without the adoption approval, a declared dashboard whose create answer was lost stops on either route after either: its copy named as the build\'s create draft, how to adopt it said, the copy and the store left as they were, nothing sent', async () => {
  await L.each(L.PAIRS, async ([first, second]) => {
    const { app, folder, orgOf, id } = await L.lostCreate(first);
    const before = [L.localState(folder, id), L.storeBytes(folder)];
    const rerun = await L.build(second, { app, folder, orgOf });
    assert.strictEqual(rerun.exit, 1, `${first} → ${second}: the build stops`);
    assert.ok(rerun.stderr.includes(draftText(id)), `${first} → ${second}: it names the draft and the approval: ${rerun.stderr.slice(-900)}`);
    assert.deepStrictEqual(L.sentFor(rerun.wire, id), [], `${first} → ${second}: nothing is sent for the dashboard`);
    assert.deepStrictEqual(L.systemformWrites(rerun.wire), [], `${first} → ${second}: no dashboard is created, edited or deleted`);
    assert.deepStrictEqual([L.localState(folder, id), L.storeBytes(folder)], before, `${first} → ${second}: the copy, its metadata and the store are as they were`);
  });
});

// A create prepared but never sent (its receipt names no dispatch) is not a lost create: its copy keeps today's stop, byte for byte.
const unsent = `declared dashboard "${L.KEY}": create-completion-required — the workspace copy of dashboard "${L.KEY}" holds edits that were never sent; save them into the spec or discard the copy before the build reconciles it — `;
test('without the adoption approval, a dashboard create whose receipt shows it was never sent keeps today\'s unsent-edits stop on either route after either: no draft named, no adoption offered, nothing sent', async () => {
  await L.each(L.PAIRS, async ([first, second]) => {
    const { app, folder, orgOf, id } = await L.lostCreate(first);
    L.editStore(folder, (s) => { s.attempts[0].dashboardCreate.dispatchToken = null; });
    const before = [L.localState(folder, id), L.storeBytes(folder)];
    const rerun = await L.build(second, { app, folder, orgOf });
    assert.strictEqual(rerun.exit, 1, `${first} → ${second}: the build stops`);
    assert.ok(rerun.stderr.includes(unsent), `${first} → ${second}: today's stop: ${rerun.stderr.slice(-900)}`);
    assert.doesNotMatch(rerun.stderr, /create draft|--authorize/, `${first} → ${second}: no draft named, no adoption offered`);
    assert.deepStrictEqual([L.sentFor(rerun.wire, id), L.systemformWrites(rerun.wire)], [[], []], `${first} → ${second}: nothing is sent`);
    assert.deepStrictEqual([L.localState(folder, id), L.storeBytes(folder)], before, `${first} → ${second}: the copy and the store are kept`);
  });
});
// A lost create's copy the maker then edited is no longer the draft the receipt names, so the approval could not adopt it: today's stop.
test('without the adoption approval, a lost dashboard create whose copy the maker then edited keeps today\'s unsent-edits stop on either route after either: no draft named, no adoption offered, nothing sent', async () => {
  await L.each(L.PAIRS, async ([first, second]) => {
    const { app, folder, orgOf, id } = await L.lostCreate(first);
    L.editCopy(folder, id);
    const before = [L.localState(folder, id), L.storeBytes(folder)];
    const rerun = await L.build(second, { app, folder, orgOf });
    assert.strictEqual(rerun.exit, 1, `${first} → ${second}: the build stops`);
    assert.ok(rerun.stderr.includes(unsent), `${first} → ${second}: today's stop: ${rerun.stderr.slice(-900)}`);
    assert.doesNotMatch(rerun.stderr, /create draft|--authorize/, `${first} → ${second}: no draft named, no adoption offered`);
    assert.deepStrictEqual([L.sentFor(rerun.wire, id), L.systemformWrites(rerun.wire)], [[], []], `${first} → ${second}: nothing is sent`);
    assert.deepStrictEqual([L.localState(folder, id), L.storeBytes(folder)], before, `${first} → ${second}: the copy and the store are kept`);
  });
});

// The approval is not proof. Each copy below is not, or cannot be shown to be, the build's own create draft at the id its receipt names
// (or the row is not there to adopt): the build stops with its own reason, keeps the copy and the store, and sends nothing.
const OTHER = '11111111-2222-4333-8444-555555555555';
const refusal = (id, why) => `the workspace copy of dashboard "${L.KEY}" at ${id} ${why}. Nothing was sent, adopted or bound. Keep the workspace copy and check that ID, then save the copy's edits into the spec or discard the copy before running the build again`;
const absent = (id) => `Dashboard '${L.KEY}' was not found at ${id} in either the saved or published layer. The earlier create may still complete. No new create was sent. To keep this copy, wait and run the build again with --authorize "adopt:dashboard:${L.KEY}" to check for the row and adopt it if it matches. To try creating it again instead, back up any local work, discard only this dashboard's local copy using the maker SDK's deleteArtifact('dashboard', '${id}'), then rerun the unchanged spec without the adoption approval. Keep the binding store; do not delete the dashboard in Dataverse or clear the workspace.`;
const CASES = [
  ['the store holds no create receipt', (lost) => L.editStore(lost.folder, (s) => { delete s.attempts[0].dashboardCreate; }),
    (id) => refusal(id, 'cannot be adopted as this build\'s create draft: no usable create receipt of this build names that ID as sent')],
  ['the create receipt names another root', (lost) => L.editStore(lost.folder, (s) => { s.attempts[0].dashboardCreate.rootId = OTHER; }),
    () => 'attempts[0].dashboardCreate: names another root than its attempt'],
  ['the attempt and its receipt name another id than the copy\'s (a foreign copy)', (lost) => L.editStore(lost.folder, (s) => {
    const a = s.attempts[0];
    a.root.id = OTHER; a.dashboardCreate.rootId = OTHER; a.expected.rootId = OTHER;
  }), (id) => refusal(id, `is not at ${OTHER}, the ID this build's create receipt names`)],
  ['one byte of the copy changed', (lost) => L.editCopy(lost.folder, lost.id), (id) => refusal(id, 'is no longer the draft this build sent in its create')],
  ['the maker refreshed the copy and edited it, so the SDK reports an edit', (lost) => L.refreshAndEdit(lost, lost.id),
    (id) => refusal(id, 'holds edits made after the workspace saved it, not this build\'s pending create draft')],
  ['the approval names another dashboard', null, () => '\'adopt:dashboard:other board\' approves an artifact the spec does not declare',
    [...L.ADOPT.slice(0, -1), 'adopt:dashboard:other board']],
  // The row reads present at the build's first check and is gone by the time the create would be resumed: never a second create.
  ['the row reads present, then not found', null, absent, L.ADOPT, (id) => { let reads = 0; return (at) => (at === id && ++reads > 2 ? L.notFound(at) : null); }],
];

for (const [name, prepare, reason, argv = L.ADOPT, rows = null] of CASES) {
  test(`with the adoption approval, a lost dashboard create is not adopted when ${name}: it stops on either route after either with its own reason, the copy and the store kept, nothing sent`, async () => {
    await L.each(L.PAIRS, async ([first, second]) => {
      const lost = await L.lostCreate(first);
      if (prepare) await prepare(lost);
      const { app, folder, orgOf, id } = lost;
      const before = [L.localState(folder, id), L.storeBytes(folder)];
      const row = rows && rows(id);
      const rerun = await L.build(second, { app, folder, orgOf, argv, answer: row ? L.answers(orgOf, { row }) : undefined });
      assert.strictEqual(rerun.exit, 1, `${first} → ${second}: the build stops`);
      assert.ok(rerun.stderr.includes(reason(id)), `${first} → ${second}: with its own reason: ${rerun.stderr.slice(-900)}`);
      assert.deepStrictEqual(L.sentFor(rerun.wire, id), [], `${first} → ${second}: nothing is sent for the dashboard`);
      assert.deepStrictEqual(L.systemformWrites(rerun.wire), [], `${first} → ${second}: no dashboard is created, edited or deleted`);
      assert.deepStrictEqual([L.localState(folder, id), L.storeBytes(folder)], before, `${first} → ${second}: the copy, its metadata and the store are as they were`);
    });
  });
}

// The row is not there yet: the create whose answer was lost has not landed. Both layers read not found, so the build stops after those
// two reads with no create of its own; when the late create lands, the next approved build adopts it.
test('with the adoption approval, a lost dashboard create whose row is not found yet stops after its two reads without a create, and is adopted once the late row lands', async () => {
  await L.each(L.PAIRS, async ([first, second]) => {
    const lost = await L.lostCreate(first, { deliver: false });
    const { app, folder, orgOf, id, left } = lost;
    const before = [L.localState(folder, id), L.storeBytes(folder)];
    let reads = 0;
    const rerun = await L.build(second, { app, folder, orgOf, argv: L.ADOPT, answer: L.answers(orgOf, { row: (at) => (at === id ? (reads += 1, L.notFound(at)) : null) }) });
    assert.strictEqual(rerun.exit, 1, `${first} → ${second}: the build stops`);
    assert.ok(rerun.stderr.includes(absent(id)), `${first} → ${second}: the row is not found: ${rerun.stderr.slice(-900)}`);
    assert.strictEqual(reads, 2, `${first} → ${second}: the saved and published layers are each read once`);
    assert.deepStrictEqual([L.sentFor(rerun.wire, id), L.systemformWrites(rerun.wire)], [[], []], `${first} → ${second}: nothing is sent`);
    assert.deepStrictEqual([L.localState(folder, id), L.storeBytes(folder)], before, `${first} → ${second}: the copy, the receipt and the attempt are kept`);
    const create = left.wire.find((w) => w.method === 'POST' && /\/systemforms\?/.test(w.url));
    await orgOf.request({ url: create.url, method: create.method, headers: create.headers, body: create.body });
    const adopted = await L.build(second, { app, folder, orgOf, argv: L.ADOPT });
    assert.strictEqual(adopted.exit, 0, `${first} → ${second}: the late row is adopted: ${adopted.stderr.slice(-600)}`);
    assert.deepStrictEqual(L.systemformWrites(adopted.wire), [], `${first} → ${second}: still no create`);
    assert.deepStrictEqual(L.bound(folder).map(([root, origin]) => [root, origin]), [[id, 'adopted']]);
  });
});

// The row is still not found and the maker would rather create it again: the stop says how. The maker SDK's local discard of only this
// copy sends nothing and leaves the store, and the unchanged build without the approval then creates the row once, at the reserved id.
test('with the adoption approval, a lost dashboard create whose row is not found says how to create it again; once the maker SDK discards only that copy, the unchanged build without the approval creates it once at the reserved id, on either route after either', async () => {
  await L.each(L.PAIRS, async ([first, second]) => {
    const at = `${first} → ${second} → ${first}`;
    const lost = await L.lostCreate(first, { deliver: false });
    const { app, folder, orgOf, id, left } = lost;
    const stopped = await L.build(second, { app, folder, orgOf, argv: L.ADOPT });
    assert.strictEqual(stopped.exit, 1, `${at}: the build stops`);
    assert.ok(stopped.stderr.includes(absent(id)), `${at}: it says how to keep or discard the copy: ${stopped.stderr.slice(-1200)}`);
    assert.deepStrictEqual(L.systemformWrites(stopped.wire), [], `${at}: no dashboard write`);
    const store = L.storeBytes(folder);
    assert.deepStrictEqual(await L.discardCopy(lost, id), [], `${at}: the discard sends nothing`);
    assert.deepStrictEqual([L.localState(folder, id).copy, L.localState(folder, id).entry, L.storeBytes(folder)], [null, [], store], `${at}: only the copy is gone`);
    const again = await L.build(first, { app, folder, orgOf });
    assert.strictEqual(again.exit, 0, `${at}: ${again.stderr.slice(-1200)}`);
    const sent = left.wire.find((w) => w.method === 'POST' && /\/systemforms\?/.test(w.url));
    assert.deepStrictEqual(again.wire.filter((w) => w.method === 'POST' && /\/systemforms\?/.test(w.url)).map((w) => JSON.parse(w.body).formid), [JSON.parse(sent.body).formid], `${at}: one create, at the reserved id`);
    assert.deepStrictEqual([L.bound(folder).map(([root, origin]) => [root, origin]), L.owed(folder)], [[[id, 'created']], []], `${at}: bound as created, nothing owed`);
    assert.deepStrictEqual((await L.dashboardsOn(orgOf)).map((d) => d.formid), [id], `${at}: one dashboard`);
  });
});

// The maker discarded the copy to create the row again, and the lost create then landed after all: the build sees the row before it
// plans, and neither writes over it nor takes it as its own without an approval.
test('a lost dashboard create whose copy the maker discarded and whose row then landed late is neither rewritten nor adopted by the unchanged build without the approval, on either route after either', async () => {
  await L.each(L.PAIRS, async ([first, second]) => {
    const at = `${first} → ${second}`;
    const lost = await L.lostCreate(first, { deliver: false });
    const { app, folder, orgOf, id, left } = lost;
    assert.deepStrictEqual(await L.discardCopy(lost, id), [], `${at}: the discard sends nothing`);
    const create = left.wire.find((w) => w.method === 'POST' && /\/systemforms\?/.test(w.url));
    await orgOf.request({ url: create.url, method: create.method, headers: create.headers, body: create.body });
    const store = L.storeBytes(folder);
    const rerun = await L.build(second, { app, folder, orgOf });
    assert.strictEqual(rerun.exit, 1, `${at}: the build stops`);
    assert.ok(rerun.stderr.includes(`managed-adoption-required — declared dashboard "${L.KEY}" was proved on the service, but its create was never acknowledged; binding it needs its adoption approval`), `${at}: it asks for the approval: ${rerun.stderr.slice(-1200)}`);
    assert.deepStrictEqual([L.sentFor(rerun.wire, id), L.systemformWrites(rerun.wire)], [[], []], `${at}: nothing is written over the row`);
    assert.deepStrictEqual([L.bound(folder), L.storeBytes(folder)], [[], store], `${at}: not adopted, the store kept`);
    assert.deepStrictEqual((await L.dashboardsOn(orgOf)).map((d) => d.formid), [id], `${at}: the late row alone`);
  });
});

// After an approved recovery the debt is paid: the next build, with no approval, settles the dashboard as it settles any other adopted
// one. The store remembers only that the copy is the build's own create draft (its digest, minted with the adoption), so the copy kept
// as it is reads the same way again, and a copy changed by one byte is the maker's again. The adopted row is never the build's to delete.
const CHAINS = [['engine', 'engine', 'engine'], ['today', 'today', 'today'], ['engine', 'today', 'engine'], ['today', 'engine', 'today']];
test('a lost dashboard create recovered with the approval is settled by the next build without one, on either route after either: exit 0, no warning, the copy kept, nothing sent for it, never torn down', async () => {
  await L.each(CHAINS, async ([first, second, third]) => {
    const at = `${first} → ${second} → ${third}`;
    const { app, folder, orgOf, id } = await L.lostCreate(first);
    const draft = L.bindingStore(folder).attempts[0].dashboardCreate.draftSha256;
    const kept = L.localState(folder, id);
    const recovered = await L.build(second, { app, folder, orgOf, argv: L.ADOPT });
    assert.strictEqual(recovered.exit, 0, `${at}: recovered: ${recovered.stderr.slice(-600)}`);
    assert.deepStrictEqual(L.bound(folder), [[id, 'adopted', draft]], `${at}: adopted, the store's digest the receipt's draft hash`);
    const next = await L.build(third, { app, folder, orgOf });
    assert.strictEqual(next.exit, 0, `${at}: the third build succeeds without the approval: ${next.stderr.slice(-600)}`);
    assert.ok(next.stderr.includes(`✓ declared dashboard "${L.KEY}"`), `${at}: the usual result`);
    const said = next.stderr.split('\n').filter((l) => /⚠|never sent|--authorize/.test(l) && /dashboard|adopt/i.test(l));
    assert.deepStrictEqual(said, [], `${at}: no warning or prompt about the dashboard`);
    assert.deepStrictEqual([L.sentFor(next.wire, id), L.systemformWrites(next.wire)], [[], []], `${at}: no create, edit, delete, membership or publish of it`);
    assert.deepStrictEqual(L.localState(folder, id), kept, `${at}: the copy and its metadata are as the first build left them`);
    assert.deepStrictEqual([L.bound(folder), L.owed(folder)], [[[id, 'adopted', draft]], []], `${at}: still adopted, the digest carried, nothing owed`);
    assert.deepStrictEqual((await L.dashboardsOn(orgOf)).map((d) => d.formid), [id], `${at}: one row`);
    // Declared no more: the adopted row is not the build's, so it is not deleted.
    const dropped = await L.build(third, { app: { ...app, dashboards: [] }, folder, orgOf });
    assert.strictEqual(dropped.exit, 0, `${at}: ${dropped.stderr.slice(-600)}`);
    assert.deepStrictEqual([L.sentFor(dropped.wire, id), L.systemformWrites(dropped.wire)], [[], []], `${at}: the adopted row is not torn down`);
    assert.deepStrictEqual((await L.dashboardsOn(orgOf)).map((d) => d.formid), [id], `${at}: the row stays`);
    // A genuine new conflict is never suppressed: the row deleted on the organisation stops the build, and nothing creates it again.
    await orgOf.request({ method: 'DELETE', url: `${orgOf.origin}/api/data/v9.0/systemforms(${id})`, headers: {} });
    const gone = await L.build(third, { app, folder, orgOf });
    assert.strictEqual(gone.exit, 1, `${at}: the build stops`);
    assert.match(gone.stderr, /dashboard-bound-row-missing/, `${at}: on the missing row`);
    assert.deepStrictEqual(L.systemformWrites(gone.wire), [], `${at}: nothing creates it again`);
  });
});

// The digest outlives the generation it was minted in: a spec change edits the adopted dashboard (one write, a new generation), and the
// unchanged build after it, with no approval, sends nothing for it.
test('a lost dashboard create recovered with the approval keeps its digest through a spec change, and the unchanged build after it sends nothing, on either route after either', async () => {
  await L.each(CHAINS, async ([first, second, third]) => {
    const at = `${first} → ${second} → ${third} → ${first}`;
    const { app, folder, orgOf, id } = await L.lostCreate(first);
    const draft = L.bindingStore(folder).attempts[0].dashboardCreate.draftSha256;
    assert.strictEqual((await L.build(second, { app, folder, orgOf, argv: L.ADOPT })).exit, 0, `${at}: recovered`);
    const changed = L.spec('https://contoso.example/status-v2');
    const edited = await L.build(third, { app: changed, folder, orgOf });
    assert.strictEqual(edited.exit, 0, `${at}: the spec change is applied: ${edited.stderr.slice(-600)}`);
    assert.deepStrictEqual(L.systemformWrites(edited.wire).map((w) => w.split('?')[0]), [`PATCH ${orgOf.origin}/api/data/v9.0/systemforms(${id})`], `${at}: one edit of the dashboard`);
    assert.deepStrictEqual([L.bound(folder), L.owed(folder)], [[[id, 'adopted', draft]], []], `${at}: still adopted, the digest carried`);
    const kept = L.localState(folder, id);
    const next = await L.build(first, { app: changed, folder, orgOf });
    assert.strictEqual(next.exit, 0, `${at}: the unchanged build succeeds without the approval: ${next.stderr.slice(-600)}`);
    assert.deepStrictEqual([L.sentFor(next.wire, id), L.systemformWrites(next.wire)], [[], []], `${at}: nothing is sent for it`);
    assert.deepStrictEqual([L.bound(folder), L.owed(folder), L.localState(folder, id)], [[[id, 'adopted', draft]], [], kept], `${at}: the digest carried again, the copy kept`);
  });
});

test('a lost dashboard create recovered with the approval, whose copy then changes by one byte, stops the next build before anything is sent for it, on either route after either', async () => {
  await L.each(CHAINS, async ([first, second, third]) => {
    const at = `${first} → ${second} → ${third}`;
    const { app, folder, orgOf, id } = await L.lostCreate(first);
    assert.strictEqual((await L.build(second, { app, folder, orgOf, argv: L.ADOPT })).exit, 0, `${at}: recovered`);
    L.editCopy(folder, id);
    const before = [L.localState(folder, id), L.storeBytes(folder)];
    const next = await L.build(third, { app, folder, orgOf });
    assert.strictEqual(next.exit, 1, `${at}: the build stops`);
    assert.match(next.stderr, /create-completion-required/, `${at}: ${next.stderr.slice(-600)}`);
    assert.ok(next.stderr.includes(`the workspace copy of dashboard "${L.KEY}" holds edits that were never sent`), `${at}: refused as the maker's unsent edits, before any isolation`);
    assert.deepStrictEqual([L.sentFor(next.wire, id), L.systemformWrites(next.wire)], [[], []], `${at}: nothing is sent for it`);
    assert.deepStrictEqual([L.localState(folder, id), L.storeBytes(folder)], before, `${at}: the changed copy and the store are kept`);
  });
});

// A dashboard create answered by a rate limit (HTTP 429) that does not prove it was refused: the service may have run it, whether or
// not it did here. One create is sent, never again, and the next build keeps the draft as a lost create's. Only Dataverse's service
// protection codes prove a refusal (https://learn.microsoft.com/power-apps/developer/data-platform/api-limits), e.g.
//   429 { "error": { "code": "0x80072322", "message": "Number of requests exceeded the limit of 6000 over time window of 300 seconds." } }
// and a wait longer than the run allows itself leaves that one refused attempt.
const RATE_LIMITED = {
  'a bare 429, the create carried out': { deliver: true, answer: { statusCode: 429, headers: {}, body: '' } },
  'a 429 with Retry-After, not carried out': { deliver: false, answer: { statusCode: 429, headers: { 'retry-after': '1' }, body: 'Too Many Requests' } },
  'an HTML 429, the create carried out': { deliver: true, answer: { statusCode: 429, headers: { 'content-type': 'text/html' }, body: '<html><body>Too Many Requests</body></html>' } },
};
const refusedAnswer = { statusCode: 429, headers: { 'content-type': 'application/json', 'retry-after': '3600' },
  body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }) };
function rateLimited(orgOf, { deliver, answer }) {
  const own = L.answers(orgOf);
  let answered = false;
  return async (req, text, route) => {
    const mine = await own(req, text, route);
    if (mine || answered || req.method !== 'POST' || !/\/systemforms(\?|$)/.test(req.url)) return mine;
    answered = true;
    if (deliver) await orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text });
    return answer;
  };
}
const unproved = (id) => `The create of dashboard '${L.KEY}' returned HTTP 429 (Too Many Requests). That answer does not confirm whether the row at ${id} was created. The build stopped rather than sending the create again. Keep the workspace. Check that ID. If it is the dashboard you want to adopt, run the build again with --authorize "adopt:dashboard:${L.KEY}" added.`;
test('a dashboard create answered by a 429 that proves no refusal stops with one create on either route, saying the answer does not confirm the row; the next build keeps the draft as a lost create\'s', async () => {
  // Every route pair with every kind of 429: each an organisation and a folder of its own.
  const sequences = L.PAIRS.flatMap(([first, second]) => Object.entries(RATE_LIMITED).map(([name, how]) => [first, second, name, how]));
  await L.each(sequences, async ([first, second, name, how]) => {
    const at = `${first} → ${second}, ${name}`;
    const app = L.spec();
    const folder = require('../helpers/build-command-harness.js').appFolder(app);
    const orgOf = require('../helpers/route-oracle-org.js').makeOrg();
    const run = await L.build(first, { app, folder, orgOf, answer: rateLimited(orgOf, how) });
    const creates = run.wire.filter((w) => w.method === 'POST' && /\/systemforms(\?|$)/.test(w.url));
    const id = JSON.parse(creates[0].body).formid;
    assert.strictEqual(run.exit, 1, `${at}: the build stops`);
    assert.strictEqual(creates.length, 1, `${at}: one create, never sent again`);
    assert.ok(run.stderr.includes(unproved(id)), `${at}: ${run.stderr.slice(-1500)}`);
    assert.doesNotMatch(run.stderr, /retries exhausted|No attempt created the row/, `${at}: no claim the create was refused`);
    assert.deepStrictEqual(L.owed(folder), [['dashboard', 'sending']], `${at}: the create is still owed`);
    const rerun = await L.build(second, { app, folder, orgOf });
    assert.strictEqual(rerun.exit, 1, `${at}: the next build stops`);
    assert.ok(rerun.stderr.includes(draftText(id)), `${at}: the next build names the draft and the approval: ${rerun.stderr.slice(-900)}`);
    assert.deepStrictEqual(L.systemformWrites(rerun.wire), [], `${at}: the next build sends no dashboard write`);
  });
});

test('a dashboard create the service protection limits refused, whose wait the run declines, stops on either route saying no attempt created the row', async () => {
  await L.each(L.ROUTES, async (route) => {
    const app = L.spec();
    const folder = require('../helpers/build-command-harness.js').appFolder(app);
    const orgOf = require('../helpers/route-oracle-org.js').makeOrg();
    const run = await L.build(route, { app, folder, orgOf, answer: rateLimited(orgOf, { deliver: false, answer: refusedAnswer }) });
    assert.strictEqual(run.exit, 1, `${route}: the build stops`);
    assert.strictEqual(run.wire.filter((w) => w.method === 'POST' && /\/systemforms(\?|$)/.test(w.url)).length, 1, `${route}: the refused create, not sent again`);
    assert.ok(run.stderr.includes(`dashboard-write-unknown — Dataverse rate-limited this create (HTTP 429). No attempt created the row. Wait before running the build again. — `), `${route}: ${run.stderr.slice(-1500)}`);
  });
});
