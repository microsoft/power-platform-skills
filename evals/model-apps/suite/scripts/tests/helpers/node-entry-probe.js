'use strict';
// Child-process probe of an SDK Node entry point (model-apps' scripts/host/sdk-bundle.js, pcf's scripts/lib/sdk-core.js): what
// loading it, and then using it for an XML read, does to the process. Run as
//   node node-entry-probe.js <entry> <absent|window|present>
// and it prints one JSON line:
//   { changes: { load: [...], use: [...] }, env: [...], timers: [...], active: [...], read: '<what the XML read answered>' }
// A fresh process per run, because each fact is about a process that has loaded nothing else: a global the entry installs, an
// environment variable it reads, a timer it starts.
//
//   changes  every difference in the watched globals since the phase began: a name added, removed or replaced (by identity),
//            a descriptor changed, and - for an object that was there before - an own member added, removed or replaced, by
//            identity, so an overwrite that keeps the keys is still seen;
//   env      each read of `process.env`, as '<phase> <name>', in order: a read that moves from load to first use is seen;
//   timers   each timer the entry starts, as '<phase> <kind> <delay>';
//   active   the process's active handles right after load (process.getActiveResourcesInfo), so a timer started at load and
//            still pending is seen whoever started it.
// 'window' installs, before the entry loads, a host `window` (with members), `self` and `document`; 'present' those and the three
// XML constructors, as a host that already has them would; 'absent' installs nothing.
const path = require('node:path');

const [entry, scenario] = process.argv.slice(2);
const WATCHED = ['window', 'self', 'navigator', 'document', 'location', 'DOMParser', 'XMLSerializer', 'Node'];
const ORG = 'https://contoso.crm.dynamics.com';
const FORM = '22222222-2222-4222-8222-222222222222';
const FORMXML = '<form><tabs><tab name="conduct" id="{aaaaaaaa-0000-4000-8000-000000000001}"><labels><label description="Conduct record" languagecode="1033"/></labels>'
  + '<columns><column width="100%"><sections><section name="badges" id="{aaaaaaaa-0000-4000-8000-000000000002}"><labels><label description="Badges" languagecode="1033"/></labels>'
  + '<rows><row><cell id="{aaaaaaaa-0000-4000-8000-000000000003}"><labels><label description="Badge" languagecode="1033"/></labels>'
  + '<control id="contoso_badge" classid="{4273EDBD-AC1D-40d3-9FB2-095C621B552D}" datafieldname="contoso_badge"/></cell></row></rows></section></sections></column></columns></tab></tabs></form>';

let phase = 'load';
const env = [];
const timers = [];

if (scenario === 'window' || scenario === 'present') {
  const noop = () => undefined;
  globalThis.window = { addEventListener: noop, removeEventListener: noop, location: { href: 'https://host.example/' }, marker: 'host' };
  globalThis.self = globalThis.window;
  globalThis.document = { title: 'host document' };
}
if (scenario === 'present') {
  class HostDOMParser { parseFromString() { throw new Error('the host parser'); } }
  class HostXMLSerializer { serializeToString() { return 'the host serializer'; } }
  class HostNode {}
  globalThis.DOMParser = HostDOMParser;
  globalThis.XMLSerializer = HostXMLSerializer;
  globalThis.Node = HostNode;
} else if (scenario !== 'absent' && scenario !== 'window') {
  throw new Error(`unknown scenario ${scenario}`);
}

// Each watched global's descriptor and, for an object or function, its own members' descriptors, kept by reference so a later
// snapshot is compared by identity.
function snapshot() {
  const out = new Map();
  for (const name of WATCHED) {
    const d = Object.getOwnPropertyDescriptor(globalThis, name);
    const value = d && 'value' in d ? d.value : undefined;
    const members = value !== null && (typeof value === 'object' || typeof value === 'function')
      ? new Map(Reflect.ownKeys(value).map((k) => [k, Object.getOwnPropertyDescriptor(value, k)]))
      : null;
    out.set(name, { d, members });
  }
  return out;
}
const FIELDS = ['value', 'get', 'set', 'writable', 'enumerable', 'configurable'];
const same = (a, b) => (a === undefined || b === undefined ? a === b : FIELDS.every((f) => a[f] === b[f]));
function compare(before, after) {
  const changes = [];
  for (const name of WATCHED) {
    const was = before.get(name);
    const now = after.get(name);
    if (!was.d && now.d) { changes.push(`added ${name}`); continue; }
    if (was.d && !now.d) { changes.push(`removed ${name}`); continue; }
    if (!was.d) continue;
    if (!same(was.d, now.d)) { changes.push(`replaced ${name}`); continue; }
    if (!was.members) continue;
    for (const [k, d] of now.members) {
      if (!was.members.has(k)) changes.push(`added ${name}.${String(k)}`);
      else if (!same(was.members.get(k), d)) changes.push(`replaced ${name}.${String(k)}`);
    }
    for (const k of was.members.keys()) if (!now.members.has(k)) changes.push(`removed ${name}.${String(k)}`);
  }
  return changes;
}

// process.env through a recording proxy: a read by name, or a check for one, is noted with the phase it happened in.
const realEnv = process.env;
process.env = new Proxy(realEnv, {
  get(target, key, receiver) { if (typeof key === 'string') env.push(`${phase} ${key}`); return Reflect.get(target, key, receiver); },
  has(target, key) { if (typeof key === 'string') env.push(`${phase} ${key}`); return Reflect.has(target, key); },
});
for (const kind of ['setTimeout', 'setInterval', 'setImmediate']) {
  const real = globalThis[kind];
  globalThis[kind] = function recorded(fn, ms, ...args) {
    timers.push(`${phase} ${kind} ${kind === 'setImmediate' ? '' : Number(ms) || 0}`.trim());
    return real.call(this, fn, ms, ...args);
  };
}

const atStart = snapshot();
const loaded = require(path.resolve(entry));
const afterLoad = snapshot();
const active = process.getActiveResourcesInfo().filter((r) => r !== 'TTYWrap' && r !== 'PipeWrap' && r !== 'FSReqCallback').sort();

(async () => {
  phase = 'use';
  const answer = (url) => (url.includes('/systemforms(')
    ? { status: 200, headers: { etag: 'W/"1"' }, body: { formid: FORM, name: 'Main', objecttypecode: 'account', type: 2, formxml: FORMXML, '@odata.etag': 'W/"1"' } }
    : { status: 200, headers: {}, body: { value: [] } });
  const httpClient = { get: async (url) => answer(url), post: async (url) => answer(url), patch: async (url) => answer(url), put: async (url) => answer(url), delete: async (url) => answer(url) };
  const files = new Map();
  const workspaceStorage = {
    readText: async (key) => (files.has(key.join('/')) ? files.get(key.join('/')) : null),
    writeTextAtomic: async (key, text) => { files.set(key.join('/'), String(text)); },
    deleteFile: async (key) => { files.delete(key.join('/')); },
    deleteByPrefix: async () => undefined,
  };
  const session = loaded.createAuthoringSession(loaded.createDataverseConnection({ instanceUrl: ORG, httpClient }), { workspaceStorage });
  await session.initWorkspace();
  // The read's answer: the field only the FormXML names, or - where the host's own parser was used - the SDK's refusal of what
  // that parser answered. Either way it shows WHICH parser the core used.
  const read = await session.fetchArtifact('form', FORM).then(
    (form) => form.tabs[0].columns[0].sections[0].rows[0].cells[0].control.fieldName,
    (error) => `refused: ${error && error.message}`,
  );
  const afterUse = snapshot();
  process.stdout.write(`${JSON.stringify({
    changes: { load: compare(atStart, afterLoad), use: compare(afterLoad, afterUse) },
    env,
    timers,
    active,
    read,
  })}\n`);
})().catch((error) => { process.stdout.write(`${JSON.stringify({ error: `${error && error.name}: ${error && error.message}` })}\n`); process.exitCode = 1; });
