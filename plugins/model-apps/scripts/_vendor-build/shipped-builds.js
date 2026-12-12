'use strict';
/* The builds of this plugin that shipped: whose compiler identities a vendor build lists as aliases (compiler-evidence.js
 * identityAliasesFrom), and the newest of which gives the SDK error constructors the spellings this build keeps (error-names.js). A
 * page turn stores the identity of the build that ran it, so a turn paused under any shipped build may come back to a later one; a
 * build that never shipped ran no maker's turn, and is not listed.
 *
 * shipped-builds.json pins each shipped build, newest first, by its plugin commit, its core's sha256 and its record's digest:
 *   { "shipped": [ { "pluginCommit": "<40 hex>", "coreSha256": "<64 hex>",
 *                    "errorConstructorNamesFrom": "record" | "provenance", "errorConstructorNamesSha256": "<64 hex>" }, ... ] }
 * Everything else about a shipped build is read from that commit with git (`git cat-file blob <commit>:<path>`, the raw blob), never
 * from a working tree or an installed toolchain, and nothing of it is rebuilt:
 *   - its identity, as its turns stored it: its own host compiler-identity module, evaluated from the commit's blobs (loadFromCommit),
 *     over its committed provenance and vendored TypeScript compiler;
 *   - its compile evidence: the raw blob bytes of its core and Node adapters, and its vendored TypeScript's version and unpacked bytes;
 *   - its error-constructor record: `{ <constructor identity digest>: { spelling, instanceName, instanceConstructorName } }`, the three
 *     names its shipped core measured for each constructor. A build that records them in its own provenance (`errorConstructorNames`,
 *     which its vendor build measured against the core it shipped and `--check` verified) is read from there ("provenance"). The build
 *     released before builds recorded them is read from the record committed beside this file, `error-names/<commit>.json`
 *     ("record"), measured once from a clean rebuild of that commit whose core was byte-identical to its released blob.
 * The pins are checked before anything is derived: the commit's core blob must hash to `coreSha256` (and so must the core its
 * provenance and its identity name), and the record must hash to `errorConstructorNamesSha256` (errorNamesDigest). A missing commit,
 * file or record, a malformed one, or one that differs from its pin refuses; nothing falls back to another build's record - in
 * particular never to the one this build measures. When a build ships, it is added at the top in the change that next re-vendors the
 * SDK: its commit, its core's sha256 and the digest of its provenance's `errorConstructorNames`, with "provenance". */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { isBuiltin } = require('node:module');
const { spawnSync } = require('node:child_process');
const { compilerEvidence, typescriptOf } = require('./compiler-evidence.js');

const SHIPPED_BUILDS_FILE = path.join(__dirname, 'shipped-builds.json');
const RECORDS_DIR = path.join(__dirname, 'error-names');
// The repository this folder is in: the shipped commits are read from its object store.
const REPO = path.resolve(__dirname, '..', '..', '..', '..');
// Where a shipped commit keeps what is read from it, as paths in its tree.
const PLUGIN_AT = 'plugins/model-apps';
const VENDOR_AT = `${PLUGIN_AT}/scripts/vendor`;
const HOST_IDENTITY_AT = `${PLUGIN_AT}/scripts/host/genpage-compiler-identity.js`;

const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ENTRY_KEYS = ['coreSha256', 'errorConstructorNamesFrom', 'errorConstructorNamesSha256', 'pluginCommit'];
const NAME_FIELDS = ['spelling', 'instanceName', 'instanceConstructorName'];
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const plainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/**
 * The shipped builds' entries, newest first, each exactly the four keys in their shapes. A malformed list is refused: an alias it
 * would drop is a turn refused, and a pin it would drop is a record nobody checks.
 */
function shippedEntries(file = SHIPPED_BUILDS_FILE) {
  const list = JSON.parse(fs.readFileSync(file, 'utf8')).shipped;
  const name = path.basename(file);
  if (!Array.isArray(list) || !list.length) throw new Error(`${name} lists no shipped build`);
  for (const entry of list) {
    if (!plainObject(entry) || JSON.stringify(Object.keys(entry).sort()) !== JSON.stringify(ENTRY_KEYS)) {
      throw new Error(`${name}: ${JSON.stringify(entry)} is not { ${ENTRY_KEYS.join(', ')} }`);
    }
    if (typeof entry.pluginCommit !== 'string' || !HEX40.test(entry.pluginCommit)) throw new Error(`${name}: ${JSON.stringify(entry.pluginCommit)} is not a full commit`);
    for (const key of ['coreSha256', 'errorConstructorNamesSha256']) {
      if (typeof entry[key] !== 'string' || !HEX64.test(entry[key])) throw new Error(`${name}: the ${key} of ${entry.pluginCommit} is not a sha256`);
    }
    if (entry.errorConstructorNamesFrom !== 'record' && entry.errorConstructorNamesFrom !== 'provenance') {
      throw new Error(`${name}: the errorConstructorNamesFrom of ${entry.pluginCommit} is neither "record" nor "provenance"`);
    }
  }
  if (new Set(list.map((e) => e.pluginCommit)).size !== list.length) throw new Error(`${name} lists a commit twice`);
  return list;
}

/** The shipped builds' plugin commits, newest first (shippedEntries). */
const shippedBuilds = (file = SHIPPED_BUILDS_FILE) => shippedEntries(file).map((e) => e.pluginCommit);

/**
 * Each way `record` is not an error-constructor record: not a plain object, no entry, a key that is not a constructor identity digest
 * (64 lower-case hex), or a value that is not exactly the three names, each a non-empty string. Empty when it is one.
 */
function errorNamesProblems(record) {
  if (!plainObject(record)) return ['not an object'];
  const out = [];
  if (!Object.keys(record).length) out.push('no constructor');
  for (const [digest, names] of Object.entries(record)) {
    if (!HEX64.test(digest)) out.push(`${JSON.stringify(digest)} is not a constructor identity digest`);
    if (!plainObject(names) || JSON.stringify(Object.keys(names).sort()) !== JSON.stringify([...NAME_FIELDS].sort())) {
      out.push(`${digest.slice(0, 16)}: not exactly { ${NAME_FIELDS.join(', ')} }`);
      continue;
    }
    for (const field of NAME_FIELDS) if (typeof names[field] !== 'string' || !names[field]) out.push(`${digest.slice(0, 16)}: ${field} is not a name`);
  }
  return out;
}

/**
 * The digest a record is pinned by: the sha256 of its canonical JSON - digests in code-unit order, each value's three names in the
 * order NAME_FIELDS gives - so the pin holds however the file's whitespace or line endings were written (a Windows checkout writes
 * this folder's JSON with CRLF). Only a well-formed record has a digest (errorNamesProblems).
 */
function errorNamesDigest(record) {
  const problems = errorNamesProblems(record);
  if (problems.length) throw new Error(`the error-constructor record is malformed (${problems.join(', ')})`);
  const canonical = Object.fromEntries(Object.keys(record).sort().map((d) => [d, Object.fromEntries(NAME_FIELDS.map((f) => [f, record[d][f]]))]));
  return sha256(JSON.stringify(canonical));
}

// git, with replace refs off (a replace ref would hand back another object for the commit named) and the raw bytes kept.
function git(repo, args) {
  const run = spawnSync('git', ['--no-replace-objects', '-C', repo, ...args], { maxBuffer: 1 << 30, windowsHide: true });
  if (run.error) throw new Error(`git could not run: ${run.error.message}`);
  return run;
}

/**
 * A reader over one commit's tree: `blob(path)` is the raw blob at that path, `has(path)` whether the commit has one. The commit must
 * be in the repository's object store; a shallow clone fetches it by its hash (`git fetch --depth=1 origin <commit>`).
 */
function commitReader(repo, commit) {
  const type = git(repo, ['cat-file', '-t', commit]);
  if (type.status !== 0 || type.stdout.toString().trim() !== 'commit') {
    throw new Error(`the shipped build ${commit} is not a commit in ${repo}; fetch it (git fetch origin ${commit})`);
  }
  const listed = git(repo, ['ls-tree', '-r', '-z', '--name-only', commit, '--', `${PLUGIN_AT}/`]);
  if (listed.status !== 0) throw new Error(`the tree of the shipped build ${commit} cannot be listed: ${listed.stderr.toString().trim()}`);
  const paths = new Set(listed.stdout.toString('utf8').split('\0').filter(Boolean));
  return {
    commit,
    has: (file) => paths.has(file),
    blob: (file) => {
      if (!paths.has(file)) throw new Error(`the shipped build ${commit} has no ${file}`);
      const read = git(repo, ['cat-file', 'blob', `${commit}:${file}`]);
      if (read.status !== 0) throw new Error(`${file} of the shipped build ${commit} cannot be read: ${read.stderr.toString().trim()}`);
      return read.stdout;
    },
  };
}

/**
 * A CommonJS module of a shipped commit, evaluated from that commit's blobs, with the modules it requires taken from the same commit:
 * a relative request resolves inside the commit's plugin tree (as Node would: the path, then `.js`, `.json`, `/index.js`), and a Node
 * built-in is Node's. Any other request - a package, a path outside the plugin, one the commit does not have - is refused, so the
 * module's answer is the commit's own code over the commit's own files, never this working tree's. Each module is given a
 * `__filename` under a folder that does not exist, so a module that reads a file beside itself fails rather than read this checkout.
 * ASSUMPTION: the shipped code is this repository's own reviewed history (it is pinned by commit), and Node's built-ins are unmodified.
 */
function loadFromCommit(reader, entry) {
  const cache = new Map();
  const root = path.join(path.parse(REPO).root, `shipped-build-${reader.commit}`);
  const resolve = (from, request) => {
    if (!request.startsWith('./') && !request.startsWith('../')) return null;
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), request));
    if (!base.startsWith(`${PLUGIN_AT}/`)) return null;
    return [base, `${base}.js`, `${base}.json`, `${base}/index.js`].find((p) => reader.has(p)) || null;
  };
  const load = (file) => {
    if (cache.has(file)) return cache.get(file).exports;
    const text = reader.blob(file).toString('utf8');
    const module = { exports: {} };
    cache.set(file, module);
    if (file.endsWith('.json')) {
      module.exports = JSON.parse(text);
      return module.exports;
    }
    const requireFrom = (request) => {
      if (typeof request === 'string' && isBuiltin(request)) return require(request);
      const target = typeof request === 'string' ? resolve(file, request) : null;
      if (!target) throw new Error(`${file} of the shipped build ${reader.commit} requires ${JSON.stringify(request)}, which is not in its plugin tree`);
      return load(target);
    };
    const filename = path.join(root, ...file.split('/'));
    vm.compileFunction(text, ['exports', 'require', 'module', '__filename', '__dirname'], { filename })(module.exports, requireFrom, module, filename, path.dirname(filename));
    return module.exports;
  };
  return load(entry);
}

/**
 * One shipped build, read from its commit and held to its pins (see the top of this file).
 * @returns {{ pluginCommit: string, identity: object, evidence: object, errorNames: object }} errorNames: its record, as pinned
 */
function shippedBuild(entry, { repo = REPO, recordsDir = RECORDS_DIR } = {}) {
  const { pluginCommit: commit } = entry;
  const reader = commitReader(repo, commit);
  const provenance = JSON.parse(reader.blob(`${VENDOR_AT}/cds-maker-sdk.provenance.json`).toString('utf8'));
  const host = loadFromCommit(reader, HOST_IDENTITY_AT);
  const keys = host && host.SDK_PROVENANCE_KEYS;
  if (!keys || typeof keys.core !== 'string' || typeof keys.node !== 'string' || [keys.core, keys.node].some((k) => k.includes('/'))) {
    throw new Error(`the shipped build ${commit}'s host compiler-identity module names no SDK core and Node adapter files`);
  }
  // The raw blobs the build shipped (vendor/.gitattributes marks them `-text`, so the blob is the file a maker's install has).
  const core = reader.blob(`${VENDOR_AT}/${keys.core}`);
  const node = reader.blob(`${VENDOR_AT}/${keys.node}`);
  if (sha256(core) !== entry.coreSha256) throw new Error(`the shipped build ${commit}'s core ${keys.core} is ${sha256(core)}, not the pinned ${entry.coreSha256}`);
  const files = provenance.files || {};
  for (const [name, bytes] of [[keys.core, core], [keys.node, node]]) {
    const recorded = files[name];
    if (!recorded || recorded.sha256 !== sha256(bytes) || recorded.bytes !== bytes.length) {
      throw new Error(`the shipped build ${commit}'s provenance does not record its ${name} (${recorded ? recorded.sha256 : 'nothing'}, the blob is ${sha256(bytes)})`);
    }
  }
  const typescript = typescriptOf({
    provenance: reader.blob(`${VENDOR_AT}/typescript/PROVENANCE.json`), packed: reader.blob(`${VENDOR_AT}/typescript/typescript.min.js.br`),
  }, `the shipped build ${commit}`);
  const evidence = compilerEvidence({ core, node, typescriptVersion: typescript.version, typescriptSha256: typescript.sha256 });
  // The identity its own code gives a turn, over its own committed files (a plain-data copy: its frozen objects are its realm's shape).
  const readVendorJson = (name) => {
    if (typeof name !== 'string' || name.split('/').some((part) => part === '..' || part === '')) throw new Error(`the shipped build ${commit} reads ${JSON.stringify(name)} from its vendor folder`);
    return JSON.parse(reader.blob(`${VENDOR_AT}/${name}`).toString('utf8'));
  };
  const identity = JSON.parse(JSON.stringify(host.vendoredCompiler(readVendorJson).bundledCompilerIdentity()));
  const named = { sdkCoreSha256: evidence.coreSha256, sdkNodeSha256: evidence.nodeSha256, typescriptVersion: typescript.version, typescriptSha256: typescript.sha256 };
  for (const [key, value] of Object.entries(named)) {
    if (!identity || identity[key] !== value) throw new Error(`the shipped build ${commit}'s compiler identity names ${key} ${identity && identity[key]}, but its files are ${value}`);
  }
  return { pluginCommit: commit, identity, evidence, errorNames: pinnedErrorNames(entry, { provenance, recordsDir }) };
}

/**
 * A shipped build's error-constructor record, from where its entry says (the committed record beside this file, or the provenance
 * read from its commit), held to its shape and to its pin. Nothing else is consulted: a missing, malformed or unpinned record refuses.
 */
function pinnedErrorNames(entry, { provenance, recordsDir = RECORDS_DIR }) {
  const { pluginCommit: commit } = entry;
  let errorNames;
  if (entry.errorConstructorNamesFrom === 'record') {
    const file = path.join(recordsDir, `${commit}.json`);
    if (!fs.existsSync(file)) throw new Error(`the shipped build ${commit}'s error-constructor record error-names/${commit}.json is missing`);
    errorNames = JSON.parse(fs.readFileSync(file, 'utf8'));
  } else {
    errorNames = provenance && provenance.errorConstructorNames;
    if (errorNames === undefined) throw new Error(`the shipped build ${commit}'s provenance records no errorConstructorNames`);
  }
  const problems = errorNamesProblems(errorNames);
  if (problems.length) throw new Error(`the shipped build ${commit}'s error-constructor record is malformed (${problems.join(', ')})`);
  const digest = errorNamesDigest(errorNames);
  if (digest !== entry.errorConstructorNamesSha256) {
    throw new Error(`the shipped build ${commit}'s error-constructor record is ${digest}, not the pinned ${entry.errorConstructorNamesSha256}`);
  }
  return errorNames;
}

/** Every shipped build (shippedBuild), newest first. */
const shippedBuildsRead = ({ file = SHIPPED_BUILDS_FILE, repo = REPO, recordsDir = RECORDS_DIR } = {}) => shippedEntries(file).map((entry) => shippedBuild(entry, { repo, recordsDir }));

module.exports = {
  shippedBuilds, shippedEntries, shippedBuild, shippedBuildsRead, pinnedErrorNames, errorNamesProblems, errorNamesDigest, loadFromCommit, commitReader,
  SHIPPED_BUILDS_FILE, RECORDS_DIR,
};