'use strict';
// What table provisioning does in a user's environment, over the scenarios a build meets: a table and its columns created, a column
// added to a table that exists, a label changed, a table that exists adopted as it is, a create the service refuses, a run that fails
// part-way and the run again that resumes it, a create refused with the lag of a table just made (recovered, and persisting), the
// primary name length a halted run still owes, the sample rows (one group without an idempotency key), the solution, the runner's
// halts, and the authoring language over the languages port and over injected reads. For each: every call the SDK, the provisioning
// client and the raw client were handed (in order, with their arguments), every step event, every warning and stderr line, and what
// the phase answered or threw. Written to run in Node AND in a hosted realm (helpers/hosted-realm.js), so it requires nothing: the
// module under test is handed in, and so are the waits, clock and jitter (`seams`). Every answer is plain data, so the two realms'
// answers compare as JSON.

const ORG = 'https://contoso.crm.dynamics.com';
const GUID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// A value as plain data: a Map or Set by its entries, a function by a mark, an Error by its name, message, code and fields.
function plain(value, seen = []) {
  if (value === undefined) return '<undefined>';
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function') return '<function>';
    if (typeof value === 'number' && !Number.isFinite(value)) return `<${String(value)}>`;
    return value;
  }
  if (seen.includes(value)) return '<cycle>';
  const next = seen.concat([value]);
  if (value instanceof Map) return { '<map>': [...value.entries()].map(([k, v]) => [plain(k, next), plain(v, next)]) };
  if (value instanceof Set) return { '<set>': [...value].map((v) => plain(v, next)) };
  // A hole (the sample seeding's `new Array(n)` of ids not yet made) is written as JSON writes it, null — and so survives the copy out
  // of a hosted realm, which skips holes.
  if (Array.isArray(value)) return Array.from(value, (v, i) => (i in value ? plain(v, next) : null));
  if (value instanceof Error) {
    const out = { '<error>': value.name, message: value.message };
    for (const key of Object.keys(value).sort()) out[key] = key === 'cause' ? plain(value.cause, next) : plain(value[key], next);
    if (!Object.keys(value).includes('cause') && value.cause !== undefined) out.cause = plain(value.cause, next);
    return out;
  }
  const out = {};
  for (const key of Object.keys(value).sort()) out[key] = plain(value[key], next);
  return out;
}

function thrown(err) {
  if (err === null || typeof err !== 'object') return { threw: String(err) };
  return { threw: plain(err) };
}

// An SDK refusal the way the bundled SDK raises it for an answer of the service: a ConnectionError whose `cause` is the body.
function serviceError(status, code, message) {
  const err = new Error(message);
  err.name = 'ConnectionError';
  err.code = 'CONNECTION_ERROR';
  err.statusCode = status;
  err.cause = { error: { code, message } };
  return err;
}

// One fake environment: its tables (logical → { schemaName, metadataId, entitySetName, primary, columns: logical → { id, maxLength } }),
// the solutions and publishers it holds, and `fail`, the answers a scenario scripts (method → function(args, count) → an error to throw, or
// undefined). Every call is logged with its arguments, as plain data.
function environment({ tables = {}, solutions = [], publishers = [], fail = {}, raw = true, gets = {}, post } = {}) {
  const seededRows = {};
  const log = [];
  const counts = {};
  const state = { tables: JSON.parse(JSON.stringify(tables)), solutions: solutions.slice(), publishers: publishers.slice() };
  let ids = 100;
  const call = (name, args) => {
    log.push([name, ...args.map((a) => plain(a))]);
    counts[name] = (counts[name] || 0) + 1;
    const scripted = fail[name] && fail[name](args, counts[name]);
    if (scripted) throw scripted;
  };
  // The session's transport view, stood in for: the call's recorder - the third argument of createColumns, which the session takes off before the
  // SDK sees the call - is bound, and a scripted change-set failure (the SDK's error: the `$batch` url, the multipart body as its cause) completes
  // its one write as that answer, with the outer Content-Type the service gives a multipart answer, as the plugin's own HTTP client tells the
  // dispatch's receipt of it (send-hooks.js told): one answer, with its account of one send, none in doubt. A call that hands no recorder is left
  // as it is.
  const answerChangeSet = (tap, err) => {
    const bind = tap && tap[Symbol.for('power-platform-skills.model-apps.write-recorder')];
    const done = typeof bind === 'function' ? bind() : null;
    const outer = /^\s*--(\S+)/.exec(String(err.cause));
    const headers = outer ? { 'content-type': `multipart/mixed; boundary=${outer[1]}` } : {};
    const answer = { status: err.statusCode, headers, body: err.cause };
    const heard = { count: 1, last: { kind: 'answer', answer, res: { headers, body: err.cause }, history: { sends: 1, earlierAmbiguous: false } } };
    if (done && /\/\$batch$/.test(String(err.url))) done(true)('res', answer, heard);
  };
  const tableOf = (logical) => state.tables[String(logical).toLowerCase()];
  const addColumn = (logical, o) => {
    const t = tableOf(logical);
    const col = String(o.schemaName).toLowerCase();
    const id = GUID(ids += 1);
    if (t) t.columns[col] = { id, maxLength: o.maxLength === undefined ? 100 : o.maxLength };
    return { logicalName: col, schemaName: o.schemaName, metadataId: id };
  };
  const sdk = {
    createTable: async (o) => {
      call('createTable', [o]);
      const logical = String(o.schemaName).toLowerCase();
      const primary = String(o.primaryColumnSchemaName || `${logical}name`).toLowerCase();
      const metadataId = GUID(ids += 1);
      state.tables[logical] = { schemaName: o.schemaName, metadataId, entitySetName: `${logical}s`, primary, columns: { [primary]: { id: GUID(ids += 1), maxLength: 100 } } };
      return { logicalName: logical, schemaName: o.schemaName, entitySetName: `${logical}s`, metadataId };
    },
    updateTable: async (l, o) => { call('updateTable', [l, o]); return {}; },
    createColumn: async (l, o) => { call('createColumn', [l, o]); return addColumn(l, o); },
    createColumns: async (l, list, tap) => { try { call('createColumns', [l, list]); } catch (err) { answerChangeSet(tap, err); throw err; } return list.map((o) => addColumn(l, o)); },
    updateColumn: async (l, c, o) => {
      call('updateColumn', [l, c, o]);
      const t = tableOf(l);
      if (t && t.columns[String(c).toLowerCase()] && o && o.maxLength !== undefined) t.columns[String(c).toLowerCase()].maxLength = o.maxLength;
      return {};
    },
    createCustomerColumn: async (l, o) => { call('createCustomerColumn', [l, o]); return addColumn(l, o); },
    createRelationship: async (o) => {
      call('createRelationship', [o]);
      const lookup = o.lookupSchemaName || (o.lookup && o.lookup.schemaName);
      if (lookup && o.referencingEntity) addColumn(o.referencingEntity, { schemaName: lookup });
      return { schemaName: o.schemaName, metadataId: GUID(ids += 1), lookupLogicalName: lookup ? String(lookup).toLowerCase() : undefined };
    },
    createGlobalOptionSet: async (o) => { call('createGlobalOptionSet', [o]); return { metadataId: GUID(ids += 1) }; },
    insertStatusValue: async (...args) => { call('insertStatusValue', args); return 100000000 + counts.insertStatusValue; },
    createAlternateKey: async (...args) => { call('createAlternateKey', args); return {}; },
    setColumnVisualization: async (...args) => { call('setColumnVisualization', args); return {}; },
    withTransport() { return this; }, // no transport to read: the sample-data phase seeds through it as it is
    seedRecordGraph: async (groups, opts) => {
      call('seedRecordGraph', [groups, opts]);
      const g = groups[0];
      // A row's own id, by the order its table's rows are first seen in: the rows of a hierarchy come in several calls, and no two share one.
      const seen = (seededRows[g.entityLogical] = seededRows[g.entityLogical] || []);
      return { createdIds: { [g.entityLogical]: g.records.map((r) => { const row = JSON.stringify(r.body); if (!seen.includes(row)) seen.push(row); return GUID(900 + seen.indexOf(row)); }) } };
    },
  };
  // The raw client's reads, answered from the state: a table by its logical name (with its keys), its columns by its id or name, the
  // length of a text column; any other address is a 404 unless the scenario answers it (`gets`: a url part → function(url, count)).
  const getCounts = {};
  const get = async (url) => {
    call('raw.get', [url]);
    for (const [part, answer] of Object.entries(gets)) {
      if (url.includes(part)) {
        getCounts[part] = (getCounts[part] || 0) + 1;
        const res = answer(url, getCounts[part], state);
        if (res) return res;
      }
    }
    const byName = /^\/EntityDefinitions\(LogicalName='([^']+)'\)/.exec(url);
    const byId = /^\/EntityDefinitions\(([0-9a-f-]{36})\)/i.exec(url);
    const t = byName ? tableOf(byName[1]) : byId ? Object.values(state.tables).find((x) => x.metadataId.toLowerCase() === byId[1].toLowerCase()) : null;
    if (!t) return { status: 404, body: { error: { code: '0x80060888', message: 'Resource not found for the segment.' } } };
    const length = /\/Attributes\((?:LogicalName='([^']+)'|([0-9a-f-]{36}))\)\/Microsoft\.Dynamics\.CRM\.StringAttributeMetadata/i.exec(url);
    if (length) {
      const col = length[1] ? t.columns[length[1]] : Object.values(t.columns).find((c) => c.id === length[2]);
      return col ? { status: 200, body: { MaxLength: col.maxLength, MetadataId: col.id } } : { status: 404, body: { error: { code: '0x80060888', message: 'not found' } } };
    }
    if (/\/Attributes\?\$select=/.test(url)) {
      return { status: 200, body: { value: Object.entries(t.columns).map(([logical, c]) => ({ MetadataId: c.id, LogicalName: logical, RequiredLevel: { Value: 'None' } })) } };
    }
    if (/\?\$select=/.test(url) && !/\/Attributes/.test(url)) {
      return { status: 200, body: { LogicalName: Object.keys(state.tables).find((k) => state.tables[k] === t), EntitySetName: t.entitySetName, MetadataId: t.metadataId, PrimaryNameAttribute: t.primary, Keys: [] } };
    }
    return { status: 404, body: { error: { code: '0x80060888', message: 'not found' } } };
  };
  const provision = {
    queryRecords: async (set, q) => {
      call('queryRecords', [set, q]);
      if (set === 'organization') return [{ languagecode: 1033 }];
      if (set === 'solution') return state.solutions.filter((s) => q && q.filter && q.filter.includes(`'${s}'`)).map(() => ({ solutionid: GUID(7) }));
      if (set === 'publisher') return state.publishers.filter((p) => q && q.filter && q.filter.includes(`'${p}'`)).map(() => ({ publisherid: GUID(8) }));
      return [];
    },
    findTables: async (s) => {
      call('findTables', [s]);
      const t = tableOf(s);
      return t ? [{ logicalName: String(s).toLowerCase(), entitySetName: t.entitySetName, metadataId: t.metadataId }] : [];
    },
    findColumns: async (l, names) => {
      call('findColumns', [l, names]);
      const t = tableOf(l);
      if (!t) return [];
      return Object.entries(t.columns).map(([logical, c]) => ({ logicalName: logical, metadataId: c.id }));
    },
    fetchEntityMetadata: async (l) => { call('fetchEntityMetadata', [l]); const t = tableOf(l); return { logicalName: l, entitySetName: t ? t.entitySetName : `${l}s`, relationships: [] }; },
    createPublisher: async (o) => { call('createPublisher', [o]); state.publishers.push(o.prefix); return { id: GUID(8) }; },
    createSolution: async (o) => { call('createSolution', [o]); state.solutions.push(o.uniqueName); return { id: GUID(7) }; },
    // A raw client that can post (a publish) only where the scenario answers one: post is function(url, body).
    ...(raw ? { dataverse: { get, ...(post ? { post: async (url, body) => { call('raw.post', [url, body]); return post(url, body); } } : {}) } } : {}),
  };
  return { sdk, provision, log, state };
}

// The waits, clock and jitter a run is handed: a wait moves the clock by what it asked, and is logged.
function seamsFor(io) {
  let t = 1000;
  return {
    now: () => t,
    sleep: async (ms) => { io.waits.push(ms); t += ms; },
    random: () => 0.5,
    warn: (m) => io.warnings.push(String(m)),
    writeStderr: (text) => { io.stderr.push(String(text)); },
  };
}

const ticketSpec = ({ columns, relationships = [], entities, sampleData } = {}) => ({
  solution: { uniqueName: 'ContosoSolution', publisherPrefix: 'contoso' },
  app: { name: 'Contoso' },
  entities: entities || [{
    schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
    columns: columns || [
      { schemaName: 'contoso_title', displayName: 'Title', type: 'Text', maxLength: 200 },
      { schemaName: 'contoso_priority', displayName: 'Priority', type: 'Choice', options: ['Low', 'High'] },
    ],
  }],
  relationships,
  ...(sampleData ? { sampleData } : {}),
});

const twoTables = () => ticketSpec({
  entities: [
    { schemaName: 'contoso_customer', displayName: 'Customer', pluralName: 'Customers', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [{ schemaName: 'contoso_tier', displayName: 'Tier', type: 'Choice', options: ['Basic', 'Pro'] }] },
    { schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name', maxLength: 300 },
      columns: [{ schemaName: 'contoso_title', displayName: 'Title', type: 'Text', maxLength: 200 }] },
  ],
  relationships: [{ type: 'OneToMany', referenced: 'contoso_customer', referencing: 'contoso_ticket', lookup: { schemaName: 'contoso_CustomerId', displayName: 'Customer' } }],
  sampleData: {
    contoso_customer: [{ contoso_name: 'Fabrikam', contoso_tier: 'Pro' }],
    contoso_ticket: [{ contoso_name: 'T1', contoso_title: 'First', $parent: { entity: 'contoso_customer', match: { contoso_name: 'Fabrikam' } } }],
  },
});

const existing = (logical, schemaName, columns, n) => ({
  [logical]: { schemaName, metadataId: GUID(n), entitySetName: `${logical}s`, primary: 'contoso_name',
    columns: Object.fromEntries(['contoso_name', ...columns].map((c, i) => [c, { id: GUID(n * 10 + i), maxLength: c === 'contoso_name' ? 100 : 200 }])) },
});

// One data-model run: what was sent, said and answered.
async function dataModelRun(ep, env, spec, options, seams) {
  const io = { events: [], warnings: [], waits: [], stderr: [] };
  const s = seams(io);
  const runner = ep.makeRunner({ emit: (e) => io.events.push(plain(e)), total: 99 });
  const owedLengths = options.owedLengths || new Map();
  let answer;
  try {
    const dm = await ep.provisionDataModel({ sdk: env.sdk, provision: env.provision, runner, spec, apply: true, preResolvedLanguageCode: 1033, provisionedLanguages: async () => [1033], owedLengths, ...s, ...options });
    answer = { result: plain(dm) };
  } catch (err) {
    answer = thrown(err);
  }
  return { ...answer, owed: plain(owedLengths), calls: env.log.splice(0), ...io };
}

async function dataModelVectors(ep, seams) {
  const out = {};
  // A table and its columns created; then the other table, its lookup and the length its name column asks for.
  out.create = await dataModelRun(ep, environment(), ticketSpec(), {}, seams);
  out.createTwo = await dataModelRun(ep, environment(), twoTables(), { inlineColumns: false }, seams);
  // A column added to a table that exists (the other is there).
  out.addColumn = await dataModelRun(ep, environment({ tables: existing('contoso_ticket', 'contoso_ticket', ['contoso_title'], 3) }), ticketSpec(), {}, seams);
  // A label changed: the table exists with every column, and the spec says other words for the table and a column.
  const relabel = ticketSpec({ columns: [{ schemaName: 'contoso_title', displayName: 'Subject', type: 'Text', maxLength: 200 }] });
  relabel.entities[0].displayName = 'Support ticket';
  out.changeLabel = await dataModelRun(ep, environment({ tables: existing('contoso_ticket', 'contoso_ticket', ['contoso_title'], 4) }), relabel, { reconcileLookupLabels: true }, seams);
  // A table that exists with all it should have: adopted, nothing written.
  out.adopted = await dataModelRun(ep, environment({ tables: existing('contoso_ticket', 'contoso_ticket', ['contoso_title', 'contoso_priority'], 5) }), ticketSpec(), {}, seams);
  // The create of the table refused by the service.
  out.refusedCreate = await dataModelRun(ep, environment({ fail: { createTable: () => serviceError(400, '0x80044363', 'A table with the specified name already exists.') } }), ticketSpec(), {}, seams);
  out.refusedLocked = await dataModelRun(ep, environment({ fail: { createTable: () => serviceError(400, '0x80071151', 'Cannot start another [Import] because there is a previous [Import] running at this moment.') } }), ticketSpec(), {}, seams);
  // A run that fails part-way (the second column refused), and the run again on what it left.
  const partial = environment({ fail: { createColumn: (args) => (args[1] && args[1].schemaName === 'contoso_priority' ? serviceError(500, '0x80040265', 'An unexpected error occurred.') : undefined) } });
  out.partialFirst = await dataModelRun(ep, partial, ticketSpec(), { inlineColumns: false }, seams);
  const resume = environment({ tables: partial.state.tables });
  out.partialResume = await dataModelRun(ep, resume, ticketSpec(), { inlineColumns: false }, seams);
  // A run that halts after making a table whose name column asks for a length: the debt it owes, then paid by settleOwedLengths.
  const owedSpec = twoTables();
  const halting = environment({ fail: { createRelationship: () => serviceError(400, '0x80040237', 'The relationship cannot be created.') } });
  const owedLengths = new Map();
  out.owedFirst = await dataModelRun(ep, halting, owedSpec, { inlineColumns: false, owedLengths }, seams);
  const settle = { waits: [], warnings: [], events: [], stderr: [] };
  const ss = seams(settle);
  // What an attempt that stopped before its own step ran would carry: the debt, not yet tried.
  const ticket = halting.state.tables.contoso_ticket;
  if (ticket) ticket.columns.contoso_name.maxLength = 100;
  const carried = new Map(ticket ? [['contoso_ticket', { table: 'contoso_ticket', column: 'contoso_name', asked: 300, tried: false, tableId: ticket.metadataId }]] : []);
  try {
    await ep.settleOwedLengths({ sdk: halting.sdk, provision: halting.provision, spec: owedSpec, owed: [...carried.values()], warn: ss.warn, sleep: ss.sleep });
    settle.answer = 'settled';
  } catch (err) {
    settle.answer = thrown(err);
  }
  settle.calls = halting.log.splice(0);
  settle.owed = plain(carried);
  out.owedSettle = settle;
  // A column refused with the lag of the table just made: the read shows it absent, the resend lands.
  const lagOnce = environment({ fail: { createColumn: (args, n) => (n === 1 ? serviceError(400, '0x80040216', 'An unexpected error occurred.') : undefined) } });
  out.lagRecovered = await dataModelRun(ep, lagOnce, ticketSpec(), { inlineColumns: false }, seams);
  // The lag that does not end: every create refused, every read unable to see the table. The halt says the refusal persisted.
  const lagAlways = environment({
    fail: { createColumn: () => serviceError(400, '0x80040216', 'An unexpected error occurred.') },
    gets: { '/Attributes?': () => ({ status: 404, body: { error: { code: '0x80060888', message: 'not found' } } }) },
  });
  out.lagPersisted = await dataModelRun(ep, lagAlways, ticketSpec(), { inlineColumns: false }, seams);
  // The same through the change set (the columns in one request).
  const lagBatch = environment({
    fail: { createColumns: () => Object.assign(serviceError(400, '0x80040216', 'An unexpected error occurred.'), { url: 'https://contoso.crm.dynamics.com/api/data/v9.2/$batch', cause: '--batchresponse_1\r\nContent-Type: multipart/mixed; boundary=changesetresponse_1\r\n\r\n--changesetresponse_1\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\nContent-ID: 1\r\n\r\nHTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\n\r\n{"error":{"code":"0x80040216","message":"An unexpected error occurred."}}\r\n--changesetresponse_1--\r\n--batchresponse_1--' }) },
  });
  out.lagBatch = await dataModelRun(ep, lagBatch, ticketSpec(), {}, seams);
  return out;
}

async function sampleVectors(ep, seams) {
  const out = {};
  const run = async (name, spec, dataModel, gets = {}) => {
    const env = environment({ gets });
    const io = { events: [], warnings: [], waits: [], stderr: [] };
    const s = seams(io);
    const runner = ep.makeRunner({ emit: (e) => io.events.push(plain(e)), total: 9 });
    try {
      io.answer = plain(await ep.provisionSampleData({ sdk: env.sdk, provision: env.provision, runner, spec, dataModel, writeStderr: s.writeStderr }));
    } catch (err) {
      io.answer = thrown(err);
    }
    io.calls = env.log.splice(0);
    out[name] = io;
  };
  const spec = twoTables();
  spec.sampleData.contoso_customer.push({ contoso_tier: 'Basic' });
  const dataModel = { entities: { contoso_customer: { logicalName: 'contoso_customer', entitySetName: 'contoso_customers' }, contoso_ticket: { logicalName: 'contoso_ticket', entitySetName: 'contoso_tickets' } }, statusReasonValues: {} };
  // A second customer row with no name and no alternate key: a later build could not match it. The customers are added while their table is
  // empty; with rows there they are left out, and the tickets that bind to them are left as they are when all are there, and refused when one
  // is to be added; and a table that does not answer stops the phase.
  const held = (rows) => ({
    PrimaryIdAttribute: () => ({ status: 200, body: { LogicalName: 'contoso_customer', EntitySetName: 'contoso_customers', PrimaryIdAttribute: 'contoso_customerid' } }),
    '$count=true': () => ({ status: 200, body: { '@odata.count': rows, value: rows ? [{ contoso_customerid: '00000000-0000-4000-8000-000000000001' }] : [] } }),
  });
  await run('keyless', spec, dataModel, held(0));
  await run('keylessLeftOut', { ...spec, sampleData: { contoso_customer: spec.sampleData.contoso_customer } }, dataModel, held(3));
  const tickets = (there) => ({
    "LogicalName='contoso_ticket'": () => ({ status: 200, body: { LogicalName: 'contoso_ticket', EntitySetName: 'contoso_tickets', PrimaryIdAttribute: 'contoso_ticketid' } }),
    '/contoso_tickets?': (url) => ({ status: 200, body: { value: there ? [...decodeURIComponent(url).matchAll(/(\w+) eq '([^']*)'/g)].map(([, column, value], i) => ({ contoso_ticketid: `00000000-0000-4000-8000-00000000010${i}`, [column]: value })) : [] } }),
    ...held(3),
  });
  await run('keylessParentLeftOut', spec, dataModel, tickets(false));
  await run('keylessParentLeftOutChildrenThere', spec, dataModel, tickets(true));
  await run('keylessUnread', spec, dataModel);
  const keyed = twoTables();
  keyed.entities[0].alternateKeys = [{ schemaName: 'contoso_NameKey', displayName: 'Name', columns: ['contoso_name'] }];
  await run('keyed', keyed, dataModel);
  return out;
}

async function solutionVectors(ep) {
  const out = {};
  for (const [name, env] of [['created', environment()], ['publisherFound', environment({ publishers: ['contoso'] })], ['found', environment({ solutions: ['ContosoSolution'] })]]) {
    const events = [];
    try {
      await ep.provisionSolution({ sdk: env.sdk, provision: env.provision, runner: ep.makeRunner({ emit: (e) => events.push(plain(e)), total: 1 }), solution: { uniqueName: 'ContosoSolution', publisherPrefix: 'contoso', displayName: 'Contoso' } });
      out[name] = { events, calls: env.log.splice(0) };
    } catch (err) {
      out[name] = { events, calls: env.log.splice(0), ...thrown(err) };
    }
  }
  return out;
}

// The runner's halts: the code, remedy and retry each failure is given, a skip, a reuse, and a step taken up again.
async function runnerVectors(ep) {
  const out = [];
  const codes = ['PRIMARY_COLUMN_REQUIRED_NOT_APPLIED', 'ARTIFACT_PROJECTION_STALE', 'LOCAL_EDITS_WOULD_BE_LOST', 'DATETIME_BEHAVIOR_MISSING', 'DATETIME_BEHAVIOR_UNVERIFIED', 'COMMAND_IMMUTABLE_COLUMN_CHANGED', 'SOMETHING_ELSE'];
  for (const code of codes) {
    const events = [];
    const runner = ep.makeRunner({ emit: (e) => events.push(plain(e)), total: 3 });
    try {
      await runner.run('data-model', `step ${code}`, async () => { throw Object.assign(new Error(`refused: ${code}`), { code }); }, { recoverable: code === 'SOMETHING_ELSE' });
      out.push({ code, events, threw: null });
    } catch (err) {
      out.push({ code, events, ...thrown(err) });
    }
  }
  for (const err of [serviceError(503, '0x80072322', 'Number of requests exceeded the limit.'), serviceError(400, '0x80071151', 'Cannot start another [Import].'), 'plain words', null]) {
    const events = [];
    const runner = ep.makeRunner({ emit: (e) => events.push(plain(e)), total: 1 });
    try {
      await runner.run('sample-data', 'rows', async () => { throw err; });
    } catch (halt) {
      out.push({ events, ...thrown(halt) });
    }
  }
  const events = [];
  const runner = ep.makeRunner({ emit: (e) => events.push(plain(e)), total: 4 });
  await runner.run('data-model', 'exists', async () => { throw Object.assign(new Error('exists'), { code: 'X' }); }, { skipIf: () => true });
  await runner.run('data-model', 'not here', async () => { throw new Error('no'); }, { skipIf: () => 'not available in this environment' });
  await runner.run('data-model', 'reused', async () => 1, { reusedIf: () => true });
  await runner.run('data-model', 'again', async () => 2, { again: { n: 1, replaces: 'skip' } });
  runner.skip('data-model', 'skipped');
  out.push({ events });
  return out;
}

// The authoring language: over the languages port, over injected reads, and each refusal before anything is read.
async function languageVectors(ep) {
  const out = {};
  const spec = (languageCode) => ({ ...ticketSpec(), ...(languageCode ? { languageCode } : {}) });
  const ports = (org, provisioned, log) => ({
    orgLanguageCode: async (url, failed) => { log.push(['orgLanguageCode', url]); if (org === 'fail') { failed('the organization could not be read'); return null; } return org; },
    provisionedLanguages: async (url) => {
      log.push(['provisionedLanguages', url]);
      if (provisioned === 'fail') throw serviceError(403, '0x80040220', 'Principal user is missing prvReadLanguage privilege.');
      return provisioned;
    },
  });
  const cases = {
    orgBase: { languages: [1033, [1033, 3082]] },
    specField: { languages: [1033, [1033, 3082]], spec: 3082 },
    flag: { languages: [1033, [1033, 3082]], languageCode: 3082 },
    flagNotProvisioned: { languages: [1033, [1033]], languageCode: 1036 },
    orgUnread: { languages: ['fail', [1033]] },
    orgNone: { languages: [null, [1033]] },
    injected: { readOrg: 3082, provisioned: [1033, 3082] },
    injectedOverPort: { readOrg: 1033, languages: [3082, [1033]] },
    portLacksRead: { brokenPort: true },
    portNull: { nullPort: true, readOrg: 1033, provisioned: [1033] },
    specNotProvisioned: { languages: [1033, [1033]], spec: 1036 },
    flagNotLcid: { languages: [1033, [1033]], languageCode: 'fr-FR' },
    provisionedUnread: { languages: [1033, 'fail'] },
    provisionedUnreadWithFlag: { languages: [1033, 'fail'], languageCode: 3082 },
    provisionedNone: { languages: [1033, null], languageCode: 3082 },
  };
  for (const [name, c] of Object.entries(cases)) {
    const log = [];
    const warnings = [];
    const args = { envUrl: ORG, spec: spec(c.spec), warn: (m) => warnings.push(String(m)) };
    if (c.languageCode !== undefined) args.languageCode = c.languageCode;
    if (c.languages) args.languages = ports(c.languages[0], c.languages[1], log);
    if (c.brokenPort) args.languages = { orgLanguageCode: async () => 1033 };
    if (c.nullPort) args.languages = null;
    if (c.readOrg !== undefined) args.readOrg = async (url) => { log.push(['readOrg', url]); return c.readOrg; };
    if (c.provisioned) args.provisionedLanguages = async () => { log.push(['provisionedLanguages']); return c.provisioned; };
    try {
      out[name] = { answer: plain(await ep.resolveAuthoringLanguage(args)), log, warnings };
    } catch (err) {
      out[name] = { ...thrown(err), log, warnings };
    }
  }
  return out;
}

// The branches the scenarios above leave out: the size of an alternate key worded as a count of bytes (over the whole range a declared
// length can take, with the name column's length unread), a ManyToMany relationship and a Customer column, a global choice created,
// answering no id and refused, a custom status reason (and one refused with the lag of its table, drained after the creates), table flags, a
// date behavior and a secured column on a table that exists, a lookup's label changed, and the sample rows of a table that points at
// itself, and the keyless rows an earlier attempt of the same build proved inserted.
async function branchVectors(ep, seams) {
  const out = {};
  const run = (env, spec, options = {}) => dataModelRun(ep, env, spec, options, seams);
  const denied = (what) => ({ status: 403, body: { error: { code: '0x80040220', message: `Principal user is missing ${what} privilege.` } } });
  const project = (columns, extra = {}) => ({ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name', maxLength: 120 }, columns, ...extra });
  const keyOver = (column, nameLength = 120) => ticketSpec({ entities: [project([column], { primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name', maxLength: nameLength }, alternateKeys: [{ schemaName: 'contoso_combined', displayName: 'Key', columns: ['contoso_name', column.schemaName] }] })] });
  const nameLengthUnread = { "LogicalName='contoso_name')/Microsoft.Dynamics.CRM.StringAttributeMetadata": () => denied('prvReadAttribute') };
  const text = (maxLength) => ({ schemaName: 'contoso_code', displayName: 'Code', type: 'Text', ...(maxLength === undefined ? {} : { maxLength }) });
  for (const [name, length] of [['500', 500], ['850', 850], ['1e21', 1e21], ['1e308', 1e308], ['infinite', Infinity], ['2^53+2', 2 ** 53 + 2], ['half', 2.5], ['negative', -5], ['NaN', NaN], ['none', undefined]]) {
    out[`keyCount ${name}`] = await run(environment({ gets: nameLengthUnread }), keyOver(text(length)));
  }
  out['keyCount integer at 849'] = await run(environment({ gets: nameLengthUnread }), keyOver({ schemaName: 'contoso_code', displayName: 'Code', type: 'Integer' }, 849));
  out['keyCount 1e21 read'] = await run(environment(), keyOver(text(1e21)));
  out['keyCount 1e21 halted'] = await run(environment({ gets: nameLengthUnread, fail: { createAlternateKey: () => serviceError(400, '0x80060022', 'The key size exceeds the maximum.') } }), keyOver(text(1e21)));
  const both = twoTables();
  both.entities[1].columns.push({ schemaName: 'contoso_account', displayName: 'Account', type: 'Customer' });
  both.relationships.push({ type: 'ManyToMany', entity1: 'contoso_customer', entity2: 'contoso_ticket' });
  out.manyToManyAndCustomer = await run(environment(), both, { inlineColumns: false });
  const choices = () => ({ ...ticketSpec({ columns: [{ schemaName: 'contoso_tier', displayName: 'Tier', type: 'Choice', globalChoice: 'contoso_tierset' }] }), globalChoices: [{ name: 'contoso_tierset', displayName: 'Tiers', options: ['Gold', 'Silver'] }] });
  out.globalChoiceCreated = await run(environment(), choices());
  // The SDK's create probes and reuses a global choice that exists, answering its id; a success that answers no id takes the module's
  // fallback, the declared options inline.
  const noId = environment();
  const createChoice = noId.sdk.createGlobalOptionSet;
  noId.sdk.createGlobalOptionSet = async (o) => { await createChoice(o); return {}; };
  out.globalChoiceNoId = await run(noId, choices());
  out.globalChoiceRefused = await run(environment({ fail: { createGlobalOptionSet: () => serviceError(500, '0x80040265', 'An unexpected error occurred.') } }), choices());
  const statused = () => ticketSpec({ entities: [project([], { statusReasons: [{ label: 'Waiting', state: 'Active' }, { label: 'Parked', state: 'Inactive' }] })] });
  out.statusReason = await run(environment(), statused());
  out.statusReasonLag = await run(environment({ fail: { insertStatusValue: (args, n) => (n === 1 ? serviceError(400, '0x80040216', 'An unexpected error occurred.') : undefined) } }), statused());
  const featured = ticketSpec({ entities: [project([
    { schemaName: 'contoso_due', displayName: 'Due', type: 'DateTime', dateTimeBehavior: 'DateOnly' },
    { schemaName: 'contoso_salary', displayName: 'Salary', type: 'Money', isSecured: true },
  ], { changeTrackingEnabled: true, duplicateDetectionEnabled: true })] });
  const flagsAndDates = {
    '$select=IsDuplicateDetectionEnabled': () => ({ status: 200, body: { IsDuplicateDetectionEnabled: { Value: false, CanBeChanged: true }, ChangeTrackingEnabled: false, SyncToExternalSearchIndex: false, CanEnableSyncToExternalSearchIndex: { Value: true } } }),
    DateTimeAttributeMetadata: () => ({ status: 200, body: { value: [{ LogicalName: 'contoso_due', DateTimeBehavior: { Value: 'UserLocal' }, CanChangeDateTimeBehavior: { Value: true } }] } }),
  };
  const featuredTable = { contoso_project: { ...existing('contoso_project', 'contoso_project', ['contoso_due', 'contoso_salary'], 6).contoso_project } };
  out.flagsDatesSecured = await run(environment({ tables: featuredTable, gets: flagsAndDates }), featured, { dateBehaviorPreflight: true, authorizedDestructive: true });
  out.flagsDatesSecuredNew = await run(environment({ gets: flagsAndDates }), featured, { dateBehaviorPreflight: true });
  const relabelled = twoTables();
  delete relabelled.relationships[0].lookup.displayName;
  relabelled.entities[0].displayName = 'Client';
  const labels = { DisplayName: () => ({ status: 200, body: { value: [{ LogicalName: 'contoso_customerid', SchemaName: 'contoso_CustomerId', DisplayName: { LocalizedLabels: [{ Label: 'contoso_customer', LanguageCode: 1033 }], UserLocalizedLabel: { Label: 'contoso_customer', LanguageCode: 1033 } } }], DisplayName: { LocalizedLabels: [{ Label: 'Customer', LanguageCode: 1033 }] } } }),
    // The lookup's relationship exists, so the build does not create it: its label, the old default, is the one the pass repairs.
    OneToManyRelationships: () => ({ status: 200, body: { value: [{ SchemaName: 'contoso_customer_contoso_ticket', ReferencingEntity: 'contoso_ticket', ReferencingAttribute: 'contoso_customerid' }] } }) };
  const twoExisting = { ...existing('contoso_customer', 'contoso_customer', ['contoso_tier'], 7), ...existing('contoso_ticket', 'contoso_ticket', ['contoso_title', 'contoso_customerid'], 8) };
  out.lookupRelabel = await run(environment({ tables: twoExisting, gets: labels, post: () => ({ status: 204, body: '' }) }), relabelled, { reconcileLookupLabels: true, inlineColumns: false });
  out.lookupRelabelPublishRefused = await run(environment({ tables: twoExisting, gets: labels, post: () => ({ status: 400, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } } }) }), relabelled, { reconcileLookupLabels: true, inlineColumns: false });
  out.lookupRelabelNoPublisher = await run(environment({ tables: twoExisting, gets: labels }), relabelled, { reconcileLookupLabels: true, inlineColumns: false });
  out.sampleSelfAndSeeded = {};
  const selfSpec = ticketSpec({
    entities: [project([])],
    relationships: [{ type: 'OneToMany', referenced: 'contoso_project', referencing: 'contoso_project', lookup: { schemaName: 'contoso_ParentId', displayName: 'Parent' } }],
    sampleData: { contoso_project: [{ contoso_name: 'Root' }, { contoso_name: 'Child', $parent: { entity: 'contoso_project', match: { contoso_name: 'Root' } } }, { contoso_name: 'Leaf', $parents: [{ entity: 'contoso_project', match: { contoso_name: 'Child' } }] }] },
  });
  const seeded = { done: new Map(), environment: ORG };
  const seedSpec = twoTables();
  const dataModel = (logicals) => ({ entities: Object.fromEntries(logicals.map((l) => [l, { logicalName: l, entitySetName: `${l}s` }])), statusReasonValues: {} });
  for (const [name, env, spec, model, withSeeded] of [
    ['selfReferencing', environment(), selfSpec, dataModel(['contoso_project']), false],
    ['seededFirst', environment({ fail: { seedRecordGraph: (args, n) => (n === 2 ? serviceError(400, '0x80040237', 'A record with matching key values already exists.') : undefined) } }), seedSpec, dataModel(['contoso_customer', 'contoso_ticket']), true],
    ['seededAgain', environment(), seedSpec, dataModel(['contoso_customer', 'contoso_ticket']), true],
  ]) {
    const io = { events: [], warnings: [], waits: [], stderr: [] };
    const s = seams(io);
    const runner = ep.makeRunner({ emit: (e) => io.events.push(plain(e)), total: 9 });
    try {
      io.answer = plain(await ep.provisionSampleData({ sdk: env.sdk, provision: env.provision, runner, spec, dataModel: model, ...(withSeeded ? { seeded } : {}), writeStderr: s.writeStderr }));
    } catch (err) {
      io.answer = thrown(err);
    }
    io.calls = env.log.splice(0);
    io.seeded = withSeeded ? plain([...seeded.done.keys()]) : null;
    out.sampleSelfAndSeeded[name] = io;
  }
  return out;
}

// The same valid call of each entry point, its options handed in bags a caller may build: frozen, sealed, frozen with no prototype,
// inheriting every option from a frozen object, and frozen with a getter for each option (`reads` counts each getter's reads), plus a
// sample data call whose dataModel getter answers only its first read. `answers` (what was sent, said and answered) are the golden's;
// `reads` are not, as the module before the split read some options more than once — the test asks that none is read twice.
async function optionBagVectors(ep, { seams = seamsFor } = {}) {
  const bags = {
    frozen: (data) => Object.freeze({ ...data }),
    sealed: (data) => Object.seal({ ...data }),
    nullPrototype: (data) => Object.freeze(Object.assign(Object.create(null), data)),
    inheritsFrozen: (data) => Object.create(Object.freeze({ ...data })),
    getters: (data, reads) => Object.freeze(Object.defineProperties({}, Object.fromEntries(Object.keys(data).map((key) => [key, {
      enumerable: true,
      get: () => { reads[key] = (reads[key] || 0) + 1; return data[key]; },
    }])))),
  };
  const calls = {
    provisionDataModel: (env, runner, s) => ({ sdk: env.sdk, provision: env.provision, runner, spec: ticketSpec(), apply: true, preResolvedLanguageCode: 1033, provisionedLanguages: async () => [1033], owedLengths: new Map(), now: s.now, sleep: s.sleep, random: s.random, warn: s.warn }),
    settleOwedLengths: (env, runner, s) => ({ sdk: env.sdk, provision: env.provision, spec: ticketSpec(), owed: [{ table: 'contoso_ticket', column: 'contoso_name', asked: 300 }], warn: s.warn, sleep: s.sleep }),
    provisionSampleData: (env, runner, s) => ({ sdk: env.sdk, provision: env.provision, runner, spec: twoTables(), dataModel: { entities: { contoso_customer: { logicalName: 'contoso_customer', entitySetName: 'contoso_customers' }, contoso_ticket: { logicalName: 'contoso_ticket', entitySetName: 'contoso_tickets' } }, statusReasonValues: {} }, writeStderr: s.writeStderr }),
    resolveAuthoringLanguage: () => ({ envUrl: ORG, spec: ticketSpec(), warn: () => undefined, readOrg: async () => 1033, provisionedLanguages: async () => [1033, 3082] }),
  };
  const answers = {};
  const reads = {};
  const run = async (name, makeArgs) => {
    const env = environment();
    const io = { events: [], warnings: [], waits: [], stderr: [] };
    const s = seams(io);
    const runner = ep.makeRunner({ emit: (e) => io.events.push(plain(e)), total: 9 });
    try {
      io.answer = plain(await ep[name](makeArgs(env, runner, s)));
    } catch (err) {
      io.answer = thrown(err);
    }
    io.calls = env.log.splice(0);
    return io;
  };
  for (const [kind, bag] of Object.entries(bags)) {
    for (const [name, data] of Object.entries(calls)) {
      const counted = {};
      answers[`${name} ${kind}`] = await run(name, (env, runner, s) => bag(data(env, runner, s), counted));
      if (kind === 'getters') reads[name] = counted;
    }
  }
  let dataModelReads = 0;
  answers['provisionSampleData dataModel read once'] = await run('provisionSampleData', (env, runner, s) => ({
    spec: { entities: [] },
    writeStderr: s.writeStderr,
    get dataModel() { dataModelReads += 1; return dataModelReads === 1 ? { entities: {} } : undefined; },
  }));
  reads['provisionSampleData dataModel read once'] = { dataModel: dataModelReads };
  return { answers, reads };
}

/**
 * @param {object} ep - the entity-provision module
 * @param {{ seams?: Function }} [options] `seams(io)`: the waits, clock, jitter, warn and stderr writer handed to each run
 */
async function entityProvisionVectors(ep, { seams = seamsFor } = {}) {
  return {
    dataModel: await dataModelVectors(ep, seams),
    sample: await sampleVectors(ep, seams),
    solution: await solutionVectors(ep),
    runner: await runnerVectors(ep),
    language: await languageVectors(ep),
    branches: await branchVectors(ep, seams),
    optionBags: (await optionBagVectors(ep, { seams })).answers,
  };
}

module.exports = { entityProvisionVectors, optionBagVectors, dataModelRun, seamsFor, environment, serviceError, ticketSpec, twoTables, plain };
