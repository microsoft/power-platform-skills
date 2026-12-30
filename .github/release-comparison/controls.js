'use strict';
// NEGATIVE CONTROLS: every check of this folder is shown something wrong and must say so. A check that stays green here proves nothing when
// it is green on the branch, so this runs first, and nothing else counts until it ends 0.
//
//   node controls.js --head <commit> [--only rules,cells,surface,witness] [--jobs 4]
//
// Each control plants ONE defect and names what must be answered. Beside them stand the opposite: a well-behaved run must NOT be called wrong.
// Exit: 0 every control was answered as it must be, 1 one was not, 2 they could not be run.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const setup = require('./lib/setup.js');
const judge = require('./lib/judge.js');
const { makeCatalogue } = require('./lib/states.js');
const { runChain } = require('./lib/chain.js');
const { oneCell, oneRelay, misplaced } = require('./cross-version.js');
const { compareTrees, coverage } = require('./surface.js');
const { judged, withoutVolatile, namedRecords } = require('./lib/compare.js');
const access = require('./lib/access.js');
const { inventory, rowsOf, inventoryDifferences } = require('./lib/surface-inventory.js');
const { hookScenarios } = require('./lib/surface-scenarios.js');

const { say, progress } = setup;
const same = (what, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? null : `${what}: ${JSON.stringify(got).slice(0, 700)}, and it must be ${JSON.stringify(want)}`);
const holds = (what, truth, seen) => (truth ? null : `${what}${seen === undefined ? '' : `: ${JSON.stringify(seen).slice(0, 700)}`}`);

// --- the rules of the judgement, on evidence written here ------------------------------------------------------------------------------------
function ruleControls() {
  const inventoryOf = (more = {}) => ({ tables: ['t'], columns: { t: ['a'] }, keys: {}, relationships: [], optionSets: [], solutionComponents: [], ...more });
  const state = (more = {}) => ({ inventory: inventoryOf(more.inventory), contents: more.contents || {}, unpublished: [], rows: null });
  const file = (raw) => ({ kind: 'file', raw });
  const step = (more = {}) => ({ id: 's', exit: 0, signal: null, timedOut: false, stdout: '', stderr: '', writes: [], requests: [], folderBefore: new Map([['app/app-spec.json', file('1')]]), folderAfter: new Map([['app/app-spec.json', file('1')]]), before: state(), after: state(), ...more });
  const result = (reader, ...steps) => judge.judgeCell({ reader: { steps: () => [], ...reader }, steps }).result;
  const said = { exit: 1, stdout: '{"ok":false,"code":"X_REFUSED","error":"no"}\n' };
  const write = [{ method: 'POST', where: '/x' }];
  const works = { result: 'WORKS', reasons: [], notes: [], outcome: { census: { 'table t': 1 }, foreign: [], writes: 1 } };
  const refuses = { ...works, result: 'REFUSES', refusal: { code: 'X_REFUSED', text: 'no' } };
  const cell = (more) => ({ cell: 'P>T s c', ...more });
  const entry = { cell: 'P>T s c', verdict: 'GAP', says: 'REFUSES | X_REFUSED: no', why: 'looked at' };
  const reviewedOf = (cells, entries) => judge.applyReviewed(cells, entries, new Set(cells.map((c) => c.cell)));
  const gap = { ...cell(refuses), verdict: 'GAP', differences: [] };
  return [
    ['a clean success is WORKS', () => same('result', result({}, step()), 'WORKS')],
    ['a success that left a second copy is FAILS, though its control would have one too', () => { const row = (id) => ({ [`row appmodules ${id}`]: { label: 'x', content: { saved: { uniquename: 'contoso_x' } } } }); return same('results', [1, 2].map((n) => result({}, step({ after: state({ contents: Object.assign({}, ...[1, 2].slice(0, n).map(row)) }) }))), ['WORKS', 'FAILS']); }],
    ['a clean refusal is REFUSES', () => same('result', result({}, step(said)), 'REFUSES')],
    ['a refusal after a write is FAILS', () => same('result', result({}, step({ ...said, writes: write })), 'FAILS')],
    ['a refusal that changed a workspace file is FAILS', () => same('result', result({}, step({ ...said, folderAfter: new Map([['app/app-spec.json', file('1')], ['app/.maker-workspace/manifest.json', file('2')]]) })), 'FAILS')],
    ['a refusal that only wrote its run log is REFUSES', () => same('result', result({}, step({ ...said, folderAfter: new Map([['app/app-spec.json', file('1')], ['app/.maker-workspace/build-log.jsonl', file('2')]]) })), 'REFUSES')],
    ['a refusal that took over a dead run\'s lock is REFUSES, one that left a lock is FAILS', () => { const lock = new Map([['app/app-spec.json', file('1')], ['app/.maker-workspace/app-build.0a1b.lock', file('2')]]); return same('results', [result({}, step({ ...said, folderBefore: lock })), result({}, step({ ...said, folderAfter: lock }))], ['REFUSES', 'FAILS']); }],
    ['a failure with no words is FAILS', () => same('result', result({}, step({ exit: 1 })), 'FAILS')],
    ['a failure said in one plain sentence is REFUSES', () => same('result', result({}, step({ exit: 1, stderr: 'Workspace schema version 2 is newer than this SDK supports.\n' })), 'REFUSES')],
    ['a stack on stderr and a run that did not end are FAILS, whatever the exit code, and are said apart from a failure in words', () => same('results', [{ stderr: 'TypeError: x\n    at f (C:\\a\\b.js:1:2)\n' }, { timedOut: true }, { writes: write }].map((more) => { const c = judge.judgeCell({ reader: { steps: () => [] }, steps: [step({ ...said, ...more })] }); return [c.result, c.stopped, c.reasons[0]]; }), [['FAILS', 'crashed', 's: it crashed: TypeError: x'], ['FAILS', 'timed out', 's: it did not end in time'], ['FAILS', null, 's failed after 1 write(s), the first POST /x']])],
    ['a changed App Spec is FAILS', () => same('result', result({}, step({ folderAfter: new Map([['app/app-spec.json', file('2')]]) })), 'FAILS')],
    ['a plan that writes is FAILS', () => same('result', result({ reads: true }, step({ writes: write })), 'FAILS')],
    ['a follow-up that fails makes the cell FAILS', () => same('result', result({}, step(), step({ ...said, id: 'verify' })), 'FAILS')],
    ['an edit that is not in the environment is FAILS', () => same('result', judge.judgeCell({ reader: { steps: () => [] }, steps: [step()], edits: [{ mark: 'one', table: 't', column: 'gone' }] }).result, 'FAILS')],
    ['an accepted request that must be refused is FAILS', () => same('result', result({ mustRefuse: true }, step()), 'FAILS')],
    ['a problem of the harness is INVALID, never a pass', () => same('result', judge.judgeCell({ reader: { steps: () => [] }, steps: [step()], problems: ['x'] }).result, 'INVALID')],
    ['refusing what the control does is a GAP', () => same('verdict', judge.besideControl(cell(refuses), cell(works), {}).verdict, 'GAP')],
    ['refusing where the control refuses is no gap', () => same('verdict', judge.besideControl(cell(refuses), cell(refuses), {}).verdict, 'ok')],
    ['one artifact more than the control is FAIL', () => same('verdict', judge.besideControl(cell({ ...works, outcome: { ...works.outcome, census: { 'table t': 2 } } }), cell(works), {}).verdict, 'FAIL')],
    ['one artifact less than the control is FAIL', () => same('verdict', judge.besideControl(cell({ ...works, outcome: { ...works.outcome, census: {} } }), cell(works), {}).verdict, 'FAIL')],
    ['an INVALID control leaves nothing to hold a cell to', () => same('verdict', judge.besideControl(cell(works), cell({ result: 'INVALID' }), {}).verdict, 'INVALID')],
    ['a refusal of the version under test where production works is a GAP, though its control refuses too', () => { const c = judge.besideControl(cell(refuses), refuses, {}); return same('verdicts', [c.verdict, judge.besideProduction(c, works).verdict, judge.besideProduction(c, refuses).verdict], ['ok', 'GAP', undefined]); }],
    ['a reviewed gap is not red', () => { const r = reviewedOf([gap], [entry]); return same('red and problems', [r.red.length, r.problems.length], [0, 0]); }],
    ['a reviewed gap explains one refusal: another code, other words, a failure beside it or an entry that names none is red', () => same('red', [{ refusal: { code: 'Y', text: 'no' } }, { refusal: { code: 'X_REFUSED', text: 'never' } }, { reasons: ['it crashed'] }, {}].map((more, i) => reviewedOf([{ ...gap, ...more }], [i < 3 ? entry : { ...entry, says: undefined }]).red.length), [1, 1, 1, 1])],
    ['a reviewed entry that explains nothing is a problem', () => holds('no problem was named', reviewedOf([{ ...cell(works), verdict: 'ok' }], [entry]).problems.length)],
    ['a reviewed entry with a pattern is a problem', () => holds('no problem was named', reviewedOf([gap], [{ ...entry, cell: 'P>T *' }]).problems.length)],
    ['a recorded cell is known by what it holds: another cell, or one another version ran, is not taken for it', () => {
      const raw = { cell: 'P>T s c', W: 'P', X: 'T', state: 's', command: 'c', result: 'WORKS', steps: [{ version: 'P' }, { version: 'T' }] };
      const task = { cell: 'P>T s c', of: ['P', 'T', 's', 'c'] };
      return same('misplaced', [raw, { ...raw, cell: 'P>T s d', command: 'd' }, { ...raw, steps: [{ version: 'P' }, { version: 'P' }] }, { ...raw, steps: [] }].map((x) => Boolean(misplaced(x, task))), [false, true, true, true]);
    }],
    ['the final verdict is red for everything that is not there, that did nothing, or that goes wrong in either direction', () => {
      const { redsOf } = require('./merge.js');
      const { JUDGES, FEWEST } = require('./spec-check.js');
      const side = { scenarios: 2, unexplained: [], other: [], undecided: [] };
      const specs = { count: FEWEST, digest: 'd', judged: Object.fromEntries(JUDGES.map((name) => [name, [['d', FEWEST], ['d', FEWEST]]])), red: [], problems: [] };
      const good = { expected: { cells: ['P>T s c', 'T>P s c'], controls: { rules: ['one'] }, surface: 2, pcf: 2 }, cells: { 'P>T s c': ['WORKS', 'ok', '', null], 'T>P s c': ['WORKS', 'ok', '', null] }, controls: { rules: { one: 'held' } }, specs, surface: side, pcf: side };
      const reds = (more) => redsOf({ ...good, ...more }).length;
      const back = (...x) => ({ cells: { ...good.cells, 'T>P s c': x } });
      const judged = (more) => ({ specs: { ...specs, judged: { ...specs.judged, ...more } } });
      return same('reds', [
        [{}], [{ cells: {} }], [{ controls: {} }], [{ controls: { rules: { one: 'missed' } } }], [{ controls: { rules: { one: 'held', two: 'held' } } }], [{ specs: undefined }], [judged({ lint: 1 })],
        [judged({ verify: [['d', FEWEST], ['d', 0]] })], [judged({ verify: [['d', FEWEST], ['e', FEWEST]] })], [{ specs: { ...specs, red: ['x'] } }], [{ surface: undefined }], [{ pcf: { ...side, scenarios: 1 } }],
        [back('FAILS', 'FAIL', '', 'crashed')], [back('REFUSES', 'GAP', '', null)], [back('REFUSES', 'GAP', 'reviewed', null)], [{ cells: {}, controls: {}, specs: undefined, surface: undefined, pcf: undefined }],
      ].map(([more]) => Math.min(reds(more), 1)), [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1]);
    }],
    ['a reviewed entry with no reason is a problem', () => holds('no problem was named', reviewedOf([gap], [{ ...entry, why: ' ' }]).problems.length)],
  ];
}

// --- the runner itself, with a stand-in for a version that behaves badly (children/stub-reader.js) -----------------------------------------------
function cellControls(v) {
  const catalogue = makeCatalogue(v);
  const stub = (how) => (X) => [{ id: `stub-${how}`, tree: X, script: path.join(setup.CHILDREN, 'stub-reader.js'), args: (ctx) => [how, ctx.app], timeoutMs: how === 'hangs' ? 5000 : undefined }];
  const layDown = (ctx) => fs.writeFileSync(path.join(ctx.app, 'app-spec.json'), '{"app":{"name":"x"}}\n');
  const seeded = { id: 'seeded', kind: 'kitchen', writes: () => [], beforeReader: layDown };
  const readers = { ...catalogue.READERS };
  const WRONG = ['duplicates', 'touches-another', 'writes-then-fails', 'changes-files-then-fails', 'loses-the-spec', 'edits-the-spec', 'crashes', 'fails-without-a-word', 'hangs'];
  for (const how of ['works', 'refuses', ...WRONG]) readers[how] = { steps: stub(how) };
  const mine = { ...catalogue, READERS: readers };
  const run = (how) => oneCell(v, mine, { W: 'P', X: 'T', state: seeded, command: how });
  let control = null;
  const beside = async (how) => { control = control || run('works'); return judge.besideControl(await run(how), await control, readers[how]); };
  const verdict = (how, result, want) => [`a version that ${how.replace(/-/g, ' ')} is ${want}`, async () => { const c = await beside(how); return same(`${how}`, [c.result, c.verdict], [result, want]) && `${same(how, [c.result, c.verdict], [result, want])} (${(c.reasons || []).join('; ').slice(0, 500)})`; }];
  const cut = (how, more) => ({ ...seeded, id: `cut-${how}`, writes: (W) => [{ id: 'cut', tree: W, script: path.join(setup.CHILDREN, 'stub-reader.js'), args: (ctx) => ['duplicates', ctx.app], before: layDown, cut: { how, method: 'POST', path: /\/savedqueries$/, ...more } }] });
  const views = (cell) => cell.outcome && cell.outcome.census['savedqueries fabrikam_widget "Open Projects"'];
  return [
    verdict('works', 'WORKS', 'ok'),
    verdict('refuses', 'REFUSES', 'GAP'),
    ...WRONG.map((how) => verdict(how, 'FAILS', 'FAIL')),
    // The four cuts do what they say: what the service holds afterwards is one view more, or none.
    ['a cut before the commit leaves nothing', async () => { const c = await oneCell(v, mine, { W: 'P', X: 'T', state: cut('before'), command: 'works' }); return same(`views (${c.reasons.join('; ').slice(0, 400)})`, views(c), 1); }],
    ['a cut after the commit leaves what was committed', async () => { const c = await oneCell(v, mine, { W: 'P', X: 'T', state: cut('after'), command: 'works' }); return same(`views (${c.reasons.join('; ').slice(0, 400)})`, views(c), 2); }],
    ['a late success lands while the next step runs', async () => { const c = await oneCell(v, mine, { W: 'P', X: 'T', state: cut('late'), command: 'works' }); return same(`views (${c.reasons.join('; ').slice(0, 400)})`, views(c), 2); }],
    ['a relay is judged leg by leg: what goes wrong in the middle is not made good by the end', async () => {
      const relay = (how) => (order) => order.map((label, i) => ({ id: `leg-${i}`, tree: v[label], script: path.join(setup.CHILDREN, 'stub-reader.js'), args: (ctx) => [i === 1 ? how : 'works', ctx.app], before: i ? undefined : layDown }));
      const got = [];
      for (const how of ['works', 'refuses', 'crashes', 'duplicates']) { const c = await oneRelay(v, { ...mine, relay: relay(how) }, ['P', 'T', 'P']); got.push([c.result, c.stopped]); }
      return same('results', got, [['WORKS', null], ['REFUSES', null], ['FAILS', 'crashed'], ['FAILS', null]]);
    }],
    ['a cut that never fires is INVALID', async () => same('result', (await oneCell(v, mine, { W: 'P', X: 'T', state: cut('after', { nth: 9 }), command: 'works' })).result, 'INVALID')],
  ];
}

// --- the command surface: production against a copy of itself with one thing changed --------------------------------------------------------------
function surfaceControls(v) {
  const cli = v.helper('cli-differential');
  const root = path.join(setup.TMP, `altered-${process.pid}`);
  // A copy of the production plugin in which `script` begins with `code` (after its first line, which may be a `#!`).
  const altered = (name, script, code) => {
    const plugin = path.join(root, name);
    fs.cpSync(v.P.plugin, plugin, { recursive: true });
    if (script) {
      const file = path.join(plugin, 'scripts', script);
      const [first, ...rest] = fs.readFileSync(file, 'utf8').split('\n');
      fs.writeFileSync(file, first.startsWith('#!') ? [first, code, ...rest].join('\n') : [code, first, ...rest].join('\n'));
    }
    return { plugin };
  };
  const scenario = (id) => cli.SCENARIOS.filter((s) => s.id === id);
  const compare = async (name, id, script, code) => compareTrees(cli, v.P, altered(name, script, code), () => scenario(id), { jobs: 2 });
  const found = (name, id, script, code, part) => async () => {
    const r = await compare(name, id, script, code);
    if (r.problems.length) return `problems: ${r.problems.join('; ').slice(0, 600)}`;
    return holds(`no difference in ${part}`, r.differences.some((d) => d.part === part), r.differences.slice(0, 4));
  };
  // 'data-fix-plan' leaves a private folder with the plan in it; the maker's own files are beside it.
  const { gapScenarios } = require('./lib/surface-scenarios.js');
  const AT_THE_END = "process.on('exit', () => { const f = require('node:fs'), p = require('node:path'), c = require('node:child_process'); const app = process.argv[process.argv.indexOf('--app-dir') + 1]; const all = p.join(app, '.data-fix'); const folder = p.join(all, f.readdirSync(all).find((n) => f.existsSync(p.join(all, n, 'plan.json')))); const open = (at, how) => c.execFileSync(p.join(process.env.SystemRoot, 'System32', 'icacls.exe'), [at, '/grant', '*S-1-1-0:' + how, '/Q'], { stdio: 'ignore' }); ";
  const planted = {};
  const plant = (name, id, script, code) => { planted[name] = planted[name] || compareTrees(cli, v.P, altered(`seen-${name}`, script, code), () => (id.startsWith('gap-') ? gapScenarios(cli).filter((s) => s.id === id) : scenario(id)), { jobs: 2 }); return planted[name]; };
  const seen = (what, part, id, script, code, more = () => true) => [`${what} is found`, async () => {
    const r = await plant(what, id, script, code);
    if (r.problems.length) return `problems: ${r.problems.join('; ').slice(0, 600)}`;
    const left = judged(cli, r.differences, [], [id]).verdict.unexplained;
    return holds(`nothing red in ${part}`, left.some((d) => d.part === part && more(d)), left.slice(0, 4));
  }];
  return [
    ['an unaltered copy has no difference', async () => { const r = await compare('same', 'preview'); return same('differences and problems', [r.differences.length, r.problems], [0, []]); }],
    ['another exit code is found', found('exit', 'preview', 'preview-app.js', "process.on('exit', () => { process.exitCode = 5; });", 'exit')],
    ['a file written and removed again is found', found('file', 'preview', 'preview-app.js', "require('node:fs').writeFileSync('gone.txt', 'x'); require('node:fs').rmSync('gone.txt');", 'fileOps')],
    ['one more request header is found', found('header', 'raw-read', 'dataverse-request.js', "{ const h = require('node:https'); const r = h.request; h.request = function altered(...a) { return r.apply(this, a.map((o) => (o && o.headers ? { ...o, headers: { ...o.headers, 'x-altered': '1' } } : o))); }; }", 'requests')],
    ...[
      ['a telemetry log that comes late is waited for', 'late', "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);", (r) => same('differences and problems', [r.differences.length, r.problems], [0, []])],
      ['a telemetry log that never comes is found', 'never', 'process.exit(0);', (r) => holds('it was not said', r.differences.some((d) => d.part === 'stdout' && /holds 0 line/.test(d.after || d.subject)) && r.differences.some((d) => d.part === 'files' && /events\.jsonl$/.test(d.subject)), r.differences.slice(0, 4))],
      ['another field in a telemetry log is found', 'field', "{ const f = require('node:fs'); const w = f.appendFileSync; f.appendFileSync = (file, text, ...more) => w(file, String(text).replace('skill_started', 'skill_begun'), ...more); }", (r) => holds('it was not found', r.differences.some((d) => d.part === 'stdout' && /skill_begun/.test(d.after || d.subject)), r.differences.slice(0, 4))],
      ['a broken telemetry log is found', 'broken', "{ const f = require('node:fs'); const w = f.appendFileSync; f.appendFileSync = (file, text, ...more) => w(file, /events\\.jsonl$/.test(file) ? text.slice(0, 20) : text, ...more); }", (r) => holds('it was not said', r.differences.some((d) => d.part === 'stdout' && /broken line/.test(d.after || d.subject)), r.differences.slice(0, 4))],
    ].map(([title, name, code, judge2]) => [title, async () => {
      const copy = altered(`log-${name}`);
      const file = path.join(copy.plugin, 'scripts', 'lib', 'telemetry', 'lib', 'emit-dispatcher.js');
      fs.writeFileSync(file, `${code}\n${fs.readFileSync(file, 'utf8').replace(/^#!.*\r?\n/, '')}`);
      const make = (plugin) => hookScenarios('model-apps', plugin, ['run-user-prompt-telemetry.js']).filter((s) => s.id.endsWith('-prompt'));
      return judge2(await compareTrees(cli, v.P, copy, make, { jobs: 2 }));
    }]),
    ['a telemetry log whose writer hangs ends the wait, and is said', () => {
      const copy = altered('log-hangs');
      const home = path.join(root, 'home-hangs');
      fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(path.join(copy.plugin, 'scripts', 'lib', 'telemetry', 'lib', 'emit-dispatcher.js'), 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6000);');
      const event = Buffer.from(JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: '/model-apps:genpage a page', cwd: root, session_id: 'regress' })).toString('base64');
      const guard = path.join(setup.CHILDREN, 'egress-guard.js');
      const ran = require('node:child_process').spawnSync(process.execPath, ['--require', guard, path.join(setup.CHILDREN, 'hook-child.js'), path.join(copy.plugin, 'hooks', 'run-user-prompt-telemetry.js'), event], {
        encoding: 'utf8', windowsHide: true, timeout: 30000, env: { SystemRoot: process.env.SystemRoot, PATH: path.join(process.env.SystemRoot, 'System32'), HOME: home, USERPROFILE: home, TEMP: setup.TMP, TMP: setup.TMP, REGRESS_EGRESS_LOG: path.join(home, 'egress.jsonl'), REGRESS_HOOK_LONGEST_MS: '700' },
      });
      return holds('it was not said', /--- telemetry\nthe log was not finished in 700 ms\n$/.test(ran.stdout), [ran.status, ran.stdout, ran.stderr]);
    }],
    ['only what one version varies in by itself is left out', () => {
      const d = (part, change, subject, scenario = 's') => ({ scenario, part, change, subject, before: null, after: null });
      const kept = [{ ...d('requests', 'changed', 'GET /other', 'two'), before: 'Bearer <token g1>', after: 'Bearer <token g2> x' }, d('files', 'added', 'tmp/node-compile-cache/x'), d('files', 'changed', 'app/x'), d('tokens', 'added', 'az b'), d('tokens', 'removed', 'az a', 'other'), d('tokens', 'added', 'az a', 'other'), d('spawns', 'added', 'az', 'other'), { ...d('stdout', 'removed', 'l'), before: '{"date":"a","x":1}', at: 1 }, { ...d('stdout', 'added', 'l'), after: '{"date":"b","x":2}', at: 1 }];
      return same('kept', withoutVolatile([{ ...d('stdout', 'removed', 'l'), before: '{"date":"a"}', at: 7 }, { ...d('stdout', 'added', 'l'), after: '{"date":"b"}', at: 7 }, d('files', 'changed', 'tmp/node-compile-cache/x'), d('tokens', 'removed', 'az a'), d('tokens', 'added', 'az a'), ...['g1', 'g2'].flatMap((g, i) => [{ ...d('tokens', 'removed', `r${i}`, 'two'), before: `az r${i} -> <token ${g}>` }, { ...d('tokens', 'added', `a${i}`, 'two'), after: `az r${i} -> <token g${2 - i}>` }]), { ...d('requests', 'changed', 'GET /', 'two'), before: 'Bearer <token g1>', after: 'Bearer <token g2>' }, ...kept]).differences, kept);
    }],
    ['a drawn field is left out of a file, and any other field of it is not', () => {
      const stamp = (time, sha) => `{"filePath":"p","existed":true,"size":1,"mtimeMs":${time},"sha256":"${sha.repeat(64)}"}`;
      const texts = { [`${'1'.repeat(16)}`]: stamp(1.5, 'a'), [`${'2'.repeat(16)}`]: stamp(2.5, 'a'), [`${'3'.repeat(16)}`]: stamp(1.5, 'b') };
      const file = (to) => ({ scenario: 's', part: 'files', change: 'changed', subject: 'x', before: `created file 666 ${'1'.repeat(16)}`, after: `created file 666 ${to.repeat(16)}` });
      return same('left', ['2', '3', '4'].map((to) => withoutVolatile([file(to)], [{ scenarios: { s: { origins: { texts } } } }]).differences.length), [0, 1, 1]);
    }],
    ['what npm could not remove is known, and nothing else it leaves or says', () => {
      const { KNOWN } = require('./merge.js');
      const d = (part, subject, after = subject, change = 'added') => ({ scenario: 'pcf-opt-pcf-scaffold-install', part, change, subject, before: null, after });
      return same('known', [d('stderr', 'npm warn cleanup   ['), d('files', 'app/StarRating/node_modules/send', 'created dir 666'), d('stderr', 'npm error code ERESOLVE'), d('stderr', ''), d('files', 'app/StarRating/node_modules/send/x.js', 'created file 666 a'), d('files', 'app/StarRating/node_modules', 'created dir 777', 'changed'), d('files', 'app/other/node_modules/x', 'created dir 666'), d('stdout', 'npm ci failed: x')].map((x) => KNOWN.some((k) => k.holds(x))), [true, true, false, false, false, false, false, false]);
    }],
    ['two sign-ins that end in the other order are no difference beside another program that changed, and are one where az itself was started differently', () => {
      const d = (part, change, subject, scenario) => ({ scenario, part, change, subject, before: change === 'removed' ? subject : null, after: change === 'added' ? subject : null });
      const swap = (scenario) => ['a', 'b'].flatMap((r, i) => [d('tokens', 'removed', `az ${r} -> <token g${i + 1}>`, scenario), d('tokens', 'added', `az ${r} -> <token g${2 - i}>`, scenario)]);
      const left = withoutVolatile([d('spawns', 'added', 'spawnSync C:\\Windows\\System32\\icacls.exe ["x","/L"] -> exit 0', 'icacls'), ...swap('icacls'), d('spawns', 'added', 'C:\\bin\\az.cmd ["account"] -> exit 0', 'az'), ...swap('az')]).differences;
      return same('left', ['icacls', 'az'].map((id) => left.filter((x) => x.scenario === id).length), [1, 5]);
    }],
    ['the record of an app create is named by its request, and all else of it is compared', () => {
      const at = (h, ext = 'json') => `<RUN>\\home\\.power-platform-skills\\model-apps\\app-create\\${h.repeat(64)}.${ext}`;
      const line = (h, data) => `write fd:${at(h)} data ${data} -> ok`;
      const add = (subject, change = 'added') => ({ scenario: 's', part: 'fileOps', change, subject, before: change === 'removed' ? subject : null, after: change === 'added' ? subject : null });
      const of = (list) => namedRecords(list, [{ scenarios: { s: { origins: { texts: { [`${'1'.repeat(16)}`]: 'a', [`${'2'.repeat(16)}`]: 'b' } } } } }]).map((d) => `${d.change} ${d.subject}`);
      const known = (h) => [add(`open ${at(h)} 1290 mode 0o600 flags 1290 -> ok`), add(line(h, '1'.repeat(16))), add(line(h, h.repeat(16))), add(`unlink ${at(h)} -> ok`)];
      const one = JSON.stringify(of(known('a')));
      const other = (list) => JSON.stringify(of(list)) !== one;
      const first = (h) => of(known(h).map((d) => add(d.subject.replace('app-create', 'first-build'))));
      return same('two runs, another mode, another line, a line less, one that is left, those of a first build, another folder, both versions', [
        JSON.stringify(of(known('b'))) === one, other(known('b').map((d) => add(d.subject.replace('0o600', '0o644')))), other([known('b')[0], add(line('b', '2'.repeat(16))), ...known('b').slice(2)]), other(known('b').filter((d, i) => i !== 1)),
        other(known('b').slice(0, 3)), JSON.stringify(first('a')) === JSON.stringify(first('b')) && first('a').every((x) => /first-build\\<request>/.test(x)), other(known('b').map((d) => add(d.subject.replace('app-create', 'page-create')))), of([...known('a').map((d) => add(d.subject, 'removed')), ...known('b')]).length], [true, true, true, true, true, true, true, 0]);
    }],
    ['a read that check-auth ends before is left out only where it is one', () => {
      const d = (subject, before, after, scenario = 'word-check-auth-require-pac') => ({ scenario, part: 'requests', change: 'changed', subject, before, after });
      const W = 'GET /api/data/v9.2/WhoAmI';
      return same('kept', withoutVolatile([d(`${W} status`, 200, null), d(`${W} how`, 'not ended', 'end'), d(`${W} arrived`, 200, 'no'), d(`${W} status`, 200, 401), d(`${W} status`, 200, null, 'base-check-auth'), d('GET /api/data/v9.2/solutions status', 200, null)]).differences.length, 3);
    }],
    seen('one more line of output', 'stdout', 'preview', 'preview-app.js', "process.stdout.write('one line more\\n');"),
    seen('one more request', 'requests', 'raw-read', 'dataverse-request.js', "{ const h = require('node:https'); const r = h.request; let twice = false; h.request = function altered(...a) { const o = a.find((x) => x && x.headers); if (o && !twice) { twice = true; const q = r.call(h, { ...o }, (x) => x.resume()); q.on('error', () => {}); q.end(); } return r.apply(this, a); }; }", (d) => d.change === 'added'),
    seen('another content of a file', 'files', 'data-fix-plan', 'data-fix.js', `${AT_THE_END}f.appendFileSync(p.join(folder, 'plan.json'), ' '); });`, (d) => d.change === 'changed' && /plan\.json$/.test(d.subject)),
    seen('a file that is missing', 'files', 'data-fix-plan', 'data-fix.js', `${AT_THE_END}f.rmSync(p.join(folder, 'plan.json')); });`, (d) => d.change === 'removed' && /plan\.json$/.test(d.subject)),
    ...(process.platform === 'win32' ? [
      seen('a private folder that others may open', 'access', 'data-fix-plan', 'data-fix.js', `${AT_THE_END}open(folder, '(OI)(CI)R'); });`, (d) => d.change === 'changed' && /WD /.test(d.after) && !/WD /.test(d.before)),
      seen('a file of the maker that others may open now', 'access', 'data-fix-plan', 'data-fix.js', `${AT_THE_END}open(p.join(app, 'app-spec.json'), 'R'); });`, (d) => /app-spec\.json$/.test(d.subject) && /own \[WD /.test(d.after)),
    ] : []),
    ['who may open a file is said the same on every machine, and only where it is more than its folder gives', () => {
      const me = 'S-1-5-9-500';
      const folder = (access.read('D:AI(A;OICI;FA;;;BA)(A;OICI;GXGR;;;BU)(A;OICIIO;GA;;;CO)', me));
      const file = (sddl) => access.textOf(sddl, me, folder);
      const d = (before, after) => ({ scenario: 's', part: 'files', change: 'x', subject: 'f', before, after });
      const parts = (...of) => access.apart([d(...of)]).map((x) => `${x.part} ${x.change}`);
      return same('texts and parts', [file('D:AI(A;;FA;;;BA)(A;ID;0x1200a9;;;BU)'), file('D:AI(A;ID;FA;;;BA)(A;;FR;;;WD)'), file('D:PAI(A;;FA;;;LA)'), file('D:NO_ACCESS_CONTROL'),
        parts(null, 'created file 666 a access as its folder'), parts(null, 'created file 666 a access own [WD FR]'), parts('created file 666 a access own [WD FR]', null), parts('created file 666 a access x', 'created file 666 b access x'), parts('created file 666 a access x', 'created file 666 a access y'), parts(null, 'mode 666 -> 666 access as its folder')],
      ['as its folder', 'own [WD FR], from the folder [BA FA]', 'closed to the folder\'s, own [<user> FA]', 'anyone', ['files added'], ['files added', 'access added'], ['files removed'], ['files changed'], ['access changed'], ['access added']]);
    }],
    ['a thread of a command moves no time and no digest of the next one', async () => {
      const r = await plant('thread', 'gap-data-fix-revert-asks', 'data-fix.js', "if (require('node:worker_threads').isMainThread) { const { Worker } = require('node:worker_threads'); new Worker('0', { eval: true }).unref(); const until = process.hrtime.bigint() + 400000000n; while (process.hrtime.bigint() < until); }");
      return same('differences and problems', [r.differences.map((d) => `${d.part} ${d.subject}`.slice(0, 160)), r.problems], [[], []]);
    }],
    ['an option taken away is found', async () => {
      const copy = altered('option');
      const file = path.join(copy.plugin, 'scripts', 'preview-form.js');
      const text = fs.readFileSync(file, 'utf8');
      const less = text.replace(/known: \['spec', 'entity'\], needValue: \['spec', 'entity'\]/, "known: ['spec'], needValue: ['spec']");
      if (less === text) return 'the control could not take the option away: preview-form.js is written another way now';
      fs.writeFileSync(file, less);
      const found2 = inventoryDifferences('model-apps', await inventory(v.P.plugin, 'model-apps'), await inventory(copy.plugin, 'model-apps'));
      return holds('it was not named', found2.some((d) => d.change === 'removed' && d.subject === 'model-apps preview-form --entity'), found2.slice(0, 4));
    }],
    ['an option no scenario runs is named', async () => {
      const rows = rowsOf('model-apps', { scripts: { x: { '': { known: ['a', 'b'], needValue: [], hints: {} } } }, exits: {}, hooks: [] });
      return same('not run', coverage(rows, [{ id: '1', covers: ['model-apps x', 'model-apps x --a'] }, { id: '2', covers: ['model-apps x --b'] }], ['1']), ['model-apps x --b']);
    }],
    ['(the altered copies are removed)', async () => { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); return null; }],
  ];
}

// --- the fault this tool was kept for, found again with the real commands -------------------------------------------------------------------------
// Two sample rows with one value of an alternate key. A build that does not load the rows must not stop on them, and neither may lint, which the skills run
// first; 2.31.0 stopped in both. A build that does load them stops on purpose, in the fixed version too: Dataverse would refuse the second row.
function witnessControls(v) {
  const SPEC = {
    schemaVersion: 2, solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' }, app: { name: 'Orders' },
    entities: [{ schemaName: 'contoso_order', displayName: 'Order', pluralName: 'Orders', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_k', displayName: 'K', type: 'Integer' }], alternateKeys: [{ schemaName: 'contoso_kkey', displayName: 'K', columns: ['contoso_k'] }] }],
    sampleData: { contoso_order: [{ contoso_name: 'Na', contoso_k: 1 }, { contoso_name: 'Nb', contoso_k: 1 }, { contoso_name: 'Nc' }] },
    appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ title: 'Orders', entity: 'contoso_order' }] }] }] },
  };
  const { groupsOf } = require('./spec-check.js');
  const { witness } = setup.readJson(path.join(setup.TOOL, 'released.json'));
  return [['repeated sample rows stop lint and a build that does not load them in 2.31.0, and in neither 2.30.0 nor 2.31.1', async () => {
    const said = {};
    for (const [name, commit] of Object.entries(witness)) {
      const tree = setup.tree(`witness-${name}`, commit);
      const at = (ctx) => path.join(ctx.app, 'app-spec.json');
      const build = (id, more) => ({ id, tree, script: 'build-model-app.js', args: (ctx) => ['--env', setup.ENVIRONMENT, '--spec', `@${at(ctx)}`, '--apply', ...more] });
      const { steps, problems } = await runChain(v, { id: 'witness', steps: [
        { id: 'lint', tree, script: 'lint-app-spec.js', args: (ctx) => ['--spec', `@${at(ctx)}`, '--json'], before: (ctx) => fs.writeFileSync(at(ctx), JSON.stringify(SPEC)) }, build('build', []), build('build with sample data', ['--sample-data']),
      ] });
      if (problems.length) return problems.join('; ').slice(0, 900);
      said[name] = Object.fromEntries(steps.map((s) => [s.id, s.exit === 0 ? {} : { it: [(judge.refusalOf(s) || { text: `ended ${s.exit}: ${s.stderr.slice(-300)}` }).text] }]));
    }
    // As spec-check.js reads two versions: what the first takes and the second refuses, by command.
    const red = (name) => groupsOf(said.accepts, said[name], new Map([['it', JSON.stringify(SPEC)]])).flatMap((g) => g.commands).sort();
    return same(`refused (${JSON.stringify(said).slice(0, 1500)})`, [said.accepts, red('refuses'), red('fixed')], [{ lint: {}, build: {}, 'build with sample data': {} }, ['build', 'build with sample data', 'lint'], ['build with sample data']]);
  }]];
}

const GROUPS = { rules: ruleControls, cells: cellControls, surface: surfaceControls, witness: witnessControls };
/** Every control there is, by group: what a finished run must have held. */
const titlesOf = (v) => Object.fromEntries(Object.entries(GROUPS).map(([name, make]) => [name, make(v).map(([title]) => title)]));

async function main(argv) {
  const o = setup.options(argv, { valued: ['head', 'only', 'jobs'] });
  const v = setup.versions({ head: o.head });
  const names = o.only ? o.only.split(',') : Object.keys(GROUPS);
  if (names.some((n) => !GROUPS[n])) throw new setup.Unusable(`--only takes ${Object.keys(GROUPS).join(', ')}`);
  const started = Date.now();
  const outcomes = {};
  for (const name of names) {
    const controls = GROUPS[name](v);
    // The surface controls share one log of refused connections and end by removing their copies, so they run one after another.
    const answers = await setup.pool(controls.map(([title, run]) => async () => {
      let wrong;
      try { wrong = await run(); } catch (error) { wrong = `it threw: ${String((error && error.stack) || error).slice(0, 900)}`; }
      progress(`${name}: ${wrong ? 'MISSED' : 'held'}  ${title}`);
      return [title, wrong];
    }), name === 'surface' ? 1 : Number(o.jobs || 4));
    outcomes[name] = Object.fromEntries(answers.map(([title, wrong]) => [title, wrong ? 'missed' : 'held']));
    for (const [title, wrong] of answers) if (wrong) say(`MISSED ${name}: ${title}\n    ${wrong}`);
  }
  const out = setup.outFolder('controls', v.T);
  setup.writeJson(path.join(out, 'controls.json'), { ...setup.binding(v), id: crypto.randomUUID(), outcomes });
  const all = Object.values(outcomes).flatMap((group) => Object.values(group));
  const [total, missed] = [all.length, all.filter((o2) => o2 !== 'held').length];
  say(`\n${total} controls, ${total - missed} held, ${missed} missed; ${Math.round((Date.now() - started) / 1000)} s`);
  return missed ? 1 : 0;
}

if (require.main === module) setup.run(main);
module.exports = { titlesOf };
