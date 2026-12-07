'use strict'; // @test area=genpage layer=unit kind=behaviour
// The page-plan writer (engine/features/pages/page-plan-write.js) runs in a bare V8 context — no `process`, `Buffer`, `require` of a Node
// built-in — over in-memory ports and answers there, and writes there, exactly what the same module loaded by Node answers and writes over
// the same ports, for 0, 1 and 200 pages and each refusal; a mutant that reaches a Node global fails. The command's own bytes are pinned
// by the entry goldens (golden/cli-write-page-plan.json, golden/effect-order-entries.json).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { loadBare } = require('./helpers/bare-vm.js');
const nodeRealm = require('../../../../../plugins/model-apps/engine/features/pages/page-plan-write.js');

const RULE = 'features/pages/page-plan-write.js';

// A memory folder: '/w' is the working folder unless a scenario puts something else there; every write and refusal is logged.
function memoryFiles(at = {}) {
  const log = [];
  const entries = new Map(Object.entries(at));
  const stat = (kind, nlink = 1) => ({ isFile: () => kind === 'file', isDirectory: () => kind === 'dir', isSymbolicLink: () => kind === 'link', nlink });
  return {
    log,
    files: {
      join: (folder, name) => `${folder}/${name}`,
      parentOf: (p) => p.slice(0, p.lastIndexOf('/')),
      exists: (p) => { log.push(['exists', p]); return !p.includes('missing'); },
      lstat: (p) => {
        const e = entries.get(p);
        if (!e) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
        if (e === 'denied') throw Object.assign(new Error(`EACCES: ${p}`), { code: 'EACCES' });
        return stat(e[0], e[1]);
      },
      pageFileProblems: (list, options) => { log.push(['pageFileProblems', list, options]); return list.includes('clash.tsx') ? [{ message: 'clash.tsx is taken' }] : []; },
      makeFolder: (p) => log.push(['makeFolder', p]),
      writeText: (p, text) => log.push(['writeText', p, text]),
    },
  };
}

const page = (i, extra = {}) => ({ key: `page-${i}`, name: `Page ${i} — Übersicht`, purpose: 'A page', source: { kind: 'intent' }, ...extra });
const spec = (pages) => ({
  schemaVersion: 2,
  solution: { uniqueName: 'Contoso', publisherPrefix: 'con' },
  app: { name: 'Contoso Ops', description: 'Track suppliers.' },
  entities: [],
  pages,
});
const input = (pages, extra = {}) => ({ spec: spec(pages), workingDir: '/w', pluginRoot: 'C:\\plugin', samplesDir: '/samples', envUrl: 'https://contoso.crm.dynamics.com', appLabel: 'Ops', languages: 'English (1033) only', ...extra });

const SCENARIOS = [
  ['0 pages', input([]), {}],
  ['1 page', input([page(1)]), { '/w': ['dir'] }],
  ['200 pages', input(Array.from({ length: 200 }, (_, i) => page(i))), { '/w': ['dir'] }],
  ['a built page', input([page(1), page(2, { source: { kind: 'tsx', codeFile: 'pages/two.tsx' } })]), { '/w': ['dir'] }],
  ['working folder is a file', input([page(1)]), { '/w': ['file'] }],
  ['working folder is a link', input([page(1)]), { '/w': ['link'] }],
  ['working folder unreadable', input([page(1)]), { '/w': 'denied' }],
  ['plan path is a folder', input([page(1)]), { '/w': ['dir'], '/w/app-builder-page-plan.md': ['dir'] }],
  ['plan path is a hard link', input([page(1)]), { '/w': ['dir'], '/w/app-builder-page-plan.md': ['file', 2] }],
  ['plan path unreadable', input([page(1)]), { '/w': ['dir'], '/w/app-builder-page-plan.md': 'denied' }],
  ['a page file problem', input([page(1, { key: 'clash' })]), { '/w': ['dir'] }],
  ['samples missing', input([page(1)], { samplesDir: '/missing' }), { '/w': ['dir'] }],
];

const run = (rule, [, given, at]) => {
  const { files, log } = memoryFiles(at);
  // A spec with no pages is thrown out of the projection, as the command always let it out (an uncaught failure, before any write).
  // Each refusal is said through the report as it is decided, and lands in the same log as the writes.
  const report = { refuse: (message) => log.push(['refuse', message]) };
  let answer;
  try { answer = rule.writePagePlan(given, { files, report }); } catch (e) { answer = { threw: e.message }; }
  return JSON.parse(JSON.stringify({ answer, log }));
};

test('the writer in a bare V8 context answers and writes what it answers and writes in Node, over the same memory folder', () => {
  const { exports: { rule } } = loadBare({ rule: RULE });
  for (const scenario of SCENARIOS) assert.deepStrictEqual(run(rule, scenario), run(nodeRealm, scenario), scenario[0]);
  // The scenarios reach every outcome: a plan written, and each refusal before any write.
  const written = SCENARIOS.filter((s) => run(nodeRealm, s).answer.ok).map((s) => s[0]);
  assert.deepStrictEqual(written, ['1 page', '200 pages', 'a built page']);
  assert.deepStrictEqual(run(nodeRealm, SCENARIOS[0]), { answer: { threw: 'buildPagePlan: the App Spec declares no pages[]' }, log: [] });
  assert.equal(run(nodeRealm, SCENARIOS[2]).answer.pages.length, 200);
  for (const s of SCENARIOS.filter((x) => !written.includes(x[0]))) assert.ok(!run(nodeRealm, s).log.some(([kind]) => kind === 'writeText'), s[0]);
  // Each refusal is said once, as it is decided, and answered with the same message.
  for (const s of SCENARIOS.slice(1).filter((x) => !written.includes(x[0]))) {
    const { answer, log } = run(nodeRealm, s);
    assert.deepStrictEqual(log.filter(([kind]) => kind === 'refuse'), [['refuse', answer.message]], s[0]);
  }
});

test('a writer that reaches a Node global fails the proof', () => {
  const { exports: { rule } } = loadBare({ rule: RULE }, {
    transform: (abs, source) => (abs.endsWith(path.join('pages', 'page-plan-write.js')) ? source.replace("const planPath = files.join(workingDir, PLAN_FILE);", "const planPath = require('node:path').join(workingDir, PLAN_FILE);") : source),
  });
  assert.match(run(rule, SCENARIOS[1]).answer.threw, /require\('node:path'\) is not available/);
});
