'use strict';
// The declared dashboard settles that SEND, each run as a maker runs it (helpers/dashboard-lost-create.js: an OS process per build on
// today's route, the library's dashboard paths, over an organisation this process holds), recorded so the code before the move and the
// code after it can be compared: every request each build sent (method, url, body), its exit, the stop it printed, and the binding store
// it left (the creation record written before the send, its receipt and its acknowledgement), in order; and, at each dashboard create
// as it leaves, the binding store's attempts as the disk holds them then (the record written BEFORE the send).
//   create                 a first build: the record, the create, its acknowledgement, the publish and the solution add
//   lostAdopt / lostRefuse a create whose answer was lost, then a rerun with the maker's adoption approval, and one without it
//   lostUndelivered        a create lost before it reached the organisation, then a rerun that reopens it and creates once
//   refusedReopen          a create the service protection limits refused, then an unchanged rerun that continues it
//   otherForm              a create answered 201 naming another form than the one sent
//   duplicate              a create answered 412 duplicate (a row already at the reserved id)
// and the same for a PLAIN dashboard (no `reconcile`), whose create, publish and solution add go through the plain publication's record
// (dashboard-plain-publication.js openPlainDashboardPublication): plainCreate, plainLost (then the rerun's recovery of the recorded
// dashboard), plainOtherForm and plainDuplicate.
// Ids, hashes, tokens and times differ from run to run, so each is replaced by a letter for its kind (G an id, H or K a hash, T a
// time) and its order of first appearance: the record keeps which value recurs where, never the value. `--write <file>` records the
// answers there.
const fs = require('node:fs');
const path = require('node:path');
const L = require('./dashboard-lost-create.js');
const { appFolder } = require('./build-command-harness.js');
const org = require('./route-oracle-org.js');
const { makeOrg } = org;
const { withoutCreationRecord } = require('./creation-record-requests.js');

const ROUTE = 'today';
const isCreate = (req) => req.method === 'POST' && /\/systemforms(\?|$)/.test(req.url);
const json = (statusCode, body, headers = {}) => ({ statusCode, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const OTHER = '0d0d0d0d-2222-4222-8222-222222222222';

function normalizer() {
  const seen = new Map();
  const mark = (kind) => (v) => { const k = `${kind}:${v.toLowerCase()}`; if (!seen.has(k)) seen.set(k, `${kind}${[...seen.keys()].filter((x) => x.startsWith(`${kind}:`)).length + 1}`); return seen.get(k); };
  return (text) => String(text)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, mark('G'))
    .replace(/\b[0-9a-f]{64}\b/gi, mark('H'))
    .replace(/\b[0-9a-f]{32}\b/gi, mark('K'))
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, mark('T'))
    .replace(/(managed-bindings\.)[^."\\/]+(\.json)/g, '$1<fingerprint>$2');
}

function shot(run, folder, norm, atSend) {
  const wire = withoutCreationRecord(run.wire).map((w) => norm(`${w.method} ${w.url}${w.body ? ` ${w.body}` : ''}`));
  const stops = run.stderr.split(/\r?\n/).filter((l) => / — /.test(l)).map(norm);
  let store = null;
  try { store = JSON.parse(norm(JSON.stringify(L.bindingStore(folder)))); } catch { store = null; }
  return { exit: run.exit, wire, stops, store, atSend };
}

const plainSpec = () => org.spec({ minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1',
  dashboards: [{ name: 'Status board', tiles: [{ key: 'status', type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }] });

async function scenario(name, steps, app = L.spec()) {
  const norm = normalizer();
  const folder = appFolder(app);
  const orgOf = makeOrg();
  const runs = [];
  for (const step of steps) {
    const atSend = [];
    const answer = (step.answer || ((o) => L.answers(o)))(orgOf);
    const watched = async (req, text, route) => {
      if (isCreate(req)) {
        let attempts = null;
        try { attempts = L.bindingStore(folder).attempts; } catch { attempts = null; }
        atSend.push(attempts);
      }
      return answer(req, text, route);
    };
    const run = await L.build(ROUTE, { app, folder, orgOf, argv: step.argv, answer: watched });
    runs.push(shot(run, folder, norm, JSON.parse(norm(JSON.stringify(atSend)))));
  }
  return [name, runs];
}

const cut = (deliver) => (orgOf) => L.answers(orgOf, { lose: true, deliver });
const createAnswer = (fn) => (orgOf) => {
  const own = L.answers(orgOf);
  let done = false;
  return async (req, text, route) => {
    const mine = await own(req, text, route);
    if (mine || done || !isCreate(req)) return mine;
    done = true;
    return fn(orgOf, req, text);
  };
};
const refusal = json(429, { error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }, { 'retry-after': '3600' });

async function settleRecord() {
  const out = {};
  for (const [name, steps] of [
    ['create', [{}]],
    ['lostAdopt', [{ answer: cut(true) }, { argv: L.ADOPT }]],
    ['lostRefuse', [{ answer: cut(true) }, {}]],
    ['lostUndelivered', [{ answer: cut(false) }, {}]],
    ['refusedReopen', [{ answer: createAnswer(() => refusal) }, {}]],
    ['otherForm', [{ answer: createAnswer(async (orgOf, req, text) => { await orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text }); return { statusCode: 204, headers: { 'odata-entityid': `${orgOf.origin}/api/data/v9.2/systemforms(${OTHER})` }, body: '' }; }) }]],
    ['duplicate', [{ answer: createAnswer(() => json(412, { error: { code: '0x80040237', message: 'A record with matching key values already exists.' } })) }]],
  ]) {
    const [n, r] = await scenario(name, steps);
    out[n] = r;
  }
  for (const [name, steps] of [
    ['plainCreate', [{}]],
    ['plainLost', [{ answer: cut(true) }, {}]],
    ['plainOtherForm', [{ answer: createAnswer(async (orgOf, req, text) => { await orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text }); return { statusCode: 204, headers: { 'odata-entityid': `${orgOf.origin}/api/data/v9.2/systemforms(${OTHER})` }, body: '' }; }) }, {}]],
    ['plainDuplicate', [{ answer: createAnswer(() => json(412, { error: { code: '0x80040237', message: 'A record with matching key values already exists.' } })) }]],
  ]) {
    const [n, r] = await scenario(name, steps, plainSpec());
    out[n] = r;
  }
  return out;
}

module.exports = { settleRecord };

if (require.main === module) {
  settleRecord().then((out) => {
    const text = `${JSON.stringify(out, null, 2)}\n`;
    const at = process.argv.indexOf('--write');
    if (at > 0) fs.writeFileSync(process.argv[at + 1], text); else process.stdout.write(text);
  }).catch((e) => { process.stderr.write(`${e.stack || e}\n`); process.exitCode = 1; });
}
