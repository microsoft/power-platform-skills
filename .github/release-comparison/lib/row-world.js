'use strict';
// What the service does with SAMPLE ROWS, beyond the suite's fake, and what is on it afterwards. One of these per chain (rows.js).
//
// Added to the fake, each measured on a live environment:
//   - the FIRST insert into a table after a column was added to it tells a row whose id is taken as 400 0x80073002 with "Sql Number: 2627", every later one
//     as 412 0x80040237, which is what the fake answers;
//   - an account that reads only its own rows gets lists without the others' rows, and 403 0x80048306 for one it asks for by its id (404 0x80040217 where there is
//     none); one with no read right gets 403 0x80040220 for either.
//
// Every sample row of the scenarios has a note that no other row of its table has, and a row an insert made is known by the note that was sent for it: it is the
// same one after somebody renames it, or gives it a name in the App Spec, and WRONG (below) needs no version's word.
const API = /^.*?\/api\/data\/v9\.\d/;
const CREATE_MULTIPLE = /^\/([a-z_]\w*)\/Microsoft\.Dynamics\.CRM\.CreateMultiple$/;
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const refusal = (statusCode, code, message = 'refused') => json(statusCode, { error: { code, message } });
const SQL_DUPLICATE = () => refusal(400, '0x80073002', 'Sql error: The operation attempted to insert a duplicate value for an attribute with a unique constraint. CRM ErrorCode: -2147012606 Sql ErrorCode: -2146232060 Sql Number: 2627');
// No answer at all: the connection is closed (the suite's harness, memory-budget.js, for an answer that says `reset`).
const RESET = Object.freeze({ reset: true, statusCode: 0 });

/** `specOf()`: the App Spec of the run as it stands. */
function createRowWorld({ specOf }) {
  let org = null;
  const made = new Map(); // id -> { set, note, step }
  const columnsAt = new Map(); // entity set -> how many columns its table had at the last insert
  let step = 0;
  let before = new Map(); // id -> the row's text, when the step began
  const bare = (id) => String(id).toLowerCase().replace(/[{}]/g, '');
  const tableOf = (set) => org.infoOfSet(set).logical;
  const setOf = (logical) => `${logical}s`; // as the fake names the set of a table a build makes
  const asked = (request) => decodeURIComponent(request.url).replace(API, '');

  const alive = (set) => [...made].filter(([id, m]) => m.set === set && org.rowsOf(set).has(id));

  async function send(request) {
    const path = asked(request);
    const many = request.method === 'POST' && CREATE_MULTIPLE.exec(path);
    const one = request.method === 'POST' && /^\/(contoso_\w+)(?:\?|$)/.exec(path);
    const set = (many || one || [])[1];
    if (!set || !org.infoOfSet(set)) return org.request(request);
    const own = org.infoOfSet(set).id;
    const { Targets: targets = null, ...single } = JSON.parse(request.body || '{}');
    const rows = many ? targets : [single];
    const columns = org.metadata.tables.get(tableOf(set)).Attributes.size;
    const fresh = columnsAt.has(set) && columnsAt.get(set) !== columns;
    columnsAt.set(set, columns);
    if (fresh && rows.some((row) => row[own] && org.rowsOf(set).has(bare(row[own])))) return SQL_DUPLICATE();
    const answer = await org.request(request);
    if (answer.statusCode >= 300) return answer;
    const ids = many ? JSON.parse(answer.body).Ids : [/\(([^)]+)\)$/.exec(answer.headers['odata-entityid'])[1]];
    ids.forEach((id, i) => made.set(bare(id), { set, note: rows[i].contoso_note, step }));
    return answer;
  }

  // --- what a step's requests meet ------------------------------------------------------------------------------------------------------------
  /** `serve` of a step (lib/chain.js): each rule may answer a request; the first that does wins, and the service answers the rest. */
  const serve = (rules) => async (request, ctx) => {
    org = ctx.org;
    const path = asked(request);
    for (const rule of rules) { const answer = await rule({ request, path, method: request.method, send, org }); if (answer) return answer; }
    return send(request);
  };
  const inserts = (logical) => ({ method, path }) => method === 'POST' && path === `/${setOf(logical)}/Microsoft.Dynamics.CRM.CreateMultiple`;
  const nth = (is, n, what) => { let seen = 0; return (q) => (is(q) && (seen += 1) === n ? what(q) : null); };
  let held = null;
  const rules = {
    /** The insert is done, and its answer lost. */
    answerLost: (logical, n = 1) => nth(inserts(logical), n, async ({ request }) => { await send(request); return RESET; }),
    /** The insert is on its way when the command gives up; `arrives` lets it in just before the next one, and `arrived` before a step begins. */
    onItsWay: (logical, n = 1) => nth(inserts(logical), n, ({ request }) => { held = request; return RESET; }),
    arrives: (logical) => nth(inserts(logical), 1, async () => { await landHeld(); return null; }),
    /** The same, and a column is added after it arrived: the next insert is the first since. */
    arrivesUnseen: (logical) => nth(inserts(logical), 1, async () => { await landHeld(); columnsAt.set(setOf(logical), -1); return null; }),
    /** Refused outright, nothing done. */
    refused: (is, code = 504, body = '') => (q) => (is(q) ? { statusCode: code, headers: {}, body } : null),
    refusedAt: (is, n, answer) => nth(is, n, () => answer),
    /** Another account: `see` is 'own' (its own rows) or 'none'. It reads what it made itself in this step. */
    hides: (logicals, see) => async ({ request, path, method }) => {
      const read = method === 'GET' && /^\/([a-z_]\w*)(?:\(([^)]*)\))?(?:\?|$)/.exec(path);
      const logical = read && logicals.find((name) => setOf(name) === read[1]);
      if (!logical) return null;
      if (see === 'none') return refusal(403, '0x80040220', 'Principal user is missing the read privilege');
      const mine = (id) => made.has(bare(id)) && made.get(bare(id)).step === step;
      if (read[2] !== undefined) { const id = bare(read[2]); return mine(id) ? null : org.rowsOf(read[1]).has(id) ? refusal(403, '0x80048306', 'Principal user does not have ReadAccess') : refusal(404, '0x80040217', 'Does Not Exist'); }
      const answer = await org.request(request);
      const body = JSON.parse(answer.body);
      const { id } = org.infoOfSet(read[1]);
      body.value = body.value.filter((row) => mine(row[id]));
      if (body['@odata.count'] !== undefined) body['@odata.count'] = body.value.length;
      return json(answer.statusCode, body);
    },
    /** Every key of the table is answered with this state of its index. */
    keyIndex: (logical, state) => async ({ request, path, method }) => {
      if (method !== 'GET' || !path.toLowerCase().startsWith(`/entitydefinitions(logicalname='${logical}')/keys`)) return null;
      const answer = await org.request(request);
      const body = JSON.parse(answer.body);
      return json(answer.statusCode, { ...body, value: body.value.map((key) => ({ ...key, EntityKeyIndexStatus: state })) });
    },
  };
  async function landHeld() {
    if (!held) throw new Error('no insert was on its way');
    const request = held;
    held = null;
    const answer = await send(request);
    if (answer.statusCode >= 300) throw new Error(`the insert on its way was refused: ${answer.statusCode} ${answer.body}`);
  }

  // --- what somebody else does between two commands ---------------------------------------------------------------------------------------------
  const rowIn = (logical, note) => {
    const [row] = org.find(setOf(logical), (r) => r.contoso_note === note);
    if (!row) throw new Error(`${logical} has no row with the note ${note}`);
    return row;
  };
  const by = async (method, path, body) => {
    const answer = await org.request({ method, url: `${org.API}${path}`, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    if (answer.statusCode >= 300) throw new Error(`${method} ${path}: ${answer.statusCode} ${answer.body}`);
    return answer;
  };
  const maker = {
    rename: (logical, note, name) => by('PATCH', `/${setOf(logical)}(${rowIn(logical, note)[`${logical}id`]})`, { contoso_name: name }),
    remove: (logical, note) => by('DELETE', `/${setOf(logical)}(${rowIn(logical, note)[`${logical}id`]})`),
    arrived: landHeld,
    /** The depth at which the account of the next step may read these tables: null is the maker's own, all of them. */
    reads: (logicals, depth) => { for (const name of logicals) { const right = org.metadata.tables.get(name).Privileges.find((p) => p.PrivilegeType === 'Read').Name; if (depth === null) org.callerPrivileges.delete(right); else org.callerPrivileges.set(right, depth ? [{ Depth: depth }] : []); } },
  };

  // --- what is on the service --------------------------------------------------------------------------------------------------------------------
  const tables = () => specOf().entities.map((e) => e.schemaName).filter((name) => org.metadata.tables.has(name));
  const parentOf = (row) => { const at = Object.entries(row).find(([k, v]) => /^_contoso_\w+_value$/.test(k) && v); return at ? bare(at[1]) : null; };
  const nameOf = (row) => `${row.contoso_name ? `"${row.contoso_name}"` : '(no name)'} ${row.contoso_note}`;
  const holder = (id) => tables().map((name) => org.rowsOf(setOf(name)).get(id)).find(Boolean);
  const textOf = (row) => { const up = parentOf(row); return `${nameOf(row)}${up ? ` under ${nameOf((holder(up) || { data: { contoso_note: '(a row that is gone)' } }).data)}` : ''}`; };
  const texts = () => new Map(tables().flatMap((name) => [...org.rowsOf(setOf(name))].map(([id, row]) => [id, `${name}: ${textOf(row.data)}`])));

  /** The rows there, a line each kind, sorted: `contoso_log: (no name) a x2`. */
  function rows() {
    const counts = new Map();
    for (const text of texts().values()) counts.set(text, (counts.get(text) || 0) + 1);
    return [...counts].map(([text, n]) => `${text}${n > 1 ? ` x${n}` : ''}`).sort();
  }

  /** What is wrong on the service after a step, whatever the command said: no reviewed entry can explain one of these in the version under test. */
  function wrong({ exit, stderr }) {
    const out = [];
    const spec = specOf();
    const now = texts();
    for (const [id, text] of before) if (!now.has(id)) out.push(`a row that was there is gone: ${text}`); else if (now.get(id) !== text) out.push(`a row that was there was changed: ${text} became ${now.get(id)}`);
    for (const logical of tables()) {
      const set = setOf(logical);
      const count = new Map();
      for (const [, { note }] of alive(set)) count.set(note, (count.get(note) || 0) + 1);
      for (const [note, n] of count) if (n > 1) out.push(`a sample row was added ${n} times: ${logical} ${note}`);
      const sample = (spec.sampleData || {})[logical] || [];
      for (const row of sample) {
        const mine = alive(set).filter(([, m]) => m.note === row.contoso_note);
        const there = [...org.rowsOf(set).values()].some(({ data }) => data.contoso_note === row.contoso_note);
        const { entity, match } = row.$parent || {};
        const parent = entity && spec.sampleData[entity].find((p) => Object.entries(match).every(([k, v]) => p[k] === v));
        for (const [id] of mine) {
          const up = parentOf(org.rowsOf(set).get(id).data);
          const is = up ? (made.get(up) || { note: 'a row no command made' }).note : null;
          if (is !== (parent ? parent.contoso_note : null)) out.push(`a row is under another one than the App Spec says: ${logical} ${row.contoso_note} is under ${is}`);
        }
        if (exit === 0 && !there && !new RegExp(`WARNING:[^\\n]*\\b${logical}\\b`).test(stderr)) out.push(`the command ended well, and says nothing of a row that is not there: ${logical} ${row.contoso_note}`);
      }
    }
    return [...new Set(out)].sort();
  }

  return {
    serve, rules, maker, inserts,
    begin: (ctx) => { org = ctx.org; step += 1; },
    /** After what is done between two commands: what a step may not take away starts here. */
    began: () => { before = texts(); },
    facts: (ended) => ({ server: rows(), wrong: wrong(ended) }),
  };
}

module.exports = { createRowWorld, json, refusal, RESET };
