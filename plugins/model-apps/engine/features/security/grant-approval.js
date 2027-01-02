'use strict';
// The approval key of a privilege grant (pure): one serializer for every place that prints, parses or compares one.
//
// A build that grants a role access to a table it cannot show it created in this invocation changes who can reach data that
// already exists, so that grant, unless the role already holds it, needs the maker's exact approval: `--authorize grant:role:<selector>/<table>/<vector>`. One key
// names ONE declared (role, table) pair and the complete access vector the spec declares for it:
//
//   grant:role:sales%20manager@root/contact/read=businessUnit,write=businessUnit
//   grant:role:field%20agent@00000000-0000-4000-8000-000000000001/product/read=organization
//   grant:role:id:00000000-0000-4000-8000-000000000002/account/read=user
//
//   <selector>  `<name>@root` or `<name>@<business unit GUID>` for a role named by name (a persona's role, or a roleGrants entry
//               with `role`), or `id:<role GUID>` for a roleGrants entry pinned by `roleId` - exactly as the spec declares it. The
//               name is trimmed and lower-cased (the SDK and the spec's own duplicate check identify a role that way); GUIDs are
//               lower-cased.
//   <table>     the table's logical name, lower-cased (the SDK resolves privileges by logical name).
//   <vector>    each declared access once, in the spec's access order (read, create, write, delete, append, appendTo, assign,
//               share), with the deepest depth any declaration on that table asks for; an omitted scope is `user`, as the SDK
//               reads it.
//
// The name and table are UTF-8 percent-encoded: every byte outside [a-z0-9._~-] becomes %XX with uppercase hex. So `/`, `@`,
// `,`, `=`, `:` and spaces in a role name can never be read as a delimiter, and two different names never share an encoding.
// Only the WHOLE token matches: a key is compared by string equality with the one this module serializes, never by prefix,
// subset or a looser parse - so a key approves exactly the grant it was printed for, and a changed grant needs a new key.
const ACCESS_ORDER = Object.freeze(['read', 'create', 'write', 'delete', 'append', 'appendTo', 'assign', 'share']);
const SCOPE_ORDER = Object.freeze(['user', 'businessUnit', 'parentChild', 'organization']);
const KEY_PREFIX = 'grant:role:';
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UNRESERVED = /^[a-z0-9._~-]$/;
// A Dataverse logical name, case-folded: a letter, then letters, digits or underscores. The spec's validator holds every granted table to
// the same pattern (contract/app-spec.js), so a table segment needs no encoding and can never carry a delimiter.
const TABLE_RE = /^[a-z][a-z0-9_]*$/;
// The engine's own UTF-8 encoder (no host Buffer: the engine also runs in a bare isolate); a lone surrogate is written as U+FFFD.
const { encodeUtf8 } = require('../../support/utf8.js');

function encodeSegment(text) {
  let out = '';
  for (const byte of encodeUtf8(text)) {
    const ch = String.fromCharCode(byte);
    out += byte < 0x80 && UNRESERVED.test(ch) ? ch : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

const fold = (v) => String(v).trim().toLowerCase();

// The selector of a declared role target: `{ name, businessUnitId? }` or `{ roleId }`.
function roleSelector(target) {
  if (target.roleId !== undefined) return `id:${fold(target.roleId)}`;
  return `${encodeSegment(fold(target.name))}@${target.businessUnitId ? fold(target.businessUnitId) : 'root'}`;
}

// The vector of one table's declarations: Map access -> deepest scope.
function vectorOf(accesses) {
  return ACCESS_ORDER.filter((a) => accesses.has(a)).map((a) => `${a}=${accesses.get(a)}`).join(',');
}

function serializeGrantKey(selector, table, accesses) {
  return `${KEY_PREFIX}${selector}/${encodeSegment(fold(table))}/${vectorOf(accesses)}`;
}

// Every grant the spec authors, one per declared (role, table) pair, with its key. The privileges the build adds by itself are
// NOT here: a persona's app-module read (persona-role-spec.js, unless `appAccess: false`) and a flow's backing-table grant
// (business-process-flows.js) are fixed accesses the build injects, decided elsewhere; only what the maker declared needs the
// maker's approval. A persona's jobs and `additionalPrivileges` are one role's declarations, merged per table.
//
// Each entry: { source: 'persona' | 'roleGrant', index, label, target, selector, table, accesses: Map, key }. `target` is
// `{ name, businessUnitId? }` or `{ roleId }`; `label` is how messages name the role ("Persona role 'Field Agent'",
// "Role 'Sales Manager'", "Role id <guid>").
function declaredGrants(spec) {
  const out = [];
  const add = (source, index, label, target, privileges) => {
    const byTable = new Map();
    for (const pr of privileges) {
      if (!pr || typeof pr.entity !== 'string' || !Array.isArray(pr.access)) continue;
      const table = fold(pr.entity);
      const scope = SCOPE_ORDER.includes(pr.scope) ? pr.scope : 'user';
      if (!byTable.has(table)) byTable.set(table, new Map());
      const accesses = byTable.get(table);
      for (const a of pr.access) {
        if (!ACCESS_ORDER.includes(a)) continue;
        const had = accesses.get(a);
        if (!had || SCOPE_ORDER.indexOf(scope) > SCOPE_ORDER.indexOf(had)) accesses.set(a, scope);
      }
    }
    const selector = roleSelector(target);
    for (const [table, accesses] of byTable) {
      if (!accesses.size) continue;
      out.push({ source, index, label, target, selector, table, accesses, key: serializeGrantKey(selector, table, accesses) });
    }
  };
  (Array.isArray(spec && spec.personas) ? spec.personas : []).forEach((p, i) => {
    if (!p || typeof p.persona !== 'string' || !p.persona.trim()) return;
    const name = p.persona.trim();
    const privileges = [];
    for (const j of Array.isArray(p.jobs) ? p.jobs : []) if (j && Array.isArray(j.privileges)) privileges.push(...j.privileges);
    if (Array.isArray(p.additionalPrivileges)) privileges.push(...p.additionalPrivileges);
    add('persona', i, `Persona role '${name}'`, { name, ...(p.businessUnitId ? { businessUnitId: p.businessUnitId } : {}) }, privileges);
  });
  (Array.isArray(spec && spec.roleGrants) ? spec.roleGrants : []).forEach((g, i) => {
    if (!g || !Array.isArray(g.privileges)) return;
    if (typeof g.roleId === 'string' && g.roleId.trim()) add('roleGrant', i, `Role id ${fold(g.roleId)}`, { roleId: g.roleId }, g.privileges);
    else if (typeof g.role === 'string' && g.role.trim()) add('roleGrant', i, `Role '${g.role.trim()}'`, { name: g.role.trim(), ...(g.businessUnitId ? { businessUnitId: g.businessUnitId } : {}) }, g.privileges);
  });
  return out;
}

// Said of a table whose whole definition lists no privilege, as the table of an N:N relationship does (live-verified: `"IsIntersect": true,
// "Privileges": []`): the SDK's own words (getEntityPrivileges), since no approval and no further run makes access to it possible.
const exposesNoPrivileges = (table) => `Entity '${table}' exposes no privileges (unknown or non-securable entity). No role can be given access to it, so take it out of the spec's grants`;

// The tables that hold the links of the N:N relationships a spec declares, by logical name: `intersectEntityName`, else the name the
// relationship is created under, which the SDK gives the table too. One the spec also declares among its tables is a table of its own.
function linkTables(spec) {
  const links = (Array.isArray(spec && spec.relationships) ? spec.relationships : []).filter((r) => r && r.type === 'ManyToMany');
  if (!links.length) return new Set();
  const { manyToManySchemaName } = require('../../contract/app-spec.js');
  const own = new Set((Array.isArray(spec.entities) ? spec.entities : []).filter((e) => e && typeof e.schemaName === 'string').map((e) => fold(e.schemaName)));
  return new Set(links.map((r) => fold(r.intersectEntityName || manyToManySchemaName(r, spec.solution && spec.solution.publisherPrefix))).filter((t) => !own.has(t)));
}

// Read one `grant:role:` token. Returns { selector, table, pair } for a token in canonical form, or { problem } - a token that
// is malformed, not canonical (another order, case or encoding, a repeated access, a missing depth) is refused rather than
// normalized, so the only token that can approve a grant is the one this module prints for it.
function parseGrantKey(token) {
  const text = String(token);
  if (!text.startsWith(KEY_PREFIX)) return { problem: 'does not start with grant:role:' };
  const parts = text.slice(KEY_PREFIX.length).split('/');
  if (parts.length !== 3) return { problem: 'is not <role>/<table>/<access>=<depth>,\u2026' };
  const [selector, table, vector] = parts;
  let selectorOk = false;
  if (selector.startsWith('id:')) selectorOk = GUID_RE.test(selector.slice(3));
  else {
    const at = selector.lastIndexOf('@');
    const name = at > 0 ? selector.slice(0, at) : '';
    const bu = at > 0 ? selector.slice(at + 1) : '';
    let decoded = null;
    try { decoded = decodeURIComponent(name); } catch { decoded = null; }
    selectorOk = decoded !== null && decoded === fold(decoded) && encodeSegment(decoded) === name && (bu === 'root' || GUID_RE.test(bu));
  }
  if (!selectorOk) return { problem: 'does not name a role as <name>@root, <name>@<business unit id> or id:<role id>, in lower case and percent-encoded' };
  if (!TABLE_RE.test(table)) return { problem: 'does not name a table by its lower-case logical name (a letter, then letters, digits or underscores)' };
  const accesses = new Map();
  for (const item of vector.split(',')) {
    const eq = item.indexOf('=');
    const access = eq > 0 ? item.slice(0, eq) : '';
    const depth = eq > 0 ? item.slice(eq + 1) : '';
    if (!ACCESS_ORDER.includes(access) || !SCOPE_ORDER.includes(depth) || accesses.has(access)) {
      return { problem: `names accesses as <access>=<depth>, each once (accesses: ${ACCESS_ORDER.join(', ')}; depths: ${SCOPE_ORDER.join(', ')})` };
    }
    accesses.set(access, depth);
  }
  if (serializeGrantKey(selector, table, accesses) !== text) return { problem: `lists its accesses out of order (the order is ${ACCESS_ORDER.join(', ')})` };
  return { selector, table, pair: `${selector}/${table}` };
}

// The approval of taking over a role that is there and not this app's (build/role-takeover.js): the persona, as its grants name it, and the id of the one role it is for.
//   replace:role:clerk@root/00000000-0000-4000-8000-000000000001
const replaceKey = (target, roleId) => `replace:role:${roleSelector(target)}/${fold(roleId)}`;
const personaTarget = (p) => ({ name: p.persona.trim(), ...(p.businessUnitId ? { businessUnitId: p.businessUnitId } : {}) });
// What is wrong with such a key for `spec`, or null. Whether the role id is the right one is only known once the role is read, and any other approves nothing.
function replaceKeyProblem(spec, token) {
  const m = /^replace:role:(.+)\/([^/]+)$/.exec(String(token));
  if (!m || !GUID_RE.test(m[2])) return 'is not replace:role:<role>@<business unit>/<role id> (give the whole approval the stop printed)';
  const personas = (Array.isArray(spec && spec.personas) ? spec.personas : []).filter((p) => p && typeof p.persona === 'string' && p.persona.trim());
  return personas.some((p) => roleSelector(personaTarget(p)) === m[1]) ? null : 'names no persona of this App Spec';
}

// Check the given `grant:role:` tokens against the spec's declared grants (no live facts needed). Returns
// { approved: Set<key>, problems: string[] }: a token must be one of the spec's keys, whole; a well-formed token for a declared
// (role, table) pair whose vector differs is refused with the key the spec needs now, and one naming no declared pair is refused.
function checkGrantTokens(spec, tokens) {
  const declared = declaredGrants(spec);
  const byKey = new Map(declared.map((g) => [g.key, g]));
  const byPair = new Map(declared.map((g) => [`${g.selector}/${encodeSegment(g.table)}`, g]));
  const approved = new Set();
  const problems = [];
  for (const token of tokens || []) {
    // The approval of a role that is there and not this app's (build/role-takeover.js), beside those of the grants.
    if (String(token).startsWith('replace:')) {
      const problem = replaceKeyProblem(spec, token);
      if (problem) problems.push(`--authorize ${token} ${problem}`); else approved.add(String(token));
      continue;
    }
    // Read first, then compare: a token approves only when it is a well-formed key AND the whole of one the spec prints, so a spec
    // that slipped past validation cannot make a malformed token approve anything.
    const parsed = parseGrantKey(token);
    if (parsed.problem) problems.push(`--authorize ${token}: ${parsed.problem}`);
    else if (byKey.has(token)) approved.add(token);
    else if (byPair.has(parsed.pair)) problems.push(`--authorize ${token} matched no grant; this build needs: --authorize ${byPair.get(parsed.pair).key}`);
    else problems.push(`--authorize ${token} matched no grant in this App Spec (no declared grant gives that role access to '${decodeURIComponent(parsed.table)}')`);
  }
  return { approved, problems };
}

// How a refusal or a plan words one grant's accesses: "contact - read at businessUnit, write at businessUnit".
function describeAccesses(grant) {
  return `${grant.table} \u2014 ${ACCESS_ORDER.filter((a) => grant.accesses.has(a)).map((a) => `${a} at ${grant.accesses.get(a)}`).join(', ')}`;
}

const hasGrants = (spec) => !!spec && ((Array.isArray(spec.personas) && spec.personas.length > 0) || (Array.isArray(spec.roleGrants) && spec.roleGrants.length > 0));

// The plan's lines for the grants: every candidate key, printed whole. A grant on a table the spec declares without `existing: true` may
// need none, but only an apply can know (its own create of that table, in that invocation), so it is printed with the conditional
// sentence; every other grant needs its key. The accesses the build adds on its own are marked so, and a persona's assignments are
// "requested", not claimed as done.
//
// `live` (engine/build/grant-plan.js, a live dry run) labels a line only with a fact it read: `persona(p)` 'new', 'reuse',
// 'unchanged' (its role holds exactly this set) or 'withFlow' (it does not, and a flow, whose table a plan does not read, may be why), `roleGrant(index)` the role's description, `table(name)` 'present' or 'absent', `held(g)`
// true when the role holds all of that grant, which then needs no key and prints none, as does one on a table this app's first build made
// (`firstBuild(g)`). Offline, what a role holds is not known, so every
// key is printed. A fact it did not read answers undefined: a persona or
// role line keeps its offline text, and a table line needs its key, as the apply treats a table it could not read; so an unread fact
// never reads as a confirmed one. No live answer adds a key: each line's key is the spec's.
const PERSONA_OFFLINE = 'If a same-name role in this business unit is eligible for reuse, its complete privilege set is replaced; if absent, a new role is created; otherwise apply refuses.';
const PERSONA_LIVE = Object.freeze({ new: 'a new role is created with these privileges.', reuse: 'an existing role is eligible for reuse; its complete privilege set is replaced.', unchanged: 'an existing role is reused; it already holds exactly these privileges, so they are not replaced.', withFlow: 'an existing role is eligible for reuse; its complete privilege set is replaced, unless it holds exactly these and its process flows\' own access.' });
function grantPlanLines(spec, live) {
  const lines = [];
  const declaredNew = new Set((Array.isArray(spec && spec.entities) ? spec.entities : [])
    .filter((e) => e && typeof e.schemaName === 'string' && e.existing !== true).map((e) => fold(e.schemaName)));
  const grants = declaredGrants(spec);
  const links = linkTables(spec);
  const lineOf = (g) => (links.has(g.table) ? `${g.label}: ${describeAccesses(g)}. The apply refuses: ${exposesNoPrivileges(g.table)}.` : grantPlanLine(g, declaredNew, live));
  (Array.isArray(spec && spec.personas) ? spec.personas : []).forEach((p, i) => {
    if (!p || typeof p.persona !== 'string' || !p.persona.trim()) return;
    const n = ((p.assignTo && p.assignTo.teams) || []).length + ((p.assignTo && p.assignTo.users) || []).length;
    const parts = [];
    if (n) parts.push(`${n} assignment${n === 1 ? '' : 's'} requested`);
    if (p.appAccess !== false) parts.push('appmodule \u2014 read at organization (added by the build)');
    const state = live ? live.persona(p) : undefined;
    lines.push(`Persona role '${p.persona.trim()}': ${PERSONA_LIVE[state] || PERSONA_OFFLINE}${parts.length ? ` Also: ${parts.join('; ')}.` : ''}`);
    for (const g of grants.filter((x) => x.source === 'persona' && x.index === i)) lines.push(lineOf(g));
  });
  for (const g of grants.filter((x) => x.source === 'roleGrant')) lines.push(lineOf(g));
  return lines;
}
// The conditional sentence only for a table the spec declares as new and, on a live dry run, that a read confirmed absent.
function grantPlanLine(g, declaredNew, live) {
  const absent = !live || live.table(g.table) === 'absent';
  const approval = live && live.held(g) ? 'Already held: no approval needed.' : live && live.firstBuild && live.firstBuild(g) ? 'Table made by this app\'s first build: no approval needed.' : declaredNew.has(g.table) && absent
    ? `No approval if this build confirms it created the table; otherwise: --authorize ${g.key}`
    : `needs: --authorize ${g.key}`;
  const role = live && g.source === 'roleGrant' ? live.roleGrant(g.index) : undefined;
  return `${g.label}${role ? ` (${role})` : ''}: ${describeAccesses(g)}. ${approval}`;
}

module.exports = { exposesNoPrivileges, linkTables, KEY_PREFIX, ACCESS_ORDER, SCOPE_ORDER, TABLE_RE, encodeSegment, roleSelector, serializeGrantKey, declaredGrants, parseGrantKey, replaceKey, personaTarget, checkGrantTokens, describeAccesses, hasGrants, grantPlanLines };
