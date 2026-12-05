#!/usr/bin/env node
'use strict';
// The two files are named as they were at BASE, where this records them (the move tool keeps the marked lines as they are).
// move-module: keep as recorded
// Records, from the page backend (scripts/lib/genpage-sdk.js) and the app component limit (scripts/lib/app-component-scope.js) as they
// stood before they moved into the engine (BASE below), every library function, Node built-in and ambient global they reached, WHEN it was
// move-module: end keep
// taken and HOW it was called. genpage-backend-captures.test.js reads the table and probes the moments a later change could move:
//   moment   load   taken when the file loaded (a statement at column 0)
//            make   a default taken when a backend is made (`deps.now || Date.now` in makeGenpageSdk)
//            call   looked up when the code runs (a require inside a function, a global named in a function body, a default parameter)
//   receiver bare   called with no receiver (`isUtf8(b)`, `(deps.rmSync || fs.rmSync)(dir, …)`: a member read and then called bare)
//            module called as a method of what holds it (`crypto.randomUUID()`, `require('./x.js').visit(…)`, `Buffer.from(…)`)
//            new    constructed (`new TextDecoder(…)`)
//            value  taken and handed on, not called where it is named (`deps.random || Math.random`)
//            instanceof  a class only tested against (`address instanceof URL`)
//
// It also runs helpers/probe-genpage-backend-hand-ins.js on BASE and keeps its answer: the receiver each load-time bare function was
// called with (`receivers`) and, per operation, which members of the modules the backend loads when it needs them it read, in order
// (`accesses`). The test reads the committed fixture only: it never needs BASE, which a shallow or squash-merged clone does not have.
//
//   node scripts/tests/helpers/record-genpage-backend-captures.js --write   # record the fixture again from BASE
//   node scripts/tests/helpers/record-genpage-backend-captures.js --check   # the fixture equals what BASE answers
//   … --base <checkout>   use a checkout of BASE already on disk instead of adding (and removing) a worktree next to this repository
//
// Without BASE in the clone, --check says so and exits 0: there is nothing to compare against, and the fixture is what the test reads.
//
// Lines are matched, not parsed (the two files keep one require per statement); a comment line is skipped. Engine modules are listed too:
// the backend's engine requires are taken by the engine file at ITS load after the move, which is the binding's load, as before.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const BASE = '1988ceab6';
// The two files as they are named AT BASE, which is the checkout this recorder reads: they are its input paths and the fixture's `from`
// labels, so they stay as that commit has them whatever later moves do (the move tool keeps the marked lines as they are). A test that
// matches a row of the fixture against the tree of today matches by these labels, never by where the files live now.
// move-module: keep as recorded
const FILES = ['scripts/lib/genpage-sdk.js', 'scripts/lib/app-component-scope.js'];
// move-module: end keep
const FIXTURE = path.join(__dirname, '..', 'fixtures', 'genpage-backend-captures.json');
const REPO = path.resolve(__dirname, '..', '..', '..', '..', '..');
const PROBE = path.join(__dirname, 'probe-genpage-backend-hand-ins.js');

// The ambient globals and Node members the two files name, by the form each is named in:
//   `crypto.randomUUID()`  `fs.readFileSync(…)`  `Buffer.from(…)`  `new TextDecoder(…)`  `setTimeout(…)`  `deps.now || Date.now`
const AMBIENT = [
  ['Date.now', /\bDate\.now\b/], ['Math.random', /\bMath\.random\b/], ['setTimeout', /\bsetTimeout\(/], ['clearTimeout', /\bclearTimeout\(/],
  ['structuredClone', /\bstructuredClone\(/], ['crypto.randomUUID', /\bcrypto\.randomUUID\(/],
  ['Buffer.from', /\bBuffer\.from\(/], ['Buffer.isBuffer', /\bBuffer\.isBuffer\(/], ['Buffer.byteLength', /\bBuffer\.byteLength\(/],
  ['TextDecoder', /\bnew TextDecoder\(/], ['URL', /\bnew URL\(|\binstanceof URL\b/], ['fs.rmSync', /\bfs\.rmSync\b/], ['fs.readFileSync', /\bfs\.readFileSync\(/],
  ['path.join', /\bpath\.join\(/],
];

function namesOf(list) {
  return list.split(',').map((part) => part.trim()).filter(Boolean).map((part) => part.split(':')[0].trim());
}

function receiverOf(line, name) {
  const short = name.split('.').pop();
  if (new RegExp(`new ${short}\\(`).test(line)) return 'new';
  if (new RegExp(`\\|\\|\\s*${name.replace('.', '\\.')}\\)\\(`).test(line)) return 'bare';
  if (new RegExp(`\\|\\|\\s*${name.replace('.', '\\.')}\\b`).test(line) || new RegExp(`=\\s*${name.replace('.', '\\.')}\\b[,)]`).test(line)) return 'value';
  if (name.includes('.') && new RegExp(`${name.replace('.', '\\.')}\\(`).test(line)) return 'module';
  if (/instanceof URL/.test(line) && name === 'URL') return 'instanceof';
  return 'bare';
}

function momentOf(line, name) {
  const escaped = name.replace('.', '\\.');
  // A default parameter of a function declared at column 0 is read at each call: `function watchThrottles(client, record, now = Date.now, refused)`.
  if (/^(async )?function /.test(line) && new RegExp(`=\\s*${escaped}\\b[,)]`).test(line)) return 'call';
  if (/^\S/.test(line)) return 'load';
  // Only a default a backend keeps (`const clock = deps.now || Date.now;`) is taken when it is made; `(deps.rmSync || fs.rmSync)(dir)` is read where it runs.
  if (new RegExp(`^\\s*const \\w+ = deps\\.\\w+\\s*\\|\\|\\s*${escaped}\\b`).test(line)) return 'make';
  return 'call';
}

function hasBase() {
  return spawnSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { cwd: REPO, stdio: 'ignore' }).status === 0;
}

// Runs fn with a checkout of BASE: the one named by --base, or a detached worktree added next to this repository and removed after.
function withBase(given, fn) {
  if (given) return fn(path.resolve(given));
  const dir = `${REPO}-genpage-captures-base`;
  execFileSync('git', ['worktree', 'add', '--detach', '--quiet', dir, BASE], { cwd: REPO, stdio: 'ignore' });
  try {
    return fn(dir);
  } finally {
    execFileSync('git', ['worktree', 'remove', '--force', dir], { cwd: REPO, stdio: 'ignore' });
  }
}

function probe(checkout) {
  const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };
  const out = execFileSync(process.execPath, [PROBE, path.join(checkout, 'plugins', 'model-apps')], { cwd: __dirname, env, encoding: 'utf8' });
  return JSON.parse(out);
}

function record(checkout) {
  const rows = [];
  const add = (row) => { if (!rows.some((r) => JSON.stringify(r) === JSON.stringify(row))) rows.push(row); };
  for (const from of FILES) {
    const text = fs.readFileSync(path.join(checkout, 'plugins', 'model-apps', from), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      if (/^\s*(\/\/|\*)/.test(line)) continue;
      const top = /^const \{([^}]+)\} = require\('([^']+)'\)(\.\w+)?/.exec(line);
      if (top && !top[3]) {
        for (const name of namesOf(top[1])) add({ from, module: top[2], name, moment: 'load', receiver: 'bare' });
        continue;
      }
      const whole = /^const (\w+) = require\('([^']+)'\);/.exec(line);
      if (whole) {
        add({ from, module: whole[2], name: '*', moment: 'load', receiver: 'module' });
        continue;
      }
      const at = /^\S/.test(line) ? 'load' : 'call';
      for (const m of line.matchAll(/require\('([^']+)'\)\.(\w+)\(/g)) add({ from, module: m[1], name: m[2], moment: at, receiver: 'module' });
      if (!/^\S/.test(line)) {
        for (const m of line.matchAll(/const \{([^}]+)\} = require\('([^']+)'\)/g)) {
          for (const name of namesOf(m[1])) add({ from, module: m[2], name, moment: 'call', receiver: 'bare' });
        }
      }
      for (const [name, pattern] of AMBIENT) {
        if (pattern.test(line)) add({ from, module: '(ambient)', name, moment: momentOf(line, name), receiver: receiverOf(line, name) });
      }
    }
  }
  const { receivers, accesses } = probe(checkout);
  return { recordedFrom: BASE, rows, receivers, accesses };
}

if (require.main === module) {
  const at = process.argv.indexOf('--base');
  const given = at === -1 ? null : process.argv[at + 1];
  if (!given && !hasBase()) {
    process.stdout.write(`genpage-backend-captures: ${BASE} is not in this clone, nothing to compare; the committed fixture stands\n`);
    process.exit(0);
  }
  const table = `${JSON.stringify(withBase(given, record), null, 2)}\n`;
  if (process.argv.includes('--write')) {
    fs.writeFileSync(FIXTURE, table);
    process.stdout.write(`wrote ${path.relative(process.cwd(), FIXTURE)}\n`);
  } else if (process.argv.includes('--check')) {
    const same = fs.readFileSync(FIXTURE, 'utf8').replace(/\r\n/g, '\n') === table;
    process.stdout.write(same ? 'genpage-backend-captures: fixture matches\n' : 'genpage-backend-captures: fixture differs from the record\n');
    process.exitCode = same ? 0 : 1;
  } else {
    process.stdout.write(table);
  }
}

module.exports = { record, FIXTURE, BASE, PROBE, FILES };
