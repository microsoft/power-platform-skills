'use strict';
// One page command line run as its own process over the fake page tables (helpers/fake-genpage-server.js), by either route: the
// script (scripts/genpage-upload.js, scripts/genpage.js) or the one-process dispatcher (scripts/modelapps.js page.upload, page.command),
// with every request it sent and every file effect in the case's folder recorded in one ordered trace. helpers/page-dispatch-pins.js
// runs one of these per case and route, and holds the dispatcher's to what the script's recorded (golden/page-dispatch-pins.json).
//
//   node page-dispatch-pin-child.js <case.json> <log.json>     run in the case's `work` folder
//
// WHAT IS RECORDED, in one ordered trace:
//   request  every request the run sent: method, path with the environment's prefix dropped, a hash and size of its body.
//   fs       a file-system call naming a path in the case's folder, from the run's own code (a call Node's own code makes, or one an
//            fs call makes inside itself, is that call's work, and differs between Node versions): its name, the path, and for
//            openSync the flags by name.
//   sigint   the interrupt delivered at the case's first write, and whether the process had a listener for it.
// Ids the fake or the run mint at random are renamed in order of first appearance, and the case's folder is written <RUN>, so the
// trace is the same on every run, route and machine.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const LOG = process.argv[3];
const SCRIPTS = path.resolve(PLUGIN_ROOT, 'scripts');
const client = require(path.join(SCRIPTS, 'host', 'sdk-http-client.js'));
const { fakeWorld } = require('./fake-genpage-server.js');
const { runFolderNormaliser, runFolderRelative, slashRunPaths, withoutUid } = require('./run-folder.js');

const trace = [];
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const FIXED = new Set((spec.fixedIds || []).map((id) => id.toLowerCase()));
const names = new Map();
const nameOf = (id) => {
  const key = id.toLowerCase();
  if (FIXED.has(key)) return id;
  if (!names.has(key)) names.set(key, `<id-${names.size + 1}>`);
  return names.get(key);
};
const dashed = (h) => `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
const toRun = runFolderNormaliser(spec.root);
// The plugin's temp folder carries `-<uid>` on POSIX (host/temp-workspace.js); a path under the run's folder is written with forward
// slashes, whatever the platform's separator (as it is and JSON-escaped).
const norm = (text) => withoutUid(slashRunPaths(toRun(String(text)))).replace(/\r\n/g, '\n')
  .replace(GUID, nameOf).replace(/(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/gi, (hex) => nameOf(dashed(hex)));
const bodyText = (body) => (body === undefined ? '' : Buffer.isBuffer(body) ? body.toString('utf8') : typeof body === 'string' ? body : JSON.stringify(body));
const hashOf = (text) => (text ? `${crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)}:${Buffer.byteLength(text)}` : '');

const world = fakeWorld(spec.world);
let interrupted = false;
const recorded = {};
for (const [name, fn] of Object.entries(world.http)) {
  if (typeof fn !== 'function') { recorded[name] = fn; continue; }
  const method = { get: 'GET', post: 'POST', patch: 'PATCH', delete: 'DELETE', postRaw: 'POST', patchRaw: 'PATCH' }[name] || name;
  recorded[name] = (url, ...rest) => {
    const body = name === 'get' || name === 'delete' ? undefined : rest[0];
    trace.push(['request', method, norm(String(url).replace(/^https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.0/, '')), hashOf(norm(bodyText(body)))]);
    if (spec.sigintAtWrite && method !== 'GET' && !interrupted) {
      interrupted = true;
      const listeners = process.listenerCount('SIGINT');
      trace.push(['sigint', listeners > 0 ? 'handled' : 'default']);
      // The trace is written now: an interrupt with no listener ends the process at once, with no exit handler run.
      writeLog();
      if (listeners > 0) process.emit('SIGINT', 'SIGINT');
      else process.kill(process.pid, 'SIGINT');
      return new Promise(() => {});
    }
    return fn(url, ...rest);
  };
}
client.createAzHttpClient = () => recorded;

// ---- the file effects in the case's folder -----------------------------------------------------------------------------------------
// A path is recorded relative to the case's folder in the spelling the run named it by — the folder as made or its real path (a short
// name, a link) — so that what is recorded does not depend on how the machine spells its temp folder (helpers/run-folder.js).
const inCaseAs = runFolderRelative(spec.root);
const inCase = (p) => inCaseAs(p) !== null;
const relOf = (p) => {
  const rel = inCaseAs(p);
  // The second path of a rename, a link or a copy can be outside the case: its place is all that is recorded of it.
  if (rel === null) return '<outside the case>';
  // A safe write's temporary sibling is named `.<name>.<pid>.<random hex>.tmp` (host/safe-fs.js): the pid and the hex differ every run.
  return norm(rel).replace(/[0-9a-f]{64}/g, '<hash>').replace(/\.\d+\.[0-9a-f]{8}\.tmp$/, '.<pid>.<random>.tmp');
};
const fromNodeInternals = () => {
  const frames = String(new Error().stack).split('\n');
  const caller = frames[frames.findIndex((line) => /\brecordedFs\b/.test(line)) + 1] || '';
  return /\(node:|at node:/.test(caller);
};
// openSync's flags as names: the numbers differ between platforms.
const FLAG_NAMES = ['O_WRONLY', 'O_RDWR', 'O_CREAT', 'O_EXCL', 'O_TRUNC', 'O_APPEND'];
const flagsOf = (flags) => (typeof flags === 'number' ? FLAG_NAMES.filter((n) => fs.constants[n] && (flags & fs.constants[n]) === fs.constants[n]).join('|') || 'O_RDONLY' : String(flags === undefined ? 'r' : flags));
const PATHS = { renameSync: 2, linkSync: 2, copyFileSync: 2 };
let depth = 0;
for (const name of ['readFileSync', 'readdirSync', 'lstatSync', 'statSync', 'existsSync', 'writeFileSync', 'appendFileSync', 'openSync', 'renameSync', 'unlinkSync', 'rmSync', 'mkdirSync', 'rmdirSync', 'linkSync', 'copyFileSync']) {
  const orig = fs[name];
  fs[name] = function recordedFs(...args) {
    if (depth === 0 && inCase(args[0]) && !fromNodeInternals()) {
      const entry = ['fs', name, ...args.slice(0, PATHS[name] || 1).map((a) => (typeof a === 'string' ? relOf(a) : String(a)))];
      if (name === 'openSync') entry.push(flagsOf(args[1]));
      trace.push(entry);
    }
    depth += 1;
    try {
      return orig.apply(this, args);
    } finally {
      depth -= 1;
    }
  };
}

function writeLog() {
  fs.writeFileSync(LOG, JSON.stringify({ trace, world: { pages: [...world.server.state.projects.values()].map((p) => ({ id: nameOf(p.id), name: p.name })).sort((a, b) => a.id.localeCompare(b.id)), published: world.server.published.map(nameOf), app: world.app ? { publishAttempts: world.app.state.publishAttempts, xml: norm(world.app.state.xml), publishedXml: norm(world.app.state.publishedXml) } : null } }));
}
process.on('exit', writeLog);

// ---- the run: each route's own command-line block, as it is when the script is run directly ----------------------------------------
const { makeWritesBlocking } = require(path.join(SCRIPTS, 'host', 'output-redaction.js'));
if (spec.route === 'script') {
  const entry = spec.entry === 'upload' ? 'genpage-upload.js' : 'genpage.js';
  const { main } = require(path.join(SCRIPTS, entry));
  process.argv = [process.argv[0], path.join(SCRIPTS, entry), ...spec.argv];
  main().catch((e) => {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(spec.entry === 'upload' ? `${e && e.message ? e.message : e}\n` : `Error: ${e && e.message ? e.message : e}\n`);
    process.exit(1);
  });
} else {
  const { main } = require(path.join(SCRIPTS, 'modelapps.js'));
  process.argv = [process.argv[0], path.join(SCRIPTS, 'modelapps.js'), ...spec.argv];
  main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`✗ ${err && err.message}\n`);
    process.exitCode = 1;
  });
}
