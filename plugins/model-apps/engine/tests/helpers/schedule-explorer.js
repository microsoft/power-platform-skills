'use strict';
// A schedule explorer for the run journal: for a small plan it runs interleavings of its actors' steps (the holder, a
// second process that resumes or takes over, a second run, an abandoning maker) with, at each step, either nothing,
// one fault at one of the step's requests — a lost answer, a request held in the network and released later, a crash
// of the acting process before or after the server ran the request, a change set refused at its last part or at the
// part before it, or a collection read answered from an older state — or a PAUSE at one of its requests: the request
// waits before it is sent, or at the server holding its row lock, or after the server ran it with its answer not yet
// back, while other actors run; a later choice resumes it (its answer is not lost). Plans can also fix a fault on a
// step (a refusal at the guard, a 202 or a 500 answer, a 429 with no framed body), so a two-fault sequence is a gate
// rather than a sample. After every schedule a janitor tries, per run and in this order, the exits finish, abandon,
// repair and explicit acceptance, and reports which one closed the run.
//
// The checks are an ORACLE independent of what the journal says about itself: they read the fake's ground truth —
// every committed set with all its parts, every effect, every publish and what it left, the end of every write — and
// every request is tagged with the actor that sent it (`fake.as(actor)`), so who sent an effect is never inferred
// from its payload. Obligations are kept in a ledger of the explorer's own: a suspicion arises from a publish the fake
// reports as possibly torn, a permit from a permit-class request handed to the fake; each is discharged only by
// ground-truth evidence (a publish of that layer that succeeded; the request ran to its end or was dropped before the
// server read it) or by an acceptance the explorer itself made. The journal's flags (`accepted`, a permit's state) are
// never evidence.
//
// What it shows, and what it does not: every schedule runs the real journal and transport over the Web API fake, so
// a violation found here is a real sequence of the protocol as coded. The fake is the model of the service (change sets
// all or nothing, row versions and locks, a torn publish, lagging reads); a schedule that passes here passes against
// that model, not against the service. Bytes, malformed rows and frozen intent are outside it (hand tests cover them).
//
// Deterministic and bounded: depth-first over the choice points by re-execution (the world is rebuilt for every
// schedule), with a fault budget and a pause budget per schedule and a cap `kMax` on the request a fault or pause lands
// on; beyond `maxSchedules` per layer (or with `samples`) it draws schedules from a seeded generator, so a run is the
// same every time.
//
// Invariants (each a string in a schedule's `violations`):
//   once        no entry's effect is applied twice; no entry is completed twice;
//   receipt     every committed effect (a write, a publish that succeeded, a raw upload) lands in one set with exactly
//               its entry's completion and its receipt; no completion or receipt lands without its effect (a permit's
//               completion: only in the set that records the permit's success, after its effect landed); a permit
//               settled as a success completes its entry in that same set;
//   authority   an effect lands only in a set guarded on its own run's row, sent by an actor of that run, under the
//               generation that is current at that moment and that this actor was granted by its own committed write
//               (admission or takeover), while the run is running and holds its scopes, and never after the run was
//               first closed (reopened, a run only re-publishes); a permit-class write only
//               while its permit is outstanding or accepted and its scopes name its run;
//   proven      no effect of a permit-class write lands after its permit was settled as having no effect;
//   evidence    a permit settled by evidence is never rewritten (not accepted, not re-settled); only an outstanding
//               permit is accepted;
//   order       a publish runs after every draft its plan orders before it and before every draft ordered after it;
//               no entry of a stage is applied before every entry of the earlier stages;
//   obligation  while an obligation of the ledger is open, the coordinators of its scopes stay with its run; while the
//               journal lists a permit outstanding, the same;
//   exclusive   while a publish-all run is running, no other run holds a coordinator;
//   coded       a live process sees only the journal's coded errors (RUN_*, FENCE_*);
//   janitor     every run can be closed by finish, abandon, repair or acceptance; a repair under the current holder
//               discharges every suspicion; afterwards no coordinator is held and the environment is open;
//   harness     the explorer itself failed, or a schedule deadlocked;
//   feasible    some fault-free schedule carries every planned entry to done;
//   vacuous     every actor sent, effects and completions happened, and the faults and pauses the bounds allow fired.

const { createFakeDataverseHttp, defineJournalTables, FAKE_API } = require('./fake-dataverse-http.js');
const { createDataverseRows } = require('../../journal/dataverse-rows.js');
const { createRunJournal } = require('../../journal/run-rows.js');
const { createFencedTransport } = require('../../journal/fenced-transport.js');
const { buildChangeSetBatch } = require('../../journal/batch-wire.js');

const WRITE_FAULTS = ['lost', 'late', 'crash-before', 'crash-after', 'late-crash', 'refuse-last', 'refuse-before-last'];
const READ_FAULTS = ['stale'];
// Faults a plan fixes on a step (never explored): one specific answer of the service each.
const FIXED_FAULTS = ['refuse-first', 'refuse-receipt', 'answer-202', 'answer-500', 'answer-500-unapplied', 'unframed-429', 'unframed-429-unapplied'];
const PAUSES = ['pause-send', 'pause-locked', 'pause-answer'];
const EXITS = ['finish', 'abandon', 'repair', 'accept'];
const JOURNAL_SET = /^cr0f_(runs|coords|entries|receipts|permits)$/;
const JOURNAL_SETS = ['cr0f_runs', 'cr0f_coords', 'cr0f_entries', 'cr0f_receipts', 'cr0f_permits'];
const ENV = 'environment:publish-all';
const SENTINEL = 'environment:open';
const MAKER = 'maker@contoso.com';
const REFUSED = { error: { code: '0x80040216', message: 'refused' } };
const DUPLICATE_KEY = { error: { code: '0x80060892', message: 'A record with matching key values already exists.' } };
const STALE_GUARD = { error: { code: '0x80060882', message: 'The version of the existing record does not match the RowVersion property provided.' } };

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const coded = (e) => Boolean(e && typeof e.code === 'string' && /^(RUN|FENCE)_/.test(e.code));
const parts = (req) => (req.batch ? (String(req.body).match(/^Content-ID:/gim) || []).length : 0);
const json = (s) => { try { return typeof s === 'string' ? JSON.parse(s) : null; } catch { return null; } };
const classOf = (type) => (READ_FAULTS.includes(type) ? 'read' : 'write');
const isPublishUrl = (url) => /\/(PublishXml|PublishAllXml)$/i.test(String(url).split('?')[0]);
const publishNames = (url, body) => (/PublishAllXml$/i.test(String(url).split('?')[0]) ? ['*'] : [...String((body || {}).ParameterXml).matchAll(/<entity>([^<]+)<\/entity>/g)].map((x) => x[1].toLowerCase()));
const genOf = (stamp) => { const m = /^g(\d+)\./.exec(String(stamp || '')); return m ? Number(m[1]) : null; };

/** The journal rows of the fake, decoded: `{ runs, coords, entries, permits }`, each `{ id, group, tuple, body }`. */
function journalState(fake) {
  const decode = (set) => fake.rows(set).map((r) => ({ id: r.id, group: r.cr0f_state || '', tuple: json(r.cr0f_tuple), body: json(r.cr0f_body) }));
  return { runs: decode('cr0f_runs'), coords: decode('cr0f_coords'), entries: decode('cr0f_entries'), permits: decode('cr0f_permits') };
}

const entriesOf = (run) => (run.plan.entries || (run.plan.stages || []).flatMap((s) => s.entries));
const hasSlot = (e) => /\{\{slot:/.test(JSON.stringify(e.body || {}));

/**
 * Run one schedule. `choices` fixes the option taken at each choice point (beyond it, the first option — or a seeded
 * draw when `rand` is given). Answers `{ decisions: [{ i, n, label }], pruneAt, violations, trace, allDone, stats,
 * exits }`; a pruned schedule (a fault or pause it chose did not fire) keeps the violations it already witnessed.
 */
async function runSchedule(scenario, { choices, rand, faultBudget, kMax, exactFaults, faultTypes = [...WRITE_FAULTS, ...READ_FAULTS], faultRate = 0.3, pauseBudget = 0, pauseTypes = PAUSES }) {
  const fake = createFakeDataverseHttp();
  const tables = defineJournalTables(fake);
  let batchN = 0;
  const batchIds = () => { batchN += 1; return `s${String(batchN).padStart(6, '0')}`; };
  const world = { fake, tables, batchIds, apiUrl: FAKE_API };
  await scenario.setup(world);

  const violations = [];
  const violate = (rule, text) => { if (!violations.some((v) => v === `${rule}: ${text}`)) violations.push(`${rule}: ${text}`); };
  const pending = []; // held requests (late ones and paused ones) a later choice releases (or the janitor)
  const snaps = [];
  const snapshot = () => Object.fromEntries(JOURNAL_SETS.map((s) => [s, JSON.parse(JSON.stringify(fake.rows(s)))]));
  const stats = { steps: 0, writes: 0, effects: 0, completions: 0, fired: {}, sends: {} };
  const actorRun = new Map(); // actor name -> the run it acts for
  const ledger = []; // the explorer's own obligations: { kind, runId, entryKey, names | call, open, by }
  const accepting = new Map(); // actor name -> { runId, which }: a maker's acceptance sent, not yet seen committed
  let calls = 0;

  // Each process reaches the fake through its own client, every request tagged with the process and a call number. A
  // fault is armed for exactly the request it lands on, synchronously, just before that request is handed to the fake
  // (whose dispatch picks its control before any await).
  function client(proc) {
    let armed = false;
    const match = () => { if (!armed) return false; armed = false; return true; };
    const call = (method, req, args) => {
      if (proc.dead) return Promise.reject(Object.assign(new Error('the process stopped'), { code: 'PROCESS_STOPPED' }));
      calls += 1;
      const http = fake.as({ name: proc.name, call: calls });
      const isWrite = method !== 'get';
      const isRead = method === 'get' && /\$filter=/.test(String(req.url)) && JOURNAL_SET.test(String(req.url).split('?')[0].split('/').pop());
      if (isWrite) {
        proc.writes += 1;
        stats.writes += 1;
        stats.sends[proc.name] = (stats.sends[proc.name] || 0) + 1;
        openPermit(proc, method, req, calls);
      }
      if (isRead) proc.reads += 1;
      // A listing of permits that misses every row (a lagging read): fixed on a step, it applies to each such read.
      if (method === 'get' && /cr0f_permits\?/.test(String(req.url)) && (proc.faults || []).some((x) => x.type === 'hide-permits')) {
        stats.fired['hide-permits'] = (stats.fired['hide-permits'] || 0) + 1;
        armed = true;
        fake.staleNext({ snapshot: (set) => (/permits/.test(set) ? [] : fake.rows(set)), match });
        const p = http.get(...args);
        armed = false;
        return p;
      }
      // A fixed fault's `k` is the k-th request of its step, or 'publish': the first write of the step whose set carries a
      // publish, whatever the writes before it (so a plan names the publish set without counting the journal's writes).
      const publishSet = isWrite && /^POST \S*\/(PublishXml|PublishAllXml) HTTP/m.test(String(req.body || ''));
      const f = (proc.faults || []).find((x) => !x.fired && x.type !== 'hide-permits' && (x.k === 'publish' ? publishSet : classOf(x.type) === 'write' ? isWrite && proc.writes === x.k : isRead && proc.reads === x.k));
      if (!f) return http[method](...args);
      const n = parts(req);
      const label = `${proc.name}.${proc.stepName}@${f.k}`;
      const holdAs = (kind, at, lose, text) => pending.push({ kind, label: `${label}${text}`, held: fake.hold({ at, lose, match }) });
      const install = {
        lost: () => fake.dropNext({ applied: true, match }),
        'crash-before': () => fake.dropNext({ applied: false, match }),
        'crash-after': () => fake.dropNext({ applied: true, match }),
        late: () => holdAs('late', 'network', true, ''),
        'late-crash': () => holdAs('late', 'network', true, ''),
        'refuse-first': () => (n >= 1 ? fake.failPartNext({ contentId: 1, status: 412, body: STALE_GUARD, match }) : null),
        // The receipt of a publish set (its third part, before the publish) refused as a duplicate key: a framed refusal
        // before the publish that leaves this holder's authority whole.
        'refuse-receipt': () => (n >= 4 ? fake.failPartNext({ contentId: 3, status: 412, body: DUPLICATE_KEY, match }) : null),
        'refuse-last': () => (n >= 2 ? fake.failPartNext({ contentId: n, status: 500, body: REFUSED, match }) : null),
        'refuse-before-last': () => (n >= 3 ? fake.failPartNext({ contentId: n - 1, status: 500, body: REFUSED, match }) : null),
        stale: () => (snaps.length >= 2 ? fake.staleNext({ snapshot: (set) => snaps[snaps.length - 2][set] || fake.rows(set), match }) : null),
        'answer-202': () => fake.blankNext({ applied: true, status: 202, match }),
        'answer-500': () => fake.blankNext({ applied: true, status: 500, body: REFUSED, match }),
        'answer-500-unapplied': () => fake.blankNext({ applied: false, status: 500, body: REFUSED, match }),
        'unframed-429': () => fake.blankNext({ applied: true, status: 429, headers: { 'Retry-After': '0' }, match }),
        'unframed-429-unapplied': () => fake.blankNext({ applied: false, status: 429, headers: { 'Retry-After': '0' }, match }),
        'pause-send': () => holdAs('pause', 'network', false, ' (paused before it was sent)'),
        'pause-locked': () => holdAs('pause', 'server', false, ' (paused at the server, holding its row lock)'),
        'pause-answer': () => holdAs('pause', 'answer', false, ' (paused after the server ran it, its answer not yet back)'),
      }[f.type];
      armed = true;
      if (install() === null) { armed = false; return http[method](...args); }
      f.fired = true;
      stats.fired[f.type] = (stats.fired[f.type] || 0) + 1;
      const p = http[method](...args);
      armed = false;
      if (/crash/.test(f.type)) proc.dead = true;
      return p;
    };
    return {
      get: (url) => call('get', { url }, [url]),
      post: (url, body, o) => call('post', { url, body }, [url, body, o]),
      patch: (url, body, o) => call('patch', { url, body }, [url, body, o]),
      put: (url, body, o) => call('put', { url, body }, [url, body, o]),
      delete: (url, o) => call('delete', { url }, [url, o]),
      postRaw: (url, body, o) => call('postRaw', { url, body, batch: /\$batch/.test(url) }, [url, body, o]),
      patchRaw: (url, bytes, o) => call('patchRaw', { url, raw: true }, [url, bytes, o]),
    };
  }
  function processFor(name, runId) {
    const proc = { name, runId, dead: false, faults: [], writes: 0, reads: 0, values: null, stepName: '' };
    actorRun.set(name, runId);
    const http = client(proc);
    proc.http = http;
    const run = scenario.runs[runId];
    const rows = createDataverseRows({ http, apiUrl: FAKE_API, tables, batchIds });
    const journal = createRunJournal({ rows, runId, ...(run.journal ? run.journal(world) : {}) });
    const transport = createFencedTransport({ inner: http, journal, apiUrl: FAKE_API, batchIds });
    // A maker's scoped acceptance, recorded in the explorer's ledger once the journal took it: the one discharge of an
    // obligation that is not ground-truth evidence. "Took it" is the fake's record that a set this call sent committed
    // (see onSet), not the call's return: a maker whose process stops after the acceptance committed (or whose held
    // acceptance lands later) has still accepted.
    const accept = async (which) => {
      accepting.set(name, { runId, which });
      try {
        await journal.acceptObligation({ ...which, actor: MAKER, reason: 'accepted in a schedule of the explorer' });
      } finally {
        if (!proc.dead) accepting.delete(name);
      }
      accepted(runId, which);
    };
    return Object.assign(proc, { rows, journal, transport, run, world, accept });
  }
  function accepted(runId, which) {
    for (const o of ledger) {
      if (!o.open || o.runId !== runId || o.entryKey !== which.entryKey) continue;
      if ((which.attempt === undefined) !== (o.kind === 'suspect')) continue;
      o.open = false;
      o.by = `accepted by ${MAKER}`;
    }
  }

  // ---- the oracle ----
  const applied = new Map(); // `${runId}|${entryKey}` -> effects applied
  const completed = new Map(); // `${runId}|${entryKey}` -> completions
  const phase = new Map(); // entry row id -> last phase written
  const permitState = new Map(); // permit row id -> last state written
  const runs = new Map(); // runId -> { gen, state } as committed before the set being checked
  const granted = new Map(); // actor name -> the generation its own committed write gave it
  const closedOnce = new Map(); // runId -> the first closed state committed for it (reopened, it only re-publishes)
  const coordOf = (st, scope) => st.coords.find((c) => c.body && c.body.scope === scope);
  const holds = (st, scope, runId) => { const c = coordOf(st, scope); return Boolean(c) && c.group === runId; };
  const holderText = (st, scope) => (coordOf(st, scope) && coordOf(st, scope).group ? `held by ${coordOf(st, scope).group}` : 'free');
  const runOf = (st, runId) => st.runs.find((r) => r.body && r.body.runId === runId);
  const entryOf = (st, runId, key) => st.entries.find((e) => e.tuple && e.tuple[1] === runId && e.tuple[2] === key);
  const classOfEntry = (runId, key) => { const run = scenario.runs[runId]; const e = run && entriesOf(run).find((x) => x.key === key); return e ? e.class : null; };
  const actorName = (ev) => (ev.actor && ev.actor.name) || null;

  function openPermit(proc, method, req, call) {
    if (method === 'postRaw') return;
    const body = typeof req.body === 'string' ? json(req.body) : req.body;
    const owner = scenario.owner({ kind: 'call', method: method === 'patchRaw' ? 'PATCH' : method.toUpperCase(), url: req.url, body, raw: Boolean(req.raw) });
    if (owner && owner.permit) ledger.push({ kind: 'permit', runId: proc.runId, entryKey: owner.entryKey, call, open: true, by: null });
  }
  function checkExclusive(st, when) {
    const env = coordOf(st, ENV);
    if (!env || !env.group) return;
    const holder = runOf(st, env.group);
    if (!holder || holder.body.state !== 'running') return;
    const other = st.coords.find((c) => c.group && c.group !== env.group);
    if (other) violate('exclusive', `${when}: run ${env.group} publishes everything while run ${other.group} holds ${other.body && other.body.scope}`);
  }
  function ownerOfPart(p) {
    if (isPublishUrl(p.url)) return scenario.owner({ kind: 'publish', names: publishNames(p.url, p.body) });
    return scenario.owner({ kind: 'effect', method: p.method, url: p.url, body: p.body, raw: p.raw });
  }
  function onSet(ev) {
    const actor = actorName(ev);
    const st = journalState(fake);
    const ps = ev.parts;
    const effects = ps.filter((p) => !JOURNAL_SET.test(p.name));
    const runIdOf = (p) => (p.method === 'POST' ? (json(p.body && p.body.cr0f_tuple) || [])[1] : ((st.runs.find((r) => r.id === p.id) || {}).body || {}).runId);
    const runParts = ps.filter((p) => p.name === 'cr0f_runs').map((p) => ({ p, runId: runIdOf(p), gen: genOf(p.body && p.body.cr0f_state) }));
    const completions = [];
    for (const p of ps.filter((x) => x.name === 'cr0f_entries')) {
      const body = json(p.body && p.body.cr0f_body);
      if (!body) continue;
      const row = p.method === 'POST' ? null : st.entries.find((e) => e.id === p.id);
      const key = row ? `${row.tuple[1]}|${row.tuple[2]}` : '';
      const was = row ? phase.get(row.id) : undefined;
      if (row) phase.set(row.id, body.phase);
      if (body.phase === 'done' && was !== 'done' && p.method === 'PATCH') completions.push(key);
    }
    const receipts = ps.filter((p) => p.name === 'cr0f_receipts' && p.method === 'POST').map((p) => json(p.body && p.body.cr0f_tuple)).filter((t) => t && !String(t[2]).startsWith('#')).map((t) => `${t[1]}|${t[2]}`);
    const settledPermits = ps.filter((p) => p.name === 'cr0f_permits' && p.method === 'PATCH').map((p) => json(p.body && p.body.cr0f_body)).filter((b) => b && b.state === 'terminal-success');
    // Evidence is never overwritten: a permit settled by evidence keeps that state, and only an outstanding permit is
    // accepted (an acceptance of a settled permit would rewrite what the evidence said).
    for (const p of ps.filter((x) => x.name === 'cr0f_permits' && x.method === 'PATCH')) {
      const body = json(p.body && p.body.cr0f_body);
      if (!body || !body.state) continue;
      const was = permitState.get(p.id) || 'outstanding';
      if (was !== body.state && was !== 'outstanding') violate('evidence', `${actor} rewrote permit ${body.entry} #${body.attempt} from ${was} to ${body.state}`);
      permitState.set(p.id, body.state);
    }
    for (const k of completions) {
      completed.set(k, (completed.get(k) || 0) + 1);
      stats.completions += 1;
      if (completed.get(k) > 1) violate('once', `${k.replace('|', ': ')} was completed ${completed.get(k)} times`);
    }
    const sorted = (xs) => [...xs].sort().join(', ') || 'none';
    if (effects.length) {
      stats.effects += effects.length;
      const owners = effects.map(ownerOfPart);
      const guard = runParts.find((x) => x.p.method === 'PATCH');
      const what = owners.map((o, i) => (o ? o.entryKey : `${effects[i].method} ${effects[i].name}`)).join(', ');
      if (!guard) {
        if (!(ps.length === 1 && owners[0] && owners[0].permit)) violate('authority', `${actor} applied ${what} outside any set guarded on its run`);
      } else {
        const was = runs.get(guard.runId) || {};
        if (actorRun.get(actor) !== guard.runId) violate('authority', `${actor} (of ${actorRun.get(actor)}) applied ${what} under the guard of ${guard.runId}`);
        if (guard.gen !== was.gen) violate('authority', `${actor} applied ${what} under generation ${guard.gen} of ${guard.runId} while generation ${was.gen} was current`);
        if (granted.get(actor) !== guard.gen) violate('authority', `${actor} applied ${what} under generation ${guard.gen} of ${guard.runId}, but its own committed writes granted it ${granted.get(actor)}`);
        if (was.state !== 'running') violate('authority', `${actor} applied ${what} while ${guard.runId} was ${was.state || 'not admitted'}`);
        const notRepublish = effects.filter((p, i) => !(owners[i] && classOfEntry(owners[i].runId, owners[i].entryKey) === 'publish'));
        if (closedOnce.has(guard.runId) && notRepublish.length) violate('authority', `${actor} applied ${notRepublish.map((p) => { const o = ownerOfPart(p); return o ? o.entryKey : `${p.method} ${p.name}`; }).join(', ')} for ${guard.runId}, which was closed ${closedOnce.get(guard.runId)}: reopened, a run only re-publishes a suspect scope`);
        for (const o of owners) if (o && o.runId !== guard.runId) violate('authority', `${o.entryKey} of ${o.runId} was applied under the guard of ${guard.runId}`);
        const want = owners.filter((o) => o && !o.permit).map((o) => `${o.runId}|${o.entryKey}`);
        if (sorted(want) !== sorted(completions)) violate('receipt', `${actor} applied ${sorted(want)} in a set that completed ${sorted(completions)}`);
        if (sorted(want) !== sorted(receipts)) violate('receipt', `${actor} applied ${sorted(want)} in a set that receipted ${sorted(receipts)}`);
      }
    } else if (completions.length || receipts.length) {
      for (const k of new Set([...completions, ...receipts])) {
        const [runId, key] = k.split('|');
        const ok = classOfEntry(runId, key) === 'permit' && settledPermits.some((b) => b.entry === key) && (applied.get(k) || 0) >= 1;
        if (!ok) violate('receipt', `${actor} completed or receipted ${key} of ${runId} in a set with no effect${classOfEntry(runId, key) === 'permit' ? ' that is not the settlement of its permit after its effect landed' : ''}`);
      }
    }
    for (const b of settledPermits) {
      const k = `${actorRun.get(actor)}|${b.entry}`;
      if (!completions.includes(k) && (completed.get(k) || 0) === 0) violate('receipt', `${actor} settled the permit ${b.entry} #${b.attempt} as a success without completing its entry in the same set`);
    }
    for (const x of runParts) if (x.gen !== null && x.runId && actor) granted.set(actor, x.gen);
    // A maker's acceptance set committed (more than a barrier on the run row): the acceptance is taken, whatever then
    // happens to the process that sent it.
    const acc = accepting.get(actor);
    if (acc && ps.some((p) => p.name !== 'cr0f_runs')) { accepting.delete(actor); accepted(acc.runId, acc.which); }
    for (const r of st.runs) if (r.body && r.body.runId) runs.set(r.body.runId, { gen: genOf(r.group), state: r.body.state });
    for (const r of st.runs) if (r.body && r.body.runId && !['admitting', 'running'].includes(r.body.state) && !closedOnce.has(r.body.runId)) closedOnce.set(r.body.runId, r.body.state);
  }
  function onEnd(ev) {
    const call = ev.actor && ev.actor.call;
    for (const o of ledger) if (o.open && o.kind === 'permit' && o.call === call) { o.open = false; o.by = ev.ran ? 'it ran to its end' : 'it was dropped before the server read it'; }
  }
  function onPublish(ev) {
    if (ev.outcome === 'not-started') return;
    const st = journalState(fake);
    const owner = scenario.owner(ev);
    const runId = actorRun.get(actorName(ev));
    if (!owner) { violate('authority', `a publish of ${ev.names.join(',')} no run approved`); return; }
    if (owner.runId !== runId) violate('authority', `${actorName(ev)} (of ${runId}) published ${ev.names.join(',')}, which ${owner.runId} approved`);
    const run = runOf(st, owner.runId);
    if (!run || run.body.state !== 'running' || !run.body.scopes.every((s) => holds(st, s, owner.runId))) violate('authority', `${owner.runId} published ${ev.names.join(',')} without holding its scopes`);
    const order = (scenario.order || {})[owner.runId];
    if (order && order.publish === owner.entryKey) {
      for (const k of order.before || []) if (!applied.get(`${owner.runId}|${k}`)) violate('order', `${owner.runId} published before ${k}, which its plan orders first`);
      for (const k of order.after || []) if (applied.get(`${owner.runId}|${k}`)) violate('order', `${owner.runId} published after ${k}, which its plan orders later`);
    }
    if (ev.names.includes('*')) checkExclusive(st, 'at its publish');
    if (ev.outcome === 'published') {
      for (const o of ledger.filter((x) => x.open && x.kind === 'suspect')) {
        o.names = ev.names.includes('*') ? [] : o.names.filter((n) => !ev.names.includes(n));
        if (!o.names.length) { o.open = false; o.by = 'a publish of its layer succeeded'; }
      }
    } else {
      ledger.push({ kind: 'suspect', runId: owner.runId, entryKey: owner.entryKey, names: [...ev.names], open: true, by: null });
    }
  }
  function onEffect(ev) {
    const owner = scenario.owner(ev);
    if (!owner) { violate('authority', `an effect no run approved: ${ev.method} ${ev.url}`); return; }
    const st = journalState(fake);
    const id = `${owner.runId}|${owner.entryKey}`;
    applied.set(id, (applied.get(id) || 0) + 1);
    if (applied.get(id) > 1) violate('once', `${owner.entryKey} of ${owner.runId} was applied ${applied.get(id)} times`);
    const run = runOf(st, owner.runId);
    if (owner.permit) {
      const mine = st.permits.filter((p) => p.group === owner.runId && p.body && p.body.entry === owner.entryKey);
      if (mine.some((p) => p.body.state === 'proven-no-effect') && !mine.some((p) => ['outstanding', 'accepted-risk'].includes(p.body.state))) violate('proven', `${owner.entryKey} of ${owner.runId} landed after its permit was settled as having no effect`);
      const live = mine.find((p) => ['outstanding', 'accepted-risk'].includes(p.body.state));
      if (!live) violate('authority', `${owner.entryKey} of ${owner.runId} landed with no outstanding permit`);
      else if (!live.body.scopes.every((s) => holds(st, s, owner.runId))) violate('authority', `${owner.entryKey} of ${owner.runId} landed while its permit's scopes were not its run's`);
      if (actorRun.get(actorName(ev)) !== owner.runId) violate('authority', `${actorName(ev)} sent ${owner.entryKey} of ${owner.runId}`);
    } else if (!run || run.body.state !== 'running' || !run.body.scopes.every((s) => holds(st, s, owner.runId))) {
      violate('authority', `${owner.entryKey} of ${owner.runId} was applied while ${!run ? 'its run did not exist' : run.body.state !== 'running' ? `its run was ${run.body.state}` : 'another run held its scope'}`);
    }
    for (const [i, stage] of ((scenario.stages || {})[owner.runId] || []).entries()) {
      if (!stage.includes(owner.entryKey)) continue;
      const earlier = scenario.stages[owner.runId].slice(0, i).flat();
      for (const k of earlier) if (!applied.get(`${owner.runId}|${k}`)) violate('order', `${owner.entryKey} (stage ${i + 1}) was applied before ${k} of an earlier stage`);
    }
    const order = (scenario.order || {})[owner.runId];
    if (order && (order.after || []).includes(owner.entryKey) && !(fake.events.some((e) => e.kind === 'publish' && e.outcome === 'published' && scenario.owner(e) && scenario.owner(e).runId === owner.runId))) {
      violate('order', `${owner.entryKey} of ${owner.runId} was applied before the publish its plan orders first`);
    }
    // A plan's own check of the value an effect carries (a slot value against what its predecessor's row holds now).
    const why = scenario.check ? scenario.check({ ev, owner, fake }) : null;
    if (why) violate('slot', why);
  }
  function checkBoundary(when) {
    const st = journalState(fake);
    for (const o of ledger.filter((x) => x.open)) {
      if (o.kind === 'suspect') {
        for (const n of o.names) {
          const scope = n === '*' ? ENV : `table:${n}`;
          if (!holds(st, scope, o.runId)) violate('obligation', `${when}: the published layer of ${n} may be torn by ${o.runId}, but ${scope} is ${holderText(st, scope)}`);
        }
      } else {
        const e = entryOf(st, o.runId, o.entryKey);
        for (const s of (e && e.body && e.body.intent && e.body.intent.scopes) || []) if (!holds(st, s, o.runId)) violate('obligation', `${when}: the permit-class write ${o.entryKey} of ${o.runId} may still land, but ${s} is ${holderText(st, s)}`);
      }
    }
    for (const p of st.permits) {
      if (!p.body || p.body.state !== 'outstanding') continue;
      for (const s of p.body.scopes || []) if (!holds(st, s, p.group)) violate('obligation', `${when}: permit ${p.body.entry} #${p.body.attempt} of ${p.group} is outstanding, but ${s} is ${holderText(st, s)}`);
    }
    checkExclusive(st, when);
  }
  fake.onEvent((ev) => {
    try {
      if (ev.kind === 'set') onSet(ev);
      else if (ev.kind === 'end') onEnd(ev);
      else if (ev.kind === 'publish') onPublish(ev);
      else if (ev.kind === 'effect') onEffect(ev);
    } catch (e) { violate('harness', e.stack || String(e)); }
  });

  // ---- the schedule ----
  // A step runs as an operation in flight: it is started, and the world is let run until nothing moves (no event, no
  // request, no step settling); a step that paused or waits on a paused request stays in flight while others run.
  const actors = scenario.actors.map((a) => ({ ...a, proc: processFor(a.name, a.run), done: new Set(), stopped: false }));
  const inflight = new Map(); // actor -> { opt, traceAt, settled, error, faults }
  const decisions = [];
  const trace = [];
  let faultsUsed = 0;
  let pausesUsed = 0;
  let pruned = false;
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  async function settle() {
    let quiet = 0;
    for (let i = 0; i < 200 && quiet < 2; i += 1) {
      const mark = `${fake.events.length}.${fake.log.length}.${[...inflight.values()].filter((r) => r.settled).length}`;
      await turn();
      const now = `${fake.events.length}.${fake.log.length}.${[...inflight.values()].filter((r) => r.settled).length}`;
      quiet = now === mark ? quiet + 1 : 0;
    }
    for (const a of actors) {
      const r = inflight.get(a);
      if (!r || !r.settled) continue;
      inflight.delete(a);
      if (r.error) {
        trace[r.traceAt] += ` -> ${r.error.code || r.error.message}`;
        if (!a.proc.dead && !coded(r.error)) violate('coded', `${r.opt.label} threw ${r.error.code || ''} ${r.error.stack || r.error.message}`);
        if (r.opt.step.s.gate) a.stopped = true;
      }
      if (r.faults.some((f) => f.explored && !f.fired)) pruned = true;
    }
  }
  function start(opt) {
    const a = opt.actor;
    a.done.add(opt.step.i);
    stats.steps += 1;
    const explored = opt.fault || opt.pause;
    a.proc.faults = [...(opt.step.s.faults || []).map((f) => ({ ...f, fired: false, explored: false })), ...(explored ? [{ ...explored, fired: false, explored: true }] : [])];
    a.proc.writes = 0;
    a.proc.reads = 0;
    a.proc.stepName = opt.step.s.name;
    const r = { opt, traceAt: trace.length - 1, settled: false, error: null, faults: a.proc.faults };
    Promise.resolve().then(() => opt.step.s.act(a.proc)).then(() => { r.settled = true; }, (e) => { r.settled = true; r.error = e; });
    inflight.set(a, r);
  }
  for (let depth = 0; depth < 300; depth += 1) {
    const options = [];
    for (const a of actors) {
      if (a.proc.dead || a.stopped || inflight.has(a)) continue;
      const left = a.steps.map((s, i) => ({ s, i, g: s.group === undefined ? i : s.group })).filter((x) => !a.done.has(x.i));
      if (!left.length) continue;
      const g = Math.min(...left.map((x) => x.g));
      for (const x of left.filter((y) => y.g === g)) {
        options.push({ type: 'step', actor: a, step: x, label: `${a.name}.${x.s.name}` });
        if (faultsUsed < faultBudget) for (const type of faultTypes) for (let k = 1; k <= kMax; k += 1) options.push({ type: 'step', actor: a, step: x, fault: { type, k }, label: `${a.name}.${x.s.name}[${type}@${k}]` });
        if (pausesUsed < pauseBudget) for (const type of pauseTypes) for (let k = 1; k <= kMax; k += 1) options.push({ type: 'step', actor: a, step: x, pause: { type, k }, label: `${a.name}.${x.s.name}[${type}@${k}]` });
      }
    }
    pending.forEach((p, i) => options.push({ type: 'release', i, label: `${p.kind === 'pause' ? 'resume' : 'release'} ${p.label}` }));
    if (!options.length) {
      if (inflight.size) violate('harness', `deadlock: ${[...inflight.values()].map((r) => r.opt.label).join(', ')} wait with nothing left to release`);
      break;
    }
    // A sampled schedule picks a step (or a release) first, and only then, at `faultRate`, one of that step's faults
    // or pauses: drawing uniformly among all options would spend the whole budget on the first step.
    const draw = () => {
      const plain = options.map((o, j) => j).filter((j) => !options[j].fault && !options[j].pause);
      const j = plain[Math.floor(rand() * plain.length)];
      const o = options[j];
      if (o.type !== 'step' || rand() >= faultRate) return j;
      const faulty = options.map((x, n) => n).filter((n) => (options[n].fault || options[n].pause) && options[n].actor === o.actor && options[n].step.i === o.step.i);
      return faulty.length ? faulty[Math.floor(rand() * faulty.length)] : j;
    };
    const i = depth < choices.length ? choices[depth] : rand ? draw() : 0;
    const opt = options[i];
    decisions.push({ i, n: options.length, label: opt.label });
    trace.push(opt.label);
    snaps.push(snapshot());
    if (opt.type === 'release') {
      const p = pending.splice(opt.i, 1)[0];
      p.held.release().catch(() => { /* a late request's own answer goes nowhere; a paused one's goes to its step */ });
    } else {
      if (opt.fault) faultsUsed += 1;
      if (opt.pause) pausesUsed += 1;
      start(opt);
    }
    await settle();
    if (pruned) break;
    checkBoundary(`after ${opt.label}`);
  }
  const pruneAt = pruned || (exactFaults !== undefined && faultsUsed !== exactFaults) ? decisions.length - 1 : -1;
  const before = { ...stats, fired: { ...stats.fired }, sends: { ...stats.sends } };
  if (pruneAt >= 0) {
    while (pending.length) pending.shift().held.release().catch(() => {});
    await settle();
    return { decisions, pruneAt, violations, trace, stats: before, exits: {} };
  }

  // ---- the janitor ----
  while (pending.length) pending.shift().held.release().catch(() => { /* nobody waits for it */ });
  await settle();
  if (inflight.size) violate('harness', `deadlock: ${[...inflight.values()].map((r) => r.opt.label).join(', ')} never finished after every held request was released`);
  checkBoundary('after every late request arrived');
  const exits = {};
  for (const runId of Object.keys(scenario.runs)) {
    const p = processFor(`janitor:${runId}`, runId);
    const order = scenario.exits || EXITS;
    let exit = null;
    for (const name of order) {
      try {
        await JANITOR_EXITS[name](p, scenario, { accepted });
      } catch (e) {
        violate('janitor', `the ${name} exit of ${runId} failed: ${e.code || ''} ${coded(e) ? e.message : e.stack}`);
        break;
      }
      checkBoundary(`after the janitor's ${name} exit for ${runId}`);
      if (name === 'repair') {
        const left = ledger.filter((o) => o.open && o.runId === runId && o.kind === 'suspect');
        if (left.length) violate('janitor', `a repair of ${runId} under its current holder left the published layer of ${left.flatMap((o) => o.names).join(',')} suspect`);
      }
      if (!journalState(fake).coords.some((c) => c.group === runId)) { exit = name; break; }
    }
    if (exit) exits[runId] = exit;
    else violate('janitor', `run ${runId} still holds ${journalState(fake).coords.filter((c) => c.group === runId).map((c) => c.body && c.body.scope).join(', ')} after the exits ${order.join(', ')}`);
  }
  const st = journalState(fake);
  for (const c of st.coords) if (c.group) violate('janitor', `${c.body && c.body.scope} is still held by ${c.group} after every run was closed`);
  if (coordOf(st, ENV) && !coordOf(st, SENTINEL)) violate('janitor', 'the environment sentinel is gone after every run was closed: no ordinary run can be admitted');
  // Did this schedule carry every planned entry of every run to `done`? (See `feasible` in `explore`.)
  const done = new Set(st.entries.filter((e) => e.body && e.body.phase === 'done' && Array.isArray(e.tuple)).map((e) => `${e.tuple[1]}|${e.tuple[2]}`));
  const allDone = Object.entries(scenario.runs).filter(([runId]) => !scenario.expectDone || scenario.expectDone.includes(runId)).every(([runId, run]) => entriesOf(run).every((e) => done.has(`${runId}|${e.key}`)));
  return { decisions, pruneAt, violations, trace, allDone, stats: before, exits };
}

/** Send a plan entry as its caller would (the transport matches it to the approved entry). */
function sendEntry(p, e, body = e.body) {
  const url = `${FAKE_API}${e.request.path}`;
  const t = p.transport;
  if (e.request.method === 'PATCH') return t.patch(url, body, e.request.ifMatch ? { headers: { 'If-Match': e.request.ifMatch } } : undefined);
  if (e.request.method === 'DELETE') return t.delete(url);
  return t.post(url, body);
}

/** Send the members of one change-set group as the SDK does: one `$batch` the SDK built itself. */
function sendGroup(p, members) {
  const sdk = buildChangeSetBatch({ batchId: 'sdk1', changeSetId: 'sdk1', requests: members.map((e) => ({ method: e.request.method, url: `${FAKE_API}${e.request.path}`, body: e.body })) });
  return p.transport.postRaw(`${FAKE_API}/$batch`, sdk.body, { headers: { 'Content-Type': sdk.contentType } });
}

/** Repair what the run's own status names: settle each outstanding permit by its proof, then send again every entry
 * left unsent or suspect, in plan order (the members of a change-set group together, as one SDK batch, and only when
 * none of them is done: done work is never regrouped). Coded refusals are the journal's answers; anything else is thrown. */
async function repair(p) {
  const tolerate = (e) => { if (!coded(e)) throw e; };
  for (const s of await p.journal.status()) {
    for (const permit of (s.permits || []).filter((x) => x.state === 'outstanding')) {
      try { await p.journal.settlePermit({ entryKey: s.key, attempt: permit.attempt }); } catch (e) { tolerate(e); }
    }
  }
  const byKey = new Map(entriesOf(p.run).map((e) => [e.key, e]));
  const status = await p.journal.status();
  const open = new Set(status.filter((s) => s.state === 'unsent' || s.state === 'suspect').map((s) => s.key));
  const groups = new Set();
  for (const s of status) {
    if (!open.has(s.key)) continue;
    const e = byKey.get(s.key);
    if (!e || hasSlot(e)) continue;
    if (e.group) {
      if (groups.has(e.group)) continue;
      groups.add(e.group);
      const members = entriesOf(p.run).filter((x) => x.group === e.group);
      if (members.every((x) => open.has(x.key))) { try { await sendGroup(p, members); } catch (e2) { tolerate(e2); } }
      continue;
    }
    try { await sendEntry(p, e); } catch (e2) { tolerate(e2); }
  }
}

const tolerated = async (fn) => { try { await fn(); return true; } catch (e) { if (!coded(e)) throw e; return false; } };
const reopen = (p, run) => tolerated(() => p.journal.resume({ digest: run.digest, ...run.plan }));

/**
 * The janitor's exits, tried per run in this order until the run holds nothing: finish (resume, finish), abandon (by
 * a maker), repair (resume, settle permits by their proof, re-send what is unsent or suspect, finish), and acceptance
 * of every obligation its coordinators still carry. A coded refusal moves on to the next exit; anything else fails.
 */
const JANITOR_EXITS = {
  finish: async (p, scenario) => { if (await reopen(p, scenario.runs[p.runId])) await tolerated(() => p.journal.finish()); },
  abandon: async (p) => { await tolerated(() => p.journal.abandon({ actor: MAKER, reason: 'a stranded run closed by the schedule explorer' })); },
  repair: async (p, scenario) => {
    if (!(await reopen(p, scenario.runs[p.runId]))) return;
    await repair(p);
    await tolerated(() => p.journal.finish());
  },
  accept: async (p, scenario, { accepted }) => {
    const ids = journalState(p.world.fake).coords.filter((c) => c.group === p.runId).flatMap((c) => c.body.obligations || []);
    for (const id of [...new Set(ids)]) {
      // Obligation ids: `publish-suspect:<run>:<entry>#<attempt>` (a suspicion: accepted for its entry, every attempt
      // together) and `<run>:<entry>:<attempt>` (a permit).
      const suspect = id.startsWith('publish-suspect:');
      const rest = suspect ? id.slice(`publish-suspect:${p.runId}:`.length) : id.slice(`${p.runId}:`.length);
      const which = suspect ? { entryKey: rest.slice(0, rest.lastIndexOf('#')) } : { entryKey: rest.slice(0, rest.lastIndexOf(':')), attempt: Number(rest.slice(rest.lastIndexOf(':') + 1)) };
      try {
        await p.journal.acceptObligation({ ...which, actor: MAKER, reason: 'closed by the schedule explorer' });
        accepted(p.runId, which);
      } catch (e) {
        if (e.code !== 'RUN_OBLIGATION_SETTLED') throw e;
      }
    }
  },
};

/**
 * Which run and entry an event of the fake belongs to, from the runs' plans: an effect by its method, its URL and its
 * body (a slot's value matches its placeholder), a publish by the names it publishes. Null: no plan approved it. Used
 * to name the entry an effect is OF; who SENT it is the actor the request was tagged with.
 */
function ownerFromRuns(runs) {
  const canon = (v) => JSON.stringify(v);
  const namesOf = (e) => (/PublishAllXml$/i.test(e.request.path) ? ['*'] : [...String((e.body || {}).ParameterXml).matchAll(/<entity>([^<]+)<\/entity>/g)].map((x) => x[1].toLowerCase()));
  const sameBody = (want, got) => {
    if (!want || !got) return !want === !got;
    const keys = Object.keys(want);
    if (keys.length !== Object.keys(got).length) return false;
    return keys.every((k) => (typeof want[k] === 'string' && /\{\{slot:/.test(want[k])) || canon(want[k]) === canon(got[k]));
  };
  return (ev) => {
    for (const [runId, run] of Object.entries(runs)) {
      for (const e of entriesOf(run)) {
        if (ev.kind === 'publish') {
          if (e.class === 'publish' && namesOf(e).join(',') === ev.names.join(',')) return { runId, entryKey: e.key };
          continue;
        }
        if (e.class === 'publish' || e.request.method !== ev.method) continue;
        if (`${FAKE_API}${e.request.path}`.toLowerCase() !== String(ev.url).split('?')[0].toLowerCase()) continue;
        if (ev.raw ? !e.request.raw : (ev.method !== 'DELETE' && !sameBody(e.body, ev.body))) continue;
        return { runId, entryKey: e.key, permit: e.class === 'permit' };
      }
    }
    return null;
  };
}

/**
 * Explore `scenario`. Bounds: `faultBudget` faults and `pauseBudget` pauses per schedule, each on one of the first
 * `kMax` requests of a step (of the `faultTypes` / `pauseTypes` given), at most `maxSchedules` schedules depth-first
 * PER LAYER — first every schedule with no fault, then every one with exactly one, and so on up to the budget — then
 * `samples` seeded draws (a step first, then a fault or pause at `faultRate`). `exhaustive` is true when every layer
 * was enumerated to its end; `feasible` when some schedule carried every planned entry to done (none without a fault is
 * a failure); `vacuous` names what never happened (an actor that never sent, no effect, no fault or pause fired). The
 * answer also counts what was attempted, sent, completed and fired, and which janitor exit closed each run.
 */
async function explore(scenario, { faultBudget = 1, kMax = 3, maxSchedules = Infinity, samples = 0, seed = 1, keepFailures = 20, stopAfterFailures = Infinity, faultTypes, faultRate, pauseBudget = 0, pauseTypes } = {}) {
  const out = {
    seed, bounds: { faultBudget, kMax, maxSchedules, samples, pauseBudget },
    explored: 0, pruned: 0, sampled: 0, failed: 0, exhaustive: true, feasible: false, layers: [], failures: [],
    steps: 0, writes: 0, effects: 0, completions: 0, fired: {}, sends: {}, exits: {}, vacuous: [],
  };
  const seen = new Set();
  const fail = (r) => {
    out.failed += 1;
    if (out.failures.length < keepFailures) out.failures.push({ trace: r.trace, violations: r.violations });
  };
  const record = (r) => {
    out.steps += r.stats.steps;
    out.writes += r.stats.writes;
    out.effects += r.stats.effects;
    out.completions += r.stats.completions;
    for (const [k, v] of Object.entries(r.stats.fired)) out.fired[k] = (out.fired[k] || 0) + v;
    for (const [k, v] of Object.entries(r.stats.sends)) out.sends[k] = (out.sends[k] || 0) + v;
    // A pruned schedule is not counted as explored, but a violation it witnessed before it was pruned is real.
    if (r.pruneAt >= 0) { out.pruned += 1; if (r.violations.length) fail(r); return; }
    for (const exit of Object.values(r.exits)) out.exits[exit] = (out.exits[exit] || 0) + 1;
    if (r.allDone) out.feasible = true;
    seen.add(r.decisions.map((x) => x.i).join('.'));
    if (r.violations.length) fail(r);
  };
  for (let f = 0; f <= faultBudget; f += 1) {
    let choices = [];
    let n = 0;
    let complete = false;
    for (;;) {
      if (n >= maxSchedules || out.failed >= stopAfterFailures) break;
      const r = await runSchedule(scenario, { choices, faultBudget: f, exactFaults: f, kMax, faultTypes, faultRate, pauseBudget, pauseTypes });
      if (r.pruneAt < 0) { n += 1; out.explored += 1; }
      record(r);
      let d = r.pruneAt >= 0 ? r.pruneAt : r.decisions.length - 1;
      while (d >= 0 && r.decisions[d].i + 1 >= r.decisions[d].n) d -= 1;
      if (d < 0) { complete = true; break; }
      choices = [...r.decisions.slice(0, d).map((x) => x.i), r.decisions[d].i + 1];
    }
    out.layers.push({ faults: f, schedules: n, complete });
    if (!complete) out.exhaustive = false;
    // A plan that no fault-free schedule can complete (refused at admission, say) would pass every invariant while
    // exploring nothing: the scenario is broken, not the journal, and that must fail loudly.
    if (f === 0 && !out.feasible) fail({ trace: ['every fault-free schedule'], violations: ['feasible: no schedule without a fault carried every planned entry of every run to done; the scenario explores nothing'] });
  }
  if (!out.exhaustive && samples > 0) {
    const rand = mulberry32(seed);
    for (let s = 0; s < samples * 4 && out.sampled < samples && out.failed < stopAfterFailures; s += 1) {
      const r = await runSchedule(scenario, { choices: [], rand, faultBudget, kMax, faultTypes, faultRate, pauseBudget, pauseTypes });
      const key = r.decisions.map((x) => x.i).join('.');
      if (r.pruneAt >= 0 || seen.has(key)) continue;
      out.sampled += 1;
      record(r);
    }
  }
  // Non-vacuity, counted over the schedules before any janitor ran.
  // An actor marked `idle` is there to try something the journal must refuse in every schedule (a maker accepting a
  // settled permit): its never sending is the point, not a vacuous plan.
  for (const a of scenario.actors) if (!out.sends[a.name] && !a.idle) out.vacuous.push(`actor ${a.name} never sent a request`);
  if (!out.effects) out.vacuous.push('no effect was applied');
  if (!out.completions) out.vacuous.push('no entry was completed');
  if (faultBudget > 0 && !Object.keys(out.fired).some((k) => !(scenario.fixedFaults || []).includes(k))) out.vacuous.push('no explored fault fired');
  if (pauseBudget > 0 && !PAUSES.some((k) => out.fired[k])) out.vacuous.push('no pause fired');
  for (const k of scenario.fixedFaults || []) if (!out.fired[k]) out.vacuous.push(`the fixed fault ${k} never fired`);
  for (const v of out.vacuous) fail({ trace: ['every schedule'], violations: [`vacuous: ${v}`] });
  return out;
}

/** One line of what an exploration did, for a test's diagnostic. */
function describe(name, r) {
  const layers = r.layers.map((l) => `${l.faults}f:${l.schedules}${l.complete ? '' : '+'}`).join(' ');
  const fired = Object.entries(r.fired).map(([k, v]) => `${k}=${v}`).join(' ') || 'none';
  const exits = Object.entries(r.exits).map(([k, v]) => `${k}=${v}`).join(' ') || 'none';
  const b = r.bounds;
  return `${name}: seed ${r.seed}, bounds faults ${b.faultBudget} pauses ${b.pauseBudget} kMax ${b.kMax} max/layer ${b.maxSchedules} samples ${b.samples}; `
    + `${r.explored} schedules depth-first [${layers}]${r.exhaustive ? ' (exhaustive)' : ' (+: capped)'}, ${r.sampled} sampled, ${r.pruned} pruned, ${r.failed} failed; `
    + `steps ${r.steps}, writes ${r.writes}, effects ${r.effects}, completions ${r.completions}; fired ${fired}; janitor exits ${exits}`;
}

module.exports = { explore, describe, ownerFromRuns, runSchedule, sendEntry, sendGroup, repair, JANITOR_EXITS, journalState, mulberry32, WRITE_FAULTS, READ_FAULTS, FIXED_FAULTS, PAUSES, EXITS, MAKER };
