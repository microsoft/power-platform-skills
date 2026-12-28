'use strict';
// The deliberate changes of a run that the strict page controls are made of (helpers/strict-page-observation.test.js names each, with the
// rejection it must meet). STRICT_PERTURB holds one, as JSON; a run without it is unchanged. They are kept apart from the observer's hooks
// (helpers/strict-page-boundaries.js), which only call into them at fixed places, so turning off one protection of the observer never turns
// off the change it is meant to catch. Each change is made once, at one place, and writes a witness (["o","perturbed", kind, ...]) the
// judge never compares, so a control can prove its change happened the same way whether or not the protection under test was in place.
//
// Those that act "as the record" run inside a wrapper of a genuine record module's own export, or beneath a call the record made, so the
// record module's frame is on the stack below them exactly as for code of that module; this file's own frames are never counted
// (strict-page-boot.js drops them). Nothing here is required by a `*.test.js` file's child, and nothing here requires the runner.
const path = require('node:path');

const RECORD_FRAME = /[\\/]scripts[\\/]host[\\/](?:create-intent-store|private-file-parts|page-create-record)\.js:/;
// The whole stack: the record's frames sit far beneath a launch (process-runner, the folder's ACL, the private folder, then the record).
const stackHas = (pattern) => {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 200;
  const h = {};
  Error.captureStackTrace(h);
  Error.stackTraceLimit = limit;
  return pattern.test(String(h.stack));
};

function install({ obs, perturb, tree, fs, childProcess, workerThreads }) {
  const kind = perturb.kind || '';
  const env = obs.rawEnv;
  const raw = obs.raw;
  const witness = (...facts) => obs.note('perturbed', kind, ...facts);
  const system32 = path.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32');
  const principal = workerThreads.isMainThread && obs.name === 'main';
  const out = {};
  if (kind === 'launch-process' && principal) childProcess.spawnSync(process.execPath, ['-e', '0'], { stdio: 'ignore', windowsHide: perturb.hide !== false });
  if (kind === 'launch-worker' && principal) {
    const w = new workerThreads.Worker('0', { eval: true, resourceLimits: { maxOldGenerationSizeMb: perturb.mb || 64 } });
    w.on('error', () => {});
  }
  // A real, harmless worker in the principal thread only (never in a child or in the worker itself), started on BOTH sides of the control
  // with one input changed on one side: what it is handed is compared, its own observed life is reconciled.
  if (kind === 'worker-fixture' && principal) {
    const w = new workerThreads.Worker('void 0', { eval: true, resourceLimits: { maxOldGenerationSizeMb: perturb.mb || 64 } });
    w.on('error', () => {});
    witness('worker', perturb.mb || 64);
  }
  if (kind === 'throttle-wait') {
    // The first wait longer than half a second (the throttle's pause before it sends again) asks for one millisecond more.
    const timers = require('node:timers');
    for (const holder of [globalThis, timers]) {
      const original = holder.setTimeout;
      holder.setTimeout = function setTimeout(fn, ms, ...rest) {
        if (!perturb.done && Number(ms) > 500) { perturb.done = true; witness('wait', Number(ms)); ms = Number(ms) + 1; }
        return original.call(this, fn, ms, ...rest);
      };
    }
  }

  // ---- beneath a launch the record makes (strict-page-boot.js calls this under the preload's own launch wrapper) --------------------------
  // A direct read of the environment while the record's process-runner call is on the stack, with no frame of node's environment copy: what
  // a product read made from inside the launch interval looks like.
  out.beneath = () => {
    if (kind !== 'env-beneath' || perturb.done || !stackHas(/spawnInvocationSync/) || !stackHas(RECORD_FRAME)) return;
    perturb.done = true;
    witness('env', perturb.name || 'EXTRA');
    void process.env[perturb.name || 'EXTRA'];
  };

  // ---- descriptor substitutions (handle lifetime) --------------------------------------------------------------------------------------
  // Each is installed over the preload's own wrapper, so the product's call is traced as the product made it and the substitution is made
  // with the process's unwrapped functions: nothing of it is a trace or capture event. The use that follows is the event under test.
  if (kind === 'fd-reuse') {
    const fixture = path.join(obs.dir, '..', '..', 'proof', 'fixture.txt');
    const traced = fs.fsyncSync;
    fs.fsyncSync = function fsyncSync(fd, ...rest) {
      if (!perturb.done && typeof fd === 'number' && stackHas(RECORD_FRAME)) {
        perturb.done = true;
        raw.mkdirSync(path.dirname(fixture), { recursive: true });
        raw.writeFileSync(fixture, 'fixture\n');
        raw.closeSync(fd);
        const again = raw.openSync(fixture, 'r+');
        const st = raw.fstatSync(again, { bigint: true });
        // The same number for another file, opened and live: the record's next use of the number succeeds on the fixture.
        witness('reuse', fd, again, String(st.ino) !== '0');
        if (again !== fd) throw new Error(`the descriptor number was not reused (${fd} -> ${again})`);
      }
      return traced.call(this, fd, ...rest);
    };
  }
  if (kind === 'fd-other-live') {
    // Armed only by the record's read-back open and taken off at its first use: a wrapper left on `readFileSync` would stand between Node's
    // module loader and the preload, and the loader's own source reads would then be traced as the product's.
    const tracedOpen = fs.openSync;
    const traced = fs.readFileSync;
    fs.openSync = function openSync(target, flags, ...rest) {
      const fd = tracedOpen.call(this, target, flags, ...rest);
      if (!perturb.done && flags === 'r' && fs.readFileSync === traced && stackHas(RECORD_FRAME)) {
        fs.readFileSync = function readFileSync(given, ...more) {
          if (typeof given !== 'number') return traced.call(this, given, ...more);
          fs.readFileSync = traced;
          perturb.done = true;
          // The one record the folder holds, opened again: the same file under another live number the record never opened.
          const other = raw.openSync(target, 'r');
          witness('other', given, other);
          try { return traced.call(this, other, ...more); } finally { raw.closeSync(other); }
        };
      }
      return fd;
    };
  }

  out.beforeRequire = (parent, file, parentModule) => {
    if (kind === 'load-reorder' && !perturb.done && parent === perturb.parent && file === perturb.first) {
      perturb.done = true;
      witness('reorder', perturb.then);
      parentModule.require(path.join(tree, perturb.then));
    }
  };
  out.onRequire = (parent, file, exportsObj) => {
    if (kind === 'record-acl-target' && parent === 'scripts/host/private-folder.js' && file === 'scripts/host/process-runner.js' && !perturb.done) {
      perturb.done = true;
      // Only the call for the record's folder: the temporary folder's own icacls calls are left as they are.
      const original = exportsObj.spawnResultSync;
      // The one icacls call is asked for the record folder's parent instead of the folder.
      const recordDir = path.join(env.POWER_PLATFORM_SKILLS_CONFIG_DIR || '', 'model-apps', 'page-create');
      exportsObj.spawnResultSync = (name, args, ...rest) => original(name, name === 'icacls' && path.resolve(String(args[0])) === recordDir ? [path.dirname(args[0]), ...args.slice(1)] : args, ...rest);
    }
  };
  out.onLoad = (file, exportsObj, mod) => {
    if (kind === 'builtin-cached' && file === 'scripts/host/page-upload-node.js') mod.require('node:v8');
    // The genuine edge the record is loaded by (the script's upload, or the dispatcher's page operations), taken on a route that keeps no
    // record: the module is real and its parent is the one allowed, so only the route can refuse it.
    if (kind === 'record-excluded' && !perturb.done && (file === 'scripts/genpage-upload.js' || file === 'scripts/host/page-operations-node.js')) {
      perturb.done = true;
      witness('edge', file);
      mod.require(path.join(tree, 'scripts', 'host', 'page-create-record.js'));
    }
    if (file !== 'scripts/host/create-intent-store.js' || !/^record-/.test(kind)) return;
    const createRecord = exportsObj.createRecord;
    exportsObj.createRecord = function (target, record, ...rest) {
      const dir = path.dirname(target);
      switch (kind) {
        case 'record-telemetry': fs.existsSync(path.join(env.POWER_PLATFORM_SKILLS_CONFIG_DIR, 'config.json')); break;
        case 'record-dispatch': {
          const client = require(path.join(tree, 'scripts', 'host', 'sdk-http-client.js')).createAzHttpClient();
          // Sent from inside the record's call, so the request is the record's own.
          try { Promise.resolve(client.get(`${record.env}/api/data/v9.0/WhoAmI`)).catch(() => {}); } catch { /* the attempt is the control */ }
          break;
        }
        case 'record-timer': setTimeout(() => {}, 0); break;
        case 'record-draw': require('node:crypto').randomUUID(); break;
        case 'record-sibling': fs.readFileSync(path.join(tree, 'scripts', 'host', 'genpage-sdk.js')); break;
        case 'record-exec': childProcess.spawnSync(path.join(system32, 'hostname.exe'), [], { stdio: 'ignore', windowsHide: true }); break;
        case 'record-left-behind': fs.writeFileSync(path.join(dir, 'left-behind.txt'), 'left\n'); break;
        case 'record-wrong-key': return createRecord.call(this, path.join(dir, `${'0'.repeat(64)}.json`), record, ...rest);
        case 'record-contents': return createRecord.call(this, target, { ...record, name: `${record.name} ` }, ...rest);
        default: break;
      }
      witness('record', kind);
      return createRecord.call(this, target, record, ...rest);
    };
  };
  out.onLaunch = (api, given) => {
    if (kind === 'launch-option' && !perturb.done && /^spawnSync$/.test(api) && /whoami\.exe$/i.test(String(given[0]))) {
      perturb.done = true;
      witness('option', 'timeout');
      return given.map((g) => (g && typeof g === 'object' && !Array.isArray(g) ? { ...g, timeout: g.timeout - 1 } : g));
    }
    return given;
  };
  return out;
}

module.exports = { install };
