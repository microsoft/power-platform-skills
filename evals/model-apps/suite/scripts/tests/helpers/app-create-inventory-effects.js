'use strict';
// The expected effect of each inventory cell (app-create-inventory.test.js), stated from the unmutated replay and the mutation's own new value -
// never from the mutated replay's outcome - and compared with that outcome value for value.
//
//   plans        firstPlan / rerunPlan / pinsPlan name an outcome (the label the rules file declares); firstDefault / rerunDefault /
//                pinsDefault the plan a cell's boundary gives it
//   expected     expectFirstDefault / expectRerunDefault / expectPinsDefault, and EFFECTS[reason] for a declared cell: the whole outcome -
//                the calls forwarded and the one refused, the record's lines with each bound value, every request sent with its body and
//                headers, the warnings, the stop and its reason (a RegExp where the product words it), and each answer the replay modeled
//                for a request the capture never met
//   compare      differences(expected, actual): every path at which they differ ([] when the actual outcome is the expected one)
const { mutate, siteOf, keyOf } = require('./app-create-inventory.js');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const WRITES = new Set(['post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw']);
const lineWhere = (l) => `${l.kind}${l.key ? `:${l.key}` : ''}`;
const stepWhere = (s) => (s.t === 'note' ? s.name : `${s.verb.toUpperCase()} ${siteOf(s.url)}`);
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const short = (v) => (v === undefined ? '<absent>' : JSON.stringify(v).slice(0, 200));

// ---- compare ---------------------------------------------------------------------------------------------------------------------------
/** Every path where `actual` is not `expected`; a RegExp in `expected` is matched against the text at that place. */
function differences(expected, actual, at = '', out = []) {
  if (expected instanceof RegExp) {
    if (typeof actual !== 'string' || !expected.test(actual)) out.push(`${at}: expected ${expected} got ${short(actual)}`);
    return out;
  }
  if (Array.isArray(expected) || isObject(expected)) {
    if (Array.isArray(expected) !== Array.isArray(actual) || !(Array.isArray(actual) || isObject(actual))) {
      out.push(`${at}: expected ${short(expected)} got ${short(actual)}`);
      return out;
    }
    for (const k of new Set([...Object.keys(expected), ...Object.keys(actual)])) differences(expected[k], actual[k], `${at}/${k}`, out);
    return out;
  }
  if (!Object.is(expected, actual)) out.push(`${at}: expected ${short(expected)} got ${short(actual)}`);
  return out;
}

/** The value at a plain path of `root`, or undefined. */
const valueAt = (root, p) => p.reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), root);

// ---- plans -------------------------------------------------------------------------------------------------------------------------
// The outcome of one mutation, as an exact plan:
//   first run   same | refused-here (that call refused unsent) | refused-at <call> (another, later write refused unsent) | halted (the
//               ledger stopped, every call forwarded as before) | recorded <lines> (the same calls forwarded and refused, these record
//               lines differ) | diverged (another set of calls reached the transport)
//   rerun       same | stop <fold | ingress | resume> (unresolved, nothing sent: the record's own lines, the invocation, or what the
//               environment answered stops it) | stop-after-send <n> (unresolved after the first n sends, as unmutated) |
//               stop-after-diverged-send <n> | reported (the same sends and record lines, another report) | finished <sends> (done, these
//               sends differ, or `lines`: only the record lines) | other
//   pins        same | pins (other pins) | failed (no pins: the read failed)
const firstOutcome = (r) => ({ forwarded: r.forwarded, refused: r.refused, killed: r.killed, mode: r.mode, stopped: r.stopped, recordFailed: r.recordFailed, why: r.why, lines: r.lines });
function firstPlan(c, r, base, i) {
  if (JSON.stringify(firstOutcome(r)) === JSON.stringify(firstOutcome(base))) return 'same';
  if (r.refused === i) return 'refused-here';
  if (JSON.stringify(r.forwarded) === JSON.stringify(base.forwarded) && r.refused === base.refused && r.killed === base.killed) {
    if (r.stopped && !base.stopped) return 'halted';
    const n = Math.max(r.lines.length, base.lines.length);
    const differ = [];
    for (let k = 0; k < n; k++) if (JSON.stringify(r.lines[k]) !== JSON.stringify(base.lines[k])) differ.push(lineWhere(r.lines[k] || base.lines[k]));
    return `recorded ${[...new Set(differ)].join(',')}`;
  }
  if (r.refused !== null && r.refused !== base.refused) return `refused-at ${c.norm(stepWhere(c.steps.find((x) => x.i === r.refused)))}`;
  return 'diverged';
}
const rerunOutcome = (r) => ({ done: r.done, unresolved: r.unresolved, result: r.result, appended: r.appended, sent: r.sent, at: r.at });
function rerunPlan(c, r, base) {
  if (JSON.stringify(rerunOutcome(r)) === JSON.stringify(rerunOutcome(base))) return 'same';
  if (r.unresolved && !r.done) {
    const n = r.sent.length;
    if (!n) return `stop ${r.at}`;
    return JSON.stringify(r.sent) === JSON.stringify(base.sent.slice(0, n)) ? `stop-after-send ${n}` : `stop-after-diverged-send ${n}`;
  }
  if (r.done) {
    if (JSON.stringify(r.sent) === JSON.stringify(base.sent) && JSON.stringify(r.appended) === JSON.stringify(base.appended)) return 'reported';
    const differ = [];
    for (let k = 0; k < Math.max(r.sent.length, base.sent.length); k++) {
      if (JSON.stringify(r.sent[k]) !== JSON.stringify(base.sent[k])) { const s = r.sent[k] || base.sent[k]; differ.push(c.norm(`${s.method} ${siteOf(s.url).replace(/\?.*$/, '')}`)); }
    }
    return `finished ${differ.length ? [...new Set(differ)].join(',') : 'lines'}`;
  }
  return 'other';
}
function pinsPlan(r, base) {
  if (r.failed !== undefined) return 'failed';
  return JSON.stringify(r.pins) === JSON.stringify(base.pins) ? 'same' : 'pins';
}
function firstDefault(c, m) {
  if (m.boundary === 'request') return 'refused-here';
  const next = c.steps.slice(m.s + 1).find((x) => x.t === 'call' && WRITES.has(x.verb));
  return next ? `refused-at ${c.norm(stepWhere(next))}` : 'same';
}

// ---- the first run ---------------------------------------------------------------------------------------------------------------
// The ledger's key for each write, by its address (host/app-create-ledger.js names them so in its reasons); the four solution memberships in
// the order the SDK adds them.
function keyOfCall(c, s) {
  const st = c.steps[s];
  const site = siteOf(st.url);
  const verb = st.verb.toUpperCase();
  if (verb === 'GET') return null;
  if (/^\/appmodules$/.test(site)) return 'app';
  if (/^\/sitemaps/.test(site)) return 'sitemap';
  if (/^\/AddAppComponents$/.test(site)) return 'attach';
  if (/appmoduleroles_association/.test(site)) return 'role';
  if (/^\/appsettings/.test(site)) return 'setting';
  if (/^\/PublishXml$/.test(site)) return 'publish';
  if (/^\/AddSolutionComponent$/.test(site)) {
    const n = c.steps.slice(0, s).filter((x) => x.t === 'call' && /\/AddSolutionComponent$/.test(String(x.url))).length;
    return ['member/app', 'member/sitemap', 'member/page/0', 'member/page/1'][n];
  }
  if (verb === 'DELETE' || /\$batch$/.test(site)) return 'rollback';
  return null;
}
// The SDK's lookups the ledger reads, by address, named as the ledger names them.
function lookupOf(c, s) {
  const site = siteOf(c.steps[s].url);
  if (/^\/roles\?/.test(site)) return 'role';
  if (/^\/settingdefinitions\?/.test(site)) return 'definition';
  if (/^\/appsettings(\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\))?\?/.test(site)) return 'existing';
  return null;
}
const appIndex = (c) => c.steps.findIndex((x) => x.t === 'call' && x.verb === 'post' && /\/appmodules$/.test(String(x.url)));
// Why the ledger refused after mutation m, in its own words (host/app-create-ledger.js halt / refused): before the app is sent, the app it
// chose is not the one it would send; a write's own request, that write is not the recorded one (or not the next one); a write's answer,
// that write was sent and its answer does not prove it; a lookup's address or answer, that lookup cannot be read.
function whyFirst(c, m) {
  const ALL = [];
  if (m.s <= appIndex(c) || m.boundary === 'note') ALL.push('the app it was about to send is not the app it read and chose \\(');
  if (m.boundary === 'request') {
    const k = keyOfCall(c, m.s);
    // A rollback sent elsewhere is not a rollback at all: it is judged as the forward write the create sends next.
    if (k === 'rollback') ALL.push("the SDK's rollback is not this create's \\(", "the SDK's [\\w/]+ write is not the one this create recorded \\(");
    else if (k) ALL.push(`the SDK's ${esc(k)} write is not the one this create recorded \\(`);
    ALL.push('the SDK sent \\w+ \\S+, which this create does not send next$');
  } else if (m.boundary === 'answer' && c.steps[m.s].verb !== 'get') {
    const k = keyOfCall(c, m.s);
    ALL.push(k === 'rollback' ? "the SDK's rollback was sent and " : `the ${esc(k)} write was sent and `);
  }
  if ((m.boundary === 'answer' || m.boundary === 'read-request') && c.steps[m.s].verb === 'get') {
    const l = lookupOf(c, m.s);
    if (l) ALL.push(`the SDK's ${l} lookup cannot be read as the SDK reads it \\(`);
  }
  return new RegExp(`^(${ALL.join('|')})`);
}
/** The declared answer of each forwarded call whose request the mutation changed: as captured, or with its own id echoed. */
function modeledFirst(m, forwarded) {
  if (!['request', 'read-request'].includes(m.boundary) || !forwarded.includes(m.i)) return [];
  return [{ i: m.i, answer: m.echoed ? 'echoed' : 'captured' }];
}
/** The call a `refused-here` / `refused-at <call>` plan names: the mutated one, or the first after it with that name. */
function refusedIndex(c, m, plan) {
  if (plan === 'refused-here') return m.i;
  const name = plan.slice('refused-at '.length);
  const st = c.steps.slice(m.s + 1).find((x) => x.t === 'call' && c.norm(stepWhere(x)) === name);
  return st ? st.i : null;
}
/**
 * A refusal at call j: the calls before it forwarded, the record as it stood - when the mutated call's answer or address is what the ledger
 * judged, as it stood when that call was let through (nothing it would have recorded from its answer); otherwise as it stood at j - and why.
 */
function refusedFirst(c, m, base, j) {
  const forwarded = base.forwarded.filter((x) => x < j);
  const upTo = m.boundary === 'answer' || m.boundary === 'read-request' ? base.sentAt[m.i] : base.before[j];
  return { forwarded, refused: j, killed: null, mode: 'halted', stopped: true, recordFailed: false, why: whyFirst(c, m), lines: base.lines.slice(0, upTo), modeled: modeledFirst(m, forwarded) };
}
const baseFirst = (base) => ({ ...firstOutcome(base), modeled: [] });
/** The default expected outcome of a first-run cell: its boundary's plan. */
function expectFirstDefault(c, m, plan, base) {
  if (plan === 'same') return { ...baseFirst(base), modeled: modeledFirst(m, base.forwarded) };
  if (!/^refused-/.test(plan)) return { plan };
  const j = refusedIndex(c, m, plan);
  const out = refusedFirst(c, m, base, j);
  if (m.boundary === 'request' && keyOfCall(c, m.s) === 'sitemap' && m.path[1] === 'sitemapxml' && m.path.length > 2) Object.assign(out, navigationEffect(m, out));
  const look = (m.boundary === 'answer' || m.boundary === 'read-request') && c.steps[m.s].verb === 'get' ? lookupOf(c, m.s) : null;
  if (look) Object.assign(out, lookupEffect(c, m, base, j, look, out));
  return out;
}

// A navigation (the sitemap's XML) changed inside: one that is not well formed (no root, two roots) or whose titles no longer name one language
// each is a malformed request; any other is a navigation this create did not record - written down as a conflict first, so a rerun never sends
// or rolls back after it.
function navigationEffect(m, out) {
  const at = m.path[m.path.length - 1];
  const malformed = [
    [/^SiteMap\[0\]$/, 'remove', 'the XML is incomplete'], [/^SiteMap\[0\]$/, 'duplicate', 'more than one root element'],
    [/^Title\[\d+\]$/, 'duplicate', 'two titles in language \\d+'], [/^@LCID$/, null, "a title language '.*' that is no LCID"],
  ].find(([p, op]) => p.test(at) && (!op || op === m.op));
  if (malformed) return { why: new RegExp(`^the SDK's sitemap write is not the one this create recorded \\(the sitemap request: ${malformed[2]}\\)$`) };
  const why = 'the sitemap request: its navigation is not the navigation this create recorded before it wrote the app';
  return {
    why: new RegExp(`^the SDK's sitemap write is not the one this create recorded \\(${esc(why)}\\)$`),
    lines: [...out.lines, { seq: out.lines.length + 1, kind: 'conflict', key: 'sitemap', why }],
  };
}

// The SDK's role and setting lookups. The ledger records what the SDK decides on each before the SDK sees the answer, so a changed lookup
// changes that one line, and the write after it is then judged against it:
//   address to another origin   the client refuses it: the operation is left out (L) with the refusal as its warning
//   address otherwise changed   not the lookup: nothing is recorded, and the write it should have bound is unbound
//   no row answered             the role or definition is not there: left out (F) with its warning; no setting row: a POST is bound
//   the row's id changed        that id is bound - and the write the SDK still sends names the captured one
// The warnings are the SDK's own sentences, whole: the one role (System Administrator, by its fixed template id) and the one app setting this
// create applies, and the reason the SDK gives inside them.
const ROLE_NAME = 'System Administrator';
const ROLE_TEMPLATE = '627090ff-40a3-4053-8790-584edc5be201';
const SETTING_NAME = 'HeaderAndNavigationRefresh';
const roleWarning = (why) => `App roles: could not associate the '${ROLE_NAME}' role with the app (${why}); it will not be visible or playable until a role is granted access to it.`;
const settingWarning = (why) => `App setting '${SETTING_NAME}' was not applied (${why}). The app was created; set it later with setAppSetting().`;
const LOOKUP = {
  role: {
    key: 'role', after: 'setting', id: 'roleid', fact: 'roleId', what: 'the role to associate', warning: roleWarning,
    missing: `App roles: no '${ROLE_NAME}' role (template ${ROLE_TEMPLATE}) was found in this environment, so the SDK did not associate one with the app \u2014 it may not be visible or playable until a role is granted access to it.`,
  },
  definition: {
    key: 'setting', after: 'member/app', id: 'settingdefinitionid', fact: 'definitionId', what: 'the setting definition', warning: settingWarning,
    missing: settingWarning(`the setting definition '${SETTING_NAME}' is not available in this environment`),
  },
  existing: { key: 'setting', after: 'member/app', id: 'appsettingid', fact: 'rowId', warning: settingWarning },
};
const exactly = (text) => new RegExp(`^${esc(text)}$`);
// The client's refusal of a lookup moved to another origin, in its words: the environment's origin and the one the address names.
const refusal = (c, m) => `Refusing to send the Dataverse token for ${new URL(c.steps[m.s].url).origin} to a different origin (${new URL(m.steps[m.s].url).origin})`;
const writeWhy = (key, detail = '') => new RegExp(`^the SDK's ${esc(key)} write is not the one this create recorded \\(${detail}`);
const ROWS = ['answered', 'answer', 'body', 'value'];
const inRows = (p, n) => p.length === n && ROWS.every((k, x) => p[x] === k) && p[4] === 0;
function lookupEffect(c, m, base, j, kind, out) {
  const L = LOOKUP[kind];
  const at = base.sentAt[m.i];
  const line = (payload) => [...out.lines, { seq: at + 1, ...payload }];
  if (m.boundary === 'read-request' && m.path[1] === '{url}' && m.path[2] === 'origin' && m.op === 'substitute') {
    return { why: writeWhy(L.after), lines: line({ kind: 'outcome', key: L.key, disposition: 'L', warning: exactly(L.warning(refusal(c, m))) }) };
  }
  // The lookup the transport failed: the SDK leaves the operation out (L) and its warning gives the error as the lookup reads it - its message,
  // or, for an error with no message, the error itself as text ('Error').
  if (m.boundary === 'answer' && m.path[1] === 'error' && m.path[2] === 'message') {
    const message = valueAt(m.steps[m.s], m.path);
    return { why: writeWhy(L.after), lines: line({ kind: 'outcome', key: L.key, disposition: 'L', warning: exactly(L.warning(String(new Error(message).message || 'Error'))) }) };
  }
  if (m.boundary === 'read-request') {
    // The setting row lookup unread: no method is bound, so the create expects its POST. The SDK's PATCH (it found the row) is not that; its POST
    // is let through and announced with no method bound, which its record cannot take.
    if (kind === 'existing' && c.steps.find((x) => x.t === 'call' && x.i === j).verb !== 'post') return { why: writeWhy(L.key, 'the setting request: PATCH is not the POST this create sends\\)$') };
    if (kind === 'existing') return { recordFailed: true, why: /^its record could not take the next line \(journal line \d+: setting is announced before its method was bound\)$/ };
    return { why: writeWhy(L.key, `${esc(L.key)}: ${esc(L.what)} was never bound\\)$`) };
  }
  if (inRows(m.path, 5) && m.op === 'remove') {
    if (kind === 'existing') return { why: writeWhy(L.key), lines: line({ kind: 'bind', key: 'setting', facts: { method: 'POST' } }) };
    return { why: writeWhy(L.after), lines: line({ kind: 'outcome', key: L.key, disposition: 'F', warning: exactly(L.missing) }) };
  }
  if (inRows(m.path, 6) && m.path[5] === L.id && m.op === 'substitute') {
    return { why: writeWhy(L.key), lines: line({ kind: 'bind', key: L.key, facts: { ...base.lines[at].facts, [L.fact]: newValue(m) } }) };
  }
  return {};
}
/** The value a mutation put at its path (read from the mutated step). */
const newValue = (m) => valueAt(m.steps[m.s], m.path);

// ---- what a first-run answer or note carries into the record -----------------------------------------------------------------
// A GUID the product reads is kept in lower case (a GUID's case carries nothing); any other value as it was read.
const lower = (v) => (typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v.toLowerCase() : v);
const xmlAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function withManifest(lines, edit) {
  const out = clone(lines);
  if (out[0] && out[0].kind === 'open') edit(out[0].manifest);
  return out;
}
const callIndex = (c, test) => { const st = c.steps.find((x) => x.t === 'call' && test(x)); return st ? st.i : null; };
const memberIndex = (c, n) => { const all = c.steps.filter((x) => x.t === 'call' && /\/AddSolutionComponent$/.test(String(x.url))); return all[n] ? all[n].i : null; };
const sitemapPost = (c) => callIndex(c, (x) => x.verb === 'post' && /\/sitemaps\?\$select=sitemapid$/.test(String(x.url)));
const attachPost = (c) => callIndex(c, (x) => x.verb === 'post' && /\/AddAppComponents$/.test(String(x.url)));
const NAVIGATION = 'the sitemap request: its navigation is not the navigation this create recorded before it wrote the app';
const navigationConflict = (c) => ({
  j: sitemapPost(c),
  why: new RegExp(`^the SDK's sitemap write is not the one this create recorded \\(${esc(NAVIGATION)}\\)$`),
  conflict: { key: 'sitemap', why: NAVIGATION },
});

/**
 * What a first-run answer or note flows into, by where it was read (the product reads each once, before the app is written, into the manifest -
 * or, for a lookup or settle, into that line): { manifest(edit), line(edit of the base lines), j (the write it then refuses), why, conflict }.
 * {} when the mutated value flows nowhere the record keeps.
 */
function flowFirst(c, m) {
  const st = c.steps[m.s];
  const nv = newValue(m);
  const p = m.path;
  const tail = p.slice(2).join('/');
  if (st.t === 'note' && st.name === 'newId' && p.length === 1) {
    return { manifest: (x) => { x.sitemap.id = lower(nv); }, j: sitemapPost(c), why: writeWhy('sitemap', 'the sitemap request: its sitemapid is not what this create sends\\)$') };
  }
  if (st.t === 'note' && st.name === 'pins' && p[1] !== undefined) {
    const value = m.steps[m.s].value;
    const list = (v) => (Array.isArray(v) ? clone(v).map(lower) : []);
    const field = { viewIds: 'views', dataSources: 'dataSources', warnings: 'pinWarnings' }[p[1]];
    if (!field) return {};
    if (field !== 'views') return { manifest: (x) => { x.report[field] = list(value[p[1]]); } };
    return {
      manifest: (x) => { x.views = list(value.viewIds); },
      j: attachPost(c),
      why: writeWhy('attach', 'the attach request: its Components(\\.\\d+\\.savedqueryid)? is not what this create sends\\)$'),
    };
  }
  if (st.t !== 'call') return {};
  const site = siteOf(st.url);
  // The app's id is the SDK's own draw, recorded as the SDK sends it; every later write names the recorded one.
  if (m.boundary === 'request' && /^\/appmodules$/.test(site) && tail === '' && p[1] === 'appmoduleid' && m.op === 'substitute') {
    const rollback = /^\/appmodules\(<id>\)$/;
    return {
      manifest: (x) => { x.app.id = lower(nv); },
      why: (j) => (rollback.test(siteOf(c.steps.find((y) => y.i === j).url))
        ? /^the SDK's rollback is not this create's \(the rollback request: \S+ is not this create's app\)$/
        : writeWhy('attach', 'the attach request: its AppId is not what this create sends\\)$')),
    };
  }
  if (m.boundary !== 'answer') return {};
  const key = keyOfCall(c, m.s);
  // A forward write's answer that does not prove it was refused before it ran: no settle line, the ledger stops forwarding - and the SDK's own
  // rollback around it still goes (it is the one authorised rollback), recorded as it went.
  const rollbackLines = c.base.lines.filter((l) => /^rollback-/.test(l.kind));
  if (rollbackLines.length && key && key !== 'rollback' && c.base.lines.some((l) => l.kind === 'settle' && l.key === key && l.disposition === 'N')) {
    return { halted: new RegExp(`^the ${esc(key)} write was sent and `), drop: (l) => l.kind === 'settle' && l.key === key };
  }
  // The rollback's own answer unproved: no rollback-settle line. A header answered twice under two spellings is not read at all: the rollback
  // is left unsettled without a stop (a rerun finds it unproved).
  if (key === 'rollback' && m.op === 'duplicate' && /^headers\//.test(tail)) return { halted: null, drop: (l) => l.kind === 'rollback-settle' };
  if (key === 'rollback') return { halted: /^the SDK's rollback was sent and /, drop: (l) => l.kind === 'rollback-settle' };
  if (key === 'sitemap' && /^(body\/@odata\.etag|body|headers\/etag)$/.test(tail)) {
    return {
      line: { kind: 'settle', key: 'sitemap', edit: (l) => { delete l.facts; } },
      why: /^the SDK's rollback is not this create's \(the rollback request: the navigation's ETag was never bound\)$/,
    };
  }
  if (key === 'setting' && (tail === 'headers' || tail.startsWith('headers/odata-entityid'))) {
    const header = (m.steps[m.s].answered.answer.headers || {})['odata-entityid'];
    const id = typeof header === 'string' && /\(([0-9a-f-]{36})\)$/i.exec(header);
    return { line: { kind: 'settle', key: 'setting', edit: (l) => { if (id) l.facts.rowId = id[1].toLowerCase(); else delete l.facts; } } };
  }
  if (/^\/solutions\?/.test(site) && /^body\/value\/0\/solutionid$/.test(tail)) return { manifest: (x) => { x.solution.id = lower(nv); } };
  if (/^\/EntityDefinitions\(LogicalName='uxagentproject'\)/.test(site) && tail === 'body/ObjectTypeCode') {
    return {
      manifest: (x) => { for (const page of x.pages) page.type = nv; },
      j: memberIndex(c, 2),
      why: writeWhy('member/page/0', 'the member/page/0 request: its ComponentType is not what this create sends\\)$'),
    };
  }
  if (/^\/uxagentprojects\/.*\$select=uxagentprojectid,name,componentstate/.test(site) && /^body\/value\/\d+\/name$/.test(tail)) {
    const row = st.answered.answer.body.value[p[4]];
    return {
      manifest: (x) => {
        const k = x.pages.findIndex((pg) => pg.id === row.uxagentprojectid);
        // A page with no name is titled by its id.
        const title = typeof nv === 'string' && nv !== '' ? nv : row.uxagentprojectid;
        x.report.titles[k] = title;
        x.sitemap.xml = x.sitemap.xml.replace(new RegExp(`(GenPageId="${esc(row.uxagentprojectid)}"[^]*?<Title LCID="\\d+" Title=")[^"]*(")`), (_, a, b) => `${a}${xmlAttr(title)}${b}`);
      },
      ...navigationConflict(c),
    };
  }
  if (/^\/organizations\?/.test(site) && tail === 'body/value/0/languagecode') {
    return {
      manifest: (x) => {
        x.sitemap.xml = x.sitemap.xml.split(`LCID="${x.report.languageCode}"`).join(`LCID="${xmlAttr(nv)}"`);
        x.report.languageCode = nv;
      },
      ...navigationConflict(c),
    };
  }
  if (/^\/roles\?/.test(site) && /^body\/value\/0\/_parentrootroleid_value$/.test(tail)) {
    return { line: { kind: 'bind', key: 'role', edit: (l) => { l.facts.roleRoot = nv === null || nv === undefined ? null : lower(nv); } } };
  }
  if (/^\/appsettings\//.test(site) && tail === 'body/value/0/value') {
    return { line: { kind: 'bind', key: 'setting', has: 'preimage', edit: (l) => { l.facts.preimage = nv; } } };
  }
  return {};
}
/** A first-run cell whose mutated value flows into the record: the plan's outcome, with the record's values (and the write refused) as it flows. */
function expectFirstFlow(c, m, plan, base) {
  if (plan === 'same') return { ...baseFirst(base), modeled: modeledFirst(m, base.forwarded) };
  const f = flowFirst({ ...c, base }, m);
  const j = f.j !== undefined ? f.j : /^refused-/.test(plan) ? refusedIndex(c, m, plan) : null;
  let out;
  if (f.drop) {
    const kept = base.lines.filter((l) => !f.drop(l)).map((l, n) => ({ ...l, seq: n + 1 }));
    return { ...baseFirst(base), ...(f.halted ? { mode: 'halted', why: f.halted } : {}), lines: kept, modeled: modeledFirst(m, base.forwarded) };
  }
  // A lookup whose decision the record keeps (an outcome where the SDK leaves the operation out): that one line is the lookup's.
  const look = (m.boundary === 'answer' || m.boundary === 'read-request') && c.steps[m.s].verb === 'get' ? lookupOf(c, m.s) : null;
  if (look && j === null) {
    const at = base.sentAt[m.i];
    const e = lookupEffect(c, m, base, null, look, { lines: base.lines.slice(0, at) });
    if (e.lines) return { ...baseFirst(base), lines: [...e.lines, ...base.lines.slice(at + 1)], modeled: modeledFirst(m, base.forwarded) };
  }
  if (j === null) out = { ...baseFirst(base), modeled: modeledFirst(m, base.forwarded) };
  else {
    out = refusedFirst(c, m, base, j);
    // A value the record keeps was recorded, and the writes after it let through, up to the one refused.
    if (f.manifest || f.line) out.lines = base.lines.slice(0, base.before[j]);
    if (f.why) out.why = typeof f.why === 'function' ? f.why(j) : f.why;
  }
  if (f.manifest) out.lines = withManifest(out.lines, f.manifest);
  if (f.line) {
    out.lines = clone(out.lines);
    const l = out.lines.find((x) => x.kind === f.line.kind && x.key === f.line.key && (!f.line.has || (x.facts && f.line.has in x.facts)));
    if (l) f.line.edit(l);
  }
  if (j !== null && f.conflict) out.lines = [...out.lines, { seq: out.lines.length + 1, kind: 'conflict', ...f.conflict }];
  return out;
}

// ---- the rerun -------------------------------------------------------------------------------------------------------------------------
// The rerun's trace, read off the unmutated replay: the sends and record lines made before the k-th read or send.
function rerunBefore(base, kind, k) {
  let reads = 0;
  let sends = 0;
  let appends = 0;
  for (const t of base.trace) {
    if (t === kind && (kind === 'read' ? reads : sends) === k) return { sends, appends };
    if (t === 'read') reads += 1; else if (t === 'send') sends += 1; else appends += 1;
  }
  return { sends, appends };
}
// The operation a send carries out: the one announced just before it - by this rerun, or (a write it sends again) by the record; a next
// attempt's first send is its app.
const sendKey = (c, base, k) => {
  const l = [...c.lines, ...base.appended.slice(0, rerunBefore(base, 'send', k).appends)].reverse().find((x) => x.kind === 'announce' || x.kind === 'next-attempt');
  return l.kind === 'next-attempt' ? 'app' : l.key;
};
// The operation a rerun read proves, by its address (create-resume.js names it so in its reasons): a read through the SDK's own lookup (its
// list encoded `%2C`) is that operation's lookup.
function readKey(c, p) {
  const m = c.lines[0].manifest;
  const lookup = /%2C/.test(p);
  if (/^\/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)/.test(p)) return 'app';
  if (/^\/sitemaps\//.test(p)) return 'sitemap';
  if (/^\/(solutions|EntityDefinitions)[?(]/.test(p)) return 'solution';
  if (/^\/appmodulecomponents\?/.test(p)) return 'attach';
  if (/\/appmoduleroles_association\?/.test(p)) return 'role';
  if (/^\/roles\?/.test(p)) return lookup ? 'role lookup' : 'role';
  if (/^\/(settingdefinitions\?|appsettings\/)/.test(p)) return lookup ? 'setting lookup' : 'setting';
  if (/^\/solutioncomponents\?/.test(p)) {
    const id = (/objectid%20eq%20([0-9a-f-]{36})/.exec(p) || [])[1];
    if (/componenttype%20eq%2080%20/.test(p)) return 'member/app';
    if (/componenttype%20eq%2062%20/.test(p)) return 'member/sitemap';
    return `member/page/${m.pages.findIndex((pg) => pg.id === id)}`;
  }
  return null;
}
// Each reason is stated to its end, so a stop that says more, or something else after its first words, is not it. The rerun's proofs "could
// not be proved"; the SDK's own lookups (readKey: `role lookup`) "could not be read".
const readWhy = (key) => new RegExp(`^The create's ${esc(key)} could not be ${/ lookup$/.test(key) ? 'read' : 'proved'}: [^]+\\.$`);
const sendWhy = (key, tail = '') => new RegExp(`^The create could not finish: the ${esc(key)} write was sent and ${tail}${/\$$/.test(tail) ? '' : '[^]*\\.$'}`);
// What a proof's read is said to have been of, by its address (engine/features/app/create-observe.js, each read's `where`).
const READ_OF = [
  [/^\/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)/, () => 'the app'],
  [/^\/sitemaps\//, () => 'the navigation'],
  [/^\/solutions\?/, () => 'the solution'],
  [/^\/EntityDefinitions\(/, () => 'the page table'],
  [/^\/appmodulecomponents\?/, () => 'the app\'s components'],
  [/^\/roles\?/, () => 'the app\'s role lookup'],
  [/\/appmoduleroles_association\?/, () => 'the app\'s role'],
  [/^\/settingdefinitions\?/, () => 'the app\'s header setting definition'],
  [/^\/appsettings\//, () => 'the app\'s header setting'],
  [/^\/solutioncomponents\?/, (key) => `the solution's ${key.slice('member/'.length)}`],
];
/**
 * The whole reason of a proof whose read the transport failed: what it proves, what was read, and the error in its own words - its message,
 * or, for an error with no message, the error itself as text ('Error'), as in lookupEffect.
 */
function failedReadWhy(key, p, message) {
  const [, where] = READ_OF.find(([re]) => re.test(p));
  return exactly(`The create's ${key} could not be proved: ${where(key)}: it could not be read (${new Error(message).message || 'Error'}).`);
}
const baseRerun = (base) => ({ ...rerunOutcome(base), modeled: base.modeled });
/** A rerun stopped unresolved, the record's lines and the sends made before the stop as they were. */
const rerunStop = (base, at, why, { sends = 0, appends = 0, sent, modeled = [] } = {}) => ({
  done: false, unresolved: why, result: null, appended: base.appended.slice(0, appends), sent: sent || base.sent.slice(0, sends), at, modeled,
});
/** The plan a rerun cell's boundary gives it: a record line is folded first; an answer stops the rerun where it was read. */
function rerunDefault(c, m, base) {
  if (m.boundary === 'journal') return 'stop fold';
  if (m.boundary === 'send') return `stop-after-send ${m.k + 1}`;
  // A request the executor built, changed before the host's client is handed it: the host adds nothing but the send-once mark, so it goes as
  // changed and is answered as captured.
  if (m.boundary === 'send-request') return `finished ${c.norm(`${c.sends[m.k].req.method} ${siteOf(c.sends[m.k].req.url).replace(/\?.*$/, '')}`)}`;
  const n = rerunBefore(base, 'read', m.k).sends;
  return n ? `stop-after-send ${n}` : 'stop resume';
}
const CLIENT_VERBS = new Set(['get', 'post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw']);
/**
 * A request the executor built, changed: sent as the host's recovery sends it (scripts/host/app-create-record.js recover - a DELETE with its
 * options only, any other with its body and options, the options given the send-once mark) through a client that refuses a verb it has not,
 * a non-absolute address or another origin before anything goes, and answered as captured by method and address (an address the capture
 * never met answers 404).
 */
function sendRequestEffect(c, m, base, markWriteOnce) {
  const k = m.k;
  const b = rerunBefore(base, 'send', k);
  const req = mutate(c.sends[k].req, m.path, m.op);
  const key = sendKey(c, base, k);
  const stop = (tail, sent, modeled) => rerunStop(base, 'resume', sendWhy(key, tail), { appends: b.appends, sent, modeled });
  const prefix = base.sent.slice(0, k);
  // The client's verb is looked up by the call's name as a property key (a one-element list names the same verb).
  const verb = req.call === null || req.call === undefined ? null : String(req.call);
  if (!CLIENT_VERBS.has(verb)) return stop('no complete answer came back', prefix);
  let options;
  try { options = markWriteOnce(clone(req.options)); } catch { return stop('no complete answer came back', prefix); }
  const [body, given] = req.method === 'DELETE' ? [options, undefined] : [req.body, options];
  let origin = null;
  try { origin = new URL(String(req.url)).origin; } catch { origin = null; }
  if (origin !== new URL(c.input.env).origin) return stop('no complete answer came back', prefix);
  const method = { postRaw: 'POST', patchRaw: 'PATCH' }[verb] || verb.toUpperCase();
  const entry = { method, url: req.url, body: clone(body), headers: clone(given && given.headers) };
  // Answered as the replay's client answers: the first captured send of that method and address the sends before it have not taken.
  const used = new Set();
  for (const e of base.sent.slice(0, k)) { const x = c.sends.find((y) => !used.has(y) && y.req.method === e.method && y.req.url === e.url); if (x) used.add(x); }
  const hit = c.sends.find((x) => !used.has(x) && x.req.method === method && x.req.url === req.url);
  if (!hit) return stop('HTTP 404 does not prove the write was refused before it ran\\.$', [...prefix, entry], [{ send: k, answer: '404' }]);
  const sent = clone(base.sent);
  sent[k] = entry;
  const modeled = JSON.stringify([hit.req.body, hit.req.options]) !== JSON.stringify([body, given]) ? [{ send: k, answer: 'captured' }] : [];
  return { ...baseRerun(base), sent, modeled };
}
// A read answer's column that another operation's proof reads: the app's componentstate, when it is a layer state (0 or 1), is its publish.
const READ_FLOW = { 'app componentstate': (v) => (v === 0 || v === 1 ? 'publish' : null) };
// The ids a rerun reads and then addresses later reads by (every other id it reads is compared with the record's): the app's unique id (its
// components), the setting definition's id (the app's setting row). Substituted, each later read addressed by it is addressed by the new one.
const ADDRESSES = new Set(['appmoduleidunique', 'settingdefinitionid']);
// An id the record already holds is compared with it and addresses nothing; the SDK's own lookups (a list encoded `%2C`) address only its
// own later lookups, the rerun's proofs only its proofs.
const readdress = (c, m, p) => {
  if (!ADDRESSES.has(m.path[m.path.length - 1])) return p;
  if (/%2C/.test(c.reads[m.k].path) !== /%2C/.test(p)) return p;
  if (JSON.stringify(c.lines).toLowerCase().includes(String(valueAt(c.reads[m.k].answer, m.path)).toLowerCase())) return p;
  const was = valueAt(c.reads[m.k].answer, m.path);
  const now = valueAt(m.reads[m.k].answer, m.path);
  return typeof was === 'string' && typeof now === 'string' && /^[0-9a-f-]{36}$/i.test(was) ? p.split(was.toLowerCase()).join(now.toLowerCase()) : p;
};
/** The later reads a mutated read answer re-addresses, up to read `last`, each answered by the model (a single row 404, a list empty). */
function readdressed(c, m, last) {
  if (m.boundary !== 'read' || m.op !== 'substitute') return [];
  return c.reads.filter((x, n) => n > m.k && n <= last && readdress(c, m, x.path) !== x.path)
    .map((x) => { const read = readdress(c, m, x.path); return { read, answer: /EntityDefinitions|\([0-9a-f-]{36}\)(\?|$)/i.test(read) ? '404' : 'empty' }; });
}

// ---- a rerun: what the record's own values and the SDK's lookups carry -------------------------------------------------------------
// The invocation a record must match before anything is read (scripts/host/app-create-record.js ingressConflict), by where the record holds
// the value: the field it names in its reason.
const INGRESS = [
  [/^\/manifest\/(sitemap\/xml(\/|$)|report\/(titles\[\d+\]|languageCode)$)/, "the navigation (/manifest/sitemap/xml)"],
  [/^\/manifest\/app\/name$/, "the app's name (/manifest/app/name)"],
  [/^\/manifest\/app\/uniqueName$/, "the app's unique name (/manifest/app/uniqueName)"],
  [/^\/manifest\/app\/(clientType|navigationType|icon|formFactor)$/, "the app's authored defaults (/manifest/app)"],
  [/^\/manifest\/app\/description$/, "the app's description (/manifest/app/description)"],
  [/^\/manifest\/sitemap\/name$/, "the navigation's name (/manifest/sitemap/name)"],
  [/^\/manifest\/sitemap\/uniqueName$/, "the navigation's unique name (/manifest/sitemap/uniqueName)"],
  [/^\/manifest\/pages(\[\d+\](\/id)?)?$/, 'its pages (/manifest/pages)'],
  [/^\/manifest\/solution\/uniqueName$/, 'its solution (/manifest/solution/uniqueName)'],
  [/^\/manifest\/publish$/, 'whether it publishes (/manifest/publish)'],
];
function ingressWhy(c, m) {
  const at = keyOf(m.path);
  if (/^\/manifest\/service(\/|$)/.test(at)) {
    const root = valueAt(m.lines[m.k], ['manifest', 'service']);
    return new RegExp(`^names the service root ${esc(root)}, which is not in the environment ${esc(c.input.env)}`);
  }
  const hit = INGRESS.find(([p]) => p.test(at));
  return hit ? new RegExp(`^does not match this command: ${esc(hit[1])} is not what this command asks for`) : null;
}
// The rerun proof that re-reads a value the record holds, by where it holds it: the app, the navigation (its id, and its titles and language
// in the XML it reads back), the attached views, the role and the setting. The solution's id is proved by its memberships once the record
// has settled one, and by the solution read before then.
const PROOF = [
  [/^\/manifest\/app\/id$/, () => 'app'],
  [/^\/manifest\/sitemap\/id$/, () => 'sitemap'],
  [/^\/manifest\/views(\[\d+\])?$/, () => 'attach'],
  [/^\/manifest\/solution\/id$/, (c) => (c.lines.some((l) => l.kind === 'settle' && l.key === 'member/app') ? 'member/app' : 'solution')],
  [/^\/manifest\/report\/(titles\[\d+\]|languageCode)$/, () => 'sitemap'],
  [/^\/facts\/(roleId|roleRoot)$/, () => 'role'],
  [/^\/facts\/(definitionId|rowId)$/, () => 'setting'],
];
const lc = (v) => String(v).toLowerCase();
/**
 * The proofs a record's id addresses, re-addressed by the changed id and answered by the model: the rerun's own proofs only (the SDK's
 * lookups come after them), and none that an absent app addresses (with no app there is no role or setting of it to read). A setting
 * definition is read back by its name and compared before the setting row it addresses is read, so a changed one addresses nothing.
 */
function recordReaddressed(c, m) {
  const was = valueAt(c.lines[m.k], m.path);
  const now = valueAt(m.lines[m.k], m.path);
  if (typeof was !== 'string' || typeof now !== 'string' || !/^[0-9a-f-]{36}$/i.test(was)) return [];
  const appGone = keyOf(m.path) === '/manifest/app/id';
  if (keyOf(m.path) === '/facts/definitionId') return [];
  return c.reads
    .filter((x) => !/%2C/.test(x.path) && lc(x.path).includes(lc(was)) && !(appGone && /^(role|setting)$/.test(readKey(c, x.path))))
    .map((x) => { const read = x.path.split(was.toLowerCase()).join(now.toLowerCase()); return { read, answer: /EntityDefinitions|\([0-9a-f-]{36}\)(\?|$)/i.test(read) ? '404' : 'empty' }; });
}
/** A send's body with every occurrence of the record's value replaced by the changed one. */
const swapped = (v, was, now) => JSON.parse(JSON.stringify(v).split(String(was)).join(String(now)));
// The report a finished rerun gives back, from the record's manifest: each report field where the result carries it.
function reportFrom(c, m, base) {
  const r = clone(base.result);
  const mf = m.lines[0].manifest;
  const at = keyOf(m.path);
  if (/^\/manifest\/report\/dataSources/.test(at)) r.dataSources = clone(mf.report.dataSources);
  if (/^\/manifest\/report\/pinWarnings/.test(at)) {
    const w = [...mf.report.pinWarnings, ...(base.result.warnings || [])];
    if (w.length) r.warnings = w; else delete r.warnings;
  }
  if (/^\/manifest\/report\/titles/.test(at)) mf.report.titles.forEach((t, n) => { r.navigation.pages[n].title = t; });
  if (/^\/manifest\/report\/languageCode$/.test(at)) r.languageCode = mf.report.languageCode;
  if (/^\/manifest\/views/.test(at)) r.pinnedViews = clone(mf.views);
  return r;
}
// The write a next attempt sends again carries the record's value: the views it attaches, the navigation it writes.
function recordSendEffect(c, m, base) {
  const mf = m.lines[0].manifest;
  const at = keyOf(m.path);
  const sent = clone(base.sent);
  let j = -1;
  if (/^\/manifest\/views/.test(at)) {
    j = sent.findIndex((x) => /\/AddAppComponents$/.test(x.url));
    const comps = sent[j].body.Components.filter((x) => x['@odata.type'] !== 'Microsoft.Dynamics.CRM.savedquery');
    sent[j].body.Components = [...comps, ...mf.views.map((id) => ({ '@odata.type': 'Microsoft.Dynamics.CRM.savedquery', savedqueryid: id }))];
  } else if (/^\/manifest\/report\/(titles|languageCode)/.test(at)) {
    j = sent.findIndex((x) => /\/sitemaps\?\$select=sitemapid$/.test(x.url));
    sent[j].body.sitemapxml = mf.sitemap.xml;
  }
  return j < 0 ? null : { ...baseRerun(base), result: reportFrom(c, m, base), sent, modeled: [{ send: j, answer: 'captured' }] };
}
// The facts a settle line takes from its write's answer: the navigation's ETag (its body), the setting row's id (the entity id header).
function settleFacts(key, answer) {
  if (key === 'sitemap') { const e = answer && answer.body && answer.body['@odata.etag']; return typeof e === 'string' ? { etag: e } : undefined; }
  const h = answer && answer.headers && answer.headers['odata-entityid'];
  const id = typeof h === 'string' && (/\(([0-9a-f-]{36})\)$/i.exec(h) || [])[1];
  return id ? { rowId: id.toLowerCase() } : undefined;
}
function settleEffect(c, m, base) {
  const key = sendKey(c, base, m.k);
  const out = baseRerun(base);
  out.appended = clone(base.appended);
  const n = out.appended.findIndex((l, x) => x >= rerunBefore(base, 'send', m.k).appends && l.kind === 'settle' && l.key === key);
  const facts = settleFacts(key, mutate(c.sends[m.k].answer, m.path, m.op));
  if (facts) out.appended[n].facts = facts; else delete out.appended[n].facts;
  return out;
}
// The SDK's role and setting-definition lookups on a rerun (its own list encoded `%2C`): the line it binds from the answer, and the write.
//   no row     the role / definition is not there: left out (F) with its warning, its write and the lines after the bind not made
//   an id      bound as answered, and its write names it (answered as captured)
//   the root   the role's root bound as answered (absent or null: null)
function rerunLookupEffect(c, m, base) {
  const key = readKey(c, c.reads[m.k].path);
  const L = key === 'role lookup' ? LOOKUP.role : /^\/settingdefinitions\?/.test(c.reads[m.k].path) ? LOOKUP.definition : null;
  if (!L) return null;
  const out = baseRerun(base);
  out.appended = clone(base.appended);
  out.result = clone(base.result);
  out.sent = clone(base.sent);
  const from = rerunBefore(base, 'read', m.k).appends;
  const b = out.appended.findIndex((l, x) => x >= from && l.kind === 'bind' && l.key === L.key);
  const isWrite = (x) => (L.key === 'role' ? /\/appmoduleroles_association\/\$ref$/.test(x.url) : x.method === 'POST' && /\/appsettings$/.test(x.url));
  const p = m.path;
  const nv = valueAt(m.reads[m.k].answer, p);
  if (p.length === 3 && p[0] === 'body' && p[1] === 'value' && p[2] === 0 && m.op === 'remove') {
    const warning = exactly(L.missing);
    out.appended = [...out.appended.slice(0, b), { kind: 'outcome', key: L.key, disposition: 'F', warning },
      ...out.appended.slice(b + 1).filter((l) => l.key !== L.key)];
    out.sent = out.sent.filter((x) => !isWrite(x));
    out.result.warnings = [...(base.result.warnings || []), warning];
    return out;
  }
  const col = p[p.length - 1];
  if (p.length !== 4 || p[2] !== 0) return null;
  if (col === L.id && m.op === 'substitute') {
    out.appended[b].facts[L.fact] = lower(nv);
    const j = out.sent.findIndex(isWrite);
    out.sent[j] = swapped(out.sent[j], c.reads[m.k].answer.body.value[0][col], lower(nv));
    out.modeled = [...readdressed(c, m, Infinity), { send: j, answer: 'captured' }];
    return out;
  }
  if (L === LOOKUP.role && col === '_parentrootroleid_value') {
    out.appended[b].facts.roleRoot = typeof nv === 'string' ? lower(nv) : null;
    return out;
  }
  return null;
}
// A record's settle line with no facts the observer corroborates: the first corroboration persists the setting row it reads - also where a
// later read stops the rerun, which then stops as it did, after that line.
function unkeyedSettleEffect(c, m, base) {
  const l = c.lines[m.k];
  if (!(l.kind === 'settle' && l.key === 'setting' && keyOf(m.path) === '/facts' && m.op === 'remove')) return null;
  const row = c.reads.find((x) => /^\/appsettings\//.test(x.path) && !/%2C/.test(x.path));
  const out = baseRerun(base);
  out.appended = [{ kind: 'corroborate', key: 'setting', facts: { rowId: lower(row.answer.body.value[0].appsettingid) } }, ...clone(base.appended)];
  return out;
}
// ---- a record line no run writes: the reason the fold refuses it ------------------------------------------------------------------
// Each line is read where it stands, field by field, so a changed field is refused on its own line and for its own reason, in the fold's words
// (a value is named as nothing, null, a list, a record, 'text' or `number n`). Stated here from the journal's grammar - which fields each kind
// carries, which facts each binding names, the manifest's typed fields - and the mutation's new value, never from the replay's reason. Three
// changes are refused by a later line that relies on them: a publish flag flipped leaves the record's publish line naming no operation of this
// create, a navigation settled without its ETag leaves the change set's rollback with none bound, and the solution said to be a system one
// leaves its pages typed as no system solution's are.
const describeValue = (v) => {
  if (v === undefined) return 'nothing';
  if (Array.isArray(v)) return 'a list';
  if (v === null) return 'null';
  if (typeof v === 'string') return `'${v.length > 60 ? `${v.slice(0, 60)}\u2026` : v}'`;
  return typeof v === 'object' ? 'a record' : `${typeof v} ${String(v)}`;
};
const REQUIRED = {
  open: ['manifest'], bind: ['key', 'facts'], announce: ['key'], settle: ['key', 'disposition'], outcome: ['key', 'disposition', 'warning'],
  corroborate: ['key', 'facts'], 'rollback-announce': ['rollback'], 'rollback-settle': ['disposition'], 'next-attempt': ['attempt'], conflict: ['key', 'why'],
};
const ID_FIELDS = { app: ['id', 'icon'], sitemap: ['id'], solution: ['id'] };
const UNKNOWN = 'it has an unknown field inventoryAdded';
/** The first page whose type is not the one every page of this solution carries (null for a system solution's), or -1. */
function mistypedPage(mf) {
  const system = mf.solution.system === true;
  return mf.pages.findIndex((p) => (system ? p.type !== null : !(Number.isSafeInteger(p.type) && p.type === mf.pages[0].type)));
}
function manifestWhy(c, m, nv) {
  const p = m.path.slice(1);
  const M = (why, where = 'the manifest') => `could not be read: ${where}: ${why}`;
  const [f, g] = p;
  const mf = m.lines[0].manifest;
  if (!p.length) return m.op === 'null' ? M('null is not an object') : m.op === 'add' ? M(UNKNOWN) : `could not be read: journal line 1: it has no manifest`;
  if (p.length === 1) {
    if (m.op === 'remove') return M(`it has no ${f}`);
    if (m.op === 'add') {
      if (f === 'views') return M("'inventoryAdded' is not an id", 'the manifest view');
      if (f === 'pages') return M('it has no id', `the manifest page ${mf.pages.length - 1}`);
      return M(UNKNOWN, `the manifest ${f}`);
    }
    if (f === 'publish' && m.op === 'substitute') {
      const at = c.lines.findIndex((l) => l.key === 'publish');
      return at < 0 ? null : `could not be read: journal line ${at + 1}: 'publish' is not an operation of this create`;
    }
    if (f === 'service') return M(`its service root ${mf.service} is not a Web API root`);
    return M(`its ${f} is ${describeValue(nv)}`);
  }
  if (f === 'service') return M(`its service root ${mf.service} is not a Web API root`);
  if (f === 'views') {
    if (m.op === 'case') return M('a view id is not lower case');
    if (m.op === 'duplicate') return M('a view is listed twice');
    return M(`${describeValue(nv)} is not an id`, 'the manifest view');
  }
  if (f === 'pages') {
    const page = `the manifest page ${g}`;
    if (p.length === 2) {
      if (m.op === 'add') return M(UNKNOWN, page);
      if (m.op === 'null') return M('null is not an object', page);
      // A page more or fewer than the titles the report holds for them.
      return M('its report facts are malformed');
    }
    if (m.op === 'remove') return M(`it has no ${p[2]}`, page);
    if (p[2] === 'id') return m.op === 'case' ? M(`page ${g} is malformed`) : M(`${describeValue(nv)} is not an id`, `${page}`);
    return M(`page ${mistypedPage(mf)} is malformed`);
  }
  if (f === 'report') return m.op === 'remove' && p.length === 2 ? M(`it has no ${g}`, 'the manifest report') : M('its report facts are malformed');
  if (m.op === 'remove') return M(`it has no ${g}`, `the manifest ${f}`);
  if ((ID_FIELDS[f] || []).includes(g)) {
    if (m.op === 'case') return f === 'app' ? M(`its app ${g} is not lower case`) : M(`its ${f} is malformed`);
    return M(`${describeValue(nv)} is not an id`, `the manifest ${f} ${g}`);
  }
  if (f === 'app') return M(`its app ${g} is ${describeValue(nv)}`);
  if (f === 'sitemap') return g === 'profile' ? M(`its navigation was made by profile ${describeValue(nv)}, which this tool does not know`) : M('its sitemap is malformed');
  if (f === 'solution') return g === 'system' && m.op === 'substitute' ? M(`page ${mistypedPage(mf)} is malformed`) : M('its solution is malformed');
  return null;
}
/** The fold's exact reason for refusing the record a journal mutation made, or null where none is stated. */
function foldWhy(c, m) {
  const line = c.lines[m.k];
  const seq = m.k + 1;
  const p = m.path;
  const nv = valueAt(m.lines[m.k], p);
  const at = (why) => `could not be read: journal line ${seq}: ${why}`;
  const facts = (why) => `could not be read: journal line ${seq} facts: ${why}`;
  const [top, f] = p;
  if (top === 'seq') return at(`its sequence is ${describeValue(nv)}`);
  if (top === 'kind') {
    // A kind given as a one-element list still names its kind as a key, but is no kind a line is read as.
    if (m.op === 'wrap') return at(line.kind === 'open' ? 'the journal does not open with its manifest' : `${line.kind} is not handled`);
    return at(`${describeValue(nv)} is not a journal line kind`);
  }
  if (p.length === 1 && m.op === 'remove' && (REQUIRED[line.kind] || []).includes(top)) return at(`it has no ${top}`);
  if (top === 'key') return at(`${describeValue(nv)} is not an operation of this create`);
  if (top === 'manifest') return manifestWhy(c, m, nv);
  const d = describeValue(line.disposition);
  if (line.kind === 'settle') {
    if (top === 'disposition') return at(`${line.key} cannot settle as ${describeValue(nv)}: it never settles so`);
    if (top === 'provenance') return at(`${line.key} cannot settle as ${d}: ${describeValue(nv)} is not how it was proved to write nothing`);
    if (top !== 'facts') return null;
    if (p.length === 1) {
      if (m.op === 'null') return facts('null is not an object');
      if (m.op === 'add') return facts(UNKNOWN);
      const rb = c.lines.findIndex((l, n) => n > m.k && l.kind === 'rollback-announce' && l.rollback === 'batch');
      return line.key === 'sitemap' && rb >= 0 ? `could not be read: journal line ${rb + 1}: a change set is rolled back with no ETag of the navigation bound` : null;
    }
    if (m.op === 'remove') return facts(`it has no ${f}`);
    if (f === 'etag') return at(`${line.key} cannot settle as ${d}: ${describeValue(nv)} is not an ETag the platform issues`);
    if (f === 'rowId') return at(`${line.key} cannot settle as ${d}: the row its answer named is not an id`);
    return null;
  }
  if (line.kind === 'bind' && top === 'facts') {
    if (p.length === 1) return m.op === 'null' ? facts('null is not an object') : m.op === 'add' ? facts(UNKNOWN) : null;
    if (line.key === 'role') return m.op === 'remove' ? facts(`it has no ${f}`) : at('the role bound is not a role id with its root role id, or null');
    if (f === 'definitionId') return m.op === 'remove' ? facts('it has no definitionId') : at('the setting definition bound is not an id');
    // A POST binds its method alone; any other method is read as a PATCH, which names its row first.
    if (line.facts.method === 'POST') return facts('it has no rowId');
    return m.op === 'remove' ? facts(`it has no ${f}`) : at('the setting is bound to neither a POST nor a PATCH of a row with the text it held');
  }
  if (line.kind === 'outcome') {
    if (top === 'disposition') return at(`${line.key} cannot be ${describeValue(nv)} here: it never ends so`);
    if (top === 'warning') return at(`${line.key} cannot be ${d} here: its warning is not the SDK's`);
    return null;
  }
  if (line.kind === 'rollback-announce' && top === 'rollback') return at(`${describeValue(nv)} is not a rollback the SDK sends`);
  if (line.kind === 'rollback-settle' && top === 'disposition') return at(`a rollback cannot settle as ${describeValue(nv)}`);
  return null;
}

/** The expected outcome of a rerun cell: its plan's, with each value it names stated from the record, the capture and the mutation. */
function expectRerun(c, m, plan, base, markWriteOnce) {
  if (m.boundary === 'send-request') return sendRequestEffect(c, m, base, markWriteOnce);
  if (plan === 'same') return { ...baseRerun(base), modeled: readdressed(c, m, Infinity) };
  // A line is read where it stands; the open line's manifest also decides which later lines are this create's.
  if (plan === 'stop fold') {
    const why = foldWhy(c, m);
    return rerunStop(base, 'fold', why === null ? null : new RegExp(`^${esc(why)}$`));
  }
  if (plan === 'stop ingress') return rerunStop(base, 'ingress', ingressWhy(c, m));
  if (m.boundary === 'journal' && plan === 'stop resume') {
    const kept = base.unresolved ? unkeyedSettleEffect(c, m, base) : null;
    if (kept) return kept;
    const hit = PROOF.find(([p]) => p.test(keyOf(m.path)));
    return rerunStop(base, 'resume', hit ? readWhy(hit[1](c)) : null, { modeled: recordReaddressed(c, m) });
  }
  if (m.boundary === 'journal' && /^stop-after-diverged-send /.test(plan)) {
    const was = valueAt(c.lines[m.k], m.path);
    const now = valueAt(m.lines[m.k], m.path);
    const j = base.sent.findIndex((x) => lc(JSON.stringify(x)).includes(lc(was)));
    const key = sendKey(c, base, j);
    const sent = base.sent.slice(0, j + 1).map((x, n) => (n === j ? swapped(x, was, now) : x));
    return rerunStop(base, 'resume', sendWhy(key, `the answer to the ${esc(key)} request`), { appends: rerunBefore(base, 'send', j).appends, sent, modeled: [...recordReaddressed(c, m), { send: j, answer: 'captured' }] });
  }
  if (m.boundary === 'journal' && plan === 'reported') return { ...baseRerun(base), result: reportFrom(c, m, base) };
  if (m.boundary === 'journal' && /^finished /.test(plan)) return recordSendEffect(c, m, base) || unkeyedSettleEffect(c, m, base) || { plan };
  if (m.boundary === 'read' && /^finished /.test(plan)) return rerunLookupEffect(c, m, base) || { plan };
  if (m.boundary === 'send' && plan === 'finished lines') return settleEffect(c, m, base);
  if (m.boundary === 'read' && /^stop/.test(plan)) {
    const moved = readdressed(c, m, Infinity);
    // A value the later reads are addressed by: those reads answer as an address the environment does not hold, and the first proves nothing.
    const at = moved.length ? c.reads.findIndex((x, n) => n > m.k && moved[0].read === readdress(c, m, x.path)) : m.k;
    const b = rerunBefore(base, 'read', at);
    if (m.path[0] === 'error' && m.path[1] === 'message' && !/%2C/.test(c.reads[m.k].path)) {
      const { path } = c.reads[m.k];
      return rerunStop(base, 'resume', failedReadWhy(readKey(c, path), path, valueAt(m.reads[m.k], m.path)), { ...b, modeled: moved });
    }
    const flow = READ_FLOW[`${readKey(c, c.reads[m.k].path)} ${m.path[m.path.length - 1]}`];
    return rerunStop(base, 'resume', readWhy((flow && flow(valueAt(m.reads[m.k].answer, m.path))) || readKey(c, c.reads[at].path)), { ...b, modeled: moved });
  }
  if (m.boundary === 'send' && /^stop/.test(plan)) {
    const b = rerunBefore(base, 'send', m.k);
    return rerunStop(base, 'resume', sendWhy(sendKey(c, base, m.k)), { appends: b.appends, sends: m.k + 1 });
  }
  return { plan };
}

// ---- the views the pages pin -----------------------------------------------------------------------------------------------------
// The page backend reads each page - its project row, its file list, the content of each listed file, its conversation - and then the
// table definition of savedquery and one default view per table. Stated here from the capture: each read's role by its address, each
// page's tables from its captured config.json, each table's view from its captured savedqueries answer.
const PAGE_ROLES = [
  [/\/uxagentprojects\(/, 'project'], [/\/uxagentprojectfiles\?/, 'files'], [/\/filecontent\/\$value$/, 'content'],
  [/\/agentconversationmessages\?/, 'conversation'], [/\/EntityDefinitions\(/, 'definition'], [/\/savedqueries\?/, 'view'],
];
const GUID_OF = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
/** What the capture says the pins read: { raws, reads: [{ role, page, file, table }], pages: [{ id, title, tables }], views: { table: id } }. */
function pinsContext(raws, pages) {
  const reads = [];
  const files = {};
  let page = -1;
  for (const r of raws) {
    const role = PAGE_ROLES.find(([re]) => re.test(decodeURIComponent(r.url)))[1];
    if (role === 'project') page += 1;
    const read = { role, page: role === 'definition' || role === 'view' ? null : page };
    if (role === 'files') for (const row of r.answered.answer.body.value) files[row.uxagentprojectfileid] = row.filename.replace(/^.*\//, '');
    if (role === 'content') read.file = files[GUID_OF.exec(r.url)[0]];
    if (role === 'view') read.table = /returnedtypecode eq '([^']*)'/.exec(decodeURIComponent(r.url))[1];
    reads.push(read);
  }
  const out = pages.map((p) => ({ ...p }));
  raws.forEach((r, n) => { if (reads[n].file === 'config.json') out[reads[n].page].tables = JSON.parse(r.answered.answer.body.$bytes).dataSources; });
  const views = {};
  raws.forEach((r, n) => { if (reads[n].role === 'view') views[reads[n].table] = r.answered.answer.body.value[0].savedqueryid; });
  return { raws, reads, pages: out, views };
}
const rawWarning = (p) => `page ${p.id} (${JSON.stringify(p.title)}) is held as raw files, so the tables it reads are not known and no view was pinned for it`;
const noViewWarning = (t) => `table ${t} has no default public view to pin into the app, so the maker's "/" picker may not list it`;
const notFound = (url) => ({ raw: `get ${url}`, answer: '404' });
const NEXT_PAGE = 'https://contoso.crm.dynamics.com/api/data/v9.2/next?$skiptoken=1';
const viewRead = (env, t) => `${env.replace(/\/$/, '')}/api/data/v9.0/savedqueries?$select=savedqueryid&$filter=returnedtypecode%20eq%20'${t}'%20and%20querytype%20eq%200%20and%20isdefault%20eq%20true&$top=1`;
const address = (url) => url.split('?')[0];
const malformed = (url, got, who) => who === 'page'
  ? `HTTP 200 from ${address(url)}: fetchArtifact('genPage'): paginated read returned a malformed page \u2014 expected an OData 'value' array but got ${got}; refusing to return partial results.`
  : `HTTP 200 from ${address(url)}: queryRecords: read returned a malformed page \u2014 expected an OData 'value' array but got ${got}; refusing to read it as rows.`;
const unencodable = (id, type) => `Read the content of file '${id}' but the injected HttpClient returned a body this SDK cannot encode (${type}). Return the response as a string, Uint8Array, Buffer, or ArrayBuffer; a byte-returning transport is required to round-trip non-UTF8 assets.`;
// The files a page needs to be read as a source: without page.tsx, config.json or firstPrompt.json it is held as raw files; without its
// compiled output it is still a source. A config.json that is not listed gives the page no tables; one that is listed but cannot be read
// makes the page raw.
const SOURCE_FILES = new Set(['page.tsx', 'config.json', 'firstPrompt.json']);

/**
 * The pins (or the failure) one raw cell gives, stated from the capture and the mutation: { pins } or { failed }, with the reads the
 * replay modeled. `pc` is pinsContext of the unmutated reads.
 */
function expectPins(pc, m, env) {
  const was = pc.raws[m.s];
  const read = pc.reads[m.s];
  const page = read.page === null ? null : pc.pages[read.page];
  const k = keyOf(m.path);
  const v = valueAt(m.raws[m.s], m.path);
  const state = pc.pages.map((p) => ({ raw: false, tables: [...p.tables] }));
  const views = { ...pc.views };
  const warnings = [];
  const modeled = [];
  const prefix = page ? `could not read page ${page.id}: ` : '';
  const fail = (why, more = []) => ({ failed: why, modeled: [...modeled, ...more] });
  const missingPage = (more) => fail(`page ${page.id} does not exist in this environment`, more);
  // A file the page cannot read: the page is raw unless the file is only its compiled output.
  const unreadable = (file) => { if (SOURCE_FILES.has(file)) state[read.page].raw = true; };
  // A row the page does not hold: as unreadable, except config.json, whose absence gives the page no tables.
  const unlisted = (file) => { if (file === 'config.json') state[read.page].tables = []; else if (file === 'page.tsx') state[read.page].raw = true; };
  if (m.boundary === 'raw-request') {
    if (/^\/options/.test(k)) modeled.push({ raw: `get ${was.url}`, answer: 'captured' });
    else {
      // The address the backend asks for is no longer in the capture: it answers 404.
      modeled.push(notFound(was.url));
      if (read.role === 'project' || read.role === 'files' || read.role === 'conversation') return missingPage([]);
      if (read.role === 'definition' || read.role === 'view') return fail(`HTTP 404 from ${address(was.url)}: not found`);
      unreadable(read.file);
    }
  } else {
    if (k === '/answered/answer' && m.op === 'remove') return fail(`${prefix}Cannot read properties of undefined (reading 'status')`);
    if (k === '/answered/answer' && m.op === 'null') return fail(`${prefix}Cannot read properties of null (reading 'status')`);
    if (k === '/answered/answer/status' && m.op === 'null') return fail(`${prefix}Transport failure reaching ${address(was.url)}: request failed`);
    // A read is completed by a 200 alone (the SDK's `completedRead`): one with no status is no answer, and the list of a page's files, whose rows name the versions a
    // write is bound to, is evidence only when it is completed and names each file once, by a GUID.
    if (k === '/answered/answer/status' && m.op === 'remove' && read.role !== 'definition') return fail(`${prefix}Transport failure reaching ${address(was.url)}: request failed`);
    const noEvidence = (why, status = 200) => fail(`${prefix}HTTP ${status} from /uxagentprojectfiles (page ${page.id}): the file list of the page is no evidence of its files (${why}); refusing to return partial results.`);
    if (k === '/answered/answer/status' && read.role === 'files' && ['substitute', 'retype', 'wrap'].includes(m.op)) return noEvidence(`HTTP ${v}: it is not a completed read`, v);
    const body = /^\/answered\/answer\/body(.*)$/.exec(k);
    if (body) {
      const rest = body[1];
      const op = m.op;
      if (read.role === 'files' || read.role === 'conversation') {
        if (rest === '' && op === 'continuation') return missingPage([notFound(NEXT_PAGE)]);
        if ((rest === '' || rest === '/value') && (op === 'remove' || op === 'null')) return fail(prefix + malformed(was.url, rest === '/value' && op === 'null' ? 'null' : 'undefined (missing)', 'page'));
      }
      if (read.role === 'files') {
        const noId = (value) => noEvidence(`a row it lists has no valid id (uxagentprojectfileid: ${JSON.stringify(value ?? null)})`);
        if (rest === '/value' && op === 'add') return noId(null);
        const row = /^\/value\[(\d+)\](.*)$/.exec(rest);
        if (row) {
          const listed = was.answered.answer.body.value[Number(row[1])];
          const file = listed.filename.replace(/^.*\//, '');
          const field = row[2];
          if (field === '' && op === 'null') return noEvidence('a row it lists is not a JSON row');
          if (field === '' && op === 'remove') unlisted(file);
          if (field === '' && op === 'duplicate') return noEvidence(`it lists file '${listed.uxagentprojectfileid}' more than once`);
          if (field === '/filename' && ['null', 'remove', 'retype', 'substitute'].includes(op)) unlisted(file);
          // The compiled row is known by its type; one that loses its type, or is renamed, leaves a layout the maker does not write.
          if (field === '/filetype' && (op === 'null' || op === 'remove') && file === 'page.compiled') state[read.page].raw = true;
          if (field === '/filename' && op === 'substitute' && file === 'page.compiled') state[read.page].raw = true;
          if (field === '/filetype' && op === 'substitute') state[read.page].raw = true;
          if (field === '/uxagentprojectfileid') {
            if (['null', 'remove', 'retype', 'wrap'].includes(op)) return noId(op === 'remove' ? null : v);
            if (op === 'substitute') { modeled.push(notFound(`${env.replace(/\/$/, '')}/api/data/v9.0/uxagentprojectfiles(${v})/filecontent/$value`)); unreadable(file); }
          }
        }
      }
      if (read.role === 'content') {
        const id = GUID_OF.exec(was.url)[0];
        if (rest === '' && op !== 'add') return fail(prefix + unencodable(id, op === 'remove' ? 'undefined' : 'object'));
        if (rest === '' && op === 'add') return fail(prefix + unencodable(id, 'object'));
        if (rest === '/$bytes' && op !== 'substitute') return fail(prefix + unencodable(id, 'object'));
        const json = /^\/\$bytes\/\{json\}(.*)$/.exec(rest);
        if (json && read.file === 'config.json') {
          const at = json[1];
          const own = state[read.page];
          if (at === '/dataSources') {
            if (op === 'null') own.raw = true;
            if (op === 'remove') own.tables = [];
            if (op === 'add') own.tables = [...own.tables, 'inventoryadded'];
          }
          const one = /^\/dataSources\[(\d+)\]$/.exec(at);
          if (one) {
            const n = Number(one[1]);
            if (['null', 'retype', 'wrap'].includes(op)) own.raw = true;
            if (op === 'remove') own.tables = own.tables.filter((_, x) => x !== n);
            if (op === 'substitute') own.tables = own.tables.map((t, x) => (x === n ? `${t}~` : t));
          }
          if (at === '/model' && ['null', 'retype', 'wrap'].includes(op)) own.raw = true;
        }
        if (json && read.file === 'firstPrompt.json' && /^\/(userMessage|agentMessage)$/.test(json[1]) && ['null', 'retype', 'wrap'].includes(op)) state[read.page].raw = true;
      }
      if (read.role === 'definition') {
        if ((rest === '' || rest === '/EntitySetName') && (op === 'remove' || op === 'null')) return fail("could not resolve EntitySetName for 'savedquery'");
        if (rest === '/EntitySetName' && op !== 'case') return fail(`server-derived EntitySetName for 'savedquery' must be a valid OData identifier (letters, digits, underscore): got '${typeof v === 'string' ? v : typeof v}'`);
      }
      if (read.role === 'view') {
        if ((rest === '' || rest === '/value') && (op === 'remove' || op === 'null')) return fail(malformed(was.url, rest === '/value' && op === 'null' ? 'null' : 'undefined (missing)', 'view'));
        if ((rest === '/value[0]' && (op === 'remove' || op === 'null')) || (rest === '/value[0]/savedqueryid' && (op === 'remove' || op === 'null'))) delete views[read.table];
        if (rest === '/value[0]/savedqueryid' && (op === 'retype' || op === 'substitute')) views[read.table] = String(v);
      }
    }
  }
  // The pins: each table once, in the order the pages name them (a raw page names none), its view where it has one.
  const dataSources = [];
  state.forEach((s, n) => {
    if (s.raw) warnings.push(rawWarning(pc.pages[n]));
    else for (const t of s.tables) if (!dataSources.includes(t)) dataSources.push(t);
  });
  const viewIds = [];
  for (const t of dataSources) {
    if (!(t in pc.views)) return fail(`HTTP 404 from ${address(viewRead(env, t))}: not found`, [notFound(viewRead(env, t))]);
    if (t in views) viewIds.push(String(views[t]).toLowerCase());
    else warnings.push(noViewWarning(t));
  }
  return { pins: { dataSources, viewIds, warnings }, modeled };
}

module.exports = {
  differences, valueAt, esc, clone, lineWhere, stepWhere, firstOutcome, rerunOutcome, baseFirst,
  firstPlan, rerunPlan, pinsPlan, firstDefault, keyOfCall, lookupOf, whyFirst, modeledFirst, refusedIndex, refusedFirst, expectFirstDefault,
  navigationEffect, lookupEffect, newValue, LOOKUP, flowFirst, expectFirstFlow, withManifest, lower,
  rerunBefore, sendKey, readKey, rerunDefault, rerunStop, baseRerun, sendRequestEffect, expectRerun, ingressWhy, foldWhy, recordReaddressed, reportFrom,
  recordSendEffect, settleEffect, rerunLookupEffect, unkeyedSettleEffect, pinsContext, expectPins,
};
