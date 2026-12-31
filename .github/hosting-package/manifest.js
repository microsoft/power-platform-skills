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

const CONTRACT = { name: 'app-builder-hosting', major: 1, minor: 0 };
// The bounds of the contract for what a host shows and keeps. The engine has no such numbers; it owns only the last limit below.
const HOST_LIMITS = { approvalSeconds: 900, warnings: 50, warningCharacters: 1000, listEntries: 100 };
const CODE_ROLES = ['engine', 'sdk', 'compiler'];
// What every run over an environment needs from its host.
const LIVE = ['sdk', 'http', 'clock', 'entropy'];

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

// What the form of a manifest can not say (the hosting contract, "the loader also checks").
function manifestProblems(manifest) {
  const found = problems(SCHEMA, manifest, SCHEMA, 'manifest');
  if (found.length) return found;
  for (const id of twice(manifest.artifacts.map((a) => a.id))) found.push(`two artifacts are called ${id}`);
  for (const file of twice(manifest.artifacts.map((a) => a.file.toLowerCase()))) found.push(`two artifacts are the file ${file}`);
  for (const { id, role, code } of manifest.artifacts) if (code !== CODE_ROLES.includes(role)) found.push(`${id}: a file of the role ${role} is ${code ? 'no code' : 'code'}`);
  const known = new Map(operations().map((o) => [o.id, o]));
  for (const id of twice(manifest.operations.map((o) => o.id))) found.push(`the operation ${id} is listed twice`);
  for (const op of manifest.operations) {
    const ports = op.ports.map((p) => p.capability);
    if (!known.has(op.id)) found.push(`${op.id} is no operation of the package`);
    else if (known.get(op.id).kind !== op.kind) found.push(`${op.id} is a ${known.get(op.id).kind} operation, not ${op.kind}`);
    const needs = op.kind === 'pure' ? [] : [...LIVE, ...(op.kind === 'write' ? ['authority'] : [])];
    for (const name of needs) if (!ports.includes(name)) found.push(`${op.id} names no port ${name}`);
    if (op.kind === 'write' && op.ports.some((p) => p.capability === 'http' && p.access !== 'write')) found.push(`${op.id} writes, and its http port only reads`);
  }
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