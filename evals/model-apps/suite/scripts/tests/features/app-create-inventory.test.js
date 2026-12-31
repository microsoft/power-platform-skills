'use strict'; // @test area=features layer=entry kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The raw-leaf inventory of the unnamed `apps.js create` and its rerun: every leaf the real SDK sent, the environment answered, the run's ports
// noted and the record held - walked from real runs, never from the product's field lists - is changed one class at a time, and the product's
// verdict on each is read from the real ledger (first run), the real page reads (view pins) and the real recovery (rerun).
//
// Each cell - history, boundary, call (with its occurrence), concrete path, mutation - has ONE expected plan:
//   a write's request leaf       refused-here: the ledger refuses that write unsent
//   a read's address, an answer  refused-at <the first write after it>: the fact is the ledger's, so the next write is refused unsent
//   or a port's note
//   a record line                stop fold: the record's own lines refuse the rerun before anything is read or sent
//   a rerun's read answer        stop at that read: after the sends made before it (stop-after-send n), or before any (stop resume)
//   a rerun's send answer        stop-after-send <that send>: nothing after it is sent
// unless a declared rule (helpers/app-create-inventory-rules.js) names that exact cell with another plan and says why: a closed serialization
// equivalent, an authority or binding rule, or a legal lifecycle branch. A cell whose plan is neither is undeclared; a declared cell whose plan
// is not the rule's is contradicted; a cell two rules name is ambiguous; a declared cell no run meets is unexecuted; a rule naming a cell whose
// plan is its boundary's is redundant - each must be none.
//
// A plan is a label; each cell's whole effect is compared as well, value for value: the expected effect of its expected plan is stated by
// helpers/app-create-inventory-effects.js from the unmutated replay and the mutation's own new value - the calls forwarded and the one refused,
// each record line with its bound values, every request sent with its body and headers, the warnings, the stop and its reason - never from
// the mutated replay's outcome. Three planted faults show a wrong value under the same labels is caught.
//
// Every walked path is reconciled with an independent coverage list (helpers/app-create-inventory-coverage.js). Then the minted ids are
// replayed under an alias, a business field whose comparison is deliberately left out is shown to be named by the inventory, the record's
// integrity is checked, and each mutation class and each earlier counterexample is replayed with a real command-line child through the real
// SDK and client (helpers/app-create-inventory-preload.js), its effects compared in full with the exact outcome stated for it
// (helpers/app-create-inventory-cli.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const H = require('../helpers/app-rerun-harness.js');
const I = require('../helpers/app-create-inventory.js');
const E = require('../helpers/app-create-inventory-effects.js');
const C = require('../helpers/app-create-inventory-cli.js');
const Cov = require('../helpers/app-create-inventory-coverage.js');
const { CELLS, REASONS, RULES } = require('../helpers/app-create-inventory-rules.js');

const PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'app-rerun-preload.js');
const { markWriteOnce } = require(path.join(H.PLUGIN_ROOT, 'engine', 'transport', 'push-result.js'));
const { errMsg } = require(path.join(H.PLUGIN_ROOT, 'engine', 'support', 'err-msg.js'));
const { checkBeforeClearing } = require(path.join(H.PLUGIN_ROOT, 'scripts', 'host', 'create-intent-store.js'));

const PUBLISH = { method: 'POST', path: '^/PublishXml$' };
const SITEMAP = { method: 'POST', path: '^/sitemaps(\\?|$)' };
const ATTACH = { method: 'POST', path: '^/AddAppComponents$' };
const SETTING_PATCH = { method: 'PATCH', path: '^/appsettings\\(' };
const SOLUTION_READ = { method: 'GET', path: '^/solutions' };
const ROLE_LOOKUP_CALL = { method: 'GET', path: '^/roles\\?' };
// The rerun's last membership read (the second page's solution component).
const LAST_MEMBER_READ = { method: 'GET', path: '^/solutioncomponents\\?', nth: 4 };
const KILLED = (o) => ({ ...o, answer: 'kill-after' });
const CODED = (o) => ({ ...o, answer: { status: 400 } });
// The connection reset before any answer came: the transport throws, and its error (message and code) is all the caller is handed.
const DROPPED = (o) => ({ ...o, answer: 'drop' });

// The histories walked: a first run and its rerun each (`rerunFaults`: the rerun's own). Together they carry preflight, pages and view pins,
// each forward write and its answer, the PATCH of a setting row the platform made, both rollbacks, a warning, a rerun that resumes and one
// that makes its next attempt, and a lookup and a recovery read the transport failed.
const HISTORIES = [
  { key: 'h1', id: 'publish answer lost', org: {}, faults: [KILLED(PUBLISH)] },
  { key: 'h2', id: 'sitemap answer lost', org: {}, faults: [KILLED(SITEMAP)] },
  { key: 'h3', id: 'setting PATCH answer lost', org: { autoSetting: '1' }, faults: [KILLED(SETTING_PATCH)] },
  { key: 'h4', id: 'sitemap refused, app rolled back by DELETE', org: {}, faults: [CODED(SITEMAP)] },
  { key: 'h5', id: 'attach refused, both rolled back in a change set', org: {}, faults: [CODED(ATTACH)] },
  { key: 'h6', id: 'no role, warned; publish answer lost', org: { roles: [] }, faults: [KILLED(PUBLISH)] },
  { key: 'h7', id: 'role lookup failed in transit, warned; publish answer lost; a recovery read failed in transit', org: {}, faults: [DROPPED(ROLE_LOOKUP_CALL), KILLED(PUBLISH)], rerunFaults: [DROPPED(LAST_MEMBER_READ)] },
];
const FIRST_RUN = new Set(['request', 'read-request', 'answer', 'note']);

function inputOf(args) {
  const flag = (name) => args[args.indexOf(name) + 1];
  return { env: flag('--env'), name: flag('--name'), solution: flag('--solution'), pageIds: args.flatMap((a, i) => (args[i - 1] === '--page-id' ? [a] : [])), description: undefined, publish: args.includes('--publish') };
}
// Each call named with its occurrence among calls of the same name: `POST /AddSolutionComponent#2` is the third.
function ordinals(wheres) {
  const seen = {};
  return wheres.map((w) => { seen[w] = seen[w] === undefined ? 0 : seen[w] + 1; return `${w}#${seen[w]}`; });
}
const pinsOf = (events) => (events.find((e) => e.t === 'note' && e.name === 'pins') || {}).value;
const sumOf = (body) => crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');

// ---- the captures ------------------------------------------------------------------------------------------------------------------
const captures = [];
test.before(async () => {
  for (const h of HISTORIES) {
    const m = H.machine(h.org, { views: true });
    const args = H.createArgs();
    const first = await I.captureRun(PRELOAD, H.PLUGIN_ROOT, m, args, { faults: h.faults });
    const record = H.records(m).length ? H.lines(H.recordFile(m)) : [];
    assert.ok(record.length, `${h.id}: the first run left its record`);
    const after = H.cloneMachine(m);
    const rerun = await I.captureRun(PRELOAD, H.PLUGIN_ROOT, m, args, { faults: h.rerunFaults || [] });
    const recovered = rerun.events.find((e) => e.t === 'recover-lines');
    assert.ok(recovered, `${h.id}: the rerun recovered the record`);
    // The unique name's random suffix is the only part of a call's name that differs between runs; it is named `<suffix>`.
    const suffix = record[0].manifest.app.uniqueName.slice(-8);
    const norm = (s) => String(s).split(suffix).join('<suffix>');
    const steps = I.firstRunOf(first.events);
    const reads = rerun.events.filter((e) => e.t === 'read');
    const sends = rerun.events.filter((e) => e.t === 'send');
    captures.push({
      h, m, after, args, input: inputOf(args), first, record, rerun, steps, lines: recovered.lines, reads, sends, norm,
      firstCalls: ordinals(steps.map((s) => norm(E.stepWhere(s)))),
      lineCalls: ordinals(recovered.lines.map(E.lineWhere)),
      readCalls: ordinals(reads.map((e) => norm(I.siteOf(e.path)))),
      sendCalls: ordinals(sends.map((e) => norm(`${e.req.method} ${I.siteOf(e.req.url)}`))),
    });
  }
});

const strip = ({ sha256, ...line }) => line;
const replayRerun = (c, lines, reads, sends, sendRequest = null) => I.replayRecover(H.PLUGIN_ROOT, lines, reads, sends, c.input.env, c.input, sendRequest);
const rerunContext = (c) => ({ lines: c.lines, reads: c.reads, sends: c.sends, input: c.input, norm: c.norm });

test('the pure first-run replay reproduces each real first run\'s record line for line', async () => {
  for (const c of captures) {
    const r = await I.replayFirst(H.PLUGIN_ROOT, c.steps, c.input);
    assert.deepEqual(r.lines, c.record.map(strip), `${c.h.id}: the replay's record is the real one`);
  }
});

test('the pure recovery replay reproduces each real rerun', async () => {
  for (const c of captures) {
    const r = await replayRerun(c, c.lines, c.reads, c.sends);
    const real = c.sends.map((e) => `${e.req.method} ${e.req.url}`);
    assert.deepEqual(r.sent.map((s) => `${s.method} ${s.url}`), real, `${c.h.id}: the replay sends what the rerun sent`);
    assert.equal(r.done, c.rerun.code === 0, `${c.h.id}: the replay finishes as the rerun did (${c.rerun.code})`);
    assert.equal(r.order.filter((x) => x === 'read').length, c.reads.length, `${c.h.id}: the replay reads what the rerun read`);
    assert.deepEqual(r.read, c.reads.map((e) => e.path), `${c.h.id}: the replay reads the rerun's addresses, in its order`);
  }
});

// ---- the declared rules ------------------------------------------------------------------------------------------------------------
// One entry a cell: `<history> <boundary> <call> <path> <op>` -> the rule.
const cellKey = (h, boundary, call, key, op) => `${h} ${boundary} ${call} ${key} ${op}`;
const RULE_OF = new Map();
const AMBIGUOUS = [];
RULES.forEach((r, n) => {
  for (const h of r.histories) {
    for (const [key, ops] of Object.entries(r.cells)) {
      for (const op of ops.split(' ')) {
        const k = cellKey(h, r.boundary, r.call, key, op);
        if (RULE_OF.has(k)) AMBIGUOUS.push(k); else RULE_OF.set(k, n);
      }
    }
  }
});
const expectedPlan = (k, def) => (RULE_OF.has(k) ? RULES[RULE_OF.get(k)].plan : def);

/** The first run's cells (`only`: of that step alone), each with its plan, its default, and its effect against the expected plan's. */
async function firstRunCells(c, steps, { only, keep } = {}) {
  const out = [];
  const fc = { steps, norm: c.norm, firstCalls: c.firstCalls };
  const base = await I.replayFirst(H.PLUGIN_ROOT, steps, c.input);
  const mutations = [...I.firstRunMutations(steps), ...(only === undefined ? I.firstRunPairs(steps) : [])];
  for (const m of mutations) {
    if (only !== undefined && m.s !== only) continue;
    const r = await I.replayFirst(H.PLUGIN_ROOT, m.steps, c.input, steps);
    const k = cellKey(c.h.key, m.boundary, c.firstCalls[m.s], I.keyOf(m.path), m.op);
    const plan = E.firstPlan(fc, r, base, m.i);
    const def = E.firstDefault(fc, m);
    const want = expectedPlan(k, def);
    const exp = want === def ? E.expectFirstDefault(fc, m, want, base) : E.expectFirstFlow(fc, m, want, base);
    const { before, sentAt, ...act } = r;
    const x = { h: c.h.key, boundary: m.boundary, call: c.firstCalls[m.s], key: I.keyOf(m.path), op: m.op, plan, def, effect: E.differences(exp, act) };
    if (keep) keep(x, { kind: 'first', c, m, exp, act, base, steps });
    out.push(x);
  }
  return out;
}

/** The rerun's cells, as above. */
async function rerunCells(c, keep) {
  const out = [];
  const rc = rerunContext(c);
  const rb = await replayRerun(c, c.lines, c.reads, c.sends);
  const call = { journal: c.lineCalls, read: c.readCalls, send: c.sendCalls, 'send-request': c.sendCalls };
  for (const m of I.recoverMutations(c.lines, c.reads, c.sends)) {
    const r = await replayRerun(c, m.lines, m.reads, m.sends, m.sendRequest || null);
    const k = cellKey(c.h.key, m.boundary, call[m.boundary][m.k], I.keyOf(m.path), m.op);
    const plan = E.rerunPlan(rc, r, rb);
    const def = E.rerunDefault(rc, m, rb);
    const exp = E.expectRerun(rc, m, expectedPlan(k, def), rb, markWriteOnce);
    const { order, trace, read, ...act } = r;
    const x = { h: c.h.key, boundary: m.boundary, call: call[m.boundary][m.k], key: I.keyOf(m.path), op: m.op, plan, def, effect: exp.plan ? [`no effect is stated for ${exp.plan}`] : E.differences(exp, act) };
    if (keep) keep(x, { kind: 'rerun', c, m, exp, act, rb, read });
    out.push(x);
  }
  return out;
}

/** The view pins' cells: each read of a page's view source and its answer, read by the real page reads. */
async function rawCells(c, keep) {
  const out = [];
  const raws = I.rawsOf(c.first.events);
  const pages = c.record[0].manifest.pages.map((p, n) => ({ id: p.id, title: c.record[0].manifest.report.titles[n] }));
  const pc = E.pinsContext(raws, pages);
  const pb = await I.replayPins(H.PLUGIN_ROOT, raws, c.input.env, pages);
  assert.deepEqual(await I.replayPins(H.PLUGIN_ROOT, raws, c.input.env, pages, { disk: true }), pb, 'a workspace on the disk reads the same pins with the same requests');
  const calls = ordinals(raws.map((x) => `${x.verb.toUpperCase()} ${I.siteOf(x.url)}`));
  for (const m of I.rawMutations(raws)) {
    const { requests, ...r } = await I.replayPins(H.PLUGIN_ROOT, m.raws, c.input.env, pages);
    const exp = E.expectPins(pc, m, c.input.env);
    const x = { h: c.h.key, boundary: m.boundary, call: calls[m.s], key: I.keyOf(m.path), op: m.op, plan: E.pinsPlan(r, pb), def: E.pinsPlan(exp, pb), effect: E.differences(exp, r) };
    // The backend asks for its own request; a child changes it on its way out, so the read it is seen to make there is the changed one.
    const asked = m.boundary === 'raw-request' ? requests.map((q, n) => (n === m.s ? { verb: m.raws[n].verb, url: m.raws[n].url, body: m.raws[n].body, options: m.raws[n].options } : q)) : requests;
    if (keep) keep(x, { kind: 'raw', c, m, exp, act: r, raws, requests: asked });
    out.push(x);
  }
  return out;
}

/** Each cell judged against its expected plan - the declared rule's, or its boundary's - and its effect against that plan's. */
function judge(list) {
  const met = new Set();
  const undeclared = [];
  const contradicted = [];
  const redundant = [];
  const effects = [];
  for (const x of list) {
    const k = cellKey(x.h, x.boundary, x.call, x.key, x.op);
    const n = RULE_OF.get(k);
    if (n !== undefined) { met.add(k); if (RULES[n].plan === x.def) redundant.push(k); }
    const expected = n === undefined ? x.def : RULES[n].plan;
    if (x.plan !== expected) (n === undefined ? undeclared : contradicted).push(`${k} => ${x.plan} (expected ${expected})`);
    else if (x.effect.length) effects.push(`${k} (${x.plan}): ${x.effect.slice(0, 3).join('; ')}`);
  }
  return { met, undeclared, contradicted, redundant, effects };
}

// ---- the matrix --------------------------------------------------------------------------------------------------------------------
// The cells a real child replays (one a class, plus the counterexamples) and the planted faults keep their mutation and effects.
const cells = [];
const kept = new Map();
const classes = new Map();
const COUNTEREXAMPLES = [
  { what: 'a record naming another service root', h: 'h2', boundary: 'journal', call: 'open#0', key: '/manifest/service/{url}/origin', op: 'substitute', plan: 'stop ingress' },
  { what: 'a record naming another app', h: 'h2', boundary: 'journal', call: 'open#0', key: '/manifest/app/name', op: 'substitute', plan: 'stop ingress' },
  { what: 'a record naming a draft where a publish is asked', h: 'h2', boundary: 'journal', call: 'open#0', key: '/manifest/publish', op: 'substitute', plan: 'stop ingress' },
  { what: 'a record whose setting row id is another', h: 'h3', boundary: 'journal', call: 'bind:setting#1', key: '/facts/rowId', op: 'substitute', plan: 'stop resume' },
  { what: 'a record whose role line has no root', h: 'h1', boundary: 'journal', call: 'bind:role#0', key: '/facts/roleRoot', op: 'remove', plan: 'stop fold' },
  { what: 'an app POST sent to another origin', h: 'h1', boundary: 'request', call: 'POST /appmodules#0', key: '/url/{url}/origin', op: 'substitute', plan: 'refused-here' },
  { what: 'a rerun write sent to another origin', h: 'h2', boundary: 'send-request', call: 'POST /AddAppComponents#0', key: '/url/{url}/origin', op: 'substitute', plan: 'stop resume' },
  { what: 'the unique name\'s suffix of another shape', h: 'h1', boundary: 'note', call: 'hex#0', key: '/value', op: 'retype', plan: 'refused-at POST /appmodules' },
  { what: 'the pinned views\' warnings not a list', h: 'h1', boundary: 'note', call: 'pins#0', key: '/value/warnings', op: 'null', plan: 'refused-at POST /appmodules' },
  { what: 'a record naming another description', h: 'h4', boundary: 'journal', call: 'open#0', key: '/manifest/app/description', op: 'substitute', plan: 'stop ingress' },
  { what: 'a record naming another page', h: 'h5', boundary: 'journal', call: 'open#0', key: '/manifest/pages[1]/id', op: 'substitute', plan: 'stop ingress' },
  { what: 'a record naming another solution', h: 'h4', boundary: 'journal', call: 'open#0', key: '/manifest/solution/uniqueName', op: 'substitute', plan: 'stop ingress' },
  { what: 'a record whose solution is said to be a system one', h: 'h5', boundary: 'journal', call: 'open#0', key: '/manifest/solution/system', op: 'substitute', plan: 'stop fold' },
  { what: 'a record naming another solution id', h: 'h4', boundary: 'journal', call: 'open#0', key: '/manifest/solution/id', op: 'substitute', plan: 'stop resume' },
  { what: 'a record naming other authored app defaults', h: 'h3', boundary: 'journal', call: 'open#0', key: '/manifest/app/clientType', op: 'substitute', plan: 'stop ingress' },
  { what: 'a record whose navigation XML is not the request\'s', h: 'h2', boundary: 'journal', call: 'open#0', key: '/manifest/sitemap/xml/{xml}/SiteMap[0]/Area[0]/Group[0]/SubArea[1]/@GenPageId', op: 'substitute', plan: 'stop ingress' },
  { what: 'a record whose setting PATCH line has no row id', h: 'h3', boundary: 'journal', call: 'bind:setting#1', key: '/facts/rowId', op: 'remove', plan: 'stop fold' },
  { what: 'a record whose role root is another', h: 'h1', boundary: 'journal', call: 'bind:role#0', key: '/facts/roleRoot', op: 'substitute', plan: 'stop resume' },
  { what: 'a record whose manifest names a view twice', h: 'h2', boundary: 'journal', call: 'open#0', key: '/manifest/views[0]', op: 'duplicate', plan: 'stop fold' },
  { what: 'a keyless acknowledged setting, corroborated and kept', h: 'h1', boundary: 'journal', call: 'settle:setting#0', key: '/facts', op: 'remove', plan: 'finished lines' },
];
const COUNTER_KEYS = new Set(COUNTEREXAMPLES.map((e) => cellKey(e.h, e.boundary, e.call, e.key, e.op)));
// The errors the transport threw, each changed and replayed by a real command line: the first run's failed role lookup (its message is the
// warning's text, its code is not read) and the rerun's failed membership read (its message is the stop's, its code is not read).
const MEMBER_READ = '/solutioncomponents?$select=solutioncomponentid,componenttype,objectid&$filter=_solutionid_value%20eq%20<id>%20and%20componenttype%20eq%2010372%20and%20objectid%20eq%20<id>#1';
const THROWN = [
  { what: 'the failed role lookup\'s error with another message', h: 'h7', boundary: 'answer', call: 'GET /roles?$select=roleid%2C_parentrootroleid_value&$filter=_roletemplateid_value%20eq%20<id>#0', key: '/answered/error/message', op: 'substitute', plan: 'recorded outcome:role' },
  { what: 'the failed role lookup\'s error with another code', h: 'h7', boundary: 'answer', call: 'GET /roles?$select=roleid%2C_parentrootroleid_value&$filter=_roletemplateid_value%20eq%20<id>#0', key: '/answered/error/code', op: 'substitute', plan: 'same' },
  { what: 'the failed membership read\'s error with another message', h: 'h7', boundary: 'read', call: MEMBER_READ, key: '/error/message', op: 'substitute', plan: 'stop resume' },
  { what: 'the failed membership read\'s error with another code', h: 'h7', boundary: 'read', call: MEMBER_READ, key: '/error/code', op: 'substitute', plan: 'same' },
];
const THROWN_KEYS = new Set(THROWN.map((e) => cellKey(e.h, e.boundary, e.call, e.key, e.op)));
// Planted faults: a wrong value in the stated effect of a cell whose plan label, sends and completion stay what they are.
const PLANTED = [
  {
    what: 'a different valid GUID in the corroborated setting row', cell: cellKey('h1', 'journal', 'settle:setting#0', '/facts', 'remove'),
    plant(exp) { const line = exp.appended.find((l) => l.kind === 'corroborate' && l.key === 'setting'); line.facts.rowId = I.OTHER_GUID; },
  },
  {
    what: 'an altered membership body', cell: cellKey('h3', 'send-request', 'POST /AddSolutionComponent#0', '/body', 'remove'),
    plant(exp) { const s = exp.sent.find((x, n) => n > 0 && /\/AddSolutionComponent$/.test(x.url) && x.body); s.body = { ...s.body, AddRequiredComponents: !s.body.AddRequiredComponents }; },
  },
  {
    what: 'a wrong warning', cell: cellKey('h6', 'journal', 'open#0', '/manifest/report/pinWarnings', 'add'),
    plant(exp) { const w = exp.result.warnings; w[w.length - 1] = `${w[w.length - 1]} (another)`; },
  },
];
const PLANTED_KEYS = new Set(PLANTED.map((p) => p.cell));
// A warning or stop reason the expectation names exactly: a role named otherwise, another template, or a stop for another reason on the same
// line, under the same labels, sends and completion, is not the stated effect. The role lookup answered with no row (first run and rerun) and
// the record lines refused for one named reason each.
const ROLE_LOOKUP = 'GET /roles?$select=roleid%2C_parentrootroleid_value&$filter=_roletemplateid_value%20eq%20<id>#0';
const ROLE_READ = '/roles?$select=roleid%2C_parentrootroleid_value&$filter=_roletemplateid_value%20eq%20<id>#0';
const EXACT = [
  { what: 'the missing role\'s warning naming another role', cell: cellKey('h1', 'answer', ROLE_LOOKUP, '/answered/answer/body/value[0]', 'remove'), from: "'System Administrator'", to: "'System Customizer'" },
  { what: 'the missing role\'s warning naming another template', cell: cellKey('h1', 'answer', ROLE_LOOKUP, '/answered/answer/body/value[0]', 'remove'), from: '627090ff-40a3-4053-8790-584edc5be201', to: I.OTHER_GUID },
  { what: 'the rerun\'s missing role warning naming another role', cell: cellKey('h2', 'read', ROLE_READ, '/body/value[0]', 'remove'), from: "'System Administrator'", to: "'System Customizer'" },
  { what: 'the rerun\'s missing role warning naming another template', cell: cellKey('h2', 'read', ROLE_READ, '/body/value[0]', 'remove'), from: '627090ff-40a3-4053-8790-584edc5be201', to: I.OTHER_GUID },
  { what: 'the refused role lookup\'s warning naming another origin', cell: cellKey('h1', 'read-request', ROLE_LOOKUP, '/url/{url}/origin', 'substitute'), from: 'https://xcontoso.', to: 'https://ycontoso.' },
  { what: 'a role line with no root refused for another reason of that line', cell: cellKey('h1', 'journal', 'bind:role#0', '/facts/roleRoot', 'remove'), from: 'it has no roleRoot', to: 'it has no roleId' },
  { what: 'a view listed twice refused for another reason of the manifest', cell: cellKey('h2', 'journal', 'open#0', '/manifest/views[0]', 'duplicate'), from: 'a view is listed twice', to: 'a view id is not lower case' },
  { what: 'a system solution refused for another reason of the manifest', cell: cellKey('h5', 'journal', 'open#0', '/manifest/solution/system', 'substitute'), from: 'page 0 is malformed', to: 'its solution is malformed' },
  { what: 'the rerun\'s failed membership read stopped for another reason', cell: cellKey('h7', 'read', MEMBER_READ, '/error/message', 'substitute'), from: 'it could not be read (', to: 'it was not answered whole (' },
];
const EXACT_KEYS = new Set(EXACT.map((x) => x.cell));
function keep(x, ctx) {
  const k = cellKey(x.h, x.boundary, x.call, x.key, x.op);
  const cls = `${x.boundary} ${x.op}`;
  const entry = classes.get(cls) || {};
  classes.set(cls, entry);
  const declared = RULE_OF.has(k);
  const slot = declared ? 'declared' : 'byDefault';
  const pick = !entry[slot] && x.plan === expectedPlan(k, x.def);
  if (pick) entry[slot] = k;
  if (pick || COUNTER_KEYS.has(k) || THROWN_KEYS.has(k) || PLANTED_KEYS.has(k) || EXACT_KEYS.has(k)) kept.set(k, { ...ctx, x, cls, cell: k });
}

test('every mutation of every first-run leaf has its plan and its effect', async () => {
  for (const c of captures) cells.push(...await firstRunCells(c, c.steps, { keep }));
});

test('every mutation of every view-source read has its plan and its effect', async () => {
  for (const c of captures.filter((x) => x.h.key === 'h1')) cells.push(...await rawCells(c, keep));
});

test('every mutation of every rerun input has its plan and its effect', async () => {
  for (const c of captures) cells.push(...await rerunCells(c, keep));
});

test('the inventory: every cell has its expected plan and that plan\'s effect - none undeclared, contradicted, ambiguous, unexecuted or redundant', () => {
  const keys = new Set(cells.map((x) => cellKey(x.h, x.boundary, x.call, x.key, x.op)));
  assert.equal(keys.size, cells.length, 'each cell is named once');
  const { met, undeclared, contradicted, redundant, effects } = judge(cells);
  const unexecuted = [...RULE_OF.keys()].filter((k) => !met.has(k));
  const table = {};
  for (const x of cells) {
    const row = (table[x.boundary] = table[x.boundary] || { cells: 0, byDefault: 0, declared: 0, plans: {} });
    row.cells += 1;
    if (RULE_OF.has(cellKey(x.h, x.boundary, x.call, x.key, x.op))) row.declared += 1; else row.byDefault += 1;
    const plan = x.plan.split(' ')[0];
    row.plans[plan] = (row.plans[plan] || 0) + 1;
  }
  const byReason = {};
  for (const r of RULES) byReason[r.reason] = (byReason[r.reason] || 0) + Object.values(r.cells).reduce((n, ops) => n + ops.split(' ').length, 0) * r.histories.length;
  console.log(`inventory: ${cells.length - undeclared.length - contradicted.length}/${cells.length} cells with their expected plan (${met.size} declared by ${RULES.length} rules, `
    + `${cells.length - met.size} by their boundary), ${cells.length - effects.length - undeclared.length - contradicted.length} with that plan's effect; undeclared ${undeclared.length}, `
    + `contradicted ${contradicted.length}, ambiguous ${AMBIGUOUS.length}, unexecuted ${unexecuted.length}, redundant ${redundant.length}, effect ${effects.length}`);
  for (const [b, row] of Object.entries(table)) console.log(`  ${b}: ${JSON.stringify(row)}`);
  console.log(`  by reason: ${JSON.stringify(byReason)}`);
  for (const [name, list] of Object.entries({ undeclared, contradicted, ambiguous: AMBIGUOUS, unexecuted, redundant, effects })) {
    if (list.length) console.log(`${name} (${list.length}):\n${list.slice(0, 200).join('\n')}`);
  }
  assert.equal(cells.length, CELLS, 'every cell of the seven histories is walked');
  assert.deepEqual(undeclared, [], 'no cell has a plan nothing declares');
  assert.deepEqual(contradicted, [], 'no declared cell has another plan than its rule\'s');
  assert.deepEqual(AMBIGUOUS, [], 'no cell is declared twice');
  assert.deepEqual(unexecuted, [], 'every declared cell is one a run meets');
  assert.deepEqual(redundant, [], 'a rule names only a cell whose plan is not its boundary\'s');
  assert.deepEqual(effects, [], 'every cell has its plan\'s stated effect, value for value');
  assert.deepEqual([...new Set(RULES.map((r) => r.reason))].sort(), Object.keys(REASONS).sort(), 'every rule gives a reason, and every reason is some rule\'s');
});

test('a wrong value in a stated effect is caught under the same plan label, sends and completion', () => {
  for (const p of PLANTED) {
    const kc = kept.get(p.cell);
    assert.ok(kc, `${p.what}: its cell was walked`);
    assert.deepEqual(E.differences(kc.exp, kc.act), [], `${p.what}: unplanted, the effect is the stated one`);
    const planted = E.clone(kc.exp);
    p.plant(planted);
    const labels = (o) => JSON.stringify({ sent: o.sent.map((s) => `${s.method} ${s.url}`), done: o.done, unresolved: Boolean(o.unresolved), appended: o.appended.map(E.lineWhere) });
    assert.equal(labels(planted), labels(kc.exp), `${p.what}: the same labels, sends and completion`);
    assert.notDeepEqual(E.differences(planted, kc.act), [], `${p.what}: caught`);
  }
  console.log(`planted faults: ${PLANTED.length}/${PLANTED.length} red`);
});

test('a warning or stop reason other than the stated one is caught under the same labels, sends and completion', () => {
  // Every string of the outcome carrying `from` carries `to` instead; nothing else changes.
  const swap = (v, from, to) => (typeof v === 'string' ? v.split(from).join(to)
    : Array.isArray(v) ? v.map((x) => swap(x, from, to))
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x, from, to)])) : v);
  const labels = (o) => JSON.stringify({
    lines: (o.lines || o.appended || []).map(E.lineWhere), sent: (o.sent || []).map((s) => `${s.method} ${s.url}`),
    forwarded: o.forwarded, refused: o.refused, done: o.done, stopped: Boolean(o.stopped || o.unresolved), at: o.at, warnings: (o.result && o.result.warnings || []).length,
  });
  for (const x of EXACT) {
    const kc = kept.get(x.cell);
    assert.ok(kc, `${x.what}: its cell was walked`);
    assert.deepEqual(E.differences(kc.exp, kc.act), [], `${x.what}: as it is, the effect is the stated one`);
    assert.ok(JSON.stringify(kc.act).includes(x.from), `${x.what}: the outcome says ${x.from}`);
    const other = swap(kc.act, x.from, x.to);
    assert.equal(labels(other), labels(kc.act), `${x.what}: the same labels, sends and completion`);
    assert.notDeepEqual(E.differences(kc.exp, other), [], `${x.what}: caught`);
  }
  console.log(`exact warnings and stop reasons: ${EXACT.length}/${EXACT.length} red`);
});

// ---- coverage ----------------------------------------------------------------------------------------------------------------------
// The independent list names every applicable path the captures hold; the walked cells must cover each, and name no other.
const coverageOf = (list) => Cov.coverageList(list.map((c) => ({ key: c.h.key, record: c.record, firstEvents: c.first.events, rerunEvents: c.rerun.events })));
function reconcile(listed, executed) {
  const all = new Set(listed);
  return { uncovered: [...all].filter((k) => !executed.has(k)), unlisted: [...executed].filter((k) => !all.has(k)), listed: all.size };
}
test('the walked paths cover the independent coverage list exactly', () => {
  const listed = coverageOf(captures);
  assert.equal(new Set(listed).size, listed.length, 'the list names each path once');
  const { uncovered, unlisted, listed: n } = reconcile(listed, new Set(cells.map(Cov.coveredBy)));
  console.log(`coverage: ${n - uncovered.length}/${n} listed paths walked (${listed.filter((k) => k.endsWith('\tpair')).length} facts given twice); uncovered ${uncovered.length}, walked but not listed ${unlisted.length}`);
  assert.deepEqual(uncovered, [], 'every listed path is walked');
  assert.deepEqual(unlisted, [], 'every walked path is listed');
});

test('control: a rollback header the walker does not see is the one uncovered path', () => {
  const c = captures.find((x) => x.h.key === 'h5');
  const s = c.steps.findIndex((x) => x.t === 'call' && x.verb === 'postRaw');
  assert.ok(s >= 0 && /\r\nIf-Match: [^\r]*\r\n/.test(c.steps[s].body), 'the change set carries its If-Match');
  const steps = c.steps.slice();
  steps[s] = { ...steps[s], body: steps[s].body.replace(/\r\nIf-Match: [^\r]*\r\n/, '\r\n') };
  const walked = new Set(cells.filter((x) => !(x.h === 'h5' && FIRST_RUN.has(x.boundary))).map(Cov.coveredBy));
  for (const m of [...I.firstRunMutations(steps), ...I.firstRunPairs(steps)]) walked.add(Cov.coveredBy({ h: 'h5', boundary: m.boundary, call: c.firstCalls[m.s], key: I.keyOf(m.path), op: m.op }));
  const { uncovered } = reconcile(coverageOf(captures), walked);
  assert.deepEqual(uncovered, [`h5\trequest\t${c.firstCalls[s]}\t/body/{batch}/parts[0]/changeset/parts[1]/httpHeaders/If-Match`], 'exactly that path');
  console.log('coverage control: red on exactly the suppressed header');
});

test('control: the code of a thrown transport error the walker does not see is the one uncovered path', () => {
  const c = captures.find((x) => x.h.key === 'h7');
  const s = c.steps.findIndex((x) => x.t === 'call' && x.answered && x.answered.error);
  const k = c.reads.findIndex((x) => x.error);
  assert.ok(s >= 0 && c.steps[s].answered.error.code, 'the first run\'s failed lookup carries its error code');
  assert.ok(k >= 0 && c.reads[k].error.code, 'the rerun\'s failed read carries its error code');
  const listed = coverageOf(captures);
  // The first run's lookup with its error code taken out: its other paths are walked, that one is not.
  const steps = c.steps.slice();
  const { code, ...rest } = steps[s].answered.error;
  steps[s] = { ...steps[s], answered: { ...steps[s].answered, error: rest } };
  const walkedFirst = new Set(cells.filter((x) => !(x.h === 'h7' && FIRST_RUN.has(x.boundary))).map(Cov.coveredBy));
  for (const m of [...I.firstRunMutations(steps), ...I.firstRunPairs(steps)]) walkedFirst.add(Cov.coveredBy({ h: 'h7', boundary: m.boundary, call: c.firstCalls[m.s], key: I.keyOf(m.path), op: m.op }));
  assert.deepEqual(reconcile(listed, walkedFirst).uncovered, [`h7\tanswer\t${c.firstCalls[s]}\t/answered/error/code`], 'the first run: exactly that path');
  // The same for the rerun's failed read.
  const reads = c.reads.slice();
  const { code: code2, ...rest2 } = reads[k].error;
  reads[k] = { ...reads[k], error: rest2 };
  const call = { journal: c.lineCalls, read: c.readCalls, send: c.sendCalls, 'send-request': c.sendCalls };
  const walkedRerun = new Set(cells.filter((x) => !(x.h === 'h7' && x.boundary in call)).map(Cov.coveredBy));
  for (const m of I.recoverMutations(c.lines, reads, c.sends)) walkedRerun.add(Cov.coveredBy({ h: 'h7', boundary: m.boundary, call: call[m.boundary][m.k], key: I.keyOf(m.path), op: m.op }));
  assert.deepEqual(reconcile(listed, walkedRerun).uncovered, [`h7\tread\t${c.readCalls[k]}\t/error/code`], 'the rerun: exactly that path');
  console.log(`coverage control: red on exactly the suppressed error code (${code}, ${code2})`);
});

// ---- the minted ids under an alias ------------------------------------------------------------------------------------------------
// The app's and the navigation's ids are minted once and owned by the record. The matrix shows a record naming another id stops, because the
// environment answers for the minted one; here the other id is put everywhere at once - the record, every read and every send - and the rerun
// must then do exactly what it did, under the alias: the id is compared as an identity, never re-derived, and nothing else depends on its value.
test('a minted id replaced everywhere at once recovers exactly as the original, under the alias', async () => {
  let cases = 0;
  for (const c of captures) {
    for (const field of ['app', 'sitemap']) {
      const id = c.lines[0].manifest[field].id;
      const alias = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v).replace(new RegExp(id, 'gi'), (g) => (g === g.toLowerCase() ? I.OTHER_GUID : I.OTHER_GUID.toUpperCase()))));
      const outcome = (r) => ({ done: r.done, unresolved: r.unresolved, result: r.result, appended: r.appended, sent: r.sent, at: r.at });
      const base = await replayRerun(c, c.lines, c.reads, c.sends);
      // The captured reads and sends are plain JSON (an answer's marks are fields there, put back by the replay), so the alias is textual.
      const r = await replayRerun(c, alias(c.lines), alias(c.reads), alias(c.sends));
      assert.equal(Boolean(base.done), !c.h.rerunFaults, `${c.h.id}: the rerun ends as it did - it finishes, or stops at the read that failed`);
      // Both sides as JSON: a request's absent headers are `undefined` in the replay, and absent in the alias's JSON copy.
      assert.deepEqual(E.clone(outcome(r)), alias(outcome(base)), `${c.h.id}: the ${field} id under an alias`);
      cases += 1;
    }
  }
  console.log(`alias replay: ${cases} minted ids`);
});

// ---- the new-field control ---------------------------------------------------------------------------------------------------------
// A business field the app's request carries, deliberately left out of the product's comparison (its check stripped before the real one runs):
// the inventory must name exactly that field's mutations as undeclared. With the field compared, it names none.
test('a business field left out of the comparison is named by the inventory; compared, it is not', async () => {
  const K = require(path.join(H.PLUGIN_ROOT, 'engine', 'features', 'app', 'create-contract.js'));
  const real = K.authorizeOutgoing;
  const c = captures[0];
  const s = c.steps.findIndex((x) => x.t === 'call' && x.verb === 'post' && /\/appmodules$/.test(x.url));
  const steps = c.steps.slice();
  steps[s] = { ...steps[s], body: { ...steps[s].body, newbusinessfield: 'contoso' } };
  const missed = async (compared) => {
    K.authorizeOutgoing = (m, key, b, req) => {
      if (key !== 'app' || !req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return real(m, key, b, req);
      const { newbusinessfield, ...body } = req.body;
      if (compared && newbusinessfield !== 'contoso') throw new Error('its newbusinessfield is not what this create sends');
      return real(m, key, b, { ...req, body });
    };
    try {
      const { undeclared, contradicted } = judge(await firstRunCells(c, steps, { only: s }));
      return [...undeclared, ...contradicted].map((x) => x.replace(/ => .*$/, '').split(' ').slice(-2).join(' ')).sort();
    } finally { K.authorizeOutgoing = real; }
  };
  const omitted = await missed(false);
  assert.deepEqual(omitted, ['/body/newbusinessfield null', '/body/newbusinessfield remove', '/body/newbusinessfield retype', '/body/newbusinessfield substitute', '/body/newbusinessfield wrap'],
    'omitted from the comparison: every mutation of the field, and only those, is undeclared');
  assert.deepEqual(await missed(true), [], 'compared: none');
  console.log(`new-field control: omitted names ${omitted.length} cells (red), compared names 0 (green)`);
});

// ---- the record's integrity --------------------------------------------------------------------------------------------------------
// A record whose bytes are not what a run wrote - a line changed without its sum, missing, out of order, given twice, cut short, or a field no
// run writes summed again - is never acted on: unresolved, not one request, the record kept byte for byte.
test('a record whose lines are not the ones a run wrote is not acted on', { concurrency: 4 }, async (t) => {
  const reSum = (line) => { const { sha256: _old, ...body } = line; return { ...body, sha256: sumOf(body) }; };
  const CASES = {
    'a line changed, its sum not': (text) => { const l = JSON.parse(text[1]); l.kind = `${l.kind}x`; text[1] = JSON.stringify(l); return text; },
    'the first line changed, its sum not': (text) => { const l = JSON.parse(text[0]); l.manifest.publish = !l.manifest.publish; text[0] = JSON.stringify(l); return text; },
    'a line missing': (text) => text.filter((_, i) => i !== 1),
    'two lines swapped': (text) => [text[0], text[2], text[1], ...text.slice(3)],
    'a line given twice': (text) => [text[0], text[1], text[1], ...text.slice(2)],
    'the last line cut short': (text) => [...text.slice(0, -2), text[text.length - 2].slice(0, -7)],
    'a field no run writes, summed again': (text) => { text[1] = JSON.stringify(reSum({ ...JSON.parse(text[1]), extra: 1 })); return text; },
  };
  const c = captures[1];
  assert.ok(c.record.length >= 3, 'the record has the lines the cases change');
  await Promise.all(Object.entries(CASES).map(([what, change]) => t.test(what, async () => {
    const m = H.cloneMachine(c.after);
    const file = H.recordFile(m);
    fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8').split('\n')).join('\n'));
    const before = fs.readFileSync(file);
    const r = await H.run(m, H.createArgs());
    H.assertUnresolved(m, r, what);
    assert.deepEqual(r.attempts, [], `${what}: not one request`);
    assert.ok(fs.readFileSync(file).equals(before), `${what}: the record is kept byte for byte`);
  })));
});

// ---- real command-line replay ------------------------------------------------------------------------------------------------------
// The leaf a first run's child changes at the client boundary, in its own terms.
function firstRunMutation(m) {
  if (m.op === 'pair') return m.places.map((x) => ({ at: 'answer', i: x.i, path: x.path, op: 'substitute' }));
  if (m.boundary === 'note') return { at: 'note', name: m.name, path: m.path.slice(1), op: m.op };
  // A call the transport failed: its error changed as the transport throws it.
  if (m.boundary === 'answer' && m.path[1] === 'error') return { at: 'answer', i: m.i, path: m.path.slice(1), op: m.op, error: true };
  if (m.boundary === 'answer') return { at: 'answer', i: m.i, path: m.path.slice(2), op: m.op };
  if (m.boundary === 'raw-answer') return { at: 'raw-answer', i: m.i, path: m.path.slice(2), op: m.op };
  if (m.boundary === 'raw-request') return { at: 'raw', i: m.i, path: m.path, op: m.op };
  return { at: 'request', i: m.i, path: m.path, op: m.op };
}
// A view-pin cell's child against its stated run: its reads, in order and as asked, its pins, exit, printed line and record.
const rawDifferences = (exp, act) => C.differences(exp, act);
/**
 * The cell replayed by a real child: the first run with its leaf changed at the client boundary (`faults` adds to the history's), or the rerun
 * of the record with it changed. Returns what the child did (`act`), what it was stated to do (`exp`), how many times the mutation was applied,
 * and every difference between the two. `onePlace` applies a pair's change to its first place only.
 */
async function cliReplay(p, { faults = [], onePlace = false } = {}) {
  const { c, m } = p;
  const side = (list) => (onePlace && Array.isArray(list) ? list.slice(0, 1) : list);
  if (p.kind === 'first' || p.kind === 'raw') {
    const mm = H.machine(c.h.org, { views: true });
    const r = await I.captureRun(PRELOAD, H.PLUGIN_ROOT, mm, c.args, { faults: [...c.h.faults, ...faults], mutation: side(firstRunMutation(m)) });
    const file = H.records(mm).length ? H.recordFile(mm) : null;
    const lines = file ? H.lines(file) : [];
    const align = C.alignDraws(C.drawsOf(r.events), C.drawsOf(c.first.events));
    const effects = align(C.firstEffects(r, lines));
    const mutated = r.events.filter((e) => e.t === 'mutated').length;
    if (p.kind === 'raw') {
      const requests = r.events.filter((e) => e.t === 'raw').map((e) => ({ verb: e.verb, url: e.url, body: e.body, options: e.options }));
      const act = { requests, pins: pinsOf(r.events), exit: effects.exit, result: effects.result, lines: effects.lines };
      const exp = C.expectRaw(p.exp, c.first, c.record, { cell: p.cell, manifest: c.record[0].manifest, step: m.raws[m.s], was: p.raws[m.s], capturedPins: pinsOf(c.first.events), requests: p.requests, raws: m.raws, s: m.s });
      return { mutated, act, exp, d: rawDifferences(exp, act) };
    }
    let exp;
    try {
      exp = C.expectFirst(p.exp, m.steps, p.base, c.first, { cell: p.cell, i: m.i, baseSteps: p.steps, manifest: c.record[0].manifest, file });
    } catch (e) { return { mutated, act: effects, exp: null, d: [`no real outcome is stated: ${e.message}`] }; }
    // The fake org names a request it does not answer by its path and query; the command line prints an error's text without the query (engine/support/err-msg.js).
    if (exp.result && typeof exp.result.error === 'string') exp.result.error = errMsg(exp.result.error);
    return { mutated, act: effects, exp, d: C.differences(exp, effects) };
  }
  const mm = H.cloneMachine(c.after);
  const file = H.recordFile(mm);
  let mutation = null;
  let mutated = 0;
  if (m.boundary === 'journal') {
    const text = fs.readFileSync(file, 'utf8').split('\n');
    const was = text[m.k];
    const body = m.lines[m.k];
    text[m.k] = JSON.stringify({ ...body, sha256: sumOf(body) });
    mutated = text[m.k] === was ? 0 : 1;
    fs.writeFileSync(file, text.join('\n'));
  } else mutation = side(m.op === 'pair' ? m.places.map((x) => ({ at: 'read', k: x.k, path: x.path, op: 'substitute' }))   : { at: m.boundary, k: m.k, path: m.path, op: m.op, ...(m.path[0] === 'error' ? { error: true } : {}) });
  const before = fs.readFileSync(file);
    const r = await I.captureRun(PRELOAD, H.PLUGIN_ROOT, mm, c.args, { mutation, faults: c.h.rerunFaults || [] });
  if (mutation) mutated = r.events.filter((e) => e.t === 'mutated').length;
  const act = { ...C.rerunEffects(r, H.records(mm).length === 1), unchanged: fs.existsSync(file) && fs.readFileSync(file).equals(before) };
  const tail = ` ${checkBeforeClearing(file, 'present')} To create a different app, pass --unique-name.`;
  const opener = m.boundary === 'journal' ? C.openerStop(m.lines) : null;
  if (opener) {
    // The record's own lines refuse it before it is folded: the opener names why, nothing is sent and the record stays as it is.
    const exp = { read: [], sent: [], appended: [], exit: 1, result: { ok: false, code: H.UNRESOLVED, error: `The record of an earlier run of this create ${opener}.${tail}`, record: file }, kept: true, unchanged: true };
    return { mutated, act, exp, d: C.differences(exp, act) };
  }
  let stated = p.exp;
  let read = p.read;
  // A changed write the fake org answers by its route, not by its whole address (helpers/app-create-inventory-cli.js FAKE_WRITE_ROUTES): the
  // pure replay's modeled 404 for it is the fake's success instead, so the rerun goes on as unmutated with that one request changed.
  const m404 = (stated.modeled || []).find((x) => x.answer === '404');
  if (m.boundary === 'send-request' && m404 && C.fakeAnswered(c.record[0].manifest.service, c.sends[m404.send].req, stated.sent[m404.send])) {
    const sent = E.clone(p.rb.sent);
    sent[m404.send] = stated.sent[m404.send];
    stated = { ...E.baseRerun(p.rb), sent, modeled: [{ send: m404.send, answer: 'fake route' }] };
    read = p.rb.read;
  }
  const why = (x) => {
    const src = x.unresolved instanceof RegExp ? x.unresolved.source.replace(/^\^/, '').replace(/\$$/, '') : E.esc(String(x.unresolved));
    // Each reason is stated to its end, so nothing may stand between it and the guidance: a rerun's own reason ends in its full stop; the
    // record's is a clause the command line closes.
    return x.at === 'resume' ? `(?:${src})` : `The record of an earlier run of this create (?:${src})\\.`;
  };
  const exp = C.expectRerun(stated, file, (x, f) => ({ ok: false, code: H.UNRESOLVED, error: new RegExp(`^${why(x)}${E.esc(tail)}$`), record: f }), read);
  // A stop that appends nothing keeps the record byte for byte.
  if (!stated.done && !stated.appended.length) exp.unchanged = true; else act.unchanged = undefined;
  return { mutated, act, exp, d: C.differences(exp, act) };
}
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (next < items.length) { const k = next++; out[k] = await fn(items[k]); } }));
  return out;
}
// How many times a replay must have applied its mutation: once per place for a fact changed in each answer that carries it, once otherwise
// (a changed record line is one line, written whole and summed again). A pair with one side never applied is not the cell it stands for.
const injections = (p) => (p.m.boundary !== 'journal' && p.m.op === 'pair' ? p.m.places.length : 1);
const reached = (p, r) => r.mutated === injections(p);
let replayed = null;

test('each mutation class and each earlier counterexample, replayed by a real command line, does exactly what is stated for it', { timeout: 1200000 }, async () => {
  const picked = [];
  for (const [cls, e] of classes) for (const k of [e.byDefault, e.declared].filter(Boolean)) picked.push({ ...kept.get(k), what: cls });
  const nClass = picked.length;
  for (const e of [...COUNTEREXAMPLES, ...THROWN]) {
    const k = cellKey(e.h, e.boundary, e.call, e.key, e.op);
    const p = kept.get(k);
    assert.ok(p, `${e.what}: a cell of the matrix`);
    assert.equal(p.x.plan, e.plan, `${e.what}: its plan`);
    picked.push({ ...p, what: e.what });
  }
  const results = await pool(picked, 4, (p) => cliReplay(p));
  replayed = { picked, results };
  const failed = picked.map((p, n) => [p, results[n]]).filter(([p, r]) => r.d.length || !reached(p, r))
    .map(([p, r]) => `${p.what}: ${p.cell} (${p.x.plan})${reached(p, r) ? '' : ` - the mutation was applied ${r.mutated} of ${injections(p)} times`}\n    ${r.d.slice(0, 4).join('\n    ')}`);
  const exactOf = (from, to) => results.slice(from, to).filter((r, n) => !r.d.length && reached(picked[from + n], r)).length;
  const agreed = [...classes.keys()].filter((cls) => picked.every((p, n) => n >= nClass || p.what !== cls || (!results[n].d.length && reached(p, results[n]))));
  const pairs = picked.filter((p) => injections(p) > 1);
  console.log(`command-line replay: ${agreed.length}/${classes.size} classes (${exactOf(0, nClass)}/${nClass} cells exactly), `
    + `counterexamples and thrown errors ${exactOf(nClass, picked.length)}/${picked.length - nClass} exactly; `
    + `pairedReached ${pairs.filter((p) => reached(p, results[picked.indexOf(p)])).length}/${pairs.length}`);
  assert.deepEqual(failed, [], 'every replayed cell reaches its mutation and does exactly what is stated for it');

  // Controls: the same comparison is red when the child stops on an unrelated earlier fault, sends another body, or keeps a record missing a
  // fact. The control cell is a first run that sends writes with bodies and keeps its record.
  const n = picked.findIndex((p, k) => p.kind === 'first' && !results[k].d.length && results[k].act.lines.length && results[k].act.forwarded.some((q) => q.body && typeof q.body === 'object' && q.verb !== 'get'));
  assert.ok(n >= 0, 'a control cell');
  const p = picked[n];
  const early = await cliReplay(p, { faults: [CODED(SOLUTION_READ)] });
  assert.notDeepEqual(early.d, [], 'an unrelated earlier stop: red');
  const body = E.clone(results[n].act);
  const w = body.forwarded.find((q) => q.body && typeof q.body === 'object' && q.verb !== 'get');
  w.body = { ...w.body, name: `${w.body.name || ''}x` };
  assert.notDeepEqual(C.differences(results[n].exp, body), [], 'a changed request body: red');
  const fact = E.clone(results[n].act);
  delete fact.lines[0].manifest.report.languageCode;
  assert.notDeepEqual(C.differences(results[n].exp, fact), [], 'a missing record fact: red');
  console.log(`command-line controls: 3/3 red (on ${p.cell})`);
});

test('control: a replayed view read at another address, or a pair with one side applied, is not the stated run', { timeout: 600000 }, async () => {
  assert.ok(replayed, 'the command-line replay ran');
  const { picked, results } = replayed;
  // A view-pin cell its child replayed exactly, with a page or view GET among its reads: the same pins, exit and record with one GET read
  // elsewhere differ from the stated run on that read's address and on nothing else.
  const n = picked.findIndex((p, k) => p.kind === 'raw' && !results[k].d.length && results[k].act.requests.some((q) => q.verb === 'get'));
  assert.ok(n >= 0, 'a replayed view-pin cell with a GET read');
  const act = E.clone(results[n].act);
  const g = act.requests.findIndex((q) => q.verb === 'get');
  act.requests[g].url = `${act.requests[g].url}x`;
  assert.deepEqual([act.pins, act.exit, act.result, act.lines], [results[n].act.pins, results[n].act.exit, results[n].act.result, results[n].act.lines], 'pins, exit and record unchanged');
  assert.deepEqual(rawDifferences(results[n].exp, act).map((d) => d.split(':')[0]), [`/requests/${g}/url`], `${picked[n].cell}: red on that one read`);
  // A pair replayed with its change applied to its first place only: the count of applied changes falls short, so the cell is not reached.
  const k = picked.findIndex((p, j) => injections(p) > 1 && reached(p, results[j]));
  assert.ok(k >= 0, 'a replayed pair');
  const one = await cliReplay(picked[k], { onePlace: true });
  assert.equal(one.mutated, 1, `${picked[k].cell}: one side applied`);
  assert.equal(reached(picked[k], one), false, `${picked[k].cell}: red on the unmet count (${one.mutated} of ${injections(picked[k])})`);
  console.log(`view read and pair controls: 2/2 red (on ${picked[n].cell}; ${picked[k].cell})`);
});

test('control: a rerun stopped for another reason than the stated one is red on that reason alone', () => {
  assert.ok(replayed, 'the command-line replay ran');
  const { picked, results } = replayed;
  // The stop on the second page's membership, whose read the transport failed: the same exit, reads, sends and record, and another reason.
  const n = picked.findIndex((p) => p.what === 'the failed membership read\'s error with another message');
  assert.ok(n >= 0 && !results[n].d.length, 'the failed membership read is replayed exactly');
  const { act, exp } = results[n];
  const other = E.clone(act);
  other.result.error = act.result.error.replace('it could not be read (', 'it was not answered whole (');
  assert.notEqual(other.result.error, act.result.error, 'the reason is another');
  assert.deepEqual([other.exit, other.read, other.sent, other.appended, other.kept], [act.exit, act.read, act.sent, act.appended, act.kept], 'exit, reads, sends and record unchanged');
  assert.deepEqual(C.differences(exp, other).map((d) => d.split(':')[0]), ['/result/error'], `${picked[n].cell}: red on that one reason`);
});
