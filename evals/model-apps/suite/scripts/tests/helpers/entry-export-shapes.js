'use strict';
// The call surface every entry script exports, as a caller that requires the entry sees it: for each export its type and, for a
// function, its name, arity (`.length`) and whether it can be constructed. Entry scripts are required by hooks, by other entries and
// by tests; loading an entry's heavy libraries at first use must not change what those callers get (a re-exported library function
// stays THE library function, not a forwarder). Each entry is required in a fresh process (an entry's top level may read the
// environment and it keeps module state), with sockets and child processes refused so a script without a `require.main` guard
// cannot reach anything; an entry that exits, writes output or throws on require is recorded as such and not inspected.
//   node scripts/tests/helpers/entry-export-shapes.js [--write | --check]   (the golden is scripts/tests/golden/entry-export-shapes.json)
const { PLUGIN_ROOT: MODEL_APPS_PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const PLUGIN_ROOT = path.resolve(MODEL_APPS_PLUGIN_ROOT);
const GOLDEN = path.join(__dirname, '..', 'golden', 'entry-export-shapes.json');

// The environment variables of the plugin's own (not Node's or the OS's, which differ per machine) that requiring the entry reads:
// an entry that loads a module later must still read at its load what that module read then, or a caller that requires the entry and
// then changes the variable sees the later value. The children run with none of them set except the telemetry opt-out, so a read
// that depends on another variable's value (`a || b`) reads the same keys on every machine.
const ENV_OF_PLUGIN = /^(?:POWER_PLATFORM_SKILLS_|MODEL_APPS_|GENPAGE_)/;

// Run in the child: require the entry, describe each export. `Reflect.construct(String, [], f)` asks whether `f` is a constructor
// without calling it.
const PROBE = `
const envRead = new Set();
process.env = new Proxy(process.env, { get(o, k) { if (typeof k === 'string') envRead.add(k); return Reflect.get(o, k); }, has(o, k) { if (typeof k === 'string') envRead.add(k); return Reflect.has(o, k); } });
const net = require('node:net'); const cp = require('node:child_process');
const deny = () => { throw Object.assign(new Error('entry-export-shapes: refused'), { code: 'EREFUSED' }); };
net.Socket.prototype.connect = deny; for (const k of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) cp[k] = deny;
let wrote = false; for (const s of [process.stdout, process.stderr]) { const w = s.write.bind(s); s.write = (...a) => { wrote = true; return w(...a); }; s.__w = w; }
const constructible = (f) => { try { Reflect.construct(String, [], f); return true; } catch { return false; } };
let shape; let atLoad = [];
try {
  const m = require(process.argv[1]);
  atLoad = [...envRead]; // before an export is read: a lazy export's getter loads its module
  const values = Object.fromEntries(Object.keys(m).map((k) => [k, m[k]]));
  // Identity: whether another loaded module exports the very same function (a library function the entry passes on), so a forwarder
  // standing in for it is told from it. Which modules hold it depends on what happens to be loaded, so only the yes / no is kept.
  const P = require('node:path'); const root = P.resolve(process.argv[1], '..', '..'); const self = require.resolve(process.argv[1]);
  const from = (f) => Object.values(require.cache).filter((mod) => mod.filename !== self && mod.exports
    && (typeof mod.exports === 'object' || typeof mod.exports === 'function') && Object.keys(mod.exports).some((k) => { try { return mod.exports[k] === f; } catch { return false; } }))
    .map((mod) => P.relative(root, mod.filename).split(P.sep).join('/')).sort();
  shape = { exports: Object.fromEntries(Object.keys(values).sort().map((k) => [k, typeof values[k] === 'function'
    ? { type: 'function', name: values[k].name, length: values[k].length, constructible: constructible(values[k]), reexported: from(values[k]).length > 0 } : { type: typeof values[k] }])) };
} catch (error) { shape = { throws: error && error.code ? error.code : String(error && error.name) }; }
if (shape.exports) shape.envAtLoad = atLoad.filter((k) => ${ENV_OF_PLUGIN}.test(k)).sort();
process.exitCode = 0;
process.stdout.__w(JSON.stringify(wrote ? { writes: true } : shape));
process.exit(0);
`;

function entries(root = PLUGIN_ROOT) {
  // Only entries with a `require.main` guard can be required without running them (the others export nothing).
  return fs.readdirSync(path.join(root, 'scripts')).filter((f) => f.endsWith('.js')
    && /require\.main\s*===\s*module/.test(fs.readFileSync(path.join(root, 'scripts', f), 'utf8'))).sort();
}

function shapeOf(root, entry) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, ['-e', PROBE, path.join(root, 'scripts', entry)], {
      cwd: root, encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024,
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !ENV_OF_PLUGIN.test(k))), NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    }, (error, stdout) => {
      try { resolve(JSON.parse(stdout)); } catch { resolve({ exit: error ? error.code : 0 }); }
    });
    child.stdin.end();
  });
}

// A few children at a time: each is a cold Node start that requires one entry.
async function shapes(root = PLUGIN_ROOT, concurrency = 6) {
  const list = entries(root);
  const found = new Map();
  let next = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < list.length) { const entry = list[next++]; found.set(entry, await shapeOf(root, entry)); }
  }));
  return Object.fromEntries(list.map((entry) => [entry, found.get(entry)]));
}

module.exports = { GOLDEN, entries, shapeOf, shapes };

if (require.main === module) (async () => {
  const mode = process.argv[2];
  const root = process.argv[3] ? path.resolve(process.argv[3]) : PLUGIN_ROOT;
  const now = await shapes(root);
  if (mode === '--write') { fs.writeFileSync(GOLDEN, JSON.stringify(now, null, 2) + '\n'); console.log(`wrote ${path.relative(process.cwd(), GOLDEN)}`); }
  else if (mode === '--check') {
    const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
    const diff = Object.keys({ ...want, ...now }).filter((k) => JSON.stringify(want[k]) !== JSON.stringify(now[k]));
    for (const k of diff) console.log(`${k}\n  golden ${JSON.stringify(want[k])}\n  now    ${JSON.stringify(now[k])}`);
    process.exitCode = diff.length ? 1 : 0;
  } else process.stdout.write(JSON.stringify(now, null, 2) + '\n');
})();
