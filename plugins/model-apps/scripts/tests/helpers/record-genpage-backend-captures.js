#!/usr/bin/env node
'use strict';
// Records, from the page backend (scripts/lib/genpage-sdk.js) and the app component limit (scripts/lib/app-component-scope.js) as they
// stood before they moved into the engine (BASE below), every library function, Node built-in and ambient global they reached, WHEN it was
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
//   node scripts/tests/helpers/record-genpage-backend-captures.js --write   # record the fixture again from BASE
//   node scripts/tests/helpers/record-genpage-backend-captures.js --check   # the fixture equals what BASE answers
//
// Lines are matched, not parsed (the two files keep one require per statement); a comment line is skipped. Engine modules are listed too:
// the backend's engine requires are taken by the engine file at ITS load after the move, which is the binding's load, as before.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const BASE = '1988ceab6';
const FILES = ['scripts/lib/genpage-sdk.js', 'scripts/lib/app-component-scope.js'];
const FIXTURE = path.join(__dirname, '..', 'fixtures', 'genpage-backend-captures.json');
const REPO = path.resolve(__dirname, '..', '..', '..', '..', '..');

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

function record() {
  const rows = [];
  const add = (row) => { if (!rows.some((r) => JSON.stringify(r) === JSON.stringify(row))) rows.push(row); };
  for (const from of FILES) {
    const text = execFileSync('git', ['show', `${BASE}:plugins/model-apps/${from}`], { cwd: REPO, encoding: 'utf8' });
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
  return { recordedFrom: BASE, rows };
}

if (require.main === module) {
  const table = `${JSON.stringify(record(), null, 2)}\n`;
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

module.exports = { record, FIXTURE, BASE };
