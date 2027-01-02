'use strict'; // @test area=build layer=unit kind=guard

// Who can hold a gate run's `bind` (engine/gates/gate-run.js viewOf). `bind(t, role)` stamps a transport with a view's lineage, so
// whatever holds it can make a sender that the run's client of `role` admits as that view's. It is never exported: a run hands it
// only to the `derive` callback of `views({clients, derive})`, so the modules that write such a callback are the only ones that can
// obtain it. This pins, over the production source:
//   - gate-run.js exports nothing but its factory;
//   - only owner modules write a two-parameter `derive` (or hand one straight to a root's `views(...)`); no producer does;
//   - inside each such callback `bind` is only ever called, never passed, returned or stored; and every call hands on, unchanged,
//     the transport its own `(t) =>` wrapper was given — `(t) => bind(t, '<role>')` — so a derive cannot retarget `t` first.
// The limit this closes is pinned as it stands in build-root-shared-workspace.test.js: a same-origin retargeted `t` handed straight
// to `bind` IS sent. The front itself cannot tell; only the absence of any other route to `bind` makes that safe.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(PLUGIN_ROOT);
// The modules that compose a gate run's views (and gate-run.js itself, whose header shows a derive). The build's root composes its
// leases' views in engine/build/apply-root-leases.js (made over a host by the Node binding at build-root-leases.js).
const OWNERS = new Set(['engine/gates/gate-run.js', 'engine/gates/session-root.js', 'engine/gates/theme-read-session.js', 'engine/build/apply-root.js', 'engine/build/apply-root-leases.js']);

function productionFiles(dir = ROOT, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full).split(path.sep).join('/');
    if (entry.isDirectory()) {
      if (['node_modules', 'tests', 'vendor', 'docs', 'samples', 'skills', 'references', 'agents', 'review-agents'].includes(entry.name) || entry.name.startsWith('.')) continue;
      productionFiles(full, out);
    } else if (/\.(c?js)$/.test(entry.name)) out.push(rel);
  }
  return out;
}

// The text of the balanced bracket group that starts at `open` (`(` or `{`), skipping string and template literals. Enough for the
// one-expression callbacks this scans; a callback it cannot bound is returned whole to the end of the file, so it can only widen.
function groupAt(text, open) {
  const pairs = { '(': ')', '{': '}', '[': ']' };
  const stack = [];
  for (let i = open; i < text.length; i += 1) {
    const c = text[i];
    if (c === '\'' || c === '"' || c === '`') {
      for (i += 1; i < text.length && text[i] !== c; i += 1) if (text[i] === '\\') i += 1;
      continue;
    }
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) { stack.pop(); if (stack.length === 0) return text.slice(open, i + 1); }
  }
  return text.slice(open);
}

// Every two-parameter callback written as a `derive` (property or shorthand-assigned) or handed straight to `.views(`: the second
// parameter is the `bind` it is given.
const SITE = /(?:\bderive\s*[:=]\s*|\.views\(\s*)(?:async\s*)?\(\s*([\w$]+)\s*,\s*([\w$]+)\s*\)\s*=>\s*/g;

function deriveSites(text) {
  const sites = [];
  for (const m of text.matchAll(SITE)) {
    const start = m.index + m[0].length;
    const body = text[start] === '(' || text[start] === '{' ? groupAt(text, start) : text.slice(start, text.indexOf('\n', start) >>> 0);
    sites.push({ at: text.slice(0, m.index).split('\n').length, bind: m[2], body });
  }
  return sites;
}

// Each use of `name` in `body` that is not a call `name(<p>, …)` whose first argument is the parameter of the arrow it is the whole
// body of — `(<p>) => name(<p>, …)`.
function misuses(name, body) {
  const out = [];
  const esc = name.replace(/[$]/g, '\\$');
  for (const m of body.matchAll(new RegExp(`(?<![\\w$.])${esc}(?![\\w$])`, 'g'))) {
    const before = body.slice(0, m.index);
    const after = body.slice(m.index + name.length);
    const wrapper = /\(\s*([\w$]+)\s*\)\s*=>\s*$/.exec(before);
    const call = /^\s*\(\s*([\w$]+)\s*,/.exec(after);
    if (!wrapper || !call || wrapper[1] !== call[1]) out.push(body.slice(Math.max(0, m.index - 30), m.index + name.length + 20).replace(/\s+/g, ' '));
  }
  return out;
}

function scan(read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')) {
  const found = { outside: [], misused: [], sites: 0, requires: [] };
  for (const rel of productionFiles()) {
    const text = read(rel);
    if (/require\(\s*['"][^'"]*gates\/gate-run(?:\.js)?['"]\s*\)/.test(text) && !rel.startsWith('engine/gates/')) found.requires.push(rel);
    for (const site of deriveSites(text)) {
      found.sites += 1;
      if (!OWNERS.has(rel)) found.outside.push(`${rel}:${site.at}`);
      for (const use of misuses(site.bind, site.body)) found.misused.push(`${rel}:${site.at}: ${use}`);
    }
  }
  return found;
}

test('gate-run.js exports its factory only: `bind` is reachable only as the argument of a derive', () => {
  assert.deepEqual(Object.keys(require('../../../../../../plugins/model-apps/engine/gates/gate-run.js')), ['createGateRun']);
});

test('only owner modules write a derive that receives `bind`; no producer requires the gate run', () => {
  const found = scan();
  assert.ok(found.sites >= 1, 'the scan finds the owners\' derive callbacks (it is not vacuous)');
  assert.deepEqual(found.outside, [], 'a derive callback outside the owners');
  assert.deepEqual(found.requires, [], 'a module outside engine/gates that requires the gate run');
});

test('inside every derive, `bind` is only called — with the transport its own wrapper was given, unchanged — never passed on', () => {
  assert.deepEqual(scan().misused, []);
});

test('the scan goes red on each way out: a producer\'s derive, a passed-on bind, a retargeted transport, a producer requiring the run', () => {
  const real = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const theme = 'engine/gates/theme-read-session.js';
  const producer = 'scripts/host/app-theme-reads.js';
  const planted = (rel, edit) => scan((r) => (r === rel ? edit(real(r)) : real(r)));
  assert.equal(planted(producer, (t) => `${t}\nconst v = run.views({ clients, derive: (_c, bind) => ({ s: sdk.withTransport((t) => bind(t, 'dataverse')) }) });\n`).outside.length, 1);
  assert.equal(planted(theme, (t) => t.replace('sdk.withTransport((t) => bind(t, \'dataverse\'))', 'keep(bind)')).misused.length, 1, 'bind handed on as a value');
  assert.equal(planted(theme, (t) => t.replace('(t) => bind(t, \'dataverse\')', '(t) => bind(retarget(t), \'dataverse\')')).misused.length, 1, 'a transport changed before bind');
  assert.equal(planted(theme, (t) => t.replace('(t) => bind(t, \'dataverse\')', '(t) => bind(other, \'dataverse\')')).misused.length, 1, 'another transport than the wrapper\'s');
  assert.equal(planted(producer, (t) => `${t}\nrequire('../../engine/gates/gate-run.js');\n`).requires.length, 1);
});
