#!/usr/bin/env node
'use strict';
// Maintainer check, run by hand against a development environment: whether Dataverse answers a build's creates as the build requires, in
// the places where neither its documentation nor a capture in this repository says so (docs/architecture.md, "What a create's answer names").
//
//   az login
//   node scripts/check-create-answers-live.js https://contoso.crm.dynamics.com
//
// It runs the plugin's own build phases - a solution, a global choice, two tables, columns made together and one at a time, a Customer
// column, a 1:N and an N:N relationship, sample rows - listens to the raw answers, reads back what was made, and prints one line for each
// answer. Ids and the environment's address are masked, so the output can be shared. The sign-in needs rights to customize, as a build does.
//
// Everything it makes carries a prefix of its own, new for each run, and is deleted at the end, also after a failure or Ctrl+C.
// Exit code: 0 every answer is as required, 1 one is not (or the build stopped), 2 it could not run, or something it made is still there.

const crypto = require('node:crypto');
const HOST = '../../../../plugins/model-apps/scripts/host/';
const { makeRunner, provisionSolution, provisionDataModel, provisionSampleData } = require(`${HOST}entity-provision.js`);

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const BARE = new RegExp(`^${GUID.source}$`, 'i');
const lower = (value) => String(value === undefined || value === null ? '' : value).toLowerCase();
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function specOf(p, later) {
  const column = (name, type, more = {}) => ({ schemaName: `${p}_${name}`, displayName: name, type, ...more });
  const choice = { globalChoice: `${p}_level` };
  const table = (name, columns) => ({ schemaName: `${p}_${name}`, displayName: `${p} ${name}`, pluralName: `${p} ${name}s`, primaryAttribute: { schemaName: `${p}_name`, displayName: 'Name' }, columns });
  return {
    solution: { uniqueName: `${p}check`, publisherPrefix: p }, app: { name: `${p} check` },
    globalChoices: [{ name: `${p}_level`, displayName: `${p} level`, options: [{ label: 'Low' }, { label: 'High' }] }],
    entities: [
      // The first attempt makes the ordinary columns in one request; a table that exists gets its new columns one at a time.
      table('ticket', [column('text', 'Text'), column('number', 'Integer'), column('flag', 'Boolean'), column('when', 'DateTime'), column('choice', 'Choice', choice), column('client', 'Customer'),
        ...(later ? [column('text2', 'Text'), column('memo2', 'Memo'), column('decimal2', 'Decimal'), column('choice2', 'Choice', choice)] : [])]),
      table('note', []),
    ],
    relationships: [
      { type: 'OneToMany', schemaName: `${p}_ticket_note`, referenced: `${p}_ticket`, referencing: `${p}_note`, lookup: { schemaName: `${p}_TicketId`, displayName: 'Ticket' } },
      { type: 'ManyToMany', schemaName: `${p}_ticket_note_nn`, entity1: `${p}_ticket`, entity2: `${p}_note` },
    ],
    sampleData: {
      [`${p}_ticket`]: ['Delta', 'Alpha', 'Charlie', 'Echo', 'Bravo'].map((name) => ({ [`${p}_name`]: name })),
      [`${p}_note`]: ['Zulu', 'Yankee'].map((name, i) => ({ [`${p}_name`]: name, $parent: { entity: `${p}_ticket`, match: { [`${p}_name`]: ['Echo', 'Alpha'][i] } } })),
    },
  };
}

// The id a header names, `https://<env>/api/data/v9.0/EntityDefinitions(<table id>)/Attributes(<column id>)`, when its last segment is `set`'s.
const idIn = (value, set) => { const at = /\/([A-Za-z_.]+)\(([^()]*)\)\/?$/.exec(String(value).split('?')[0]); return at && at[1] === set && BARE.test(at[2]) ? lower(at[2]) : null; };
const headerOf = (headers, name) => Object.entries(headers || {}).filter(([k]) => k.toLowerCase() === name).map(([, v]) => String(v));

// The operations of a change set and the parts of its answer, by Content-ID: { name } of the column sent, { status, headers } of the part.
function partsOf(text) {
  const parts = new Map();
  for (const piece of String(text).split(/^--changeset\S*\r?$/m).slice(1)) {
    const id = /^Content-ID:[ \t]*(\d+)/im.exec(piece);
    if (!id) continue;
    const status = /^HTTP\/1\.1 (\d{3})/m.exec(piece);
    parts.set(Number(id[1]), {
      name: lower((/"SchemaName":\s*"([^"]+)"/.exec(piece) || [])[1]), status: status ? Number(status[1]) : null,
      headers: Object.fromEntries([...piece.matchAll(/^(OData-EntityId|Location):[ \t]*(\S+)/gim)].map((m) => [m[1], m[2]])),
    });
  }
  return parts;
}

async function check(env, { httpClient, print = (line) => process.stdout.write(`${line}\n`), sleep = wait, prefix = `zz${crypto.randomBytes(3).toString('hex')}` } = {}) {
  const { createMakerSdk, createNodeWorkspaceStorage } = require(`${HOST}maker-sdk.js`);
  const { makeTempWorkspace, sdkWorkspace } = require(`${HOST}temp-workspace.js`);
  const client = httpClient || require(`${HOST}sdk-http-client.js`).createAzHttpClient(env, require(`${HOST}node-transport.js`).nodeTransport(env));
  const mask = (text) => String(text).replace(GUID, '<id>').split(env).join('<env>').split(prefix).join('<prefix>');
  const results = [];
  const say = (state, what, seen = '') => { results.push(state); print(`${state.padEnd(8)} ${what}${seen ? ` - ${mask(seen)}` : ''}`); };
  // Every write's request and raw answer, as the build's own client answered it. After Ctrl+C no request but the clean-up's is sent.
  const heard = [];
  let [stopped, cleaning] = [false, false];
  const listening = new Proxy(client, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      return async (...args) => {
        if (stopped && !cleaning) throw new Error('interrupted');
        const res = await Reflect.apply(value, target, args);
        if (/^post/.test(String(key)) && res) heard.push({ path: decodeURIComponent(String(args[0])).replace(/^.*\/api\/data\/v[\d.]+/, ''), sent: typeof args[1] === 'string' ? args[1] : JSON.stringify(args[1]), res });
        return res;
      };
    },
  });
  const interrupt = () => { stopped = true; print('Interrupted: deleting what was made.'); };
  process.on('SIGINT', interrupt);
  const dirs = [makeTempWorkspace('create-answers-'), makeTempWorkspace('create-answers-')];
  const { holdSdk, cleanup } = sdkWorkspace(dirs);
  let raw = null;
  let left = [];
  let started = false;
  try {
    const sdk = holdSdk(createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dirs[0]), instanceUrl: env, httpClient: listening, solutionUniqueName: `${prefix}check` }));
    await sdk.initWorkspace();
    const provision = holdSdk(createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dirs[1]), instanceUrl: env, httpClient: listening }));
    await provision.initWorkspace();
    raw = provision.dataverse;
    const org = await raw.get('/organizations?$select=languagecode');
    if (org.status !== 200) throw new Error(`the environment could not be read: HTTP ${org.status}`);
    const language = org.body.value[0].languagecode;
    print(`Everything this run makes is named ${prefix}... and is deleted at the end.`);
    started = true;
    await answers({ sdk, provision, raw, prefix, language, heard, say, sleep });
  } catch (error) {
    say('DIFFERS', 'the build completes', error && error.message);
  } finally {
    cleaning = true;
    if (started) left = await remove(raw, prefix, sleep);
    process.removeListener('SIGINT', interrupt);
    cleanup();
  }
  if (left.length) print(`STILL THERE, delete by hand: ${left.join(', ')}`);
  else if (started) print('Everything this run made is deleted.');
  return !started || left.length ? 2 : results.some((r) => r !== 'OK') ? 1 : 0;
}

async function answers({ sdk, provision, raw, prefix, language, heard, say, sleep }) {
  const [ticket, note] = [`${prefix}_ticket`, `${prefix}_note`];
  const runner = makeRunner({ emit: () => {}, total: 99 });
  const createdTables = new Set();
  const build = (spec) => provisionDataModel({ sdk, provision, runner, spec, apply: true, preResolvedLanguageCode: language, provisionedLanguages: async () => [language], sleep, warn: () => {}, createdTables });
  const seed = (spec, dataModel) => provisionSampleData({ sdk, provision, runner, spec, dataModel, writeStderr: () => {} });
  const idOf = async (path) => { const res = await raw.get(`${path}?$select=MetadataId`); return res.status === 200 ? lower(res.body.MetadataId) : null; };
  const columnId = (name) => idOf(`/EntityDefinitions(LogicalName='${ticket}')/Attributes(LogicalName='${name}')`);
  await provisionSolution({ sdk, provision, runner, solution: { uniqueName: `${prefix}check`, publisherPrefix: prefix } });
  await build(specOf(prefix, false));
  // The same run again, as the build's own retry makes it: what it finds must carry the ids it was made with.
  const spec = specOf(prefix, true);
  const model = await build(spec);
  const first = await seed(spec, model);
  const inserts = heard.filter((h) => /CreateMultiple$/.test(h.path));
  const second = await seed(spec, model);
  say('OK', 'the build completes, and its own retry finds everything under the ids it was made with');

  // 1. The columns made in one request. A part need not state an id; one that does must state its column's.
  const batch = heard.find((h) => h.path === '/$batch');
  const [asked, told] = batch ? [partsOf(batch.sent), partsOf(batch.res.body)] : [new Map(), new Map()];
  let [wrong, nameless, seen] = [asked.size === 0 || asked.size !== told.size, 0, ''];
  for (const [n, op] of asked) {
    const part = told.get(n) || { headers: {} };
    const own = await columnId(op.name);
    const values = Object.values(part.headers);
    seen = seen || Object.entries(part.headers).map(([k, v]) => `${k}: ${v}`).join('; ');
    if (!values.length) nameless += 1;
    if (!own || !(part.status >= 200 && part.status < 300) || values.some((v) => idIn(v, 'Attributes') !== own)) wrong = true;
  }
  say(wrong ? 'DIFFERS' : 'OK', 'columns made in one request: one part per column under its own Content-ID, stating that column\'s id or none', `${asked.size} sent, ${told.size} parts, ${nameless} without an id; ${seen || 'no id header'}`);

  // 2. One create at a time: the id headers, `Location` too when it is sent, end in the id of the thing made and in no cast of its type.
  const all = [];
  const single = async (what, set, of) => {
    const made = heard.filter((h) => h.path === of.path && h.res.status < 300);
    let [bad, shape] = [made.length === 0, ''];
    for (const h of made) {
      const sent = JSON.parse(h.sent);
      const own = await of.id(sent);
      all.push(own);
      const stated = [...headerOf(h.res.headers, 'odata-entityid'), ...headerOf(h.res.headers, 'location')];
      const line = `odata-entityid: ${headerOf(h.res.headers, 'odata-entityid').join(', ') || 'none'}; location: ${headerOf(h.res.headers, 'location').join(', ') || 'none'}`;
      const differs = !own || !stated.length || stated.some((v) => idIn(v, set) !== own);
      if (differs || !shape) shape = line;
      bad = bad || differs;
    }
    say(bad ? 'DIFFERS' : 'OK', `${what}: each id header, Location too when sent, ends in the id of what was made`, `${made.length} made; ${shape}`);
  };
  await single('a table', 'EntityDefinitions', { path: '/EntityDefinitions', id: (b) => idOf(`/EntityDefinitions(LogicalName='${lower(b.SchemaName)}')`) });
  await single('a column on its own', 'Attributes', { path: `/EntityDefinitions(LogicalName='${ticket}')/Attributes`, id: (b) => columnId(lower(b.SchemaName)) });
  await single('a relationship', 'RelationshipDefinitions', { path: '/RelationshipDefinitions', id: (b) => idOf(`/RelationshipDefinitions(SchemaName='${b.SchemaName}')`) });
  await single('a global choice', 'GlobalOptionSetDefinitions', { path: '/GlobalOptionSetDefinitions', id: (b) => idOf(`/GlobalOptionSetDefinitions(Name='${b.Name}')`) });

  // 3. A Customer column: its action answers a body; a header, if one comes, may name a column only when it is this one.
  const action = heard.find((h) => h.path === '/CreateCustomerRelationships');
  const body = (action && action.res.body) || {};
  const client = await columnId(`${prefix}_client`);
  all.push(client);
  const relations = Array.isArray(body.RelationshipIds) ? body.RelationshipIds.map(lower) : [];
  const headers = action ? [...headerOf(action.res.headers, 'odata-entityid'), ...headerOf(action.res.headers, 'location')] : [];
  const sound = !!client && lower(body.AttributeId) === client && !relations.includes(client) && headers.every((v) => !/\/Attributes\([^()]*\)\/?$/.test(v) || idIn(v, 'Attributes') === client);
  say(sound ? 'OK' : 'DIFFERS', 'a Customer column: AttributeId is the column\'s id and none of the RelationshipIds', `AttributeId ${body.AttributeId ? '<id>' : 'none'}, ${relations.length} RelationshipIds, headers: ${headers.join(', ') || 'none'}`);

  // 4. No two things of any kind share a MetadataId.
  const ids = all.filter(Boolean);
  say(new Set(ids).size === ids.length ? 'OK' : 'DIFFERS', 'tables, columns, relationships and choices have different ids', `${ids.length} read`);

  // 5. The ids of inserted rows come in the order the rows were sent.
  let [ordered, count] = [inserts.length === 2, 0];
  for (const h of inserts) {
    const set = h.path.split('/')[1];
    const rows = await raw.get(`/${set}?$select=${prefix}_name`);
    const key = set.startsWith(ticket) ? `${ticket}id` : `${note}id`;
    const nameOf = new Map(((rows.body && rows.body.value) || []).map((r) => [lower(r[key]), r[`${prefix}_name`]]));
    const targets = JSON.parse(h.sent).Targets;
    const got = (h.res.body && h.res.body.Ids) || [];
    count += targets.length;
    if (got.length !== targets.length || targets.some((t, i) => !BARE.test(got[i]) || nameOf.get(lower(got[i])) !== t[`${prefix}_name`])) ordered = false;
  }
  say(ordered ? 'OK' : 'DIFFERS', 'sample rows: CreateMultiple answers one bare id per row, in the order the rows were sent', `${count} rows in ${inserts.length} inserts`);
  // 6. The lookup of a later build finds the same rows under the same ids.
  const same = JSON.stringify(first.records).toLowerCase() === JSON.stringify(second.records).toLowerCase() && heard.filter((h) => /CreateMultiple$/.test(h.path)).length === inserts.length;
  say(same ? 'OK' : 'DIFFERS', 'sample rows: a later build finds them under the ids they were inserted with, and inserts none');
}

// Deletes everything named with the run's prefix, what refers before what is referred to, and answers the names of what is still there.
async function remove(raw, prefix, sleep) {
  // Each answers the path of the thing by its id, or null once a read shows that it is gone.
  const rowPath = async (set, id, name) => {
    const res = await raw.get(`/${set}?$select=${id}&$filter=uniquename eq '${name}'`);
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    return res.body.value.length ? `/${set}(${res.body.value[0][id]})` : null;
  };
  const metadataPath = async (set, key, name) => {
    const res = await raw.get(`/${set}(${key}='${name}')?$select=MetadataId`);
    if (res.status === 404) return null;
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    return `/${set}(${res.body.MetadataId})`;
  };
  const things = [
    [`relationship ${prefix}_ticket_note_nn`, () => metadataPath('RelationshipDefinitions', 'SchemaName', `${prefix}_ticket_note_nn`)],
    [`table ${prefix}_note`, () => metadataPath('EntityDefinitions', 'LogicalName', `${prefix}_note`)], [`table ${prefix}_ticket`, () => metadataPath('EntityDefinitions', 'LogicalName', `${prefix}_ticket`)],
    [`global choice ${prefix}_level`, () => metadataPath('GlobalOptionSetDefinitions', 'Name', `${prefix}_level`)],
    [`solution ${prefix}check`, () => rowPath('solutions', 'solutionid', `${prefix}check`)], [`publisher ${prefix}publisher`, () => rowPath('publishers', 'publisherid', `${prefix}publisher`)],
  ];
  const left = [];
  for (const [name, at] of things) {
    let gone = false;
    // A delete can be refused while the environment still works on the one before it, so each is tried a few times, and only a read shows it gone.
    for (let attempt = 0; attempt < 6 && !gone; attempt += 1) {
      if (attempt > 0) await sleep(10000);
      try {
        const path = await at();
        if (path !== null) await raw.delete(path);
        gone = path === null || (await at()) === null;
      } catch { /* tried again */ }
    }
    if (!gone) left.push(name);
  }
  return left;
}

if (require.main === module) {
  const { dataverseOrigin } = require(`${HOST}dataverse-auth.js`);
  const env = process.argv.length === 3 ? dataverseOrigin(process.argv[2]) : null;
  if (!env) {
    process.stderr.write('usage: node scripts/check-create-answers-live.js https://<environment>.crm.dynamics.com\n');
    process.exitCode = 2;
  } else {
    check(env).then((code) => { process.exitCode = code; }, (error) => { process.stderr.write(`${error && error.message}\n`); process.exitCode = 2; });
  }
}

module.exports = { check };