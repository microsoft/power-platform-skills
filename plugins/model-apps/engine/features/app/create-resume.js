'use strict';
const odataGuid = (value) => require('../../contract/odata-guid.js').odataGuid(value);
// What an unnamed `apps.js create` does with its journal, shared by the run that writes it and the rerun that finishes it: the account of an
// answer the client boundary saw, the SDK's three optional lookups (the System Administrator role, the header setting's definition, the app's
// existing row of it) as journal lines, the success a finished create prints, and the rerun's executor - fold, observe, decide, then the
// remaining operations sent from the recorded manifest (create-contract.js buildRecoveryRequest), each announced, sent once and settled exactly
// as the first run's ledger (scripts/host/app-create-ledger.js) settles the SDK's. Nothing here classifies an operation: create-reconcile.js
// does, and every line is folded before it is written.
//
// Pure: no Node built-in, no ambient read, no module-level mutable state. The executor's ports are the journal's `append(payload)` (throws when
// the line could not be written whole and flushed), `read(path)` (create-observe.js) and `send(request)` (the client's own call, sent once).
const K = require('./create-contract.js');
const C = require('./create-canonical.js');
const { fold, decide } = require('./create-reconcile.js');
const { observe } = require('./create-observe.js');
const { appDefinition } = require('./app-create.js');
const { writeNotDispatched, createNotDispatched, isServiceProtectionRefusal } = require('../../transport/answer-evidence.js');

// The send history and the Retry-After the host's client puts on a failure's body (or on a raw answer), non-enumerable
// (engine/transport/http-client.js HTTP_SEND_HISTORY / HTTP_RETRY_AFTER):
//   body[Symbol.for('power-platform-skills.http-send-history')] = { sends: 1, earlierAmbiguous: false }
//   body[Symbol.for('power-platform-skills.http-retry-after')] = { askedMs: 5000, notBefore: <ms> }
const SEND_HISTORY = Symbol.for('power-platform-skills.http-send-history');
const RETRY_AFTER = Symbol.for('power-platform-skills.http-retry-after');

const notSent = (e) => Boolean(e) && (writeNotDispatched(e) || writeNotDispatched(e.cause) || createNotDispatched(e) || createNotDispatched(e.cause));
const textOfBody = (body) => (body === undefined || body === null ? '' : typeof body === 'string' ? body : JSON.stringify(body));
const markOf = (answer, symbol) => {
  const holders = [answer && answer.body, answer];
  for (const h of holders) if (h && typeof h === 'object' && h[symbol] && typeof h[symbol] === 'object') return h[symbol];
  return null;
};

/**
 * The account create-contract.js settleAnswer takes of one write: the client's answer `{ status, headers, body }` (a failure is answered, not
 * thrown, by the host's client), or the Error it threw - proved never dispatched (`notSent`), or lost.
 */
function accountOf(answer, error) {
  if (error !== undefined) return notSent(error) ? { notSent: true } : { lost: true };
  if (!answer || typeof answer !== 'object') return { lost: true };
  const history = markOf(answer, SEND_HISTORY) || {};
  const retry = markOf(answer, RETRY_AFTER) || {};
  return {
    status: answer.status, headers: answer.headers || {}, body: textOfBody(answer.body),
    sends: history.sends, earlierAmbiguous: history.earlierAmbiguous, askedMs: retry.askedMs,
    serviceProtection: answer.status === 429 && isServiceProtectionRefusal({ statusCode: 429, body: answer.body }),
  };
}

// The SDK's words for an optional write it could not make (create-contract.js, which the fold reads them back with).
const { ROLE_ABSENT, SETTING_ABSENT, warningOf } = K;

// The SDK's lookups, as it spells them below the service root (the read of the existing row may come through RetrieveUnpublishedMultiple):
//   GET /roles?$select=roleid%2C_parentrootroleid_value&$filter=_roletemplateid_value%20eq%20<template>
//   GET /settingdefinitions?$select=settingdefinitionid%2Cuniquename%2Cdisplayname&$filter=uniquename%20eq%20'HeaderAndNavigationRefresh'
//   GET /appsettings?$select=appsettingid%2Cvalue&$filter=_parentappmoduleid_value%20eq%20<app>%20and%20_settingdefinitionid_value%20eq%20<def>
const LOOKUP_PATHS = {
  role: () => `/roles?$select=roleid%2C_parentrootroleid_value&$filter=_roletemplateid_value%20eq%20${K.ROLE_TEMPLATE}`,
  definition: () => `/settingdefinitions?$select=settingdefinitionid%2Cuniquename%2Cdisplayname&$filter=uniquename%20eq%20'${K.SETTING_NAME}'`,
  existing: (m, b) => `/appsettings/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appsettingid%2Cvalue&$filter=_parentappmoduleid_value%20eq%20${odataGuid(m.app.id)}%20and%20_settingdefinitionid_value%20eq%20${odataGuid(b.definitionId)}`,
};

/** The lookup the next operation of `s` still needs, or null: 'role', 'definition' or 'existing'. */
function lookupNeeded(s) {
  if (s.pending || s.conflict || (s.rollback && s.rollback.disposition !== 'N')) return null;
  const b = s.bindings[s.next] || {};
  if (s.next === 'role') return b.roleId ? null : 'role';
  if (s.next === 'setting') return !b.definitionId ? 'definition' : !b.method ? 'existing' : null;
  return null;
}

/** Whether the SDK's GET of `url` is the lookup `kind` of the create `s` (the decoded address, any case of its ids). */
function isLookup(s, kind, url) {
  let text;
  try { text = decodeURIComponent(String(url)).toLowerCase(); } catch { return false; }
  if (kind === 'role') return /\/roles\?\$select=roleid,_parentrootroleid_value&/.test(text) && text.includes(K.ROLE_TEMPLATE);
  if (kind === 'definition') return /\/settingdefinitions\?\$select=settingdefinitionid,/.test(text) && text.includes(`'${K.SETTING_NAME.toLowerCase()}'`);
  const b = s.bindings.setting || {};
  return /\/appsettings(\/microsoft\.dynamics\.crm\.retrieveunpublishedmultiple\(\))?\?\$select=appsettingid,value&/.test(text)
    && text.includes(s.manifest.app.id) && text.includes(String(b.definitionId));
}

/**
 * The journal line a lookup's answer makes, as the SDK decides on it: `{ line }`, or `{ stop }` for an answer the SDK's choice cannot be told
 * from. `read` is `{ rows }` (a complete 200 collection) or `{ failed: why }`:
 *   role        failed -> outcome L (the SDK warns); no row -> outcome F; else bind the row whose roleid is its own root, else the first
 *   definition  failed -> outcome L; none -> outcome F; one -> bind it; two -> stop
 *   existing    failed -> outcome L; none -> bind POST; one holding "2" -> outcome K; one holding another value -> bind it for a PATCH; two -> stop
 */
function lookupLine(s, kind, read) {
  const key = s.next;
  if (read.failed !== undefined) return { line: { kind: 'outcome', key, disposition: 'L', warning: warningOf(key, read.failed) } };
  const { rows } = read;
  try {
    if (kind === 'role') {
      if (!rows.length) return { line: { kind: 'outcome', key, disposition: 'F', warning: ROLE_ABSENT } };
      const found = rows.map((r) => ({ id: C.guidOf(r.roleid, 'a System Administrator role'),
        root: r._parentrootroleid_value === null || r._parentrootroleid_value === undefined ? null : C.guidOf(r._parentrootroleid_value, 'its root role') }));
      const pick = found.find((r) => r.id === r.root) || found[0];
      // The root is always written, null for a role with none: a record whose root is missing is then never a rootless role, and a role that
      // has a root by the rerun is told from one that had none when the create bound it (create-observe.js compares them).
      return { line: { kind: 'bind', key, facts: { roleId: pick.id, roleRoot: pick.root } } };
    }
    if (kind === 'definition') {
      if (!rows.length) return { line: { kind: 'outcome', key, disposition: 'F', warning: SETTING_ABSENT } };
      if (rows.length > 1) return { stop: 'the header setting is defined twice' };
      // The filter asks for the setting by name, and the name is selected: the row is the setting's only when it says so (a missing, other or
      // malformed name is not evidence of this definition).
      if (rows[0] === null || typeof rows[0] !== 'object' || rows[0].uniquename !== K.SETTING_NAME) return { stop: `the definition answered is named ${C.describe(rows[0] && rows[0].uniquename)}, not ${K.SETTING_NAME}` };
      return { line: { kind: 'bind', key, facts: { definitionId: C.guidOf(rows[0].settingdefinitionid, 'the setting definition') } } };
    }
    if (!rows.length) return { line: { kind: 'bind', key, facts: { method: 'POST' } } };
    if (rows.length > 1) return { stop: 'the app holds the header setting twice' };
    const rowId = C.guidOf(rows[0].appsettingid, 'the app\'s header setting');
    if (rows[0].value === K.SETTING_VALUE) return { line: { kind: 'outcome', key, disposition: 'K', warning: null, facts: { rowId } } };
    if (typeof rows[0].value !== 'string') return { stop: `the app's header setting holds ${C.describe(rows[0].value)}` };
    return { line: { kind: 'bind', key, facts: { rowId, method: 'PATCH', preimage: rows[0].value } } };
  } catch (e) {
    if (e instanceof C.Stop) return { stop: e.message };
    throw e;
  }
}

/**
 * A lookup's answer as lookupLine reads it: the rows of a complete 200 collection, or why it failed (as the SDK words a failed read: its status).
 * Only a refusal is a failure the SDK warns of; a success that is not a complete collection (another 2xx, a body that is not one) or an answer
 * with no status is not a read of the lookup at all, and stops: the SDK's choice cannot be told from it.
 */
function lookupRead(answer, error) {
  if (error !== undefined) return { failed: String((error && error.message) || error) };
  if (!answer || typeof answer !== 'object' || !Number.isInteger(answer.status)) return { stop: 'the lookup has no answer with a status' };
  if (answer.status >= 200 && answer.status <= 299 && answer.status !== 200) return { stop: `the lookup answered HTTP ${answer.status} with no collection` };
  if (answer.status !== 200) return { failed: `HTTP ${answer.status}` };
  let body = answer.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return { stop: 'the lookup\'s answer is not JSON' }; } }
  try { return { rows: C.collectionOf(body, 'the lookup') }; } catch (e) {
    if (e instanceof C.Stop) return { stop: e.message };
    throw e;
  }
}

/**
 * The line a forward write's settlement makes: { line, warning?, refused?, halt? } - or { halt } alone when the answer proves nothing (U: no
 * line). A write proved never sent, optional or not, ends the run with its record: the rerun sends it, once, from what the record bound.
 */
function settleLine(m, key, b, account) {
  const r = K.settleAnswer(m, key, b, account);
  if (r.disposition === 'A') return { line: { kind: 'settle', key, disposition: 'A', ...(Object.keys(r.facts).length ? { facts: r.facts } : {}) } };
  if (r.disposition === 'W') {
    // An optional write's refusal is the SDK's warning, and the create goes on; a required write's leaves it unsent, and the SDK stops.
    if (K.OPTIONAL.has(K.familyOf(key))) return { line: { kind: 'settle', key, disposition: 'W', refusal: r.refusal, warning: warningOf(key, r.refusal.message) }, warning: true };
    return { line: { kind: 'settle', key, disposition: 'N', provenance: 'refused' }, refused: `the ${key} write was refused (${r.refusal.message})` };
  }
  if (r.disposition === 'N') return { line: { kind: 'settle', key, disposition: 'N', provenance: 'unsent' }, halt: `the ${key} write was proved never sent` };
  return { halt: `the ${key} write was sent and ${r.reason}` };
}

/** What a finished create prints (app-create.js writeApp's success), from its manifest and the warnings of every run. */
function resultOf(m, warnings) {
  const system = m.solution.system;
  const { siteMap } = appDefinition({ name: m.app.name, uniqueName: m.app.uniqueName, pages: [], sitemapId: m.sitemap.id });
  const all = [...m.report.pinWarnings, ...warnings];
  return {
    ok: true, appId: m.app.id, uniqueName: m.app.uniqueName, name: m.app.name, published: m.publish, unpublishedChanges: !m.publish,
    solution: m.solution.uniqueName, addedToSolution: !system, inSolution: system ? [] : ['app', 'sitemap', 'pages'], ...(system ? { systemSolution: true } : {}),
    sitemapId: m.sitemap.id, languageCode: m.report.languageCode,
    navigation: { area: siteMap.areas[0].title, group: siteMap.areas[0].groups[0].title, pages: m.pages.map((p, i) => ({ pageId: p.id, title: m.report.titles[i] })) },
    dataSources: m.report.dataSources, pinnedViews: m.views, ...(all.length ? { warnings: all } : {}),
  };
}

/**
 * The rerun of a create whose journal holds `lines` (each with its seq): `{ done: true, result }` once every operation is settled, or
 * `{ unresolved: why }` - nothing more is sent from the first operation whose effect is not proved.
 */
async function resumeCreate({ lines, append, read, send }) {
  const kept = [...lines];
  const state = () => fold(kept);
  // Every line is folded with the journal before it is written: one no legal run could write is never written.
  const add = (payload) => {
    fold([...kept, { seq: kept.length + 1, ...payload }]);
    append(payload);
    kept.push({ seq: kept.length + 1, ...payload });
  };
  try {
    let s = state();
    const d = decide(s, await observe(s, read));
    if (d.action === 'stop') {
      // The setting row the rerun proved is bound even though the rerun stops here (create-reconcile.js decide): the next one holds it to it.
      for (const a of d.adopt || []) add({ kind: 'corroborate', key: a.key, facts: a.facts });
      return { unresolved: `The create's ${d.key} could not be proved: ${d.why}.` };
    }
    const warnings = d.action === 'next-attempt' ? [] : [...d.warnings];
    if (d.action === 'next-attempt') add({ kind: 'next-attempt', attempt: d.attempt });
    const adopt = new Map((d.adopt || []).map((a) => [a.key, a]));
    // A setting the create acknowledged without naming its row is bound to the row the rerun proved, before anything else is written: the row
    // is durable from here, whether the rerun sends more or only retires the record.
    for (const [key, a] of adopt) {
      if (key === s.pending || K.familyOf(key) === 'member/page') continue;
      add({ kind: 'corroborate', key, facts: a.facts });
      adopt.delete(key);
    }
    for (;;) {
      s = state();
      const key = s.pending || s.next;
      if (!key) break;
      const a = adopt.get(key);
      if (a && (s.pending === key || K.familyOf(key) === 'member/page')) {
        add({ kind: 'corroborate', key, facts: a.facts, ...(a.provenance ? { provenance: a.provenance } : {}) });
        adopt.delete(key);
        continue;
      }
      if (s.pending && s.pending !== 'app') return { unresolved: `The create's ${key} was sent and its effect is not proved.` };
      const lookup = lookupNeeded(s);
      if (lookup) {
        let answer; let error;
        try { answer = await read(LOOKUP_PATHS[lookup](s.manifest, s.bindings.setting || {})); } catch (e) { error = e; }
        const r0 = lookupRead(answer, error);
        const r = r0.stop ? r0 : lookupLine(s, lookup, r0);
        if (r.stop) return { unresolved: `The create's ${key} lookup could not be read: ${r.stop}.` };
        add(r.line);
        if (r.line.kind === 'outcome' && r.line.warning) warnings.push(r.line.warning);
        continue;
      }
      // The app is sent only as the first write of an attempt, from the line that began it (it is never announced); an app proved unsent or
      // refused ended its create, and the record with it.
      if (key === 'app' && s.pending !== 'app') return { unresolved: 'The create\'s app was never made, and its record does not begin another attempt.' };
      const b = s.bindings[key] || {};
      const req = K.buildRecoveryRequest(s.manifest, key, b);
      if (key !== 'app') add({ kind: 'announce', key });
      let answer; let error;
      try { answer = await send(req); } catch (e) { error = e; }
      const settled = settleLine(s.manifest, key, b, accountOf(answer, error));
      if (settled.line) add(settled.line);
      if (settled.warning) warnings.push(settled.line.warning);
      if (settled.halt || settled.refused) return { unresolved: `The create could not finish: ${settled.halt || settled.refused}.` };
    }
    return { done: true, result: resultOf(s.manifest, warnings) };
  } catch (e) {
    return { unresolved: `The record could not be carried on: ${(e && e.message) || e}.` };
  }
}

module.exports = { accountOf, lookupNeeded, isLookup, lookupLine, lookupRead, settleLine, resultOf, resumeCreate, LOOKUP_PATHS };
