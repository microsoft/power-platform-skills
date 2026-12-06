'use strict';
// One command line of scripts/genpage-upload.js, run as its own process over the fake page tables (helpers/fake-genpage-server.js), with
// what the run's Node side captured recorded beside what it sent. helpers/page-upload-pins.js runs one of these per case and pins what it
// recorded (golden/page-upload-pins.json).
//
//   node page-upload-pin-child.js <case.json> <log.json>     run in the case's `work` folder
//   node page-upload-pin-child.js --hold <appDir> <name>      hold that app's pages lease until stdin closes (prints `held`)
//
// WHAT IS RECORDED, in one ordered trace:
//   call     a retained Node capture called: the export's module and name, WHEN the function called was taken from its module ('import': while
//            the entry was required; 'run+<n>': during the run, after <n> earlier trace events), its receiver ('bare': called as a plain
//            function, 'module': as a method of its module, 'other') and its argument count. Each export is replaced, before the entry is
//            required, by a getter that hands out a recording wrapper stamped with the moment it was read, so a function captured at import
//            and one read at its use are told apart by the call alone.
//   file     fs.readFileSync / fs.lstatSync of a path in the case's own folder (the same stamp, receiver and argument count).
//   request  every request the run sent (method, path with the environment's prefix dropped, a hash and size of its body).
//   sigint   the interrupt delivered at the case's first write, and whether the process had a listener for it.
// The emit and telemetry calls are recorded with what they were given; telemetry is not sent. Ids the fake or the script mint at random
// are renamed in order of first appearance, and the case's folder is written <RUN>, so the trace is the same on every run and machine.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

if (process.argv[2] === '--hold') {
  const { acquireAppPagesLease, applyWorkspaceOf } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
  const held = acquireAppPagesLease(applyWorkspaceOf({ appDir: process.argv[3] }), process.argv[4]);
  process.stdout.write('held\n');
  process.stdin.resume();
  process.stdin.on('end', () => { held.release(); process.exit(0); });
  return;
}

const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const LOG = process.argv[3];
const SCRIPTS = path.resolve(PLUGIN_ROOT, 'scripts');
const client = require(path.join(SCRIPTS, 'host', 'sdk-http-client.js'));
const { fakeWorld } = require('./fake-genpage-server.js');
const { runFolderNormaliser, runFolderRelative, slashRunPaths, withoutUid } = require('./run-folder.js');

const trace = [];
let phase = 'import';
const stamp = () => (phase === 'import' ? 'import' : `run+${trace.length}`);
const receiverOf = (self, mod) => (self === undefined ? 'bare' : self === mod ? 'module' : 'other');

// ---- the run's world: the fake page tables, every request recorded ---------------------------------------------------------------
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
// The plugin's temp folder carries `-<uid>` on POSIX (host/temp-workspace.js); the name is the same without it on every platform.
// A path under the run's folder is written with forward slashes, whatever the platform's separator (as it is and JSON-escaped).
const norm = (text) => withoutUid(slashRunPaths(toRun(String(text))))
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

// The command-line block below is the child's copy of the entry's, so it takes the function before it is instrumented.
const { makeWritesBlocking: blockWrites } = require(path.join(SCRIPTS, 'host', 'output-redaction.js'));

// ---- the retained Node captures --------------------------------------------------------------------------------------------------
// A duration, and the turn's hashes over what the run minted (the new page's id, the time), differ from run to run.
const VOLATILE = new Set(['durationMs', 'recordedAt', 'intent', 'requestSha256', 'effectiveInputsSha256', 'intentSha256']);
const sanitize = (value) => JSON.parse(norm(JSON.stringify(value, (k, v) => (VOLATILE.has(k) ? '<volatile>' : v))));
function instrument(rel, names, { record = () => [], callThrough = true } = {}) {
  const mod = require(path.join(SCRIPTS, rel));
  for (const name of names) {
    const orig = mod[name];
    if (typeof orig !== 'function') throw new Error(`${rel} ${name} is not a function`);
    Object.defineProperty(mod, name, {
      configurable: true,
      enumerable: true,
      get() {
        const at = stamp();
        return function recordedCapture(...args) {
          trace.push(['call', `${rel}:${name}`, at, receiverOf(this, mod), args.length, ...record(name, args)]);
          return callThrough === true || !callThrough.includes(name) ? orig.apply(this, args) : Promise.resolve();
        };
      },
    });
  }
}
instrument('host/dataverse-auth.js', ['parseArgs', 'validateFlags', 'emitResult'], { record: (n, a) => (n === 'emitResult' ? [a[0], sanitize(a[1])] : []) });
instrument('host/genpage-sdk.js', ['makeGenpageSdk', 'readTurnRecord']);
instrument('host/node-transport.js', ['nodeTransport']);
instrument('host/page-turn-store.js', ['appTurnStore']);
instrument('host/standalone-page-lease.js', ['withStandalonePagesLease']);
instrument('host/managed-standalone-fence.js', ['openStandaloneAppWriteFence']);
instrument('../engine/transport/throttle-budget.js', ['makeThrottleBudget']);
instrument('../engine/support/left-on-disk.js', ['leftOnDiskWarning']);
instrument('host/safe-fs.js', ['writeFileSafe']);
instrument('host/output-redaction.js', ['makeWritesBlocking']);
instrument('lib/telemetry/skill-completed.js', ['emitSkillCompleted'], { record: (n, a) => [sanitize(a[0])], callThrough: ['emitSkillCompleted'] });
const base = require(path.join(SCRIPTS, 'host', 'genpage-base.js'));
instrument('host/genpage-base.js', Object.keys(base).filter((k) => typeof base[k] === 'function').sort());

// fs reads of the case's own files: the getter is not replaced (every module in the process reads fs), the call is. A path is recorded
// relative to the case's folder in the spelling the script named it by — the folder as made or its real path (a short name, a link) — so
// that what is recorded does not depend on how the machine spells its temp folder (helpers/run-folder.js).
const inCaseAs = runFolderRelative(spec.root);
// A call from Node's own code is that primitive's work, not the script's, and differs between Node versions (fs.rmSync of a lock file
// calls the exported fs.lstatSync as fs.lstatSync(p, options) on one version, lstatSync(p) on another, not at all on a third): only a
// caller outside node: internals is recorded.
const fromNodeInternals = () => {
  const frames = String(new Error().stack).split('\n');
  const caller = frames[frames.findIndex((line) => /\brecordedFs\b/.test(line)) + 1] || '';
  return /\(node:|at node:/.test(caller);
};
for (const name of ['readFileSync', 'lstatSync']) {
  const orig = fs[name];
  fs[name] = function recordedFs(...args) {
    const rel = inCaseAs(args[0]);
    if (rel !== null && !fromNodeInternals()) trace.push(['file', `fs:${name}`, phase === 'import' ? 'import' : 'run', receiverOf(this, fs), args.length, norm(rel).replace(/[0-9a-f]{64}/g, '<hash>')]);
    return orig.apply(this, args);
  };
}

function writeLog() {
  fs.writeFileSync(LOG, JSON.stringify({ trace, world: { pages: [...world.server.state.projects.values()].map((p) => ({ id: nameOf(p.id), name: p.name })).sort((a, b) => a.id.localeCompare(b.id)), published: world.server.published.map(nameOf), app: world.app ? { publishAttempts: world.app.state.publishAttempts, xml: norm(world.app.state.xml), publishedXml: norm(world.app.state.publishedXml) } : null } }));
}
process.on('exit', writeLog);

const { main } = require(path.join(SCRIPTS, 'genpage-upload.js'));
phase = 'run';
process.argv = [process.argv[0], path.join(SCRIPTS, 'genpage-upload.js'), ...spec.argv];
// The entry's own command-line block, as it is when the script is run directly.
main().catch((e) => {
  blockWrites(process.stdout, process.stderr);
  process.stderr.write(`${e && e.message ? e.message : e}\n`);
  process.exit(1);
});
