'use strict'; // @test area=genpage layer=unit kind=behaviour
// The plan-provenance gate (engine/features/pages/plan-provenance.js) runs in a bare V8 context — no `process`, `Buffer`, `require` of a
// Node built-in — over an in-memory working folder and answers there, and moves there, exactly what the same module loaded by Node does
// over the same folder: each prepare refusal and the quarantine, each verify outcome (create, edit, semantic records, lookup evidence),
// and the approved-plan read. A mutant that reaches a Node global fails. The command's own bytes are pinned by the entry goldens
// (golden/effect-order-entries.json) and its behaviour on a real disk by scripts/tests/genpage/genpage-plan-provenance.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { loadBare } = require('./helpers/bare-vm.js');
const nodeRealm = require('../../../../../plugins/model-apps/engine/features/pages/plan-provenance.js');
const { pagesTables } = require('../../../../../plugins/model-apps/scripts/host/page-file-targets.js');

const RULE = 'features/pages/plan-provenance.js';

// A POSIX-shaped memory folder. An entry is [kind, { nlink, text }]; every call is logged so the two realms' effects are compared.
function memoryFiles(entries = {}) {
  const log = [];
  const disk = new Map(Object.entries(entries));
  const statOf = ([kind, { nlink = 1 } = {}]) => ({
    isFile: () => kind === 'file', isDirectory: () => kind === 'dir', isSymbolicLink: () => kind === 'link', nlink,
  });
  const files = {
    resolve: (p) => (p.startsWith('/') ? p : `/w/${p}`),
    parentOf: (p) => p.slice(0, p.lastIndexOf('/')) || '/',
    baseName: (p) => p.slice(p.lastIndexOf('/') + 1),
    join: (folder, name) => `${folder}/${name}`,
    parse: (p) => {
      const base = p.slice(p.lastIndexOf('/') + 1);
      const dot = base.lastIndexOf('.');
      return { dir: p.slice(0, p.lastIndexOf('/')), name: dot > 0 ? base.slice(0, dot) : base, ext: dot > 0 ? base.slice(dot) : '' };
    },
    lstat: (p) => { log.push(['lstat', p]); if (!disk.has(p)) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' }); return statOf(disk.get(p)); },
    makeFolder: (p) => { log.push(['makeFolder', p]); disk.set(p, ['dir']); },
    readText: (p) => { log.push(['readText', p]); const e = disk.get(p); if (!e || e[0] !== 'file') throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' }); return e[1].text; },
    rename: (from, to) => { log.push(['rename', from, to]); disk.set(to, disk.get(from)); disk.delete(from); },
  };
  return { files, log, disk };
}
const file = (text, nlink = 1) => ['file', { text, nlink }];
const ports = (files) => ({ files, pagesTables: (text) => pagesTables(text), collate: (a, b) => a.localeCompare(b) });

const PREVIEW = [
  '## Genpage Plan', '', '### Pages (2 total)', '| Page | File | Purpose | Entities |', '|------|------|---------|----------|',
  '| Overview | overview.tsx | Summary cards | contoso_project |', '| Details | details.tsx | One record | contoso_project |',
].join('\n');
const WRITTEN = [
  '# Genpage Plan', '## Pages', '| Page | File | Purpose | Entities |', '|------|------|---------|----------|',
  '| Details | details.tsx | One record | project |', '| Overview | overview.tsx | Summary cards | project |',
].join('\r\n');
const PAGE_ID = '6e0c28a2-cdbf-41ec-9186-d10fd5de6e35';
const EDIT_PREVIEW = `## Genpage Edit Plan\n\n### Current State\n- **File:** ${PAGE_ID}/page.tsx\n\n### Proposed Changes\n1. Add a search box\n`;
const EDIT_WRITTEN = `# Genpage Edit Plan\n\n## File Being Edited\n- **Page ID:** ${PAGE_ID}\n\n## Requested Changes\n1. Add a search box\n`;
const A1 = '- Decision: Cache the first read — Ünïcode ✓\n- Alternatives considered: none.\n- Evidence: default: loads on mount.\n- Resolution: planner-default';
const SEM_PREVIEW = PREVIEW.replace('### Pages', `### Assumptions\n\n#### A1 — Caching\n${A1}\n\n### Pages`);
const SEM_WRITTEN = WRITTEN.replace('## Pages', `## Assumptions\r\n### A1 — Caching\r\n${A1.replace(/\n/g, '\r\n')}\r\n## Pages`);

const PREPARE = [
  ['absent', {}],
  ['working folder is a link', { '/w': ['link'] }],
  ['sidecar is a link', { '/w': ['dir'], '/w/.approved-genpage-plan.md': ['link'] }],
  ['sidecar is a hard link', { '/w': ['dir'], '/w/.approved-genpage-plan.md': file('x', 2) }],
  ['plan is a link', { '/w': ['dir'], '/w/genpage-plan.md': ['link'] }],
  ['plan is a folder', { '/w': ['dir'], '/w/genpage-plan.md': ['dir'] }],
  ['plan is a hard link', { '/w': ['dir'], '/w/genpage-plan.md': file('stale', 3) }],
  ['quarantine is a file', { '/w': ['dir'], '/w/genpage-plan.md': file('stale'), '/w/.genpage-provenance': file('') }],
  ['quarantined', { '/w': ['dir'], '/w/genpage-plan.md': file('# stale\r\n\uFEFFé') }],
];

const VERIFY = [
  ['create', { '/w/genpage-plan.md': file(WRITTEN) }, { planPath: 'genpage-plan.md', approvedPlan: PREVIEW }],
  ['edit', { '/w/genpage-edit-plan.md': file(EDIT_WRITTEN) }, { planPath: 'genpage-edit-plan.md', approvedPlan: EDIT_PREVIEW }],
  ['pages differ', { '/w/genpage-plan.md': file(WRITTEN.replace('details.tsx', 'other.tsx')) }, { planPath: 'genpage-plan.md', approvedPlan: PREVIEW }],
  ['changes differ', { '/w/genpage-edit-plan.md': file(EDIT_WRITTEN.replace('search', 'sort')) }, { planPath: 'genpage-edit-plan.md', approvedPlan: EDIT_PREVIEW }],
  ['semantic options on an edit', {}, { planPath: 'genpage-edit-plan.md', approvedPlan: EDIT_PREVIEW, requireAssumptions: true }],
  ['approved names nothing', {}, { planPath: 'genpage-plan.md', approvedPlan: '## Genpage Plan\n' }],
  ['planner did not write', {}, { planPath: 'genpage-plan.md', approvedPlan: PREVIEW }],
  ['plan is a link', { '/w/genpage-plan.md': ['link'] }, { planPath: 'genpage-plan.md', approvedPlan: PREVIEW }],
  ['semantic records match', { '/w/genpage-plan.md': file(SEM_WRITTEN) }, { planPath: 'genpage-plan.md', approvedPlan: SEM_PREVIEW }],
  ['semantic records differ', { '/w/genpage-plan.md': file(SEM_WRITTEN.replace('Cache', 'Skip')) }, { planPath: 'genpage-plan.md', approvedPlan: SEM_PREVIEW }],
  ['lookup evidence unreadable', { '/w/genpage-plan.md': file(SEM_WRITTEN), '/w/lookup.json': file('{') },
    { planPath: 'genpage-plan.md', approvedPlan: SEM_PREVIEW, lookupMetadataPath: 'lookup.json', requireObservedLookups: true }],
  ['no plan path', {}, { approvedPlan: PREVIEW }],
  ['no approved plan', {}, { planPath: 'genpage-plan.md' }],
];

// Each realm answers over its own copy of the folder; the answer, the effects and the folder afterwards are compared.
function run(rule, call, entries) {
  const { files, log, disk } = memoryFiles(entries);
  let answer;
  try { answer = call(rule, files); } catch (e) { answer = { threw: e.message }; }
  return JSON.parse(JSON.stringify({ answer, log, disk: [...disk.keys()] }));
}
const prepare = (r, files) => r.preparePlanProvenance({ planPath: 'genpage-plan.md' }, ports(files));
const verify = (input) => (r, files) => r.verifyPlanProvenance(input, ports(files));

test('prepare answers and moves the same in a bare V8 context', () => {
  const { exports: { rule } } = loadBare({ rule: RULE });
  for (const [name, entries] of PREPARE) assert.deepStrictEqual(run(rule, prepare, entries), run(nodeRealm, prepare, entries), name);
  const outcomes = PREPARE.map(([name, entries]) => [name, run(nodeRealm, prepare, entries).answer.ok]);
  assert.deepStrictEqual(outcomes.filter(([, ok]) => ok).map(([n]) => n), ['absent', 'quarantined']);
  const done = run(nodeRealm, prepare, PREPARE[8][1]);
  assert.match(done.answer.quarantinedPath, /^\/w\/\.genpage-provenance\/genpage-plan\.stale-[0-9a-f]{12}\.md$/);
  assert.deepStrictEqual(done.log.filter(([kind]) => kind !== 'lstat').map(([kind]) => kind), ['makeFolder', 'readText', 'rename']);
  // A refusal moves nothing.
  for (const [name, entries] of PREPARE.slice(1, 8)) {
    assert.ok(!run(nodeRealm, prepare, entries).log.some(([kind]) => kind === 'rename' || kind === 'makeFolder'), name);
  }
});

test('a second quarantine of the same stale plan takes the next free name', () => {
  const { exports: { rule } } = loadBare({ rule: RULE });
  const first = run(nodeRealm, prepare, PREPARE[8][1]).answer.quarantinedPath;
  const entries = { ...PREPARE[8][1], '/w/.genpage-provenance': ['dir'], [first]: file('') };
  assert.deepStrictEqual(run(rule, prepare, entries), run(nodeRealm, prepare, entries));
  assert.equal(run(nodeRealm, prepare, entries).answer.quarantinedPath, first.replace(/\.md$/, '-1.md'));
});

test('verify answers the same in a bare V8 context', () => {
  const { exports: { rule } } = loadBare({ rule: RULE });
  for (const [name, entries, input] of VERIFY) {
    assert.deepStrictEqual(run(rule, verify(input), entries), run(nodeRealm, verify(input), entries), name);
  }
  const ok = VERIFY.filter(([, entries, input]) => run(nodeRealm, verify(input), entries).answer.ok).map(([n]) => n);
  assert.deepStrictEqual(ok, ['create', 'edit', 'semantic records match']);
  assert.match(run(nodeRealm, verify(VERIFY[8][2]), VERIFY[8][1]).answer.semanticsHash, /^[0-9a-f]{64}$/);
});

test('planTargets and readApprovedPlan answer the same in a bare V8 context', () => {
  const { exports: { rule } } = loadBare({ rule: RULE });
  for (const text of [PREVIEW, WRITTEN, EDIT_PREVIEW, EDIT_WRITTEN, '## none\n']) {
    const ask = (r) => JSON.parse(JSON.stringify(r.planTargets(text, {}, { pagesTables })));
    assert.deepStrictEqual(ask(rule), ask(nodeRealm));
  }
  const entries = { '/w/approved.md': file(PREVIEW), '/w/linked.md': ['link'] };
  for (const value of ['@approved.md', '@linked.md', '@missing.md', 'a body']) {
    const read = (r, files) => r.readApprovedPlan(value, { files });
    assert.deepStrictEqual(run(rule, read, entries), run(nodeRealm, read, entries), value);
  }
  assert.equal(run(nodeRealm, (r, files) => r.readApprovedPlan('@approved.md', { files }), entries).answer, PREVIEW);
});

test('a gate that reaches a Node global fails the proof', () => {
  const { exports: { rule } } = loadBare({ rule: RULE }, {
    transform: (abs, source) => (abs.endsWith(path.join('pages', 'plan-provenance.js'))
      ? source.replace('const absPlanPath = files.resolve(planPath);', "const absPlanPath = require('node:path').resolve(planPath);")
      : source),
  });
  assert.match(run(rule, prepare, {}).answer.threw, /require\('node:path'\) is not available/);
});
