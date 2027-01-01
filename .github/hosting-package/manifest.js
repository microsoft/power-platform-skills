'use strict';
// The manifest of a hosting package, and the check of a whole package that a host's loader makes too, before it runs any of its code.
//
// What the manifest says of the engine is read from the engine: which operations can be called, what each needs from its host, the features
// and rules of the hosting profile, the codes. Its form is manifest-schema.json, which is the hosting contract's.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { problems } = require('./schema-check.js');

const ENGINE = path.join(__dirname, '..', '..', 'plugins', 'model-apps', 'engine');
const engine = (file) => require(path.join(ENGINE, ...file.split('/')));
const SCHEMA = require('./manifest-schema.json');

const CONTRACT = { name: 'app-builder-hosting', major: 1, minor: 1 };
// The bounds of the contract for what a host shows and keeps. The engine has no such numbers; it owns only the last limit below.
const HOST_LIMITS = { approvalSeconds: 900, warnings: 50, warningCharacters: 1000, listEntries: 100 };
const CODE_ROLES = ['engine', 'sdk', 'compiler'];
// The operations the contract gives to the host (section 2.2). A package never has one, of whatever version it is.
const HOST_OPERATIONS = [
  'describe', 'app.inspect', 'app.extend.plan', 'app.extend.apply', 'edit.read', 'edit.plan', 'edit.readBack', 'edit.hash', 'edit.apply', 'run.follow', 'run.check', 'run.cancel',
];

// What an operation of the engine needs, by the tables admission goes by (engine/ports/requirements.js). For one that can not be called yet it
// is what the same tables say today. A URL parser is needed by every call and a cancel signal by every live one, so neither is listed.
function operations() {
  const { ADMISSION, LATER, PREDICATES } = engine('ports/requirements.js');
  const { OPERATION_IDS, findChecked } = engine('operations/registry.js');
  const { createEngine, createEngineUrl, PROFILES } = engine('index.js');
  const { hostedRun } = engine('native-views.js');
  const HOSTED = engine('hosted-operations.js');
  const open = createEngine({ profile: PROFILES.hosting.name, url: createEngineUrl(), pluginVersion: '99.0.0' }).describe().operations.map((o) => o.id);
  const facts = { input: 'inline', profile: PROFILES.hosting.name, localRecordFeatures: false, livePlan: true, pagesPhase: true };
  return Object.entries(ADMISSION).map(([id, { mutates, needs }]) => {
    const native = OPERATION_IDS.includes(id) && findChecked(id, HOSTED).record.native === true;
    const ownScratch = native && hostedRun(id).scratch === 'memory';
    const said = (need) => (need.capability === 'http' ? { ...need, access: mutates ? 'write' : 'read', signing: native && !mutates ? ['engine', 'host'] : ['engine'] } : { ...need });
    const now = needs.filter(({ need, when }) => PREDICATES[when].test(facts) && need.capability !== 'credentials' && !(ownScratch && need.capability === 'storage' && need.purpose === 'scratch'));
    const later = LATER[id].needs.filter(({ when }) => !PREDICATES[when].reads.includes('profile'));
    return {
      id, kind: mutates ? 'write' : now.length ? 'read' : 'pure', state: open.includes(id) ? 'callable' : 'notCallable',
      ports: [...now.map(({ need }) => said(need)), ...later.map(({ need, when, after }) => ({ ...need, when, at: after }))],
    };
  });
}

/** The manifest of the package of `commit`. Its release name is made from the commit, so it is never used for another package. */
function manifestOf({ commit, pluginVersion, sdkCommit, artifacts }) {
  const { PROFILES, CODES } = engine('index.js');
  const { MAX_SAMPLE_ROWS_PER_TABLE } = engine('contract/request-policy.js');
  return {
    contract: CONTRACT,
    package: {
      name: 'model-apps-hosting', release: `${pluginVersion}-hosting.g${commit.slice(0, 12)}`, pluginVersion,
      source: { repository: 'microsoft/power-platform-skills', commit }, sdkCommit,
    },
    runtime: { evaluate: 'classicScriptCompletionValue', profile: PROFILES.hosting.name, diagnostics: 'safe', hash: 'sha256', canonicalJson: 'rfc8785' },
    artifacts,
    operations: operations(),
    features: { ...PROFILES.hosting.features },
    rules: { ...PROFILES.hosting.rules },
    limits: { ...HOST_LIMITS, sampleRowsPerTable: MAX_SAMPLE_ROWS_PER_TABLE },
    errorCodes: Object.keys(CODES),
    requires: [],
  };
}

const filesUnder = (folder, at = '') => fs.readdirSync(path.join(folder, at), { withFileTypes: true }).flatMap((entry) => {
  const name = at ? `${at}/${entry.name}` : entry.name;
  return entry.isDirectory() ? filesUnder(folder, name) : [name];
});
const twice = (names) => [...new Set(names.filter((name, i) => names.indexOf(name) !== i))];

// JSON text in which neither the order of members nor the order of the entries of a list counts.
const unordered = (value) => (Array.isArray(value) ? `[${value.map(unordered).sort().join()}]`
  : value !== null && typeof value === 'object' ? `{${Object.keys(value).sort().map((name) => `${JSON.stringify(name)}:${unordered(value[name])}`).join()}}` : JSON.stringify(value));

// What the form of a manifest can not say (the hosting contract, "the loader also checks"). An operation this engine has is held to ALL the engine
// declares of it: what a host would be told of a write that is open, a port it need not give or a way to sign is not for a manifest to change. Another
// operation is passed over where a later minor added it and nothing requires it (the contract, "Negotiation").
function manifestProblems(manifest) {
  const found = problems(SCHEMA, manifest, SCHEMA, 'manifest');
  if (found.length) return found;
  for (const id of twice(manifest.artifacts.map((a) => a.id))) found.push(`two artifacts are called ${id}`);
  for (const file of twice(manifest.artifacts.map((a) => a.file.toLowerCase()))) found.push(`two artifacts are the file ${file}`);
  for (const { id, role, code } of manifest.artifacts) if (code !== CODE_ROLES.includes(role)) found.push(`${id}: a file of the role ${role} is ${code ? 'no code' : 'code'}`);
  const declared = new Map(operations().map((o) => [o.id, o]));
  const later = manifest.contract.minor > CONTRACT.minor;
  for (const id of twice(manifest.operations.map((o) => o.id))) found.push(`the operation ${id} is listed twice`);
  for (const op of manifest.operations) {
    const own = declared.get(op.id);
    if (HOST_OPERATIONS.includes(op.id)) found.push(`${op.id} is an operation of the host, never of the package`);
    else if (own) for (const name of ['kind', 'state', 'ports']) if (unordered(op[name]) !== unordered(own[name])) found.push(`${op.id}: its ${name} is not what the engine declares`);
    if (!own && !HOST_OPERATIONS.includes(op.id) && !later) found.push(`${op.id} is no operation of contract ${CONTRACT.major}.${CONTRACT.minor}`);
  }
  for (const id of declared.keys()) if (!manifest.operations.some((o) => o.id === id)) found.push(`${id} is missing`);
  // No `capability:` is defined yet, so each one is unknown.
  const { features, rules } = engine('index.js').PROFILES.hosting;
  const known = { operation: declared, feature: new Map(Object.entries(features)), rule: new Map(Object.entries(rules)), capability: new Map() };
  for (const asked of manifest.requires) if (!known[asked.slice(0, asked.indexOf(':'))].has(asked.slice(asked.indexOf(':') + 1))) found.push(`it requires ${asked}, which nobody here knows`);
  return found;
}

/** Everything that is wrong with the package in `folder`: its manifest, each file by size and hash, a file nobody lists, its cases. */
function packageProblems(folder) {
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8'));
  } catch (error) {
    return [`manifest.json can not be read: ${error.message}`];
  }
  const found = manifestProblems(manifest);
  if (found.length) return found;
  const there = filesUnder(folder);
  for (const { file, bytes, sha256 } of manifest.artifacts) {
    if (!there.includes(file)) { found.push(`${file} is missing`); continue; }
    const contents = fs.readFileSync(path.join(folder, ...file.split('/')));
    if (contents.length !== bytes || crypto.createHash('sha256').update(contents).digest('hex') !== sha256) found.push(`${file} is not the file the manifest names`);
  }
  for (const file of there) if (file !== 'manifest.json' && !manifest.artifacts.some((a) => a.file === file)) found.push(`${file} is in no list`);
  if (found.length) return found;
  const { cases } = JSON.parse(fs.readFileSync(path.join(folder, ...manifest.artifacts.find((a) => a.role === 'conformance').file.split('/')), 'utf8'));
  const own = require('./cases.json').cases.map((c) => c.id);
  if (JSON.stringify(cases.map((c) => c.id)) !== JSON.stringify(own)) found.push('the case file has not each package case of the contract once');
  for (const { id, kind } of cases) if (kind !== 'engine') found.push(`${id} is no case of the package`);
  return found;
}

module.exports = { manifestOf, manifestProblems, packageProblems };