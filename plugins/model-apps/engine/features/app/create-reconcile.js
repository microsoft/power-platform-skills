'use strict';
// The one interpreter of an unnamed create's v4 journal: `fold` turns its lines into the state of the create (or refuses a journal no legal run
// could have written), and `decide` turns that state and what a rerun observed into the single next step. Nothing else classifies an operation:
// the ledger, the recovery executor and the CLI act on what these return. Pure: no Node built-in, no ambient read, no module-level mutable state.
//
// A journal line is one JSON object (the private journal frames, checksums and syncs it). The kinds, each with exactly its fields:
//   {"seq":1,"kind":"open","manifest":{...}}                         the create's own definition, before any write; attempt 1 begins with its
//                                                                    app pending (U): the app may be sent from here on, and is never announced
//   {"seq":2,"kind":"settle","key":"app","disposition":"A"}          its answer: A (+ "facts"), W (+ "refusal"), or N (proved unsent or refused)
//   {"seq":3,"kind":"bind","key":"role","facts":{"roleId":"...","roleRoot":null}}   a server-issued fact, durable before the dispatch that uses it
//   {"seq":4,"kind":"announce","key":"role"}                         the next operation may be sent from here on: it is U until settled
//   {"seq":5,"kind":"outcome","key":"role","disposition":"F","warning":"..."}   an optional operation that wrote nothing: F, L or K (+ "facts" on K)
//   {"seq":6,"kind":"corroborate","key":"app","facts":{}}            a rerun proved an unsettled operation's effect exactly: U becomes A
//   {"seq":7,"kind":"rollback-announce","rollback":"delete"}         the SDK's own rollback of this attempt ("delete" or "batch")
//   {"seq":8,"kind":"rollback-settle","disposition":"A"}             its answer: A (what it removed is implied by its kind), N or U-pending
//   {"seq":9,"kind":"next-attempt","attempt":2}                      a rerun proved the closed attempt absent; the same ids are created again,
//                                                                    the app pending from this line as from the open
//   {"seq":10,"kind":"conflict","key":"sitemap","why":"..."}         the SDK was about to send what this create did not record (its navigation
//                                                                    XML, say): nothing was sent, and nothing may be sent or rolled back after it
// Each kind is read in exactly the shapes its producer writes them, at the step that writes them (the ledger, scripts/host/app-create-ledger.js,
// and the run that writes or carries on the journal, create-resume.js): a line of any other shape is one no run wrote, and the journal is refused.
const K = require('./create-contract.js');
const { Stop, guidOf, describe } = require('./create-canonical.js');
const { PROFILES } = require('./create-sitemap-xml.js');

const LINE_FIELDS = {
  open: ['manifest'], bind: ['key', 'facts'], announce: ['key'], settle: ['key', 'disposition'], outcome: ['key', 'disposition', 'warning'],
  corroborate: ['key', 'facts'], 'rollback-announce': ['rollback'], 'rollback-settle': ['disposition'], 'next-attempt': ['attempt'], conflict: ['key', 'why'],
};
const OPTIONAL_FIELDS = { settle: ['facts', 'refusal', 'warning', 'provenance'], outcome: ['facts'], corroborate: ['provenance'] };
// The facts each operation may bind, and the operations whose dispatch needs them bound first (a PATCH needs its row and the value it held too).
const FACTS = { sitemap: ['etag'], role: ['roleId', 'roleRoot'], setting: ['definitionId', 'rowId', 'method', 'preimage'] };
const NEEDS = { role: ['roleId', 'roleRoot'], setting: ['definitionId', 'method'] };
const PATCH_NEEDS = ['rowId', 'preimage'];
const MANIFEST = {
  service: 'string', app: 'object', sitemap: 'object', views: 'array', pages: 'array', solution: 'object', publish: 'boolean', report: 'object',
};
const APP_FIELDS = { id: 'id', name: 'string', uniqueName: 'string', description: 'string', clientType: 'number', formFactor: 'number', navigationType: 'number', icon: 'id' };

const fail = (seq, why) => { throw new Stop(why, `journal line ${seq}`); };
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const kindOf = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
const nonblank = (v) => typeof v === 'string' && v.trim() !== '';
// An id as every producer writes one: a GUID in lower case, without braces.
const canonical = (v) => {
  try { return typeof v === 'string' && guidOf(v, 'an id') === v; } catch (e) {
    if (e instanceof Stop) return false;
    throw e;
  }
};

function exactFields(value, required, optional, where) {
  if (kindOf(value) !== 'object') throw new Stop(`${describe(value)} is not an object`, where);
  for (const k of required) if (!own(value, k)) throw new Stop(`it has no ${k}`, where);
  for (const k of Object.keys(value)) if (!required.includes(k) && !optional.includes(k)) throw new Stop(`it has an unknown field ${k}`, where);
}

/** A manifest exactly as the create wrote it: every field typed, ids lower case, nothing else. */
function checkManifest(m, where = 'the manifest') {
  exactFields(m, Object.keys(MANIFEST), [], where);
  for (const [k, t] of Object.entries(MANIFEST)) if (kindOf(m[k]) !== t) throw new Stop(`its ${k} is ${describe(m[k])}`, where);
  if (!/^https:\/\/[^/\s]+\/api\/data\/v\d+\.\d+$/.test(m.service)) throw new Stop(`its service root ${m.service} is not a Web API root`, where);
  exactFields(m.app, Object.keys(APP_FIELDS), [], `${where} app`);
  for (const [k, t] of Object.entries(APP_FIELDS)) {
    if (t === 'id') { if (guidOf(m.app[k], `${where} app ${k}`) !== m.app[k]) throw new Stop(`its app ${k} is not lower case`, where); } else if (typeof m.app[k] !== t) throw new Stop(`its app ${k} is ${describe(m.app[k])}`, where);
  }
  exactFields(m.sitemap, ['id', 'uniqueName', 'name', 'profile', 'xml'], [], `${where} sitemap`);
  if (guidOf(m.sitemap.id, `${where} sitemap id`) !== m.sitemap.id || ['uniqueName', 'name', 'xml'].some((k) => typeof m.sitemap[k] !== 'string')) throw new Stop('its sitemap is malformed', where);
  // The navigation XML was made by a profile of engine/features/app/create-sitemap-xml.js; one this tool does not know is never interpreted.
  if (!PROFILES.includes(m.sitemap.profile)) throw new Stop(`its navigation was made by profile ${describe(m.sitemap.profile)}, which this tool does not know`, where);
  for (const v of m.views) if (guidOf(v, `${where} view`) !== v) throw new Stop('a view id is not lower case', where);
  // The pinned views are read once each (host/app-create-node.js readViewPins) and attached once each: a view listed twice is not a create's.
  if (new Set(m.views).size !== m.views.length) throw new Stop('a view is listed twice', where);
  m.pages.forEach((p, i) => {
    exactFields(p, ['id', 'type'], [], `${where} page ${i}`);
    // A system solution takes no add, so its create never read the page table's component type and wrote none; any other create read it once
    // and wrote that one type for every page (host/app-create-ledger.js manifestOf).
    const typed = m.solution.system === true ? p.type === null : Number.isSafeInteger(p.type) && p.type === m.pages[0].type;
    if (guidOf(p.id, `${where} page ${i}`) !== p.id || !typed) throw new Stop(`page ${i} is malformed`, where);
  });
  exactFields(m.solution, ['id', 'uniqueName', 'system'], [], `${where} solution`);
  if (guidOf(m.solution.id, `${where} solution id`) !== m.solution.id || typeof m.solution.uniqueName !== 'string' || typeof m.solution.system !== 'boolean') throw new Stop('its solution is malformed', where);
  // What the create's success prints and the platform cannot give back: the language its titles are in, each page's title, the tables the pages
  // read and the notes on their views.
  exactFields(m.report, ['languageCode', 'titles', 'dataSources', 'pinWarnings'], [], `${where} report`);
  const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  if (!Number.isInteger(m.report.languageCode) || !strings(m.report.titles) || m.report.titles.length !== m.pages.length || !strings(m.report.dataSources) || !strings(m.report.pinWarnings)) {
    throw new Stop('its report facts are malformed', where);
  }
  return m;
}

const freshAttempt = (attempt) => ({ attempt, ops: new Map(), bindings: {}, rollback: null });

/**
 * The state the journal `lines` describe. Refuses a gap in the sequence, an unknown kind or field, a second pending dispatch, an operation out of
 * order or of a disposition its family cannot take, a fact rebound to another value, and an attempt no closed rollback authorized.
 *   { manifest, attempt, ops: Map<key,{disposition,warning?,refusal?,provenance?}>, bindings, pending: key|null, rollback, pageMembers, next: key|null }
 */
function fold(lines) {
  if (!Array.isArray(lines) || !lines.length) throw new Stop('the journal is empty');
  let manifest = null; let order = null; let cur = null; let pending = null; let conflict = null;
  const pageMembers = new Map();
  lines.forEach((line, i) => {
    const seq = i + 1;
    if (kindOf(line) !== 'object' || line.seq !== seq) fail(seq, `its sequence is ${describe(line && line.seq)}`);
    const { kind } = line;
    if (!own(LINE_FIELDS, kind)) fail(seq, `${describe(kind)} is not a journal line kind`);
    exactFields(line, ['seq', 'kind', ...LINE_FIELDS[kind]], OPTIONAL_FIELDS[kind] || [], `journal line ${seq}`);
    if ((kind === 'open') !== (seq === 1)) fail(seq, kind === 'open' ? 'the journal is opened twice' : 'the journal does not open with its manifest');
    // The app of an attempt is pending from the line that begins the attempt: the SDK's app POST is the first write of its push, and a line
    // between the open and that POST could be lost with the process, so a kill before the app is sent leaves it U, never N.
    if (kind === 'open') { manifest = checkManifest(line.manifest); order = K.operationsOf(manifest).map((o) => o.key); cur = freshAttempt(1); pending = 'app'; return; }
    if (conflict) fail(seq, 'a line follows the conflict that ended this create');
    const next = nextOf(order, cur, pageMembers);
    const opKey = line.key;
    if (opKey !== undefined && !order.includes(opKey)) fail(seq, `${describe(opKey)} is not an operation of this create`);
    switch (kind) {
      case 'bind': {
        if (pending || rollingBack(cur)) fail(seq, 'a fact is bound while a dispatch is pending');
        if (opKey !== next) fail(seq, `it binds ${opKey}, but the next operation is ${next}`);
        bindingFits(cur, opKey, line.facts, seq);
        bindFacts(cur, opKey, line.facts, seq);
        return;
      }
      case 'announce': {
        if (pending || rollingBack(cur)) fail(seq, `${opKey} is announced while ${pending || 'a rollback'} is pending`);
        if (opKey !== next) fail(seq, `it announces ${opKey}, but the next operation is ${next}`);
        if (opKey === 'app') fail(seq, 'the app is pending from the line that begins its attempt, and is never announced');
        const b = cur.bindings[opKey] || {};
        const needs = [...(NEEDS[K.familyOf(opKey)] || []), ...(b.method === 'PATCH' ? PATCH_NEEDS : [])];
        for (const f of needs) if (!own(b, f)) fail(seq, `${opKey} is announced before its ${f} was bound`);
        pending = opKey;
        return;
      }
      case 'settle': {
        if (pending !== opKey || (cur.rollback && cur.rollback.disposition !== 'N')) fail(seq, `it settles ${opKey}, which is not pending`);
        settleFits(cur, opKey, line, seq);
        if (own(line, 'facts')) bindFacts(cur, opKey, line.facts, seq);
        record(cur, pageMembers, opKey, { disposition: line.disposition, ...pick(line, ['refusal', 'warning', 'provenance']) });
        pending = null;
        return;
      }
      case 'outcome': {
        if (pending || rollingBack(cur)) fail(seq, 'an outcome is recorded while a dispatch is pending');
        if (opKey !== next) fail(seq, `${opKey} cannot be ${describe(line.disposition)} here`);
        outcomeFits(cur, opKey, line, seq);
        if (own(line, 'facts')) bindFacts(cur, opKey, line.facts, seq);
        record(cur, pageMembers, opKey, { disposition: line.disposition, warning: line.warning });
        return;
      }
      case 'conflict': {
        // Only the navigation is checked as a conflict (create-contract.js authorizeOutgoing marks its XML), and only when it is next.
        if (pending || rollingBack(cur)) fail(seq, 'a conflict is recorded while a dispatch is pending');
        if (opKey !== next || K.familyOf(opKey) !== 'sitemap' || !nonblank(line.why)) fail(seq, `a conflict on ${describe(opKey)} cannot be recorded here`);
        conflict = { key: opKey, why: line.why };
        return;
      }
      case 'corroborate': {
        // Three adoptions write this line (create-resume.js): a pending write's proved effect, with no provenance and the facts the proof
        // established (a setting POST's row, which its write never bound; nothing for any other); a page membership already present at the
        // next operation, as 'observed', with none; and the row of a setting whose POST was acknowledged without naming it, bound with no
        // provenance once a rerun proved it - the setting stays acknowledged, now with its row. Any other provenance or fact is a line no run wrote.
        const p = own(line, 'provenance') ? line.provenance : undefined;
        if (p !== undefined && p !== 'observed') fail(seq, `${describe(p)} is not how a corroboration is made`);
        if (cur.rollback && cur.rollback.disposition !== 'N') fail(seq, 'it corroborates inside a rollback');
        const b = cur.bindings[opKey] || {};
        const keyed = K.familyOf(opKey) === 'setting' && b.method === 'POST' && !own(b, 'rowId');
        const facts = (keys) => {
          exactFields(line.facts, keys, [], `journal line ${seq} facts`);
          if (keys.length && !canonical(line.facts.rowId)) fail(seq, 'the row it binds is not an id');
        };
        if (p === 'observed') {
          if (pending === opKey || K.familyOf(opKey) !== 'member/page' || opKey !== next) fail(seq, `${opKey} cannot be corroborated as observed here`);
          facts([]);
        } else if (pending === opKey) {
          facts(keyed ? ['rowId'] : []);
        } else {
          if (!keyed || (cur.ops.get(opKey) || {}).disposition !== 'A') fail(seq, `it corroborates ${opKey}, which is not pending`);
          facts(['rowId']);
          bindFacts(cur, opKey, line.facts, seq);
          return;
        }
        bindFacts(cur, opKey, line.facts, seq);
        record(cur, pageMembers, opKey, { disposition: 'A', provenance: p || 'corroborated' });
        if (pending === opKey) pending = null;
        return;
      }
      case 'rollback-announce': {
        if (cur.rollback && cur.rollback.disposition !== 'N') fail(seq, 'a second rollback of this attempt');
        if (cur.rollback) fail(seq, 'a refused rollback does not authorize another');
        const around = line.rollback === 'delete' ? 'sitemap' : line.rollback === 'batch' ? 'attach' : null;
        if (!around) fail(seq, `${describe(line.rollback)} is not a rollback the SDK sends`);
        // The change set's second DELETE carries the navigation's ETag (create-contract.js authorizeRollback): none is sent without it bound.
        if (around === 'attach' && !own(cur.bindings.sitemap || {}, 'etag')) fail(seq, 'a change set is rolled back with no ETag of the navigation bound');
        const entry = cur.ops.get(around) || {};
        const state = pending === around ? 'U' : entry.disposition;
        if (state !== 'U' && state !== 'N') fail(seq, `the SDK rolls back around a failed ${around}, which is ${state || 'not reached'}`);
        // A write proved never sent ended the run there (create-resume.js settleLine halts): only a refused one is rolled back around.
        if (state === 'N' && entry.provenance !== 'refused') fail(seq, `the ${around} was proved never sent, and the run ended there`);
        if (pending && pending !== around) fail(seq, `${pending} is pending outside the rollback`);
        cur.rollback = { kind: line.rollback, around, frozen: pending, disposition: 'U' };
        return;
      }
      case 'rollback-settle': {
        if (!cur.rollback || cur.rollback.disposition !== 'U') fail(seq, 'no rollback is pending');
        if (!['A', 'N'].includes(line.disposition)) fail(seq, `a rollback cannot settle as ${describe(line.disposition)}`);
        cur.rollback.disposition = line.disposition;
        if (line.disposition === 'A') cur.rollback.unresolved = unresolvedAfter(cur, pending);
        return;
      }
      case 'next-attempt': {
        if (!cur.rollback || cur.rollback.disposition !== 'A' || cur.rollback.unresolved.length) fail(seq, 'a new attempt begins without a rollback that closed this one');
        if (line.attempt !== cur.attempt + 1) fail(seq, `attempt ${describe(line.attempt)} does not follow attempt ${cur.attempt}`);
        cur = freshAttempt(line.attempt); pending = 'app';
        return;
      }
      default: fail(seq, `${kind} is not handled`);
    }
  });
  return { manifest, order, attempt: cur.attempt, ops: cur.ops, bindings: cur.bindings, pending, rollback: cur.rollback, pageMembers, conflict, next: nextOf(order, cur, pageMembers) };
}

const pick = (o, ks) => Object.fromEntries(ks.filter((k) => own(o, k)).map((k) => [k, o[k]]));
// An operation proved unsent or refused (N) wrote nothing, so it is still the one to send: `decide` resumes from it, and the resend announces
// it again. Only an operation that settled otherwise is done.
function nextOf(order, cur, pageMembers) {
  const done = (k) => { const e = K.familyOf(k) === 'member/page' ? pageMembers.get(k) : cur.ops.get(k); return Boolean(e) && e.disposition !== 'N'; };
  return order.find((k) => !done(k)) || null;
}
// A rollback the platform refused (N) removed nothing and leaves the attempt as it was, so a rerun may carry the attempt on past it.
const rollingBack = (cur) => Boolean(cur.rollback) && cur.rollback.disposition !== 'N';
// Page memberships are of the solution, not of the attempt: they survive a rollback and are never sent again, because a rollback removes only what the attempt created.
function record(cur, pageMembers, key, entry) {
  if (K.familyOf(key) === 'member/page') pageMembers.set(key, entry); else cur.ops.set(key, entry);
}
function bindFacts(cur, key, facts, seq) {
  if (kindOf(facts) !== 'object') fail(seq, `its facts are ${describe(facts)}`);
  const allowed = FACTS[K.familyOf(key)] || [];
  const b = cur.bindings[key] || (cur.bindings[key] = {});
  for (const [f, v] of Object.entries(facts)) {
    if (!allowed.includes(f)) fail(seq, `${f} is not a fact ${key} binds`);
    // A role's root is the one fact bound as null: a role with no root role (bindingFits).
    if (v === undefined || (v === null && !(K.familyOf(key) === 'role' && f === 'roleRoot'))) fail(seq, `${f} is bound to no value`);
    if (own(b, f) && JSON.stringify(b[f]) !== JSON.stringify(v)) fail(seq, `${key}'s ${f} is rebound from ${describe(b[f])} to ${describe(v)}`);
    b[f] = v;
  }
}
// The bindings the SDK's lookups make (create-resume.js lookupLine), each once and in its order: the role found, with its root role, null for a
// role with none (always written, so a missing root is never a rootless role); the setting's definition; then how the setting is written - a
// POST, or a PATCH of the app's row, with the value that row held. Nothing else is ever bound by a line of its own.
function bindingFits(cur, key, facts, seq) {
  const b = cur.bindings[key] || {};
  const where = `journal line ${seq} facts`;
  const family = K.familyOf(key);
  if (family === 'role' && !own(b, 'roleId')) {
    exactFields(facts, ['roleId', 'roleRoot'], [], where);
    if (!canonical(facts.roleId) || !(facts.roleRoot === null || canonical(facts.roleRoot))) fail(seq, 'the role bound is not a role id with its root role id, or null');
  } else if (family === 'setting' && !own(b, 'definitionId')) {
    exactFields(facts, ['definitionId'], [], where);
    if (!canonical(facts.definitionId)) fail(seq, 'the setting definition bound is not an id');
  } else if (family === 'setting' && !own(b, 'method')) {
    const post = kindOf(facts) === 'object' && facts.method === 'POST';
    exactFields(facts, post ? ['method'] : ['rowId', 'method', 'preimage'], [], where);
    // A row already holding the value is K (an outcome), so a PATCH is bound only for a row holding another text.
    if (!post && (facts.method !== 'PATCH' || !canonical(facts.rowId) || typeof facts.preimage !== 'string' || facts.preimage === K.SETTING_VALUE)) {
      fail(seq, 'the setting is bound to neither a POST nor a PATCH of a row with the text it held');
    }
  } else {
    fail(seq, `${key} binds nothing at this step`);
  }
}
// A settlement exactly as create-resume.js settleLine writes it: A with the facts its answer named (the navigation's ETag; the setting's row, the
// bound one on a PATCH) or none; W, an optional write's refusal, with the refusal's code and message and the SDK's warning made of that message;
// N with how the write was proved to write nothing - refused (a required write: an optional write's refusal is W) or proved never sent.
function settleFits(cur, key, line, seq) {
  const d = line.disposition;
  const family = K.familyOf(key);
  const has = (f) => own(line, f);
  const bad = (why) => fail(seq, `${key} cannot settle as ${describe(d)}: ${why}`);
  if (!['A', 'W', 'N'].includes(d) || !K.mayBe(key, d)) bad('it never settles so');
  if (d === 'A') {
    if (has('refusal') || has('warning') || has('provenance')) bad('an acknowledgement carries only the facts its answer named');
    if (!has('facts')) return;
    const f = line.facts;
    const where = `journal line ${seq} facts`;
    if (family === 'sitemap') {
      exactFields(f, ['etag'], [], where);
      if (typeof f.etag !== 'string' || !/^W\/"\d+"$/.test(f.etag)) bad(`${describe(f.etag)} is not an ETag the platform issues`);
    } else if (family === 'setting') {
      exactFields(f, ['rowId'], [], where);
      if (!canonical(f.rowId)) bad('the row its answer named is not an id');
    } else {
      bad('its answer names no fact');
    }
    return;
  }
  if (d === 'W') {
    if (has('facts') || has('provenance') || !has('refusal')) bad('a refusal carries its refusal and the SDK\'s warning, nothing else');
    const r = line.refusal;
    exactFields(r, ['code', 'message'], [], `journal line ${seq} refusal`);
    if (!nonblank(r.code) || !nonblank(r.message) || line.warning !== K.warningOf(key, r.message)) bad('its refusal or warning is not the one the platform and the SDK gave');
    return;
  }
  if (has('facts') || has('refusal') || has('warning')) bad('a write that wrote nothing carries only how that was proved');
  const p = line.provenance;
  if (!(p === 'unsent' || (p === 'refused' && !K.OPTIONAL.has(family)))) bad(`${describe(p)} is not how it was proved to write nothing`);
}
// An optional operation's lookup that wrote nothing (create-resume.js lookupLine), at the step that made it: F, the SDK's words for no role or
// no definition found, before either is bound; L, its words for a lookup that failed, before the role, or before the setting's method; K, the
// app's row already holding the value, after the definition and before the method, binding that row and warning of nothing.
function outcomeFits(cur, key, line, seq) {
  const d = line.disposition;
  const b = cur.bindings[key] || {};
  const role = K.familyOf(key) === 'role';
  const bad = (why) => fail(seq, `${key} cannot be ${describe(d)} here: ${why}`);
  if (!['F', 'L', 'K'].includes(d) || !K.mayBe(key, d)) bad('it never ends so');
  if (d === 'K') {
    if (line.warning !== null) bad('K carries no warning');
    if (!own(b, 'definitionId') || own(b, 'method')) bad('its row is read only after the definition and before the method');
    if (!own(line, 'facts')) bad('it binds the row that holds the value');
    exactFields(line.facts, ['rowId'], [], `journal line ${seq} facts`);
    if (!canonical(line.facts.rowId)) bad('the row it binds is not an id');
    return;
  }
  if (own(line, 'facts')) bad('only K binds facts');
  const before = role ? 'roleId' : d === 'F' ? 'definitionId' : 'method';
  if (own(b, before)) bad(`its lookup is made before the ${before} is bound`);
  const words = d === 'F' ? line.warning === (role ? K.ROLE_ABSENT : K.SETTING_ABSENT) : K.isWarningOf(key, line.warning);
  if (!words) bad('its warning is not the SDK\'s');
}
// The effects of the attempt a validated rollback did not prove removed. The DELETE removes the app (and with it anything attached to the app);
// the change set removes the app and the navigation. A navigation whose create was never proved refused survives a DELETE of the app.
function unresolvedAfter(cur, pending) {
  const removed = cur.rollback.kind === 'batch' ? ['app', 'sitemap'] : ['app'];
  const left = [];
  for (const key of ['app', 'sitemap', 'attach']) {
    const d = pending === key ? 'U' : (cur.ops.get(key) || {}).disposition;
    if (!d || d === 'N') continue;
    if (removed.includes(key) || key === 'attach') continue;
    left.push(key);
  }
  return left;
}

// ---- decide ---------------------------------------------------------------------------------------------------------------------------
/**
 * The single next step for the state `s`, given what the rerun observed of each operation (`obs[key]`, produced by the observer from the
 * descriptor's declared reads; `obs.app` / `obs.sitemap` are also the absence checks of a closed attempt):
 *   { state: 'equal', facts? }     the effect is there, exactly as this create made it (facts: a server-issued fact the read established)
 *   { state: 'absent' }            a complete read proves it is not there
 *   { state: 'preimage' }          (setting PATCH) the bound row still holds the value it held before
 *   { state: 'hidden' }            (draft role) the platform does not show a draft's association
 *   { state: 'stop', why }         unreadable, contradictory, foreign or non-equivalent evidence
 * `obs.app.layer` ('draft' | 'published') is the layer the app row read corroborated: a role read as hidden is taken for absent - or, after
 * an acknowledgement, for present - only on an app that read as a draft. `obs.solution` is the target solution read again: a next attempt and
 * a resume both need it there, as the create found it; a retire sends nothing and does not consult it.
 * Returns one of:
 *   { action: 'stop', key, why, adopt? }                     report APP_CREATE_UNRESOLVED; write nothing but the setting row it proved (adopt)
 *   { action: 'next-attempt', attempt }                      write the next-attempt line, then create the same ids again from the app
 *   { action: 'resume', from, adopt: [{key, facts}], warnings }   write the adoptions, then send forward from `from`
 *   { action: 'retire', adopt, warnings }                    write the adoptions, then remove the journal
 */
function decide(s, obs) {
  // The setting row this rerun proved for a setting POST whose record names no row yet (acknowledged without its key, or sent and not
  // answered). A later operation that stops the rerun does not undo that proof: the row is handed back with the stop and bound before the rerun
  // reports, so the next rerun holds the same row to it and never adopts one put in its place.
  const durable = [];
  const stop = (key, why) => ({ action: 'stop', key, why, ...(durable.length ? { adopt: [...durable] } : {}) });
  const seen = (key) => obs[key] || { state: 'stop', why: 'it was not observed' };
  // Every attempt adds to the solution the create found, system solutions included (their id is as fixed as any other's), so nothing is sent
  // again - a next attempt or a resume - until a read proved it there under the same id, unmanaged (the observer compares them).
  const solutionHeld = () => {
    const sol = seen('solution');
    return sol.state === 'equal' ? null : stop('solution', sol.why || `the solution is ${sol.state}`);
  };
  if (s.conflict) return stop(s.conflict.key, s.conflict.why);
  if (s.rollback && s.rollback.disposition === 'U') return stop('rollback', 'the SDK\'s rollback was sent and its outcome is not proved');
  if (s.rollback && s.rollback.disposition === 'A') {
    if (s.rollback.unresolved.length) return stop(s.rollback.unresolved[0], 'the rollback did not prove it removed');
    for (const key of ['app', 'sitemap']) if (seen(key).state !== 'absent') return stop(key, `the rolled-back ${key} is not proved absent`);
    return solutionHeld() || { action: 'next-attempt', attempt: s.attempt + 1 };
  }
  const dispositionOf = (key) => {
    const entry = K.familyOf(key) === 'member/page' ? s.pageMembers.get(key) : s.ops.get(key);
    return s.pending === key ? 'U' : entry ? entry.disposition : 'N';
  };
  // Decided before the walk below, which returns at the first key that stops: the observer reads the setting even when an earlier read (the
  // navigation, the attachment, the role) fails, and a stop there must not drop the row proved here. Only a reached POST that names no row yet,
  // on an app read as this create's, is bound so; a PATCH names its row already, and K / F / L / W / N wrote no row of this create's.
  const setting = seen('setting'); const settingBinding = s.bindings.setting || {};
  const reached = s.order.slice(0, s.order.indexOf('setting')).every((key) => dispositionOf(key) !== 'N');
  if ((obs.app || {}).state === 'equal' && reached && ['A', 'U'].includes(dispositionOf('setting'))
    && own(settingBinding, 'definitionId') && settingBinding.method === 'POST'
    && !own(settingBinding, 'rowId') && setting.state === 'equal' && setting.facts && setting.facts.rowId) {
    durable.push({ key: 'setting', facts: { rowId: setting.facts.rowId } });
  }
  const adopt = []; const warnings = [];
  // The draft exception keys on the layer the rerun READ, never on whether the create meant to publish: a create killed before its publish
  // leaves a draft whatever it asked for, and a publish another hand made shows the association.
  const draft = (obs.app || {}).layer === 'draft';
  const hidden = (key, o) => key === 'role' && o.state === 'hidden';
  let from = null;
  for (const key of s.order) {
    const isPage = K.familyOf(key) === 'member/page';
    const entry = (isPage ? s.pageMembers.get(key) : s.ops.get(key)) || null;
    const d = dispositionOf(key);
    const o = seen(key);
    if (o.state === 'stop') return stop(key, o.why);
    if (from) {
      // Past the resume point nothing was sent: each effect must be proved absent, except a page membership already present, which belongs to the solution.
      if (d !== 'N') return stop(key, `${key} is ${d} after an operation never sent`);
      if (o.state === 'absent' || (hidden(key, o) && draft)) continue;
      if (isPage && o.state === 'equal') { adopt.push({ key, facts: {}, provenance: 'observed' }); continue; }
      // A header setting row is no exception, even one at an earlier value: this create looks for the row only when it comes to its setting, so
      // the record here binds none, and nothing tells a row the platform made with the app from one another hand made. The tests' environment
      // makes such a row only when a test asks for it, and whether the platform makes one with an app is not something they show; if it does,
      // the cost of this stop is a create the user finishes by hand, and the cost of going on would be a write over somebody's setting.
      return stop(key, `${key} is already there though it was never sent`);
    }
    switch (d) {
      case 'A':
        // A setting POST acknowledged without naming its row: the row the rerun proved is the one it wrote, and it is bound now.
        if (key === 'setting' && o.state === 'equal' && o.facts && o.facts.rowId) {
          adopt.push({ key, facts: { rowId: o.facts.rowId } });
          continue;
        }
        if (o.state === 'equal' || (hidden(key, o) && draft)) continue;
        return stop(key, `the acknowledged ${key} is ${o.state}`);
      case 'U':
        if (o.state === 'equal') {
          adopt.push({ key, facts: o.facts || {} });
          continue;
        }
        if (hidden(key, o)) return stop(key, 'a draft\'s association cannot be seen, so the uncertain role write is not proved');
        return stop(key, `the ${key} write was sent and its effect is ${o.state}`);
      case 'W': {
        const patch = key === 'setting' && (s.bindings.setting || {}).method === 'PATCH';
        if (o.state === (patch ? 'preimage' : 'absent') || (hidden(key, o) && draft)) { warnings.push(entry.warning); continue; }
        return stop(key, `the refused ${key} has an effect (${o.state})`);
      }
      case 'F': case 'L': {
        const patch = key === 'setting' && (s.bindings.setting || {}).method === 'PATCH';
        if (o.state === 'absent' || (patch && o.state === 'preimage') || (hidden(key, o) && draft)) { warnings.push(entry.warning); continue; }
        return stop(key, `the ${key} the SDK did not apply has an effect (${o.state})`);
      }
      case 'K':
        if (o.state === 'equal') continue;
        return stop(key, `the setting that held its value is ${o.state}`);
      case 'N':
        if (isPage && o.state === 'equal') { adopt.push({ key, facts: {}, provenance: 'observed' }); continue; }
        if (o.state !== 'absent' && !(key === 'setting' && o.state === 'preimage') && !(hidden(key, o) && draft)) return stop(key, `${key} was never sent but is ${o.state}`);
        from = key;
        continue;
      default: return stop(key, `${d} is not a disposition`);
    }
  }
  if (!from) return { action: 'retire', adopt, warnings };
  return solutionHeld() || { action: 'resume', from, adopt, warnings };
}

module.exports = { fold, decide, checkManifest, LINE_FIELDS, FACTS };
