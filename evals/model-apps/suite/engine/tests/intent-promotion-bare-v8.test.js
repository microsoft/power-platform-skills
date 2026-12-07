'use strict'; // @test area=genpage layer=unit kind=behaviour
// The intent-page promotion (engine/features/pages/intent-promotion.js) runs in a bare V8 context — no `process`, `Buffer`, `require` of a
// Node built-in — over an in-memory folder and answers there, and writes there, exactly what the same module loaded by Node answers and
// writes over the same folder: 0, 1 and 200 pages, a refused page, an escape, a missing file, a spec changed meanwhile and a failed write.
// A mutant that reaches a Node global fails. The command's own bytes are pinned by the entry goldens (golden/effect-order-entries.json).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { loadBare } = require('./helpers/bare-vm.js');
const nodeRealm = require('../../../../../plugins/model-apps/engine/features/pages/intent-promotion.js');
const { guessedPageViews } = require('../../../../../plugins/model-apps/scripts/host/typescript-views.js');

const RULE = 'features/pages/intent-promotion.js';
const pageViews = { guessedPageViews };
const navigationViews = { guessedPageViews };

const GOOD = 'import * as React from "react";\nexport default function Page() {\n  return <div>Übersicht — ok</div>;\n}\n';
const NAV = 'export default function P() { navigateTo({ pageType: \'generative\', pageId: "PAGEREF_two" }); return <div/>; }\n';

// A POSIX-shaped memory folder; `fault` names the write that throws, `drift` rewrites the spec as the staging file lands.
function memoryFiles(at, { fault, drift } = {}) {
  const log = [];
  const disk = new Map(Object.entries(at));
  const norm = (p) => p.split('/').reduce((out, seg) => (seg === '..' ? out.slice(0, -1) : seg && seg !== '.' ? [...out, seg] : out), []).join('/');
  const files = {
    resolveIn: (folder, file) => '/' + norm(file.startsWith('/') ? file : `${folder}/${file}`),
    relative: (from, to) => {
      const a = norm(from).split('/');
      const b = norm(to).split('/');
      let i = 0;
      while (i < a.length && a[i] === b[i]) i++;
      return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
    },
    isAbsolute: (p) => p.startsWith('/'),
    exists: (p) => disk.has(p),
    readText: (p) => { log.push(['readText', p]); if (!disk.has(p)) throw new Error(`ENOENT: ${p}`); return disk.get(p); },
    writeText: (p, text) => {
      log.push(['writeText', p, text]);
      if (fault === 'writeText') throw new Error('EACCES: permission denied');
      disk.set(p, text);
      if (drift) disk.set('/w/app-spec.json', '{"edited":true}\n');
    },
    remove: (p) => { log.push(['remove', p]); disk.delete(p); },
    rename: (from, to) => { log.push(['rename', from, to]); if (fault === 'rename') throw new Error('EBUSY: resource busy'); disk.set(to, disk.get(from)); disk.delete(from); },
  };
  return { files, log };
}

const page = (key, extra = {}) => ({ key, name: `Page ${key}`, source: { kind: 'intent' }, ...extra });
function scenario(name, pages, folder, options) {
  const raw = { schemaVersion: 2, pages };
  const originalText = JSON.stringify(raw, null, 2) + '\n';
  const disk = { '/w/app-spec.json': originalText, ...folder };
  return [name, { raw, originalText, workingDir: '/w', specPath: '/w/app-spec.json', tmpPath: '/w/app-spec.json.tmp' }, disk, options];
}
const many = Array.from({ length: 200 }, (_, i) => page(`p${i}`));
const manyFiles = Object.fromEntries(many.map((p) => [`/w/${p.key}.tsx`, GOOD]));

const SCENARIOS = [
  scenario('0 pages', [], {}),
  scenario('a built page only', [page('one', { source: { kind: 'tsx', codeFile: 'one.tsx' } })], {}),
  scenario('1 page', [page('one')], { '/w/one.tsx': GOOD }),
  scenario('200 pages', many, manyFiles),
  scenario('a missing page', [page('one'), page('two')], { '/w/one.tsx': GOOD }),
  scenario('an empty page', [page('one')], { '/w/one.tsx': '' }),
  scenario('nav not declared', [page('one'), page('two')], { '/w/one.tsx': NAV, '/w/two.tsx': GOOD }),
  scenario('nav declared', [page('one', { navigatesTo: ['two'] }), page('two')], { '/w/one.tsx': NAV, '/w/two.tsx': GOOD }),
  scenario('two pages, one file', [page('x'), page('X')], { '/w/x.tsx': GOOD, '/w/X.tsx': GOOD }),
  scenario('spec changed meanwhile', [page('one')], { '/w/one.tsx': GOOD }, { drift: true }),
  scenario('staging write fails', [page('one')], { '/w/one.tsx': GOOD }, { fault: 'writeText' }),
  scenario('rename fails', [page('one')], { '/w/one.tsx': GOOD }, { fault: 'rename' }),
];

const run = (rule, [, given, disk, options]) => {
  const { files, log } = memoryFiles(disk, options);
  // The input is mutated by a promotion (the raw spec is written back), so each realm gets its own copy.
  const input = JSON.parse(JSON.stringify(given));
  input.spec = JSON.parse(JSON.stringify(input.raw));
  let answer;
  try { answer = rule.promoteIntentPages(input, { files, pageViews, navigationViews }); } catch (e) { answer = { threw: e.message }; }
  return JSON.parse(JSON.stringify({ answer, log }));
};

test('the promotion in a bare V8 context answers and writes what it answers and writes in Node, over the same memory folder', () => {
  const { exports: { rule } } = loadBare({ rule: RULE });
  for (const s of SCENARIOS) assert.deepStrictEqual(run(rule, s), run(nodeRealm, s), s[0]);
  const outcomes = Object.fromEntries(SCENARIOS.map((s) => [s[0], run(nodeRealm, s).answer.outcome]));
  assert.deepStrictEqual(outcomes, {
    '0 pages': 'nothing',
    'a built page only': 'nothing',
    '1 page': 'promoted',
    '200 pages': 'promoted',
    'a missing page': 'failed',
    'an empty page': 'failed',
    'nav not declared': 'failed',
    'nav declared': 'promoted',
    'two pages, one file': 'failed',
    'spec changed meanwhile': 'changed',
    'staging write fails': 'write-failed',
    'rename fails': 'write-failed',
  });
  assert.equal(run(nodeRealm, SCENARIOS[3]).answer.result.promoted.length, 200);
  // A refusal before the write touches nothing; a spec changed meanwhile and a failed rename leave the staging file removed.
  for (const s of SCENARIOS.filter((x) => outcomes[x[0]] === 'failed')) assert.ok(!run(nodeRealm, s).log.some(([kind]) => kind === 'writeText'), s[0]);
  for (const name of ['spec changed meanwhile', 'rename fails']) {
    const { log } = run(nodeRealm, SCENARIOS.find((s) => s[0] === name));
    assert.deepStrictEqual(log.at(-1), ['remove', '/w/app-spec.json.tmp'], name);
  }
});

test('validatePage answers the same in a bare V8 context', () => {
  const { exports: { rule } } = loadBare({ rule: RULE });
  const { files } = memoryFiles({ '/w/one.tsx': NAV });
  const ask = (r) => JSON.parse(JSON.stringify(r.validatePage({ key: 'one', source: { kind: 'intent', codeFile: 'one.tsx' } }, '/w', {}, { files, pageViews, navigationViews })));
  assert.deepStrictEqual(ask(rule), ask(nodeRealm));
  assert.match(ask(nodeRealm).problems.join('\n'), /code navigates to two which is not in navigatesTo/);
  // A pinned codeFile outside the working folder is refused before it is read.
  const escape = (r) => JSON.parse(JSON.stringify(r.validatePage({ key: 'one', source: { kind: 'tsx', codeFile: '../outside.tsx' } }, '/w', {}, { files, pageViews, navigationViews })));
  assert.deepStrictEqual(escape(rule).problems, escape(nodeRealm).problems);
  assert.deepStrictEqual(escape(nodeRealm).problems, ['codeFile escapes the working directory (resolved to /outside.tsx)']);
});

test('a promotion that reaches a Node global fails the proof', () => {
  const { exports: { rule } } = loadBare({ rule: RULE }, {
    transform: (abs, source) => (abs.endsWith(path.join('pages', 'intent-promotion.js')) ? source.replace('const abs = files.resolveIn(absWorkingDir, file);', "const abs = require('node:path').resolve(absWorkingDir, file);") : source),
  });
  assert.match(run(rule, SCENARIOS[2]).answer.threw, /require\('node:path'\) is not available/);
});
