'use strict';
// The run journal under the schedule explorer (helpers/schedule-explorer.js): for each small plan, the interleavings of
// its actors' steps, each with no fault or one fault at one of its requests, checked against the invariants on the
// fake's ground truth. The normal pass runs a small bound; `MA_EXPLORE=deep` runs a deeper one (two faults per
// schedule, more requests per step, more seeded samples). Each test reports how many schedules it explored.

const test = require('node:test');
const assert = require('node:assert/strict');
const { FAKE_API } = require('./helpers/fake-dataverse-http.js');
const { explore, describe, ownerFromRuns, sendEntry, sendGroup, repair } = require('./helpers/schedule-explorer.js');
const { ITEM_SET, FORM, id, E } = require('./helpers/fenced-world.js');

const DEEP = process.env.MA_EXPLORE === 'deep';
// `MA_EXPLORE_ONLY=<text>`: explore only the plans whose name contains the text (to run one plan on its own).
const ONLY = process.env.MA_EXPLORE_ONLY || '';
const OLD_SOLUTION = id(900);

async function setup({ fake }) {
  fake.defineSet(ITEM_SET, { idField: 'cr0f_itemid', keys: { cr0f_k_item: ['cr0f_name'] } });
  fake.defineSet('EntityDefinitions', { idField: 'MetadataId', keys: { k_schema: ['SchemaName'] } });
  fake.defineSet('systemforms', { idField: 'formid', layered: true });
  fake.defineSet('appsettings', { idField: 'appsettingid' });
  fake.defineSet('GlobalOptionSetDefinitions', { idField: 'MetadataId', keys: { k_name: ['Name'] } });
  fake.defineSet('solutions', { idField: 'solutionid' });
  await fake.http.post(`${FAKE_API}/solutions`, { solutionid: OLD_SOLUTION, uniquename: 'cr0f_old' });
  // The table the row entries are on, so their set is shown to be its set at admission.
  await fake.http.post(`${FAKE_API}/EntityDefinitions`, { MetadataId: id(480), SchemaName: 'cr0f_item', LogicalName: 'cr0f_item', EntitySetName: ITEM_SET });
  await fake.http.post(`${FAKE_API}/systemforms`, { formid: FORM, name: 'Main', objecttypecode: 'cr0f_item', formxml: '<form v="0"/>' });
  await fake.http.post(`${FAKE_API}/PublishXml`, { ParameterXml: '<importexportxml><entities><entity>cr0f_item</entity></entities></importexportxml>' });
}

const FORM_CREATE = { key: 'form:new', kind: 'form.create', op: 'create', class: 'transactional', request: { method: 'POST', path: '/systemforms', table: 'cr0f_item', idField: 'formid', id: id(2) }, body: { formid: id(2), name: 'Quick', objecttypecode: 'cr0f_item', formxml: '<form q="1"/>' } };
const PERMIT = (n) => ({ key: `setting:${n}`, kind: 'appsetting.create', op: 'create', class: 'permit', request: { method: 'POST', path: '/appsettings' }, body: { uniquename: `cr0f_setting${n}`, value: 'on' } });
const PUBLISH_ALL = { key: 'publish:all', kind: 'publish.all', op: 'publish', class: 'publish', request: { method: 'POST', path: '/PublishAllXml' }, body: {} };
const COLORED = { ...E.row(1), body: { ...E.row(1).body, cr0f_color: '{{slot:color}}' } };
// A permit-class delete whose effect escapes a failed set, with a measured longest time.
const SOLUTION_DELETE = { key: 'solution:old', kind: 'solution.delete', op: 'delete', class: 'permit', request: { method: 'DELETE', path: `/solutions(${OLD_SOLUTION})`, name: 'cr0f_old', ifMatch: null } };
const G = (e) => ({ ...e, group: 'sdk' });

// A request-specific proof for an app setting: the setting is there (the write ran to its end). When it is not there
// the proof has no evidence that the request ended (the fake may still be holding it), so it answers nothing and the
// permit stays outstanding until a maker accepts it.
const settingProof = ({ fake }) => ({
  proofs: {
    'appsetting.create': async ({ permit }) => {
      const name = `cr0f_setting${permit.entry.split(':')[1]}`;
      return fake.rows('appsettings').some((r) => r.uniquename === name) ? 'terminal-success' : null;
    },
  },
});

// A proof source that would take "nothing there, read long after the write" as proof of no effect: the solution is
// still there, so it answers proven-no-effect with an elapsed time far beyond any measured set — and no evidence that
// the delete ended. A held delete arrives whenever it arrives, so the journal must not take this as a settlement.
const solutionProof = ({ fake }) => ({
  proofs: {
    'solution.delete': async () => (fake.rows('solutions').some((r) => String(r.id).toLowerCase() === OLD_SOLUTION)
      ? { state: 'proven-no-effect', readAfterMs: 1e9 }
      : 'terminal-success'),
  },
});

const step = {
  admit: { name: 'admit', gate: true, act: (p) => p.journal.admit({ digest: p.run.digest, ...p.run.plan }) },
  resume: { name: 'resume', gate: true, act: (p) => p.journal.resume({ digest: p.run.digest, ...p.run.plan }) },
  send: (e, group) => ({ name: `send ${e.key}`, group, act: (p) => sendEntry(p, e) }),
  repair: (group) => ({ name: 'repair', group, act: (p) => repair(p) }),
  finish: (group) => ({ name: 'finish', group, act: (p) => p.journal.finish() }),
  // Withdraw every outstanding permit this process can see as never sent (refused unless it recorded it and never sent it).
  withdraw: (group) => ({
    name: 'withdraw',
    group,
    act: async (p) => {
      for (const s of await p.journal.status()) {
        for (const x of (s.permits || []).filter((y) => y.state === 'outstanding')) {
          try { await p.journal.withdrawPermit({ entryKey: s.key, attempt: x.attempt }); } catch (e) { if (!/^RUN_/.test(e.code || '')) throw e; }
        }
      }
    },
  }),
  abandon: (group) => ({ name: 'abandon', group, act: (p) => p.journal.abandon({ actor: 'maker@contoso.com', reason: 'abandoned in a schedule of the explorer' }) }),
  accept: (which, group) => ({ name: `accept ${which.entryKey}`, group, act: (p) => p.accept(which) }),
  sendGroup: (members, group) => ({ name: `send ${members.map((e) => e.key).join('+')}`, group, act: (p) => sendGroup(p, members) }),
  // A step with fixed faults: the service's answer this plan is about, on the k-th request of the step (never explored).
  faulted: (s, faults) => ({ ...s, name: `${s.name} [${faults.map((f) => `${f.type}${f.k ? `@${f.k}` : ''}`).join(', ')}]`, faults }),
};

function scenario(runs, actors, extra = {}) {
  return { setup, runs, actors, owner: ownerFromRuns(runs), ...extra };
}

const PLANS = {
  'two creates and a publish': () => {
    const runs = { 'run-a': { digest: 'd1', plan: { solution: 's1', entries: [FORM_CREATE, E.row(1), E.publish()] } } };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.send(FORM_CREATE), step.send(E.row(1)), step.send(E.publish()), step.repair(), step.finish()] },
      { name: 'A2', run: 'run-a', steps: [step.resume, step.repair(), step.finish()] },
    ], { order: { 'run-a': { publish: 'publish:cr0f_item', before: ['form:new'] } } });
  },
  'a draft saved after its publish, sent in any order': () => {
    const runs = { 'run-a': { digest: 'd1', plan: { solution: 's1', entries: [E.save(1), E.publish(), E.save(2)] } } };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.send(E.save(1), 1), step.send(E.publish(), 1), step.send(E.save(2), 1), step.finish(2)] },
    ], { order: { 'run-a': { publish: 'publish:cr0f_item', before: ['form:11111111-1111-4111-8111-111111111111:v1'], after: ['form:11111111-1111-4111-8111-111111111111:v2'] } } });
  },
  // A publish whose set failed after the publish ran leaves its layer suspect; until a re-publish settles it, a later
  // draft of the same scope must not go out, or the re-publish would publish what the plan ordered after it.
  'a draft saved after a publish that failed after it ran': () => {
    const runs = { 'run-a': { digest: 'd1', plan: { solution: 's1', entries: [E.save(1), E.publish(), E.save(2)] } } };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.send(E.save(1)), step.faulted(step.send(E.publish()), [{ type: 'refuse-last', k: 2 }]), step.send(E.save(2)), step.repair(), step.send(E.save(2)), step.finish()] },
    ], { fixedFaults: ['refuse-last'], order: { 'run-a': { publish: 'publish:cr0f_item', before: ['form:11111111-1111-4111-8111-111111111111:v1'], after: ['form:11111111-1111-4111-8111-111111111111:v2'] } } });
  },
  // Closed incomplete with a suspect publish and a draft never sent: reopened for its obligations, the run re-publishes
  // and sends nothing else (the janitor's repair tries every unsent entry).
  'a run closed with a suspect publish and an unsent draft, then repaired': () => {
    const runs = { 'run-a': { digest: 'd1', plan: { solution: 's1', entries: [E.save(1), E.publish(), E.save(2)] } } };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.send(E.save(1)), step.faulted(step.send(E.publish()), [{ type: 'refuse-last', k: 2 }]), step.finish()] },
    ], { fixedFaults: ['refuse-last'], expectDone: [], order: { 'run-a': { publish: 'publish:cr0f_item', before: ['form:11111111-1111-4111-8111-111111111111:v1'], after: ['form:11111111-1111-4111-8111-111111111111:v2'] } } });
  },
  'one permit-class write': () => {
    const runs = {
      'run-a': { digest: 'd1', plan: { solution: 's1', entries: [PERMIT(1)] }, journal: settingProof },
      'run-b': { digest: 'd1', plan: { solution: 's1', entries: [PERMIT(2)] }, journal: settingProof },
    };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.send(PERMIT(1)), step.repair(2), step.finish(2)] },
      { name: 'B', run: 'run-b', steps: [step.admit, step.send(PERMIT(2))] },
    ]);
  },
  'two runs sharing a table': () => {
    const runs = {
      'run-a': { digest: 'd1', plan: { solution: 's1', entries: [E.row(1)] } },
      'run-b': { digest: 'd1', plan: { solution: 's2', entries: [E.row(2)] } },
    };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.send(E.row(1)), step.finish()] },
      { name: 'B', run: 'run-b', steps: [step.admit, step.send(E.row(2)), step.finish()] },
    ]);
  },
  'an ordinary run and a publish-all run': () => {
    const runs = {
      'run-b': { digest: 'd1', plan: { solution: 's2', entries: [E.row(2)] } },
      'run-p': { digest: 'd1', plan: { solution: 's3', entries: [PUBLISH_ALL] } },
    };
    return scenario(runs, [
      { name: 'B', run: 'run-b', steps: [step.admit, step.send(E.row(2)), step.finish()] },
      { name: 'P', run: 'run-p', steps: [step.admit, step.send(PUBLISH_ALL), step.finish()] },
      { name: 'P2', run: 'run-p', steps: [step.resume] },
    ]);
  },
  'one run with two stages and a slot': () => {
    const plan = {
      solution: 's1',
      stages: [{ name: 'make', entries: [E.choice('cr0f_color')] }, { name: 'use', entries: [COLORED, E.row(2)] }],
      slots: [{ name: 'color', from: 'choice:cr0f_color', select: { path: "/GlobalOptionSetDefinitions?$filter=Name eq 'cr0f_color'", field: 'MetadataId' }, type: 'guid' }],
    };
    const runs = { 'run-a': { digest: 'd1', plan } };
    const resolve = { name: 'resolve', group: 1, act: async (p) => { p.values = await p.journal.resolveStage('use', { read: (u) => p.http.get(u) }); } };
    const colored = { name: 'send row:1', group: 1, act: (p) => sendEntry(p, COLORED, { ...COLORED.body, cr0f_color: p.values ? p.values.color : '{{slot:color}}' }) };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.send(E.choice('cr0f_color'), 1), resolve, step.send(E.row(2), 1), colored, step.finish(2)] },
    ], { stages: { 'run-a': [['choice:cr0f_color'], ['row:1', 'row:2']] } });
  },
  // A permit whose proof source offers "no effect, read long after the write" (no evidence the request ended), a
  // holder that may withdraw it, and a second process that resumes, settles and withdraws.
  'a permit-class delete, settled or withdrawn': () => {
    const runs = { 'run-a': { digest: 'd1', plan: { solution: 's1', entries: [SOLUTION_DELETE] }, journal: solutionProof } };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.send(SOLUTION_DELETE), step.withdraw(), step.repair(), step.finish()] },
      { name: 'A2', run: 'run-a', steps: [step.resume, step.repair(), step.withdraw(), step.finish()] },
    ]);
  },
  // The delete held in the network (it may land at any later moment): nothing read meanwhile proves it will not, so
  // neither withdrawal nor a settlement may release its scope before it lands or a maker accepts the risk.
  'a permit-class delete held in the network, then settled or withdrawn': () => {
    const runs = { 'run-a': { digest: 'd1', plan: { solution: 's1', entries: [SOLUTION_DELETE] }, journal: solutionProof } };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.faulted(step.send(SOLUTION_DELETE), [{ type: 'late', k: 2 }]), step.withdraw(), step.repair(), step.finish()] },
      { name: 'A2', run: 'run-a', steps: [step.resume, step.repair(), step.withdraw(), step.finish()] },
    ], { fixedFaults: ['late'] });
  },
  // Two faults fixed in one schedule: the publish fails at its own part (the layer may be torn), then the repair's
  // re-publish is refused at its receipt, before its publish part (it never started, and this holder keeps authority, so
  // it returns the entry to begun). The earlier suspicion must survive that later refusal.
  'a failed publish, then a re-publish refused before its publish': () => {
    const runs = { 'run-a': { digest: 'd1', plan: { solution: 's1', entries: [E.save(1), E.publish()] } } };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.send(E.save(1)), step.faulted(step.send(E.publish()), [{ type: 'refuse-last', k: 'publish' }]), step.faulted(step.repair(), [{ type: 'refuse-receipt', k: 'publish' }]), step.finish()] },
      { name: 'A2', run: 'run-a', steps: [step.resume, step.faulted(step.repair(), [{ type: 'refuse-receipt', k: 'publish' }]), step.finish()] },
    ], { fixedFaults: ['refuse-last', 'refuse-receipt'] });
  },
  // A publish of everything that fails at its publish part: the run closes incomplete holding the environment, a
  // maker accepts the risk, and an ordinary run must then be admitted (the environment reopened in the same set).
  'a failed publish of everything, accepted, then an ordinary run': () => {
    const runs = {
      'run-p': { digest: 'd1', plan: { solution: 's3', entries: [PUBLISH_ALL] } },
      'run-b': { digest: 'd1', plan: { solution: 's2', entries: [E.row(2)] } },
    };
    return scenario(runs, [
      { name: 'P', run: 'run-p', steps: [step.admit, step.faulted(step.send(PUBLISH_ALL), [{ type: 'refuse-last', k: 2 }]), step.finish(), step.accept({ entryKey: PUBLISH_ALL.key })] },
      { name: 'B', run: 'run-b', steps: [step.admit, step.send(E.row(2)), step.finish()] },
    ], { fixedFaults: ['refuse-last'], expectDone: ['run-b'], exits: ['finish', 'accept', 'abandon', 'repair'] });
  },
  // A permit whose write is held in the network, and a finish whose listing of permits lags (shows none): the count on
  // the run row, not the listing, decides what the run still owes.
  'an outstanding permit and a listing that misses it': () => {
    const runs = {
      'run-a': { digest: 'd1', plan: { solution: 's1', entries: [PERMIT(1)] }, journal: settingProof },
      'run-b': { digest: 'd1', plan: { solution: 's1', entries: [PERMIT(2)] }, journal: settingProof },
    };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.faulted(step.send(PERMIT(1)), [{ type: 'late', k: 2 }]), step.faulted(step.finish(), [{ type: 'hide-permits' }])] },
      { name: 'B', run: 'run-b', steps: [step.admit, step.send(PERMIT(2)), step.finish()] },
    ], { fixedFaults: ['late', 'hide-permits'] });
  },
  // As above, but the run is abandoned by a maker whose listing lags.
  'an outstanding permit abandoned on a listing that misses it': () => {
    const runs = { 'run-a': { digest: 'd1', plan: { solution: 's1', entries: [PERMIT(1)] }, journal: settingProof } };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.faulted(step.send(PERMIT(1)), [{ type: 'late', k: 2 }]), step.repair(), step.finish()] },
      { name: 'X', run: 'run-a', steps: [step.faulted(step.abandon(), [{ type: 'hide-permits' }])] },
    ], { fixedFaults: ['late', 'hide-permits'] });
  },
  // The stage plan with a second process: the choice is replaced outside the run after the first holder resolved the
  // slot; the second process resumes, must re-read the slot, and must not send the value it no longer names.
  'two stages, a slot, a second process and a changed predecessor': () => {
    const plan = {
      solution: 's1',
      stages: [{ name: 'make', entries: [E.choice('cr0f_color')] }, { name: 'use', entries: [COLORED, E.row(2)] }],
      slots: [{ name: 'color', from: 'choice:cr0f_color', select: { path: "/GlobalOptionSetDefinitions?$filter=Name eq 'cr0f_color'", field: 'MetadataId' }, type: 'guid' }],
    };
    const runs = { 'run-a': { digest: 'd1', plan } };
    const resolve = (group) => ({ name: 'resolve', group, act: async (p) => { p.values = await p.journal.resolveStage('use', { read: (u) => p.http.get(u) }); } });
    const colored = (group) => ({ name: 'send row:1', group, act: (p) => sendEntry(p, COLORED, { ...COLORED.body, cr0f_color: p.values ? p.values.color : '{{slot:color}}' }) });
    // Someone outside the run replaces the choice: same name, a new id. Only after the first holder resolved it.
    const replace = {
      name: 'replace the choice',
      act: async ({ world }) => world.fake.store.custom((api) => {
        const c = api.rows('GlobalOptionSetDefinitions').find((r) => r.Name === 'cr0f_color');
        if (!c) return;
        api.remove('GlobalOptionSetDefinitions', c.id);
        api.create('GlobalOptionSetDefinitions', { MetadataId: id(77), Name: 'cr0f_color' });
      }),
    };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.send(E.choice('cr0f_color')), resolve()] },
      // The replacement comes before the second process resumes: a holder's own resolution stays its to use until a
      // restart; what a restart must do is read the slot again.
      { name: 'A2', run: 'run-a', steps: [replace, step.resume, resolve(), colored(), step.send(E.row(2)), step.finish()] },
    ], {
      stages: { 'run-a': [['choice:cr0f_color'], ['row:1', 'row:2']] },
      check: ({ owner, ev, fake }) => {
        if (owner.entryKey !== 'row:1') return null;
        const c = fake.rows('GlobalOptionSetDefinitions').find((r) => r.Name === 'cr0f_color');
        const now = c ? String(c.MetadataId || c.id).toLowerCase() : null;
        return String(ev.body && ev.body.cr0f_color).toLowerCase() === now ? null : `row:1 carried the slot value ${ev.body && ev.body.cr0f_color}, but its predecessor's row now holds ${now}`;
      },
    });
  },
  // One SDK change set of two members, sent by the SDK as its own $batch; a second process resumes and repairs.
  'a change-set group of two members': () => {
    const runs = { 'run-a': { digest: 'd1', plan: { solution: 's1', entries: [G(E.row(1)), G(E.row(2)), E.row(3)] } } };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.sendGroup([G(E.row(1)), G(E.row(2))]), step.send(E.row(3)), step.finish()] },
      { name: 'A2', run: 'run-a', steps: [step.resume, step.repair(), step.finish()] },
    ]);
  },
  // A permit-class write answered with a status that settles nothing (it ran: 500 or 202 on an applied write).
  'a permit answered 500 after it ran': () => permitAnswered('answer-500'),
  // A running holder accepts the risk of its own outstanding permit, then still has a write to send in the same
  // scopes; another run of the solution wants those scopes. Accepting an obligation must not hand away the scopes a
  // running run still holds for its other entries.
  'a permit accepted by its running holder, then another run': () => {
    const runs = {
      'run-a': { digest: 'd1', plan: { solution: 's1', entries: [PERMIT(1), E.row(1)] }, journal: settingProof },
      'run-b': { digest: 'd1', plan: { solution: 's1', entries: [E.row(2)] } },
    };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.faulted(step.send(PERMIT(1)), [{ type: 'answer-500-unapplied', k: 2 }]), step.accept({ entryKey: PERMIT(1).key, attempt: 1 }), step.send(E.row(1)), step.finish()] },
      { name: 'B', run: 'run-b', steps: [step.admit, step.send(E.row(2)), step.finish()] },
    ], { fixedFaults: ['answer-500-unapplied'], expectDone: ['run-b'] });
  },
  'a permit answered 202': () => permitAnswered('answer-202'),
  // A transactional write answered with an unframed 429 although it ran: uncertain, settled by barrier and read.
  'a write answered with an unframed 429 after it ran': () => {
    const runs = { 'run-a': { digest: 'd1', plan: { solution: 's1', entries: [E.row(1), E.row(2)] } } };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.faulted(step.send(E.row(1)), [{ type: 'unframed-429', k: 1 }]), step.send(E.row(2)), step.repair(), step.finish()] },
      { name: 'A2', run: 'run-a', steps: [step.resume, step.repair(), step.finish()] },
    ], { fixedFaults: ['unframed-429'] });
  },
  // Request-boundary pauses: an operation stopped at one of its requests (before it is sent, at the server holding its
  // row lock, or after it ran with its answer not yet back) while the other process acts — finish against takeover, a
  // barrier while a set is in flight, resume against a holder still inside a send.
  'a holder and a second process, each paused at a request': () => {
    const runs = { 'run-a': { digest: 'd1', plan: { solution: 's1', entries: [E.row(1), E.row(2)] } } };
    return scenario(runs, [
      { name: 'A', run: 'run-a', steps: [step.admit, step.send(E.row(1)), step.send(E.row(2)), step.finish()] },
      { name: 'A2', run: 'run-a', steps: [step.resume, step.repair(), step.finish()] },
    ]);
  },
  // Admission against admission on one coordinator, either paused at any of its requests.
  'two runs sharing a table, each paused at a request': () => PLANS['two runs sharing a table'](),
};

function permitAnswered(type) {
  const runs = {
    'run-a': { digest: 'd1', plan: { solution: 's1', entries: [PERMIT(1)] }, journal: settingProof },
    'run-b': { digest: 'd1', plan: { solution: 's1', entries: [PERMIT(2)] }, journal: settingProof },
  };
  return scenario(runs, [
    { name: 'A', run: 'run-a', steps: [step.admit, step.faulted(step.send(PERMIT(1)), [{ type, k: 2 }]), step.send(PERMIT(1)), step.repair(), step.finish()] },
    { name: 'A2', run: 'run-a', steps: [step.resume, step.repair(), step.finish()] },
    { name: 'B', run: 'run-b', steps: [step.admit, step.send(PERMIT(2)), step.finish()] },
    // A maker who accepts the permit's risk at any moment: of a closed run only (a running run's holder accepts), and
    // never once evidence settled it.
    { name: 'M', run: 'run-a', idle: true, steps: [step.accept({ entryKey: PERMIT(1).key, attempt: 1 })] },
  ], { fixedFaults: [type] });
}

// The bound each plan is explored at: the normal pass, and `MA_EXPLORE=deep`.
const BOUNDS = {
  'two creates and a publish': { small: { faultBudget: 1, kMax: 2, maxSchedules: 400, samples: 150 }, deep: { faultBudget: 2, kMax: 3, maxSchedules: 20000, samples: 4000 } },
  'a run closed with a suspect publish and an unsent draft, then repaired': { small: { faultBudget: 0, maxSchedules: 100 }, deep: { faultBudget: 1, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'a draft saved after a publish that failed after it ran': { small: { faultBudget: 0, maxSchedules: 100 }, deep: { faultBudget: 1, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'a draft saved after its publish, sent in any order': { small: { faultBudget: 0 }, deep: { faultBudget: 1, kMax: 3 } },
  'one permit-class write': { small: { faultBudget: 1, kMax: 2, maxSchedules: 400, samples: 150 }, deep: { faultBudget: 2, kMax: 3, maxSchedules: 20000, samples: 4000 } },
  'two runs sharing a table': { small: { faultBudget: 1, kMax: 2, maxSchedules: 300, samples: 100 }, deep: { faultBudget: 2, kMax: 3, maxSchedules: 20000, samples: 4000 } },
  'an ordinary run and a publish-all run': { small: { faultBudget: 1, kMax: 2, maxSchedules: 400, samples: 150 }, deep: { faultBudget: 2, kMax: 3, maxSchedules: 20000, samples: 4000 } },
  'one run with two stages and a slot': { small: { faultBudget: 0 }, deep: { faultBudget: 1, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'a permit-class delete, settled or withdrawn': { small: { faultBudget: 1, kMax: 2, maxSchedules: 200, samples: 50 }, deep: { faultBudget: 2, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'a permit-class delete held in the network, then settled or withdrawn': { small: { faultBudget: 0, maxSchedules: 200 }, deep: { faultBudget: 1, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'a failed publish, then a re-publish refused before its publish': { small: { faultBudget: 0, maxSchedules: 100 }, deep: { faultBudget: 1, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'a failed publish of everything, accepted, then an ordinary run': { small: { faultBudget: 0, maxSchedules: 100 }, deep: { faultBudget: 1, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'an outstanding permit and a listing that misses it': { small: { faultBudget: 0, maxSchedules: 100 }, deep: { faultBudget: 1, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'an outstanding permit abandoned on a listing that misses it': { small: { faultBudget: 0, maxSchedules: 100 }, deep: { faultBudget: 1, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'two stages, a slot, a second process and a changed predecessor': { small: { faultBudget: 0, maxSchedules: 200 }, deep: { faultBudget: 1, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'a change-set group of two members': { small: { faultBudget: 1, kMax: 2, maxSchedules: 200, samples: 50 }, deep: { faultBudget: 2, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'a permit answered 500 after it ran': { small: { faultBudget: 0, maxSchedules: 100 }, deep: { faultBudget: 1, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'a permit answered 202': { small: { faultBudget: 0, maxSchedules: 100 }, deep: { faultBudget: 1, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'a permit accepted by its running holder, then another run': { small: { faultBudget: 0, maxSchedules: 100 }, deep: { faultBudget: 1, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'a write answered with an unframed 429 after it ran': { small: { faultBudget: 0, maxSchedules: 100 }, deep: { faultBudget: 1, kMax: 3, maxSchedules: 20000, samples: 2000 } },
  'a holder and a second process, each paused at a request': { small: { faultBudget: 0, pauseBudget: 1, kMax: 2, maxSchedules: 300, samples: 50 }, deep: { faultBudget: 1, pauseBudget: 2, kMax: 3, maxSchedules: 20000, samples: 4000 } },
  'two runs sharing a table, each paused at a request': { small: { faultBudget: 0, pauseBudget: 1, kMax: 2, maxSchedules: 300, samples: 50 }, deep: { faultBudget: 1, pauseBudget: 2, kMax: 3, maxSchedules: 20000, samples: 4000 } },
};

const show = (r) => r.failures.map((f) => `  ${f.trace.join(' | ')}\n    ${f.violations.join('\n    ')}`).join('\n');

for (const [name, make] of Object.entries(PLANS)) {
  if (ONLY && !name.includes(ONLY)) continue;
  test(`every explored schedule of ${name} keeps the invariants`, async (t) => {
    const bounds = BOUNDS[name][DEEP ? 'deep' : 'small'];
    const r = await explore(make(), { seed: 7, ...bounds });
    t.diagnostic(describe(name, r));
    assert.equal(r.failed, 0, `${r.failed} schedules broke an invariant; the first ${r.failures.length}:\n${show(r)}`);
  });
}

module.exports = { PLANS, BOUNDS };
