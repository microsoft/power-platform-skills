'use strict';
// The stages of one run under one approval: a later stage's requests carry slots that are filled from values read,
// under the run's authority, after their predecessor entry is done; each value is stored with its provenance on the
// run row. The closure state is the run journal's, passed in as accessors.

const { canonicalJson } = require('../contract/canonical.js');
const { CODES, runError } = require('./run-plan.js');
const { kindOf } = require('./request-kinds.js');
const I = require('./intent.js');

function createStageResolver({ rows, runId, guarded, requireLease, phaseOf, rebuild, readRun, plan, setPlan, intents, lease, verified }) {
/**
 * Resolve a stage's slots under authority: every predecessor entry done, each value read by its declared selector
 * (exactly one value of the declared type), stored with its provenance on the run row behind the guard. A value
 * already stored is read again and must be the same. The concrete requests of the stage are then fixed, and must
 * stay inside the scopes the run was admitted with.
 */
async function resolveStage(name, { read }) {
  requireLease();
  const stage = plan().stages.find((s) => s.name === name);
  if (!stage) throw runError(CODES.RUN_STAGE_INVALID, `run ${runId} has no stage ${name}`);
  const ok = (k) => phaseOf(k) === 'done';
  if (stage.after) {
    const waiting = intents().filter((x) => x.stage === stage.after && !ok(x.key)).map((x) => x.key);
    if (waiting.length) throw runError(CODES.RUN_STAGE_WAITING, `stage ${name} follows ${stage.after}, whose entries ${waiting.join(', ')} are not done`, { waiting });
  }
  const needed = new Set(intents().filter((x) => x.stage === name && x.slots).flatMap((x) => x.slots));
  const values = { ...plan().resolved };
  let changed = false;
  for (const s of plan().slots.filter((d) => needed.has(d.name))) {
    if (!ok(s.from)) throw runError(CODES.RUN_STAGE_WAITING, `slot ${s.name} is read after ${s.from} is done`, { waiting: [s.from] });
    const res = await read(`${rows.apiUrl}${I.fillSlots(s.select.path, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.value])))}`);
    const b = res && res.status === 200 ? res.body : null;
    const many = b && Array.isArray(b.value) ? b.value : null;
    if (!b || (many && (many.length !== 1 || b['@odata.nextLink']))) throw runError(CODES.RUN_SLOT_UNREADABLE, `slot ${s.name}: its selector did not answer exactly one row (${res ? res.status : 'no answer'}${many ? `, ${many.length} rows` : ''})`, { slot: s.name });
    const v = (many ? many[0] : b)[s.select.field];
    const typed = s.type === 'int' ? Number.isInteger(v) : s.type === 'guid' ? /^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i.test(String(v)) : typeof v === 'string' && v.length > 0;
    if (!typed) throw runError(CODES.RUN_SLOT_UNREADABLE, `slot ${s.name}: ${JSON.stringify(v)} is not a ${s.type}`, { slot: s.name });
    if (values[s.name]) {
      if (values[s.name].value !== v) throw runError(CODES.RUN_SLOT_CHANGED, `slot ${s.name} was ${values[s.name].value} and now reads ${v}; the plan's approval does not cover the change`, { slot: s.name, was: values[s.name].value, now: v });
      continue;
    }
    values[s.name] = { value: v, from: s.from, select: s.select, at: `g${lease().gen}.s${lease().seq}` };
    changed = true;
  }
  const filled = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.value]));
  for (const x of intents().filter((i) => i.stage === name && i.slots)) {
    let scopes;
    try { scopes = I.scopesOf({ request: I.fillSlots(x.request, filled) }, kindOf(x.kind), plan().solution, x.template.body === null ? undefined : I.fillSlots(x.template.body, filled)); } catch (e) { scopes = null; }
    if (!scopes || scopes.some((s) => !x.scopes.includes(s))) throw runError(CODES.RUN_SLOT_SCOPE, `entry ${x.key} with its slots filled reaches outside the scopes it was admitted with`, { entryKey: x.key });
  }
  if (changed) {
    const next = { ...plan(), resolved: values };
    const want = canonicalJson(values);
    await guarded([], next, { probe: async () => canonicalJson((await readRun()).body.resolved || {}) === want });
    setPlan(next);
  }
  for (const name of needed) verified.add(name);
  rebuild();
  return filled;
}

  return resolveStage;
}

module.exports = { createStageResolver };
