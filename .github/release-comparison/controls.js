'use strict';
// NEGATIVE CONTROLS: every check of this folder is shown something wrong and must say so. A check that stays green here proves nothing when
// it is green on the branch, so this runs first, and nothing else counts until it ends 0.
//
//   node controls.js --head <commit> [--only cells,surface,rows,witness] [--jobs 4]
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
const { oneCell, oneRelay } = require('./cross-version.js');
const { compareTrees } = require('./surface.js');
const rows = require('./rows.js');
const lists = require('./lib/lists.js');
const { rowScenarios } = require('./lib/row-scenarios.js');
const { judged } = require('./lib/compare.js');
const { inventory, inventoryDifferences } = require('./lib/surface-inventory.js');
const { hookScenarios } = require('./lib/surface-scenarios.js');

const { say, progress } = setup;
const same = (what, got, want) => (JSON.stringify(got) === JSON.stringify(want) ? null : `${what}: ${JSON.stringify(got).slice(0, 700)}, and it must be ${JSON.stringify(want)}`);
const holds = (what, truth, seen) => (truth ? null : `${what}${seen === undefined ? '' : `: ${JSON.stringify(seen).slice(0, 700)}`}`);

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
    ['an unaltered copy has no difference', async () => { const r = await plant('same', 'preview'); return same('differences and problems', [r.differences.length, r.problems], [0, []]); }],
    seen('another exit code', 'exit', 'preview', 'preview-app.js', "process.on('exit', () => { process.exitCode = 5; });"),
    seen('a file written and removed again', 'fileOps', 'preview', 'preview-app.js', "require('node:fs').writeFileSync('gone.txt', 'x'); require('node:fs').rmSync('gone.txt');"),
    seen('one more request header', 'requests', 'raw-read', 'dataverse-request.js', "{ const h = require('node:https'); const r = h.request; h.request = function altered(...a) { return r.apply(this, a.map((o) => (o && o.headers ? { ...o, headers: { ...o.headers, 'x-altered': '1' } } : o))); }; }"),
    ...[['a command that throws', 'preview', 'preview-app.js', "throw new TypeError('planted');", () => scenario('preview')], ['a hook that throws', 'hook', null, null, (plugin) => hookScenarios('model-apps', plugin, ['run-user-prompt-telemetry.js']).filter((s) => s.id.endsWith('-prompt'))]].map(([title, name, script, code, make]) => [`${title} is a problem of the run, which no row explains`, async () => {
      const copy = altered(`stops-${name}`, script, code);
      if (!script) fs.writeFileSync(path.join(copy.plugin, 'hooks', 'run-user-prompt-telemetry.js'), "throw new TypeError('planted');\n");
      const { problems } = await compareTrees(cli, v.P, copy, make, { jobs: 2 });
      return holds('it was not said', problems.length === 1 && /^under test .* crashed: it crashed: .*TypeError: planted/.test(problems[0]), problems);
    }]),
    ['another field of a hook\'s telemetry event is found', async () => {
      const copy = altered('event');
      const file = path.join(copy.plugin, 'scripts', 'lib', 'telemetry', 'lib', 'emit-spawn.js');
      const text = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(file, text.replace('JSON.stringify(event)', "JSON.stringify(event).replace('skill_started', 'skill_begun')"));
      const r = await compareTrees(cli, v.P, copy, (plugin) => hookScenarios('model-apps', plugin, ['run-user-prompt-telemetry.js']).filter((s) => s.id.endsWith('-prompt')), { jobs: 2 });
      return holds('it was not found', r.differences.some((d) => d.part === 'stdout' && /skill_begun/.test(d.after || d.subject)), [r.problems, r.differences.slice(0, 4)]);
    }],
    seen('one more line of output', 'stdout', 'preview', 'preview-app.js', "process.stdout.write('one line more\\n');"),
    seen('one more request', 'requests', 'raw-read', 'dataverse-request.js', "{ const h = require('node:https'); const r = h.request; let twice = false; h.request = function altered(...a) { const o = a.find((x) => x && x.headers); if (o && !twice) { twice = true; const q = r.call(h, { ...o }, (x) => x.resume()); q.on('error', () => {}); q.end(); } return r.apply(this, a); }; }", (d) => d.change === 'added'),
    seen('another content of a file', 'files', 'data-fix-plan', 'data-fix.js', `${AT_THE_END}f.appendFileSync(p.join(folder, 'plan.json'), ' '); });`, (d) => d.change === 'changed' && /plan\.json$/.test(d.subject)),
    seen('a file that is missing', 'files', 'data-fix-plan', 'data-fix.js', `${AT_THE_END}f.rmSync(p.join(folder, 'plan.json')); });`, (d) => d.change === 'removed' && /plan\.json$/.test(d.subject)),
    ...(process.platform === 'win32' ? [
      seen('a private folder that others may open', 'access', 'data-fix-plan', 'data-fix.js', `${AT_THE_END}open(folder, '(OI)(CI)R'); });`, (d) => d.change === 'changed' && /WD /.test(d.after) && !/WD /.test(d.before)),
      seen('a file of the maker that others may open now', 'access', 'data-fix-plan', 'data-fix.js', `${AT_THE_END}open(p.join(app, 'app-spec.json'), 'R'); });`, (d) => /app-spec\.json$/.test(d.subject) && /own \[WD /.test(d.after)),
    ] : []),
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
    ['(the altered copies are removed)', async () => { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); return null; }],
  ];
}

// --- sample rows, and what stops part way: the version under test with one thing it does changed (children/row-fault.js) ---------------------------
function rowControls(v) {
  const scenarios = rowScenarios();
  const runs = new Map();
  // `service`: a step changed in this process, so that the fault is what is on the service or what it answers, and the command is the real one.
  const changed = (id, name, service) => rows.record(v, scenarios.find((s) => s.id === id), v.T, { label: `T-${name}`, steps: service });
  const run = (id, fault) => {
    const key = `${id} ${fault}`;
    if (!runs.has(key)) runs.set(key, rows.record(v, scenarios.find((s) => s.id === id), v.T, { label: `T-${fault}`, steps: (all) => all.map((s) => (fault === 'as it is' ? s : { ...s, script: path.join(setup.CHILDREN, 'row-fault.js'), args: (ctx) => [fault, path.join(s.tree.plugin, 'scripts', s.script), ...s.args(ctx)] })) }));
    return runs.get(key);
  };
  const judgedRows = async (id, before, fault) => { const [released, tested] = await Promise.all([run(id, before), run(id, fault)]); return rows.verdictOf([{ id, released, tested }], {}, { whole: false }); };
  // Beside itself, so there is no difference: what is red is so whatever the released version does, and whatever a list says.
  const always = (title, id, fault, said) => [title, async () => { const r = await judgedRows(id, fault, fault); return r.invalid.length ? r.invalid.join('; ').slice(0, 900) : holds('it was not said', !r.unexplained.length && r.never.some((x) => said.test(x)), r.never); }];
  const differs = (title, id, fault, at, part) => [title, async () => { const r = await judgedRows(id, 'as it is', fault); return r.invalid.length ? r.invalid.join('; ').slice(0, 900) : holds('it was not found', !r.never.length && r.unexplained.some((d) => d.at === `${id}/${at}` && d.part === part), [r.never, r.unexplained]); }];
  // The same of a service that does, or holds, something else: red whatever a list says.
  const planted = (title, id, name, service, said) => [title, async () => { const one = await changed(id, name, service); const r = rows.verdictOf([{ id, released: one, tested: one }], {}, { whole: false }); return holds('it was not said', r.never.some((x) => said.test(x)) || r.invalid.some((x) => said.test(x)), [r.invalid, r.never]); }];
  const at = (id, change) => (all) => all.map((s) => (s.id === id ? { ...s, ...change(s) } : s));
  const stored = (note, column, value) => (s) => ({ facts: (ended) => { const [row] = ended.ctx.org.find('contoso_entrys', (r) => r.contoso_note === note); ended.ctx.org.rowsOf('contoso_entrys').get(row.contoso_entryid).data[column] = value; return s.facts(ended); } });
  const answers = (change) => (s) => ({ serve: async (request, ctx) => change(await s.serve(request, ctx), request, ctx) });
  const AS_412 = { statusCode: 412, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040237', message: 'A record with matching key values already exists.' } }) };
  const twice = /a sample row was added \d times/;
  return [
    ['sample rows: a version beside itself, by way of the child that plants the faults, has no difference and nothing wrong', async () => { const r = await judgedRows('rows-late-parent', 'as it is', 'none'); return same('found', [r.invalid, r.never, r.unexplained], [[], [], []]); }],
    always('rows with a key, not looked for: added twice', 'rows-with-a-key', 'blind', twice),
    always('rows without a key, whose first insert arrives late (412), sent without their ids: added twice', 'rows-late-parent', 'without-ids', twice),
    always('the same where the service tells it as 400 / SQL 2627: added twice', 'rows-late-parent-sql', 'without-ids', twice),
    always('an account that sees none of the rows, and rows sent without their ids: added twice', 'rows-account-own-rows', 'without-ids', twice),
    always('a row somebody renamed, and rows sent without their ids: added twice', 'rows-renamed-grandchild', 'without-ids', twice),
    ['a row that somebody gave another sample row\'s name: added again, and told, is nothing wrong', async () => { const r = await judgedRows('rows-renamed-and-reused', 'as it is', 'as it is'); return same('found', [r.invalid, r.never], [[], []]); }],
    always('the same row added again without a word: added twice', 'rows-renamed-and-reused', 'added-unsaid', twice),
    always('rows whose name nobody changed, added again and told as if somebody had: added twice', 'rows-with-a-key', 'tells-of-a-name', twice),
    always('rows of several waves sent without their parent: under another one than the App Spec says', 'rows-in-waves', 'no-parent', /a row is under another one/),
    always('rows that refer to rows of another table, all put under one', 'rows-without-a-key', 'one-parent', /a row is under another one/),
    always('a row that is not sent, and counted all the same', 'rows-with-a-key', 'one-less', /says nothing of a row that is not there/),
    planted('a refusal that says what was reviewed, and a quantity that is another one afterwards', 'rows-value-refused', 'quantity-gone', at('bad-value', stored('e1', 'contoso_qty', 0)), /a row that was there was changed: .*quantity 7.* became .*quantity 0/),
    planted('a value of an alternate key that is another one afterwards', 'rows-with-an-alternate-key', 'code-gone', at('same', stored('e1', 'contoso_code', 'three')), /a row that was there was changed: .*code "one".* became .*code "three"/),
    always('rows added with another quantity than the App Spec says', 'rows-in-waves', 'another-quantity', /added with another value .*contoso_qty is 0/),
    always('rows added with another value of their alternate key', 'rows-with-an-alternate-key', 'another-code', /added with another value .*contoso_code is "one-x"/),
    always('a command that says nothing was written, and had sent a write', 'rows-of-the-release', 'writes-first', /rows-of-the-release\/one-more-below: it says that nothing was written, and sent 1 write/),
    differs('a refusal before the first write that comes after one', 'rows-value-refused', 'writes-first', 'bad-value', 'wrote'),
    planted('a scenario that ran none of its commands', 'rows-with-a-key', 'empty', () => [], /its commands were "", and the scenario has "first, same, one-more"/),
    planted('a scenario whose commands ran in another order', 'rows-with-a-key', 'order', (all) => [all[0], { ...all[1], id: 'one-more' }, { ...all[1], id: 'same' }], /its commands were "first, one-more, same"/),
    planted('an answer that was to be lost, and was given', 'rows-answer-lost-parent', 'not-lost', at('lost', () => ({ serve: (request, ctx) => ctx.org.request(request) })), /a planned fault was not met.*the answer to insert 1 of contoso_log is lost/),
    planted('a duplicate told as 412 where the service was to tell it as SQL 2627', 'rows-late-parent-sql', 'as-412', at('same', answers((answer) => (/Sql Number: 2627/.test(String(answer.body)) ? AS_412 : answer))), /a planned fault was not met.*as SQL 2627/),
    ['a reviewed line that is said twice: one entry explains one', async () => { const [id, list] = ['rows-value-refused', lists.reviewed('rows')]; const [released, tested] = await Promise.all([rows.record(v, scenarios.find((s) => s.id === id), v.P), run(id, 'says-twice')]); const r = rows.verdictOf([{ id, released, tested }], list, { whole: false }); return same('left', [r.invalid, r.never, r.unexplained.map((d) => [d.at, d.part, d.tested])], [[], [], [[`${id}/bad-value`, 'says', 'Operation completed with 1 error(s); see stdout JSON']]]); }],
    always('a page another person saved after its publish failed, written over unasked', 'page-publish-failed-their-text', 'writes-over', /what another person saved on the page is gone/),
    always('a command that throws', 'rows-in-a-circle', 'crashes', /crashed: .*planted/),
    differs('a failed alternate key that verify does not see', 'key-index-failed', 'key-is-fine', 'verify', 'exit'),
    differs('add-page stopped part way, and what was added is not said', 'add-page-stops-part-way', 'silent', 'refused-at-the-second', 'says'),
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

const GROUPS = { cells: cellControls, surface: surfaceControls, rows: rowControls, witness: witnessControls };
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
