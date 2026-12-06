'use strict';
// The cases the command-state transport is pinned on: which API roots it accepts (and what each refusal says), which reads, continuations
// and row writes it sends or refuses, and which sends the raw client makes exactly once. Each case is made and run inside the realm that
// calls this — a Node realm, or the hosting worker's bare V8 (helpers/hosted-realm.js) — from the module it is handed, so the answers
// compare across realms as one JSON text. It requires nothing, so either realm can load it.
//
// `urlTableText`, when given, is the JSON of { text: facts | null } for every root below, as a url port answers them (the engine's
// url-facts contract): the transport is then made with a url port that answers from that table, an in-memory url port, so the realm
// that runs it needs no URL parser of its own. Without it the module is called as the library calls it, with no port.

const API = 'https://contoso.crm.dynamics.com/api/data/v9.0';
const ROW = '11111111-1111-4111-8111-111111111111';

const ROOTS = [
  `${API}/`, API, 'HTTPS://Contoso.CRM.dynamics.com/api/data/v9.2/', 'http://contoso.crm.dynamics.com/api/data/v9.0/', 'not a url', '',
  '/api/data/v9.0', 'https://', 'https:contoso.crm.dynamics.com/api/data/v9.0', 'ftp://contoso.crm.dynamics.com/api', ` ${API}/ `,
  'https://maker:secret@contoso.crm.dynamics.com/api/data/v9.0/', 'file:///c:/api/data', 'https://[::1]/api/data/v9.0/',
  'https://contoso.crm.dynamics.com:444/api/data/v9.0/', 'https://contoso.crm.dynamics.com/api/data/v9.0/?x=1#y', 'undefined', 'null', '42',
  'https://bad host/api', 'https://xn--nxasmq6b.example/api/data/v9.0/',
];

const READS = [
  "/appmodules?$select=appmoduleid", '/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$filter=x', '/appmodulecomponents?$filter=y',
  "/EntityDefinitions(LogicalName='contoso_order')?$select=MetadataId,EntitySetName", `/EntityDefinitions(${ROW})?$select=LogicalName`,
  '/appactions?$filter=z', `/appactions(${ROW})?$select=hidden,isdisabled`, `/appactions(${ROW})`, '/systemusers?$top=1',
  "/EntityDefinitions(LogicalName='Contoso')?$select=MetadataId", `/appactions(${ROW})?$select=hidden&$expand=x`, 'appmodules?$select=a', 42, null,
];
const LINKS = [
  `${API}/appactions?$skiptoken=1`, `${API}/systemusers?$skiptoken=1`, 'https://evil.example/api/data/v9.0/appactions?$skiptoken=1',
  'https://contoso.crm.dynamics.com/api/data/v9.1/appactions?$skiptoken=1', `${API}appactions?x`, `${API}/appmodulecomponents?$skiptoken=2`, 7,
];
const WRITES = [
  [ROW, 'W/"4893215"', { hidden: true }], [ROW, 'W/"4893215"', { isdisabled: false, hidden: false }], [ROW.toUpperCase(), 'W/"1"', { hidden: true }],
  [`{${ROW}}`, 'W/"1"', { hidden: true }], ['not-a-row', 'W/"1"', { hidden: true }], [ROW, '*', { hidden: true }], [ROW, 'W/"x"', { hidden: true }],
  [ROW, '"1"', { hidden: true }], [ROW, 'W/"1"', {}], [ROW, 'W/"1"', { hidden: 'true' }], [ROW, 'W/"1"', { hidden: true, name: 'x' }],
  [ROW, 'W/"1"', [true]], [ROW, 'W/"1"', null],
];
const SENDS = [
  ['PATCH', `${API}/appactions(${ROW})`], ['patch', `${API}/appactions(${ROW})`], ['PATCH', `${API}/appactions(${ROW})?$select=hidden`],
  ['PATCH', `${API}/appactions(${ROW.toUpperCase()})`], ['GET', `${API}/appactions(${ROW})`], ['POST', `${API}/appactions`],
  ['PATCH', `${API}/appmodules(${ROW})`], [undefined, undefined],
];
// Edges at the rim of each list above: continuations whose origin is spelled in capitals, percent-encoded, slash-ended or without a query;
// a write of `isdisabled` alone and versions with trailing blanks or a header smuggled after them; sends to a braced id or over http.
const EDGE_LINKS = [
  'HTTPS://CONTOSO.CRM.DYNAMICS.COM/api/data/v9.0/appactions?$skiptoken=1', `${API}/appactions?$skiptoken=%3Ccookie%20page%3D%222%22%2F%3E`,
  `${API}/appactions/?$skiptoken=1`, `${API}/appactions`, `${API}/appactions%3F$skiptoken=1`,
];
const EDGE_WRITES = [
  [ROW, 'W/"1"', { isdisabled: true }], [ROW, 'W/"1" ', { hidden: true }], [ROW, 'W/"1"\r\nX: 1', { hidden: true }], [ROW, ' W/"1"', { hidden: true }],
];
const EDGE_SENDS = [['PATCH', `${API}/appactions({${ROW}})`], ['PATCH', `http://contoso.crm.dynamics.com/api/data/v9.0/appactions(${ROW})`]];

function errorOf(error) {
  return error && typeof error === 'object' ? { name: error.name, code: error.code, message: error.message, ports: error.ports || null } : { thrown: String(error) };
}

function tableUrlPort(urlTableText) {
  const table = JSON.parse(urlTableText);
  return Object.freeze({ parse: (text) => (Object.prototype.hasOwnProperty.call(table, text) ? table[text] : null) });
}

function recordingClient(withPatch) {
  const sent = [];
  const client = { get: async (url) => { sent.push(['GET', url]); return { status: 200, headers: {}, body: { url } }; } };
  if (withPatch) {
    client.patch = async (url, body, options) => { sent.push(['PATCH', url, body, options]); return { status: 204, headers: {}, body: null }; };
  }
  return { client, sent };
}

async function settle(run) {
  try { return { value: await run() }; } catch (error) { return { error: errorOf(error) }; }
}

/**
 * @param {{ createCommandStateTransport: Function, commandStateSendOnce: Function, READ_PATHS: RegExp[] }} transport
 * @param {string} [urlTableText]
 * @returns {Promise<string>} every answer, as one JSON text
 */
async function runCommandStateTransportCases(transport, urlTableText) {
  const port = urlTableText === undefined ? undefined : tableUrlPort(urlTableText);
  const create = (options) => (port === undefined ? transport.createCommandStateTransport(options) : transport.createCommandStateTransport(options, { url: port }));
  const made = (options) => {
    try {
      const surface = create(options);
      return { keys: Object.keys(surface), frozen: Object.isFrozen(surface), apiUrl: surface.apiUrl('/appactions') };
    } catch (error) {
      return { error: errorOf(error) };
    }
  };
  const out = { roots: [], options: [], reads: [], links: [], writes: [], readOnly: null, sends: [], readPaths: transport.READ_PATHS.map(String) };
  for (const root of ROOTS) out.roots.push(made({ client: recordingClient(true).client, apiUrl: () => root }));
  out.roots.push(made({ client: recordingClient(true).client, apiUrl: () => 42 }));
  out.roots.push(made({ client: recordingClient(true).client, apiUrl: () => null }));
  out.options.push(made(undefined), made({}), made({ apiUrl: () => `${API}/` }), made({ client: {}, apiUrl: () => `${API}/` }),
    made({ client: { get() {} } }), made({ client: { get() {} }, apiUrl: `${API}/` }));
  const { client, sent } = recordingClient(true);
  const surface = create({ client, apiUrl: (path) => `${API}${path}` });
  for (const path of READS) out.reads.push(await settle(() => surface.get(path)));
  for (const link of LINKS) out.links.push(await settle(() => surface.getAbsolute(link)));
  for (const [rowId, ifMatch, body] of WRITES) out.writes.push(await settle(() => surface.patchRow(rowId, ifMatch, body)));
  out.sent = sent;
  out.readOnly = made({ client: recordingClient(false).client, apiUrl: () => `${API}/` });
  for (const [method, url] of SENDS) out.sends.push(transport.commandStateSendOnce(method, url));
  const edges = { links: [], writes: [], sends: [], rejections: [] };
  const edge = recordingClient(true);
  const edgeSurface = create({ client: edge.client, apiUrl: (path) => `${API}${path}` });
  for (const link of EDGE_LINKS) edges.links.push(await settle(() => edgeSurface.getAbsolute(link)));
  for (const [rowId, ifMatch, body] of EDGE_WRITES) edges.writes.push(await settle(() => edgeSurface.patchRow(rowId, ifMatch, body)));
  edges.sent = edge.sent;
  for (const [method, url] of EDGE_SENDS) edges.sends.push(transport.commandStateSendOnce(method, url));
  // A client that rejects: its rejection reaches the caller as it was thrown, on a read, a continuation and a row write.
  const rejecting = { get: async () => { throw Object.assign(new Error('the client refused'), { code: 'client-refused' }); } };
  rejecting.patch = rejecting.get;
  const rejectingSurface = create({ client: rejecting, apiUrl: (path) => `${API}${path}` });
  edges.rejections.push(await settle(() => rejectingSurface.get('/appactions?$filter=z')),
    await settle(() => rejectingSurface.getAbsolute(`${API}/appactions?$skiptoken=1`)),
    await settle(() => rejectingSurface.patchRow(ROW, 'W/"1"', { hidden: true })));
  out.edges = edges;
  return JSON.stringify(out);
}

// Every text the transport hands its URL parser: each root above as `apiUrl('/')` gives it, less one trailing slash, and the two
// non-text roots (42, null) as String() spells them. A url port built from a table needs exactly these.
const PARSED_TEXTS = [...ROOTS.map((root) => root.replace(/\/$/, '')), '42', 'null'];

const GUIDS = [ROW, ROW.toUpperCase(), `{${ROW}}`, `{${ROW.toUpperCase()}}`, `{${ROW}`, `${ROW}}`, ` ${ROW}`, ROW.slice(1), `${ROW}0`, '', null, undefined, 42,
  { id: ROW }, '00000000-0000-0000-0000-000000000000', 'g1111111-1111-4111-8111-111111111111', `{{${ROW}}}`];
const VERSIONS = ['W/"4893215"', 'W/"0"', 'W/""', 'W/"x"', '"1"', '*', 'w/"1"', 'W/"1" ', 'W/"-1"', 42, null];

/**
 * The words and shapes the command-state feature says of a row: bars, versions, reasons and their refusal codes, row ids, and its error.
 * @param {object} contract - a module exporting the command-state vocabulary
 * @returns {string} every answer, as one JSON text
 */
function runCommandStateVocabularyCases(contract) {
  const { BAR_BY_LOCATION, UNSUPPORTED_BAR, ROW_VERSION, REASONS, CODE_BY_REASON, codeForReasons, guidOf, CommandStateError } = contract;
  const reasonSets = [undefined, null, [], ['not-a-reason'], ...REASONS.map((r) => [r]), REASONS.slice(), REASONS.slice().reverse()];
  for (let i = 0; i < REASONS.length; i += 1) for (let j = i + 1; j < REASONS.length; j += 1) reasonSets.push([REASONS[j], REASONS[i]]);
  const errors = [['c', 'm'], ['c', 'm', { a: 1 }], ['c', 'm', undefined], ['c', 'm', null], [], [undefined, '']].map((args) => {
    const e = new CommandStateError(...args);
    return { name: e.name, code: e.code, message: e.message, keys: Object.keys(e), hasDetail: Object.prototype.hasOwnProperty.call(e, 'detail'),
      detail: e.detail === undefined ? '<undefined>' : e.detail, isError: e instanceof Error, toString: String(e), frozen: Object.isFrozen(e) };
  });
  return JSON.stringify({
    BAR_BY_LOCATION, barFrozen: Object.isFrozen(BAR_BY_LOCATION), UNSUPPORTED_BAR, ROW_VERSION: String(ROW_VERSION),
    versions: VERSIONS.map((v) => ROW_VERSION.test(v)), REASONS, reasonsFrozen: Object.isFrozen(REASONS), CODE_BY_REASON,
    codesFrozen: Object.isFrozen(CODE_BY_REASON), codes: reasonSets.map((set) => codeForReasons(set)), guids: GUIDS.map((g) => guidOf(g)),
    errors, errorName: CommandStateError.name, errorLength: CommandStateError.length,
  });
}

module.exports = { runCommandStateTransportCases, runCommandStateVocabularyCases, ROOTS, PARSED_TEXTS };
