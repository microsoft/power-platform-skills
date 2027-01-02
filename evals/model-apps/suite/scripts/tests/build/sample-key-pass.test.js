'use strict'; // @test area=build layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The stock plan's sample-row key check (engine/contract/app-spec.js sampleRowKeyResolvedOnce, reached from
// validateStockBuildCliPlanCopyInternal alone) keeps a parsed row its option resolver would only copy, and makes its repeat passes by
// index with one first-index Map per pass (engine/contract/sample-row-key.js sampleRowKeyOfStockPlanCopyInternal). So a plan of 220,000
// sample rows no longer copies every row and lists every filled row again for each pass. It finds what it found before: the same
// finding, rows, values and words, the same reads of each row and the same throws, on every route; every other route decides as it did.
//
// This file is also its own probe. Preloaded into a child (SAMPLE_KEY_PASS_OUT set), it rewrites the contract's resolver and key decision
// as they load, to count the rows the resolver copies, the rows kept as they are, the filled-row lists and first-index Maps each pass
// makes and the values each indexed pass keys, wraps the contract's two validators to tell a count made while validating from any other,
// and records what a validation reads from the file system, launches or times. Nothing the command does is replaced: each wrapper calls
// what it wraps with what it was handed. What the child saw is written as JSON when it exits.
const fs = require('node:fs');
const path = require('node:path');

const COUNTS = ['shells', 'reuse', 'filledLists', 'maps', 'exact', 'ascii', 'folds'];
// The work only the indexed pass does: a row kept as it is, a first-index Map, an exact key, an ASCII fold, a fold of anything else.
const FAST = ['reuse', 'maps', 'exact', 'ascii', 'folds'];
// The gate's key check (engine/contract/app-spec.js), rewritten in a probed or reference compilation to hand the complete decision to
// the probe before it is destructured; the decision itself is returned as it is.
const DECISION_SITE = 'const { problem } = (stockCopy ? sampleRowKeyResolvedOnce : sampleRowKeyResolved)(ent, v, spec);';
const decisionSite = () => 'const { problem } = globalThis.__sampleKeyPass.decided((stockCopy ? sampleRowKeyResolvedOnce : sampleRowKeyResolved)(ent, v, spec), k);';
// A value as JSON that keeps what JSON.stringify drops or merges: undefined, an absent property, -0, NaN, a BigInt, a hole in a list, a
// getter and the prototype. An object's own names are sorted, as a deep strict comparison ignores their order.
function lossless(v) {
  if (v === null) return ['null'];
  switch (typeof v) {
    case 'undefined': return ['undefined'];
    case 'number': return ['number', Object.is(v, -0) ? '-0' : String(v)];
    case 'string': case 'boolean': return [typeof v, v];
    case 'object': {
      const own = (name) => { const d = Object.getOwnPropertyDescriptor(v, name); return [name, 'value' in d ? lossless(d.value) : ['accessor']]; };
      if (Array.isArray(v)) return ['array', v.length, Object.keys(v).map(own)];
      const proto = Object.getPrototypeOf(v);
      return ['object', proto === Object.prototype ? 'Object' : proto === null ? 'null' : 'other', Object.getOwnPropertyNames(v).sort().map(own)];
    }
    default: return [typeof v, String(v)];
  }
}

// ---- The probe -------------------------------------------------------------------------------------------------------------------
function installProbe() {
  const Module = require('node:module');
  const OUT = process.env.SAMPLE_KEY_PASS_OUT;
  const PLUGIN = path.resolve(process.env.SAMPLE_KEY_PASS_PLUGIN);
  const at = (rel) => path.join(PLUGIN, ...rel.split('/'));
  const zero = () => Object.fromEntries(COUNTS.map((n) => [n, 0]));
  // `all` counts wherever the work is done; `inside` only while one of the contract's validators runs (not the parse before it, nor a
  // loader or helper after it).
  // `calls` counts the loader's own key decision (entity-provision.js chooseMatchOn); `contractLoads` names every file called
  // app-spec.js or sample-row-key.js compiled in the process, wherever it is, so a route that must not load the contract shows it.
  const rec = { errors: [], missing: [], all: zero(), inside: zero(), validate: { stock: 0, general: 0, private: 0 }, effects: [], calls: { chooseMatchOn: 0 }, contractLoads: [], replay: null, scenario: null };
  let depth = 0;
  let loading = 0;
  // `kept`, when a scenario sets it to a list, collects each row kept as it is, so a case can tell which of its own rows were.
  // `decisions`, when set to a list, collects each table's complete key decision as the gate is handed it, before it is destructured.
  globalThis.__sampleKeyPass = {
    kept: null,
    decisions: null,
    hit(name, row) { rec.all[name] += 1; if (depth > 0) rec.inside[name] += 1; if (row && this.kept) this.kept.push(row); },
    call(name) { rec.calls[name] += 1; },
    decided(decision, table) { if (this.decisions) this.decisions.push([table, decision]); return decision; },
  };
  const hit = (name) => `globalThis.__sampleKeyPass.hit('${name}')`;
  const after = (name) => (site) => `${site} ${hit(name)};`;
  const inReturn = (name) => (site) => `return ${hit(name)}, ${site.slice('return '.length)}`;
  // [what is counted, the exact text of its site, the site rewritten]. A site is found once or the record says why; a site missing
  // altogether is listed, so a contract without the indexed pass is measured, not refused.
  const SITES = new Map([
    [at('engine/contract/app-spec.js'), [['decision', DECISION_SITE, decisionSite]]],
    [at('engine/contract/schema-feature-contract.js'), [['shells', 'const body = {};', after('shells')]]],
    [at('engine/contract/sample-row-key.js'), [
      ['filledLists', 'for (const i of filledRows(col)) {', () => `for (const i of (${hit('filledLists')}, filledRows(col))) {`],
      ['reuse', '? r : resolve(r);', () => "? (globalThis.__sampleKeyPass.hit('reuse', r), r) : resolve(r);"],
      ['maps', 'const first = new Map();', after('maps')],
      ['exact', 'function indexedExactKey(v) {', after('exact')],
      ['ascii', "return v.replace(/ +$/, '').toLowerCase();", inReturn('ascii')],
      ['folds', 'return collationKey(String(v));', inReturn('folds')],
    ]],
    [at('engine/features/tables/entity-provision.js'), [['chooseMatchOn', 'function chooseMatchOn(e, seedRecords, spec, authored) {', (site) => `${site} globalThis.__sampleKeyPass.call('chooseMatchOn');`]]],
  ]);
  // Every engine the Node host composes granted the stock plan, whatever its ports: a host whose grant answered any caller.
  if (process.env.SAMPLE_KEY_PASS_GRANT_EVERY_ENGINE === '1') {
    SITES.set(at('scripts/host/engine-node-core.js'), [['grant', '...(planGrant !== null ? { stockBuildCliPlan: planGrant } : {}),', () => "stockBuildCliPlan: () => 'stock',"]]);
  }

  const within = (fn, self, args) => { depth += 1; try { return fn.apply(self, args); } finally { depth -= 1; } };
  const compile = Module.prototype._compile;
  Module.prototype._compile = function compileProbed(content, filename) {
    if (/[\\/](app-spec|sample-row-key)\.js$/.test(filename)) rec.contractLoads.push(path.relative(path.dirname(path.dirname(PLUGIN)), filename).replace(/\\/g, '/'));
    let source = content;
    for (const [name, site, to] of SITES.get(filename) || []) {
      const n = source.split(site).length - 1;
      if (n === 0) rec.missing.push(name);
      else if (n > 1) rec.errors.push(`${path.basename(filename)}: the ${name} site found ${n} times`);
      else source = source.replace(site, () => to(site));
    }
    const result = compile.call(this, source, filename);
    if (filename === at('engine/contract/app-spec.js') && this.exports && typeof this.exports === 'object') {
      const x = this.exports;
      this.exports = {
        ...x,
        validateAppSpec(...args) { rec.validate.general += 1; return within(x.validateAppSpec, this, args); },
        // `private`: the spec handed over is frozen whole, as only the command line's own parse is.
        validateStockBuildCliPlanCopyInternal(...args) {
          rec.validate.stock += 1;
          if (Object.isFrozen(args[0])) rec.validate.private += 1;
          return within(x.validateStockBuildCliPlanCopyInternal, this, args);
        },
      };
    }
    if (REPLAY) replayExports(this, filename);
    return result;
  };
  // With SAMPLE_KEY_PASS_REPLAY set, the command line's own composition is watched as plan-owned-parse.test.js watches it: the engine
  // its plan grant was handed to and the input that grant was first asked with. Once the command's own run has settled, that same
  // engine runs that same input again, and the spent runner token is offered again; each is counted on its own. Nothing is replaced:
  // each wrapper calls what it wraps with what it was handed.
  function replayExports(m, filename) {
    const x = m.exports;
    if (filename === at('engine/create-with-profile.js')) {
      m.exports = {
        ...x,
        createEngineWithProfile(ports, profile, options, internal) {
          rec.replay.engines += 1;
          const own = internal !== null && typeof internal === 'object' ? Object.getOwnPropertyDescriptor(internal, 'stockBuildCliPlan') : undefined;
          if (!own || typeof own.value !== 'function') return x.createEngineWithProfile(ports, profile, options, internal);
          const grant = own.value;
          const made = { engine: null, offered: undefined };
          const asked = (offered) => {
            if (made.offered === undefined) made.offered = offered;
            const answer = grant(offered);
            rec.replay.answers.push(answer === null ? null : typeof answer);
            return answer;
          };
          made.engine = x.createEngineWithProfile(ports, profile, options, { ...internal, stockBuildCliPlan: asked });
          if (granted === null) granted = made;
          return made.engine;
        },
      };
    } else if (filename === at('scripts/host/build-plan-ports.js')) {
      m.exports = { ...x, planPortsOver(...args) { rec.replay.ports += 1; return x.planPortsOver(...args); } };
    } else if (filename === at('scripts/host/engine-node-core.js')) {
      m.exports = {
        ...x,
        runStockBuildCliPlanInternal(entry, request) {
          const made = () => ({ engines: rec.replay.engines, ports: rec.replay.ports });
          const grown = (b) => ({ engines: rec.replay.engines - b.engines, ports: rec.replay.ports - b.ports });
          let s = snap();
          let b = made();
          const ran = x.runStockBuildCliPlanInternal(entry, request);
          if (ran === null) { rec.replay.runs.push({ ran: false }); return ran; }
          return Promise.resolve(ran).then(async (envelope) => {
            rec.replay.runs.push({ ran: true, ...since(s), ...grown(b) });
            if (granted === null) return envelope;
            s = snap();
            b = made();
            await granted.engine.run({ op: 'app.plan', input: granted.offered });
            rec.replay.again = { ...since(s), ...grown(b) };
            s = snap();
            b = made();
            const spent = x.runStockBuildCliPlanInternal(entry, { ...request });
            if (spent !== null) spent.catch(() => {});
            rec.replay.spent = { ran: spent !== null, ...since(s), ...grown(b) };
            return envelope;
          });
        },
      };
    }
  }
  const REPLAY = process.env.SAMPLE_KEY_PASS_REPLAY === '1';
  let granted = null;
  if (REPLAY) rec.replay = { engines: 0, ports: 0, answers: [], runs: [], again: null, spent: null };
  // What a validation does past its own memory, in order: file system calls, child processes, clocks and random identifiers. A module
  // loaded while it runs reads its file through the loader, which is not the validation's doing.
  const requireReal = Module.prototype.require;
  Module.prototype.require = function requireCounted(...args) { loading += 1; try { return requireReal.apply(this, args); } finally { loading -= 1; } };
  const effect = (what) => { if (depth > 0 && loading === 0) rec.effects.push(what); };
  const watch = (owner, label, names) => {
    for (const name of names) {
      const real = owner[name];
      if (typeof real !== 'function') continue;
      owner[name] = function watched(...args) { effect(`${label}.${name}`); return real.apply(this, args); };
    }
  };
  watch(fs, 'fs', Object.keys(fs).filter((k) => typeof fs[k] === 'function' && /^[a-z]/.test(k) && !/^(Stats|Dirent)$/.test(k)));
  watch(fs.promises, 'fs.promises', Object.keys(fs.promises));
  watch(require('node:child_process'), 'child_process', ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']);
  watch(require('node:crypto'), 'crypto', ['randomUUID', 'randomBytes', 'randomInt']);
  watch(Date, 'Date', ['now']);
  watch(require('node:perf_hooks').performance, 'performance', ['now']);
  watch(process, 'process', ['hrtime']);

  process.on('exit', () => { fs.writeFileSync(OUT, JSON.stringify(rec)); });
  const snap = () => JSON.parse(JSON.stringify({ all: rec.all, inside: rec.inside, validate: rec.validate, effects: rec.effects.length }));
  const since = (s) => ({
    ...Object.fromEntries(Object.keys(rec.validate).map((k) => [k, rec.validate[k] - s.validate[k]])),
    fast: Object.fromEntries(FAST.map((k) => [k, rec.all[k] - s.all[k]])),
    shells: rec.all.shells - s.all.shells, filledLists: rec.all.filledLists - s.all.filledLists,
    effects: rec.effects.slice(s.effects),
  });
  return { scenario: (name) => runScenario(name, { snap, since, calls: () => ({ ...rec.calls }) }).then((r) => { rec.scenario = r; }, (e) => { rec.scenario = { error: String(e && e.stack) }; }) };
}

// The contract as it decided before the indexed pass, for comparison in the same process: app-spec.js and sample-row-key.js compiled
// again, beside the modules they are, with the row kept as it is and the indexed decision both turned off (on a contract without them,
// as it is). Its other requires are the loaded modules.
function referenceContract(PLUGIN) {
  const Module = require('node:module');
  const dir = path.join(PLUGIN, 'engine', 'contract');
  const compileAs = (name, source, redirect) => {
    const file = path.join(dir, name);
    const m = new Module(file, module);
    m.filename = file;
    m.paths = Module._nodeModulePaths(dir);
    if (redirect) { const own = m.require; m.require = function redirected(id) { return redirect[id] || own.call(this, id); }; }
    m._compile(source, file);
    m.loaded = true;
    return m.exports;
  };
  let text = fs.readFileSync(path.join(dir, 'sample-row-key.js'), 'utf8');
  const OFF = [
    ['return indexed && report.identity && plainOwnRow(r) ? r : resolve(r);', 'return resolve(r);'],
    ['return sampleRowKeyDecision(entity, keyed, factsOf(keyed), indexed);', 'return sampleRowKeyDecision(entity, keyed, factsOf(keyed), false);'],
  ];
  const found = OFF.map(([site]) => text.split(site).length - 1);
  if (found.some((n) => n !== found[0]) || found[0] > 1) throw new Error(`the reference's sites found ${found.join(', ')} times`);
  for (const [site, to] of OFF) text = text.replace(site, () => to);
  const keys = compileAs('sample-row-key.reference.js', text);
  const contract = fs.readFileSync(path.join(dir, 'app-spec.js'), 'utf8');
  if (contract.split(DECISION_SITE).length !== 2) throw new Error('the reference\'s decision site is not found once');
  return compileAs('app-spec.reference.js', contract.replace(DECISION_SITE, decisionSite), { './sample-row-key.js': keys });
}

// ---- Specs -----------------------------------------------------------------------------------------------------------------------
const TEXT = (schemaName) => ({ schemaName, displayName: schemaName, type: 'Text', maxLength: 50 });
const CHOICE = (type, options) => ({ schemaName: 'contoso_state', displayName: 'State', type, ...(options ? { options } : {}) });
const parentOf = (name, lookup = 'contoso_customerid') => ({ $parent: { entity: 'contoso_customer', match: { contoso_name: name }, lookup } });
// A customer table, then a ticket table with two text columns, a whole number and any `columns` given, under the `lookups` given.
function ticketSpec(rows, { columns = [], keys = [], lookups = [], reasons = [], extra = {} } = {}) {
  return {
    schemaVersion: 2,
    solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
    app: { name: 'Tickets' },
    entities: [
      { schemaName: 'contoso_customer', displayName: 'Customer', pluralName: 'Customers', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' } },
      {
        schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
        columns: [TEXT('contoso_code'), TEXT('contoso_note'), { schemaName: 'contoso_count', displayName: 'Count', type: 'Integer' }, ...columns],
        alternateKeys: keys.map(([schemaName, ...cols]) => ({ schemaName, displayName: schemaName, columns: cols })),
        ...(reasons.length ? { statusReasons: reasons.map((label) => ({ label })) } : {}),
      },
    ],
    relationships: lookups.map(([lookup, referenced = 'contoso_customer']) => ({ schemaName: `contoso_${lookup}_rel`, type: 'OneToMany', referenced, referencing: 'contoso_ticket', lookup: { schemaName: lookup, displayName: lookup } })),
    sampleData: { contoso_customer: [{ contoso_name: 'C1' }, { contoso_name: 'C2' }], contoso_ticket: rows },
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_ticket', title: 'Tickets' }] }] }] },
    ...extra,
  };
}
const named = (...names) => names.map((contoso_name) => ({ contoso_name }));
// A row whose `name` is a getter: each read is logged.
const logged = (log, row, name, value) => Object.defineProperty(row, name, { enumerable: true, configurable: true, get() { log.push(`${name} read`); return value; } });
// Whether `fn` (a function name) is on the stack of the getter reading now.
const calledFrom = (fn) => { const limit = Error.stackTraceLimit; Error.stackTraceLimit = 64; const stack = new Error().stack; Error.stackTraceLimit = limit; return stack.includes(`at ${fn} `); };

// Rows the indexed pass must leave as the resolver makes them: [name, (log) => spec, the ticket rows that must not be kept]. Each spec is
// made fresh for each validation.
const INELIGIBLE = [
  ['a list with a hole', () => { const rows = named('A', 'B', 'a'); delete rows[1]; return ticketSpec(rows); }, [0, 2]],
  ['a row with a getter', (log) => ticketSpec([{ contoso_name: 'A' }, logged(log, {}, 'contoso_name', 'B'), { contoso_name: 'b' }]), [1]],
  ['a row whose name is inherited', () => ticketSpec([Object.assign(Object.create({ contoso_name: 'A' }), { contoso_code: 'K' }), ...named('B', 'C')]), [0]],
  ['a row with an own __proto__, as JSON.parse makes it', () => ticketSpec(JSON.parse('[{"contoso_name":"A","__proto__":{"contoso_code":"X"}},{"contoso_name":"a"}]')), [0]],
  ['a row whose name is not enumerable', () => ticketSpec([Object.defineProperty({}, 'contoso_name', { value: 'A', enumerable: false }), ...named('B', 'C')]), [0]],
  ['a row with no prototype', () => ticketSpec([Object.assign(Object.create(null), { contoso_name: 'A' }), ...named('B', 'a')]), [0]],
];
// Tables whose resolver is not one that only copies: [name, (log) => spec].
const CHOICES = [
  ['a Choice column with no options', () => ticketSpec(named('A', 'B', 'a'), { columns: [CHOICE('Choice', [])] })],
  ['a MultiChoice column with no options', () => ticketSpec(named('A', 'B', 'a'), { columns: [CHOICE('MultiChoice', [])] })],
  ['a Choice column with options, its labels and values', () => ticketSpec([{ contoso_name: 'A', contoso_state: 'Open' }, { contoso_name: 'B', contoso_state: 100000000 }, { contoso_name: 'C', contoso_state: 'Nope' }], { columns: [CHOICE('Choice', ['Open', 'Closed'])], keys: [['contoso_statekey', 'contoso_state']] })],
  ['a global choice', () => ticketSpec([{ contoso_name: 'A', contoso_state: 'Gold' }, { contoso_name: 'B', contoso_state: 100000000 }], { columns: [{ schemaName: 'contoso_state', displayName: 'State', type: 'Choice', globalChoice: 'contoso_tier' }], keys: [['contoso_statekey', 'contoso_state']], extra: { globalChoices: [{ name: 'contoso_tier', options: ['Gold', 'Silver'] }] } })],
  ['localized and ambiguous labels', () => ticketSpec([{ contoso_name: 'A', contoso_state: 'Abierto' }, { contoso_name: 'B', contoso_state: 'Open' }], { columns: [CHOICE('Choice', [{ 1033: 'Open', 3082: 'Abierto' }, { 1033: 'Abierto', 3082: 'Cerrado' }])], keys: [['contoso_statekey', 'contoso_state']] })],
  ['a MultiChoice comma list, its last row not a label', () => ticketSpec([{ contoso_name: 'A', contoso_state: 'Low,High' }, { contoso_name: 'B', contoso_state: '100000000,100000001' }, { contoso_name: 'C', contoso_state: 'Low,Nope' }], { columns: [CHOICE('MultiChoice', ['Low', 'High'])] })],
  // entity.columns shows the Choice column to the option index alone: its index is not empty though no column read elsewhere is a Choice.
  ['columns that show a Choice column to the option index alone', (log) => {
    const spec = ticketSpec([{ contoso_name: 'A', contoso_state: 'Open' }, { contoso_name: 'B', contoso_state: 100000000 }], { keys: [['contoso_statekey', 'contoso_state']] });
    const plain = spec.entities[1].columns;
    const shown = [...plain, CHOICE('Choice', ['Open'])];
    Object.defineProperty(spec.entities[1], 'columns', { enumerable: true, get() { const index = calledFrom('choiceValueMap'); log.push(index ? 'columns: index' : 'columns'); return index ? shown : plain; } });
    return spec;
  }],
  // The resolver fails to be made at the key check's first row (its columns throw once), and is made at the next.
  ['a resolver that fails once, then is made', (log) => {
    const spec = ticketSpec([logged(log, {}, 'contoso_name', 'A'), ...named('B', 'b')]);
    const columns = spec.entities[1].columns;
    let failed = false;
    Object.defineProperty(spec.entities[1], 'columns', { enumerable: true, get() {
      if (!failed && calledFrom('sampleRowKeyResolvedOnce')) { failed = true; log.push('columns: failed'); throw new Error('the columns could not be read'); }
      return columns;
    } });
    return spec;
  }],
];
// What a filled value is, and which two are the same exactly: [name, (log) => spec].
const FILLED = [
  ['empty, absent and nonfinite values fill no key', () => ticketSpec([{ contoso_name: 'A', contoso_code: '', contoso_count: NaN }, { contoso_name: 'B', contoso_code: '', contoso_count: NaN }, { contoso_name: 'C', contoso_code: '', contoso_count: Infinity }, { contoso_name: 'D', contoso_code: '', contoso_count: Infinity }, { contoso_name: 'E', contoso_code: null, contoso_count: null }, { contoso_name: 'F', contoso_code: null }], { keys: [['contoso_codekey', 'contoso_code'], ['contoso_countkey', 'contoso_count']] })],
  ['1 and \'1\' are not one value exactly', () => ticketSpec([{ contoso_name: 'A', contoso_count: 1 }, { contoso_name: 'B', contoso_count: '1' }], { keys: [['contoso_countkey', 'contoso_count']] })],
  ['0 and -0 are one value', () => ticketSpec(JSON.parse('[{"contoso_name":"A","contoso_count":0},{"contoso_name":"B","contoso_count":-0}]'), { keys: [['contoso_countkey', 'contoso_count']] })],
  ['false is a value', () => ticketSpec([{ contoso_name: 'A', contoso_count: false }, { contoso_name: 'B', contoso_count: false }], { keys: [['contoso_countkey', 'contoso_count']] })],
  ['1 and \'1\' as names are one text', () => ticketSpec([{ contoso_name: 1 }, { contoso_name: '1' }])],
  ['a BigInt in a declared key, the rows named', () => ticketSpec([{ contoso_name: 'A', contoso_count: 1n }, { contoso_name: 'B', contoso_count: 2n }], { keys: [['contoso_countkey', 'contoso_count']] })],
  ['a BigInt in a declared key, the rows not named', () => ticketSpec([{ contoso_count: 1n }, { contoso_count: 2n }], { keys: [['contoso_countkey', 'contoso_count']] })],
  ['a BigInt in a column no key holds', () => ticketSpec([{ contoso_name: 'A', contoso_count: 1n }, { contoso_name: 'B', contoso_count: 1n }])],
  ['a BigInt in a declared key, one row, named', () => ticketSpec([{ contoso_name: 'A', contoso_count: 1n }], { keys: [['contoso_countkey', 'contoso_count']] })],
  ['a BigInt in a declared key, one row, not named', () => ticketSpec([{ contoso_count: 1n }], { keys: [['contoso_countkey', 'contoso_count']] })],
  ['a BigInt in one named row, no key declared', () => ticketSpec([{ contoso_name: 'A', contoso_count: 1n }])],
];
// Which finding comes first: [name, (log) => spec]. In the cases from 'no key the rows fill' on, two checks each find something and the
// earlier one must answer; the last is a control in which the earlier check finds nothing.
const ticketParent = (name) => ({ $parent: { entity: 'contoso_ticket', lookup: 'contoso_parentid', match: { contoso_name: name } } });
const CODE_NOTE = [['contoso_codekey', 'contoso_code'], ['contoso_notekey', 'contoso_note']];
const PRIORITY = [
  ['no key: the name written in another case', () => ticketSpec([{ contoso_Name: 'A' }, { contoso_Name: 'B' }])],
  ['the chosen key repeated exactly, the rows not named', () => ticketSpec([{ contoso_code: 'K' }, { contoso_code: 'K' }], { keys: [['contoso_codekey', 'contoso_code']] })],
  ['an exact repeat behind an earlier folded pair', () => ticketSpec(named('A', 'a', 'B', 'B'))],
  ['an exact repeat in the chosen key, the names a folded pair', () => ticketSpec([{ contoso_name: 'A', contoso_code: 'K1' }, { contoso_name: 'a', contoso_code: 'K2' }, { contoso_name: 'B', contoso_code: 'K1' }], { keys: [['contoso_codekey', 'contoso_code']] })],
  ['the same text ahead of mixed types', () => ticketSpec(named('A', 1, 'a'))],
  ["the chosen key's folded pair, the names of mixed types", () => ticketSpec([{ contoso_name: 'A', contoso_note: 'N' }, { contoso_name: 2, contoso_note: 'n' }], { keys: [['contoso_notekey', 'contoso_note']] })],
  ["the chosen key's folded pair, a key over several columns not filled", () => ticketSpec([{ contoso_name: 'A', contoso_code: 'X', contoso_note: 'N' }, { contoso_name: 'B', contoso_code: 'X', contoso_note: 'n' }], { keys: [['contoso_notekey', 'contoso_note'], ['contoso_codecount', 'contoso_code', 'contoso_count']] })],
  ['a whole-key repeat', () => ticketSpec([{ contoso_name: 'A', contoso_code: 'X', contoso_count: 1 }, { contoso_name: 'B', contoso_code: 'X', contoso_count: 1 }], { keys: [['contoso_codecount', 'contoso_code', 'contoso_count']] })],
  ['a whole key whose values hold its delimiters', () => ticketSpec([{ contoso_name: 'A', contoso_code: 'a|b', contoso_note: 'c' }, { contoso_name: 'B', contoso_code: 'a', contoso_note: 'b|c' }, { contoso_name: 'C', contoso_code: '["a","b"]', contoso_note: 'c' }, { contoso_name: 'D', contoso_code: '["a"', contoso_note: '"b"],"c"' }], { keys: [['contoso_codenote', 'contoso_code', 'contoso_note']] })],
  ['several keys, the repeat in the last row', () => ticketSpec([{ contoso_name: 'A', contoso_code: 'K1', contoso_note: 'N1' }, { contoso_name: 'B', contoso_code: 'K2', contoso_note: 'N2' }, { contoso_name: 'C', contoso_code: 'K3', contoso_note: 'N1' }], { keys: [['contoso_codekey', 'contoso_code'], ['contoso_notekey', 'contoso_note']] })],
  ['a key on a lookup the rows bind to one parent', () => ticketSpec([{ contoso_name: 'A', ...parentOf('C1') }, { contoso_name: 'B', ...parentOf('C1') }], { lookups: [['contoso_customerid']], keys: [['contoso_customerkey', 'contoso_customerid']] })],
  ['a key on the status code the rows\' status reason writes', () => ticketSpec([{ contoso_name: 'A', contoso_code: 'X', statusReason: 'A' }, { contoso_name: 'B', contoso_code: 'X', statuscode: 1, statusReason: 'A' }], { reasons: ['A', 'B'], keys: [['contoso_codestatus', 'contoso_code', 'statuscode']] })],
  ['a key on a lookup to the table itself', () => ticketSpec([{ contoso_name: 'A' }, { contoso_name: 'B', $parent: { entity: 'contoso_ticket', match: { contoso_name: 'A' }, lookup: 'contoso_parentid' } }, { contoso_name: 'C', $parent: { entity: 'contoso_ticket', match: { contoso_name: 'A' }, lookup: 'contoso_parentid' } }], { lookups: [['contoso_parentid', 'contoso_ticket']], keys: [['contoso_parentkey', 'contoso_parentid']] })],
  ['no key the rows fill, and an exact repeat in a declared key', () => ticketSpec([{ contoso_count: 7 }, { contoso_count: 7 }], { keys: [['contoso_countkey', 'contoso_count']] })],
  ["an exact repeat in another key ahead of the chosen key's folded pair", () => ticketSpec([{ contoso_name: 'A', contoso_code: 'X', contoso_note: 'N' }, { contoso_name: 'B', contoso_code: 'x', contoso_note: 'M' }, { contoso_name: 'C', contoso_code: 'Z', contoso_note: 'N' }], { keys: CODE_NOTE })],
  ['the same text ahead of mixed types in the chosen key', () => ticketSpec([{ contoso_name: 'A', contoso_code: 'X' }, { contoso_name: 'B', contoso_code: 2 }, { contoso_name: 'C', contoso_code: 'x' }], { keys: [['contoso_codekey', 'contoso_code']] })],
  ["another key's folded pair ahead of mixed types in the chosen key", () => ticketSpec([{ contoso_name: 'A', contoso_code: 'X', contoso_note: 'N' }, { contoso_name: 'B', contoso_code: 2, contoso_note: 'n' }], { keys: CODE_NOTE })],
  ["another key's folded pair ahead of a whole-key repeat", () => ticketSpec([{ contoso_name: 'A', contoso_code: 'X', contoso_note: 'N', contoso_count: 1 }, { contoso_name: 'A', contoso_code: 'Y', contoso_note: 'n', contoso_count: 1 }], { keys: [...CODE_NOTE, ['contoso_namecount', 'contoso_name', 'contoso_count']] })],
  ['a whole-key repeat over the name, no other key folded', () => ticketSpec([{ contoso_name: 'A', contoso_code: 'X', contoso_note: 'N', contoso_count: 1 }, { contoso_name: 'A', contoso_code: 'Y', contoso_note: 'M', contoso_count: 1 }], { keys: [...CODE_NOTE, ['contoso_namecount', 'contoso_name', 'contoso_count']] })],
  ['two rows each the parent of the other', () => ticketSpec([{ contoso_name: 'A', ...ticketParent('B') }, { contoso_name: 'B', ...ticketParent('A') }], { lookups: [['contoso_parentid', 'contoso_ticket']] })],
];

// ---- Scenarios run in a probed child -------------------------------------------------------------------------------------------
async function runScenario(name, { snap, since, calls }) {
  const PLUGIN = path.resolve(process.env.SAMPLE_KEY_PASS_PLUGIN);
  const DIR = process.env.SAMPLE_KEY_PASS_DIR;
  const contract = require(path.join(PLUGIN, 'engine', 'contract', 'app-spec.js'));
  const verdictOf = (validate, spec) => {
    try { return JSON.stringify(validate(spec)); } catch (e) {
      const frame = (String(e && e.stack).split('\n').find((l) => /^\s+at /.test(l)) || '').trim().split(' ')[1];
      return `threw ${e && e.constructor && e.constructor.name}: ${e && e.message} (at ${frame})`;
    }
  };
  if (name === 'guards') {
    const reference = referenceContract(PLUGIN);
    // The verdict and every table's complete key decision, in the order the gate made them.
    const decided = (validate, spec) => {
      const list = [];
      globalThis.__sampleKeyPass.decisions = list;
      try { return [verdictOf(validate, spec), list.map(([table, d]) => [table, lossless(d)])]; } finally { globalThis.__sampleKeyPass.decisions = null; }
    };
    const out = {};
    for (const [group, cases] of Object.entries({ INELIGIBLE, CHOICES, FILLED, PRIORITY })) {
      for (const [label, make] of cases) {
        const tipReads = [];
        const s = snap();
        const spec = make(tipReads);
        const rows = spec.sampleData.contoso_ticket;
        const keptRows = [];
        globalThis.__sampleKeyPass.kept = keptRows;
        const [tip, tipDecided] = decided(contract.validateStockBuildCliPlanCopyInternal, spec);
        globalThis.__sampleKeyPass.kept = null;
        const counted = since(s);
        // The ticket rows kept as they are, by index; a row of another table kept counts only in `fast`.
        const kept = [...new Set(keptRows.filter((r) => rows.includes(r)).map((r) => rows.indexOf(r)))].sort((a, b) => a - b);
        const refReads = [];
        const [ref, refDecided] = decided(reference.validateStockBuildCliPlanCopyInternal, make(refReads));
        const g = snap();
        verdictOf(contract.validateAppSpec, make([]));
        out[`${group}: ${label}`] = { tip, ref, tipDecided, refDecided, tipReads, refReads, kept, ...counted, generalEffects: since(g).effects };
      }
    }
    // One spec validated twice, its key column made a Choice between the two: nothing of the first decision reaches the second.
    const twice = (validate) => {
      const spec = ticketSpec([{ contoso_name: 'A', contoso_code: 'K1' }, { contoso_name: 'B', contoso_code: 'K2' }], { keys: [['contoso_statekey', 'contoso_code']] });
      const first = verdictOf(validate, spec);
      spec.entities[1].columns.push(CHOICE('Choice', ['Open', 'Closed']));
      spec.entities[1].alternateKeys = [{ schemaName: 'contoso_statekey', displayName: 'State key', columns: ['contoso_state'] }];
      spec.sampleData.contoso_ticket[0].contoso_state = 'Open';
      spec.sampleData.contoso_ticket[1].contoso_state = 100000000;
      return [first, verdictOf(validate, spec)];
    };
    out.twice = { tip: twice(contract.validateStockBuildCliPlanCopyInternal), ref: twice(reference.validateStockBuildCliPlanCopyInternal) };
    return out;
  }
  // The loader's own key decision (entity-provision.js buildSeedGroup, which calls chooseMatchOn): rows it keys, then rows it refuses.
  if (name === 'loader') {
    const { buildSeedGroup } = require(path.join(PLUGIN, 'engine', 'features', 'tables', 'entity-provision.js'));
    const out = {};
    for (const names of [['A', 'B', 'C'], ['A', 'B', 'a']]) {
      const spec = ticketSpec(named(...names));
      const before = { ...calls() };
      const s = snap();
      let answer;
      try { answer = { matchOn: buildSeedGroup({ spec, e: spec.entities[1], records: spec.sampleData.contoso_ticket, statusReasonValues: new Map() }).matchOn }; } catch (e) { answer = { refused: e.message }; }
      out[names.join(',')] = { ...since(s), chooseMatchOn: calls().chooseMatchOn - before.chooseMatchOn, answer };
    }
    return out;
  }
  // The pcf bundle's SDK, as the engine factory makes it: its transport view, through which the loader seeds.
  if (name === 'pcf-sdk') {
    const s = snap();
    const { createMakerSdkFactory } = require(path.join(PLUGIN, 'engine', 'transport', 'sdk-facade.js'));
    const { createNodeWorkspaceStorage } = require(path.join(PLUGIN, 'scripts', 'host', 'sdk-bundle.js'));
    const make = createMakerSdkFactory(require(path.join(PLUGIN, '..', 'pcf', 'scripts', 'vendor', 'cds-maker-sdk.core.cjs')), { parseUrl: (text) => new URL(text) });
    const httpClient = { get: async () => ({}), post: async () => ({}), patch: async () => ({}), delete: async () => ({}), put: async () => ({}) };
    const storage = path.join(DIR, 'pcf-sdk');
    fs.mkdirSync(storage);
    const sdk = make({ workspaceStorage: createNodeWorkspaceStorage(storage), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient });
    let wrapped = 0;
    const view = sdk.withTransport((t) => { wrapped += 1; return t; });
    return { ...since(s), wrapped, seedRecordGraph: typeof view.seedRecordGraph };
  }
  // An apply through the build command's real main() in this process (sample-row-keys.test.js drives one the same way): signed in, the
  // organization's language read answered, every other request refused; each request it is handed is recorded whole.
  if (name === 'apply') {
    const helpersDir = path.join(SORTED_TESTS_DIR, 'helpers');
    const { runEntry, TOKEN } = require(path.join(helpersDir, 'reach-cli.js'));
    const realAuth = require(path.join(PLUGIN, 'scripts', 'host', 'dataverse-auth.js'));
    const ENV_URL = 'https://contoso.crm.dynamics.com';
    const LANGUAGE_READ = `GET ${ENV_URL}/api/data/v9.2/organizations?$select=languagecode&$top=1`;
    const specPath = path.join(DIR, 'app-spec.json');
    fs.writeFileSync(specPath, JSON.stringify(ticketSpec(named('A', 'B', 'a'))));
    const requests = [];
    const s = snap();
    const r = await runEntry('build-model-app.js', {
      argv: ['--env', ENV_URL, '--spec', `@${specPath}`, '--apply', '--non-interactive', '--sample-data'],
      request: async (req) => {
        const body = req.body === undefined ? ['absent'] : Buffer.isBuffer(req.body) ? ['bytes', req.body.toString('base64')] : [typeof req.body, typeof req.body === 'string' ? req.body : JSON.stringify(req.body)];
        requests.push({ method: req.method, url: req.url, headers: req.headers === undefined ? null : JSON.parse(JSON.stringify(req.headers)), body });
        if (`${req.method} ${req.url}` === LANGUAGE_READ) return { statusCode: 200, body: { value: [{ languagecode: 1033 }] } };
        return { statusCode: 503, body: { error: { code: '0x80040216', message: 'not modelled' } } };
      },
      auth: {
        preflightAuth: async () => ({ ok: true }),
        dataverseRequest: (url, method, apiPath, body, options = {}) => realAuth.dataverseRequest(url, method, apiPath, body, { ...options, getToken: () => TOKEN }),
      },
    });
    return { ...since(s), exitCode: r.exitCode, thrown: r.thrown ? String(r.thrown) : null, payload: r.payload, stdout: r.stdout, stderr: r.stderr, processStderr: r.processStderr, sent: requests.map((q) => `${q.method} ${q.url}`), requests };
  }

  // The routes past the command line's own: the engines a caller composes, over its own ports (plan-owned-parse.test.js names each).
  const helpers = path.join(SORTED_TESTS_DIR, '..', '..', 'engine', 'tests', 'helpers');
  const ENV = 'https://contoso.crm.dynamics.com';
  const core = require(path.join(PLUGIN, 'scripts', 'host', 'engine-node-core.js'));
  const { planFiles, planSpec } = require(path.join(helpers, 'plan-files.js'));
  const { SERVICES } = require(path.join(helpers, 'node-url-facts.js'));
  const publicEngine = (files) => require(path.join(PLUGIN, 'engine', 'index.js')).createEngine({ files }, { profile: 'local', capabilities: ['files'], services: SERVICES, diagnostics: 'full' });
  const { planPortsOver, hostCaptures } = require(path.join(PLUGIN, 'scripts', 'host', 'build-plan-ports.js'));
  const stockLooking = () => ({ ...planPortsOver(hostCaptures, () => {}), openPlanHost: planFiles({ build: () => ({ ok: true }) }).openPlanHost, appSourceFileErrors: () => [] });
  const inherit = (value) => (value !== undefined ? Object.defineProperty(Object.prototype, 'stockBuildCliPlan', { value, configurable: true, writable: true }) : delete Object.prototype.stockBuildCliPlan);
  const asked = { n: 0 };
  const callable = (answer) => function plantedGrant() { asked.n += 1; return answer; };
  const factory = require(path.join(PLUGIN, 'engine', 'create-with-profile.js'));
  const profiles = require(path.join(PLUGIN, 'engine', 'profiles', 'index.js'));
  const { openCommandLineReading } = require(path.join(PLUGIN, 'scripts', 'host', 'command-line-redaction.js'));
  const OWNED = new WeakSet();
  const direct = (internal, profile = 'local', extra = {}) => (files) => factory.createEngineWithProfile({ files }, profiles[profile], { capabilities: ['files'], services: SERVICES, ...(profile === 'local' ? { diagnostics: 'full' } : {}), ...extra }, internal());
  const trusted = (grant) => () => ({ redaction: openCommandLineReading, stockBuildCliPlan: grant });
  const ENGINES = {
    'createNodeEngine': (files) => core.createNodeEngine({ env: {}, files }),
    'the exported constructor': (files) => core.createStockBuildCliPlanEngineInternal({ env: {}, files }),
    'the exported constructor, given true': (files) => core.createStockBuildCliPlanEngineInternal({ env: {}, files }, true),
    'the exported constructor, an own stockBuildCliPlan option': (files) => core.createStockBuildCliPlanEngineInternal({ env: {}, files, stockBuildCliPlan: true }),
    'the exported constructor, an own callable stockBuildCliPlan option': (files) => core.createStockBuildCliPlanEngineInternal({ env: {}, files, stockBuildCliPlan: callable('stock') }),
    'the exported constructor, an inherited stockBuildCliPlan': (files) => core.createStockBuildCliPlanEngineInternal({ env: {}, files }),
    'the exported constructor, an inherited callable stockBuildCliPlan': (files) => core.createStockBuildCliPlanEngineInternal({ env: {}, files }),
    'the exported constructor, given a WeakSet': (files) => core.createStockBuildCliPlanEngineInternal({ env: {}, files }, new WeakSet()),
    'the exported constructor, given a token-shaped object, a callable and the set': (files) => core.createStockBuildCliPlanEngineInternal({ env: {}, files }, Object.freeze(Object.create(null)), callable('owned'), OWNED),
    'the public engine': (files) => publicEngine(files),
    'the engine factory, given a stockBuildCliPlan Boolean': direct(() => ({ stockBuildCliPlan: true })),
    'the engine factory, given a callable stockBuildCliPlan alone and the set of its inputs': direct(() => ({ stockBuildCliPlan: callable('owned') }), 'local', { ownedInputs: OWNED }),
    "the command line's composition, a grant answering 'unlisted'": direct(trusted(callable('unlisted'))),
    "the command line's composition, an inherited grant": direct(() => Object.assign(Object.create({ stockBuildCliPlan: callable('owned') }), { redaction: openCommandLineReading })),
    'the hosting engine': (files) => require(path.join(PLUGIN, 'engine', 'index.js')).createEngine({ files }, { profile: 'hosting', capabilities: ['files'], services: SERVICES }),
    "the hosting engine, the command line's composition granting 'owned'": direct(trusted(callable('owned')), 'hosting'),
  };
  const inheritedValue = (engineName) => (engineName.includes('inherited callable') ? callable('stock') : engineName.includes('inherited') ? true : undefined);
  const runEngine = async (engineName, make, files, input) => {
    const inherited = inheritedValue(engineName);
    try {
      if (inherited !== undefined) inherit(inherited);
      OWNED.add(input);
      return await make(files).run({ op: 'app.plan', input });
    } finally {
      if (inherited !== undefined) inherit();
    }
  };
  // Rows every route keys the same way: records with names and nothing a resolver changes, so no route is refused before its key check.
  const ordinary = () => ({ ...planSpec(), schemaVersion: 2, sampleData: { contoso_Task: named('A', 'B', 'C') } });
  const out = {};
  if (name === 'routes') {
    // The receipt port of each run sees the spec the engine validates (its delegate) and the caller's own; it records whether the two,
    // their app and their first row are one object, whether the delegate was seen by an earlier run, and whether a marker written to the
    // delegate's app and row holds there and leaves the caller as it was. The delegate is restored before the port is called on.
    const delegates = new WeakSet();
    const receiptOf = (files0, current) => ({
      ...files0,
      assertConfigurationCreatesClear: (dir, facts) => {
        current.calls += 1;
        const own = facts && facts.spec;
        const caller = current.caller;
        const row = (s) => s.sampleData.contoso_Task[0];
        const marker = '\u2063marker';
        const before = [own.app.name, row(own).contoso_name];
        const callerBefore = JSON.stringify(caller);
        let writable = false;
        try {
          own.app.name = marker;
          row(own).contoso_name = marker;
          writable = own.app.name === marker && row(own).contoso_name === marker;
        } catch { writable = false; }
        const callerUnchanged = JSON.stringify(caller) === callerBefore && caller.app.name !== marker && row(caller).contoso_name !== marker;
        try { own.app.name = before[0]; row(own).contoso_name = before[1]; } catch { /* a delegate that refused the marker is as it was */ }
        const restored = own.app.name === before[0] && row(own).contoso_name === before[1];
        current.checks.push({ delegateIsCaller: own === caller, appShared: own.app === caller.app, rowShared: row(own) === row(caller), fresh: !delegates.has(own), writable, callerUnchanged, restored });
        delegates.add(own);
        return files0.assertConfigurationCreatesClear(dir, facts);
      },
    });
    for (const [ports, base] of [['memory ports', () => planFiles({ build: () => ({ ok: true, dryRun: true }) })], ['stock-looking ports', stockLooking]]) {
      for (const [engineName, make] of Object.entries(ENGINES)) {
        const runs = engineName === 'the exported constructor' ? 2 : 1;
        const results = [];
        const current = { calls: 0, caller: null, checks: [] };
        const inherited = inheritedValue(engineName);
        if (inherited !== undefined) inherit(inherited);
        try {
          // One engine, one spec and one input for every run of the row: the second run offers the same engine that same input, after
          // the first has settled. Each run records whether what it offered is what the first run offered.
          const engine = make(receiptOf(base(), current));
          const spec = ordinary();
          current.caller = spec;
          const input = { spec, env: ENV, workspaceDir: path.join(DIR, 'ws'), options: { livePlan: false, nonInteractive: true } };
          OWNED.add(input);
          let first = null;
          for (let run = 0; run < runs; run += 1) {
            current.calls = 0;
            current.checks = [];
            first = first || { engine, input, spec: input.spec };
            const same = { engine: engine === first.engine, input: input === first.input, spec: input.spec === first.spec && input.spec === current.caller };
            const s = snap();
            const envelope = await engine.run({ op: 'app.plan', input });
            results.push({ ...since(s), same, calls: current.calls, checks: current.checks, envelope: JSON.stringify(envelope) });
          }
        } finally {
          if (inherited !== undefined) inherit();
        }
        out[`${ports}, ${engineName}`] = results;
      }
    }
    // The contract's exported key helpers, the host's validator and the provision-entities input check, and the stock boundary itself.
    const spec = ordinary();
    const entity = spec.entities[0];
    const rows = spec.sampleData.contoso_Task;
    const helper = (fn) => { const s = snap(); const answer = verdictOf(fn, spec); return { ...since(s), answer }; };
    out.helpers = {
      sampleRowKey: helper(() => contract.sampleRowKey(entity, rows, spec)),
      sampleRowKeyResolved: helper(() => contract.sampleRowKeyResolved(entity, rows, spec)),
      sampleRowsResolved: helper(() => contract.sampleRowsResolved(entity, rows, spec)),
      resolveSampleRecords: helper(() => contract.resolveSampleRecords(entity, rows, spec)),
      'the host validator': helper(() => require(path.join(PLUGIN, 'scripts', 'host', 'app-spec.js')).validateAppSpec(spec)),
      'the provision-entities input check': helper(() => require(path.join(PLUGIN, 'engine', 'features', 'tables', 'provision-input.js')).validateProvisionInput(spec, { sampleData: true })),
    };
    out.stock = helper(() => contract.validateStockBuildCliPlanCopyInternal(spec));
    return out;
  }
  if (name === 'receipt') {
    // The receipt port, handed the plan's spec before validation, gives row 1 a getter that renames the option 'Open' to 'New' as the
    // row is read: every route reads that row as the general validator does, and finds what it finds.
    for (const [engineName, make] of Object.entries(ENGINES)) {
      const reads = [];
      const spec = planSpec();
      spec.schemaVersion = 2;
      spec.entities[0].columns = [{ schemaName: 'contoso_state', displayName: 'State', type: 'Choice', options: ['Open'] }];
      spec.sampleData = { contoso_Task: [{ contoso_name: 'A', contoso_state: 'Open' }, { contoso_name: 'B', contoso_state: 'Open' }, { contoso_name: 'C', contoso_state: 'New' }] };
      const files = {
        ...planFiles({ build: () => ({ ok: true }) }),
        assertConfigurationCreatesClear: (dir, { spec: own }) => {
          Object.defineProperty(own.sampleData.contoso_Task[1], 'contoso_state', {
            enumerable: true, configurable: true, get() { reads.push(own.entities[0].columns[0].options[0]); own.entities[0].columns[0].options[0] = 'New'; return 'Open'; },
          });
        },
      };
      const s = snap();
      const envelope = await runEngine(engineName, make, files, { spec, env: ENV, workspaceDir: path.join(DIR, 'ws'), options: { livePlan: false, nonInteractive: true } });
      out[engineName] = { ...since(s), reads, envelope: JSON.stringify(envelope) };
    }
    return out;
  }
  throw new Error(`no scenario ${name}`);
}

// ---- The tests -----------------------------------------------------------------------------------------------------------------
function defineTests() {
  const test = require('node:test');
  const assert = require('node:assert/strict');
  const { spawnSync } = require('node:child_process');
  const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
  const { makeTempDir } = require('../helpers/temp-dirs.js');
  const { envWithOnlyOnPath } = require('../helpers/fake-pac.js');
  const { generate } = require('../helpers/memory-budget.js');
  const FAKE_PLATFORM = path.join(SORTED_TESTS_DIR, 'helpers', 'fake-power-platform-preload.js');

  const ENV = 'https://contoso.crm.dynamics.com';
  // By its real name, as a child's `process.cwd()` gives it (on macOS the temporary folder is reached through a link).
  const TMP = fs.realpathSync(makeTempDir('sample-key-pass-'));
  const PROBE = `--require "${__filename.replace(/\\/g, '/')}"`;
  const withProbe = (out, extra = {}) => ({
    NODE_OPTIONS: [process.env.NODE_OPTIONS, PROBE].filter(Boolean).join(' '),
    SAMPLE_KEY_PASS_OUT: out, SAMPLE_KEY_PASS_PLUGIN: PLUGIN_ROOT, ...extra,
  });
  const SPECS = {};
  const specText = (input) => {
    if (!SPECS[input]) SPECS[input] = fs.readFileSync(generate(input, path.join(TMP, `input-${input}`)), 'utf8');
    return SPECS[input];
  };
  const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));

  // A command line of the build script in a fresh folder holding the spec, against the fake Power Platform with no pac or Azure CLI on
  // PATH (as plan-owned-parse.test.js runs one). In `args`, '@F' is the spec's path and 'W' a workspace beside it.
  let runs = 0;
  function runMain(args, { content, probe = true, env: extra = {} } = {}) {
    runs += 1;
    const dir = path.join(TMP, `run-${runs}`, 'cwd');
    const side = path.join(TMP, `run-${runs}`, 'side');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(side, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(side, 'tmp'));
    fs.writeFileSync(path.join(side, 'platform.json'), '{}');
    fs.writeFileSync(path.join(dir, 'app-spec.json'), content);
    const out = path.join(side, 'probe.json');
    const log = path.join(side, 'platform-log.json');
    const swap = (a) => a.replace(/^(--spec=)?(@?)(F|W)$/, (m, pre = '', at, k) => `${pre}${at}${{ F: path.join(dir, 'app-spec.json'), W: path.join(dir, 'ws') }[k]}`);
    const env = envWithOnlyOnPath(process.env, path.join(side, 'bin'), {
      FAKE_PLATFORM: path.join(side, 'platform.json'), FAKE_PLATFORM_LOG: log, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
      TEMP: path.join(side, 'tmp'), TMP: path.join(side, 'tmp'), TMPDIR: path.join(side, 'tmp'),
      ...(probe ? withProbe(out, extra) : {}),
    });
    const r = spawnSync(process.execPath, ['--require', FAKE_PLATFORM, path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js'), ...args.map(swap)], { env, cwd: dir, encoding: 'utf8', timeout: 300000, maxBuffer: 1 << 28 });
    assert.equal(r.error, undefined, String(r.error));
    const seen = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : { requests: [] };
    const norm = (text) => [[dir, '<dir>'], [side, '<side>']].reduce((t, [d, as]) => [d, d.replace(/\\/g, '\\\\'), d.replace(/\\/g, '/')].reduce((u, v) => u.split(v).join(as), t), text);
    const rec = probe && fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null;
    if (probe) assert.ok(rec, `the probe wrote its record: ${r.status} ${r.stderr.slice(-400)}`);
    const files = [];
    const list = (at, rel) => {
      for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
        const name = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) list(path.join(at, entry.name), name);
        else files.push(`${name}:${fs.statSync(path.join(at, entry.name)).size}`);
      }
    };
    list(dir, '');
    return { status: r.status, stdout: norm(r.stdout), stderr: norm(r.stderr), requests: seen.requests.length, files: files.sort(), rec };
  }
  // A scenario above, run in a probed child of its own.
  const scenario = (name, extra = {}) => {
    const dir = fs.mkdtempSync(path.join(TMP, `scenario-${name}-`));
    fs.mkdirSync(path.join(dir, 'ws'));
    const out = path.join(dir, 'probe.json');
    const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(__filename)}).scenario(${JSON.stringify(name)})`], {
      encoding: 'utf8', cwd: dir, env: { ...process.env, ...withProbe(out, { SAMPLE_KEY_PASS_DIR: dir, SAMPLE_KEY_PASS_SCENARIO: name, ...extra }), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    });
    assert.equal(r.status, 0, r.stderr);
    const rec = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.deepEqual(rec.errors, [], 'no probe site found more than once');
    assert.equal(rec.scenario.error, undefined, rec.scenario.error);
    return rec.scenario;
  };
  const NONE = Object.fromEntries(FAST.map((k) => [k, 0]));
  // The routes scenario, run once for the tests that read it.
  let routesRun = null;
  const routed = () => routesRun || (routesRun = scenario('routes'));
  const ARGS = ['--env', ENV, '--spec', '@F', '--workspace', 'W', '--no-live-plan'];

  test('the stock plan keeps 220,000 parsed rows as they are and makes each repeat pass by index, printing what it printed', () => {
    const text = specText('r220');
    const owned = runMain(ARGS, { content: text });
    const copied = runMain([...ARGS, '--sample-data'], { content: text });
    // One key check over the table's 220,000 rows: each row kept, no resolver copy and no filled-row list; the primary name's exact pass
    // and its folded pass, one first-index Map each, every value an ASCII name.
    const decided = { shells: 0, reuse: 220000, filledLists: 0, maps: 2, exact: 220000, ascii: 220000, folds: 0 };
    assert.deepEqual(
      { owned: [owned.rec.validate, owned.rec.inside], copied: [copied.rec.validate, copied.rec.inside] },
      { owned: [{ stock: 1, general: 0, private: 1 }, decided], copied: [{ stock: 1, general: 0, private: 0 }, decided] },
      'r220FastHitsPositive: the ordinary plan (its own frozen parse) and a copied plan, each validated once on the stock route',
    );
    assert.deepEqual([owned.rec.missing, owned.rec.errors], [[], []], 'every probe site was found once');
    assert.deepEqual([owned.rec.effects, copied.rec.effects], [[], []], 'nothing read, launched or timed while validating');
    assert.deepEqual([owned.status, owned.requests, copied.requests], [0, 0, 0], owned.stderr.slice(-400));
    const plain = runMain(ARGS, { content: text, probe: false });
    assert.deepEqual([plain.status, plain.stdout, plain.stderr, plain.requests, plain.files], [owned.status, owned.stdout, owned.stderr, 0, owned.files], 'the probe changes nothing printed or written');
  });

  test('a plan with no sample data keys nothing, and prints what it printed', () => {
    for (const input of ['small', 'wide']) {
      const owned = runMain(ARGS, { content: specText(input) });
      assert.deepEqual([owned.rec.validate, pick(owned.rec.inside, [...FAST, 'shells', 'filledLists'])], [{ stock: 1, general: 0, private: 1 }, { ...NONE, shells: 0, filledLists: 0 }], input);
      const plain = runMain(ARGS, { content: specText(input), probe: false });
      assert.deepEqual([plain.status, plain.stdout, plain.stderr, plain.requests, plain.files], [0, owned.stdout, owned.stderr, 0, owned.files], input);
    }
  });

  test('no route but the stock plan copy takes the indexed pass: caller engines, hosted, helpers, dispatcher and lint', () => {
    const results = routed();
    const routes = [];
    for (const [name, runs] of Object.entries(results).filter(([k]) => / ports, /.test(k))) {
      for (const [i, r] of runs.entries()) routes.push([`${name}, run ${i + 1}`, r]);
    }
    for (const [name, r] of Object.entries(results.helpers)) routes.push([`helper ${name}`, r]);
    for (const [label, script, args] of [
      ['the dispatcher', 'modelapps.js', ['app.plan', '--input', 'in.json', '--spec', 'app-spec.json']],
      ['the lint', 'lint-app-spec.js', ['--spec', '@app-spec.json', '--profile', 'deploy']],
    ]) {
      const dir = fs.mkdtempSync(path.join(TMP, 'cli-'));
      fs.writeFileSync(path.join(dir, 'app-spec.json'), JSON.stringify(ticketSpec(named('A', 'B', 'a'))));
      fs.writeFileSync(path.join(dir, 'in.json'), JSON.stringify({ env: ENV, workspaceDir: path.join(dir, 'ws'), options: { livePlan: false } }));
      const out = path.join(dir, 'probe.json');
      spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', script), ...args], { encoding: 'utf8', cwd: dir, env: { ...process.env, ...withProbe(out), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
      const rec = JSON.parse(fs.readFileSync(out, 'utf8'));
      routes.push([label, { stock: rec.validate.stock, general: rec.validate.general >= 1 ? 1 : 0, private: rec.validate.private, fast: pick(rec.all, FAST) }]);
    }
    // The pcf plugin's own manifest lint, a command line of its own: it has no sample-row key check and loads no model-apps contract.
    const pcfDir = fs.mkdtempSync(path.join(TMP, 'pcf-'));
    fs.mkdirSync(path.join(pcfDir, 'bin'));
    const pcfOut = path.join(pcfDir, 'probe.json');
    const manifest = path.resolve(PLUGIN_ROOT, '..', '..', 'evals', 'pcf', 'fixtures', '005-manifest-field-clean', 'ControlManifest.Input.xml');
    const pcf = spawnSync(process.execPath, [path.resolve(PLUGIN_ROOT, '..', 'pcf', 'scripts', 'lint-pcf.js'), '--manifest', manifest, '--hosts', 'model'], {
      encoding: 'utf8', cwd: pcfDir,
      env: envWithOnlyOnPath(process.env, path.join(pcfDir, 'bin'), { ...withProbe(pcfOut, { SAMPLE_KEY_PASS_SCENARIO: 'pcf' }), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1' }),
    });
    const pcfRec = JSON.parse(fs.readFileSync(pcfOut, 'utf8'));
    routes.push(['the pcf manifest lint', { stock: pcfRec.validate.stock, general: pcfRec.validate.general, private: pcfRec.validate.private, fast: pick(pcfRec.all, FAST) }]);
    // The loader's own key decision, the pcf bundle's SDK view and an apply that reaches validation, each in a child of its own.
    const loader = scenario('loader');
    for (const [rows, r] of Object.entries(loader)) routes.push([`the loader, rows ${rows}`, r]);
    const pcfSdk = scenario('pcf-sdk');
    routes.push(['the pcf bundle SDK', pcfSdk]);
    const applied = scenario('apply');
    routes.push(['an apply reaching validation', applied]);
    const seen = routes.map(([label, r]) => [label, r.stock, pick(r.fast, FAST)]);
    assert.deepEqual(seen, routes.map(([label]) => [label, 0, NONE]), 'nonstockFastHitsZero: no stock validation and no indexed work off the stock plan copy');
    // Each of those routes ran to its end.
    const FOLDED = "sampleData['contoso_ticket'][2]: contoso_name value 'a' and row 0's 'A' are one value to Dataverse (Dataverse's default collation ignores case and accents, and trailing spaces); a re-run finds sample rows by contoso_name, so it would take one row for the other and add the second again. Make the two values differ by more than case, accents or trailing spaces.";
    assert.deepEqual(
      [pcf.status, JSON.parse(pcf.stdout), pcfRec.contractLoads, [pcfRec.validate.general, pcfRec.validate.private], pcfRec.missing, pcfRec.errors],
      [0, { ok: true, results: [{ manifest, errors: [], warnings: [] }] }, [], [0, 0], [], []],
      'the pcf manifest lint passed the manifest and loaded no model-apps contract',
    );
    assert.deepEqual(
      Object.entries(loader).map(([rows, r]) => [rows, r.general, r.private, r.chooseMatchOn, r.answer]),
      [['A,B,C', 0, 0, 1, { matchOn: 'contoso_name' }], ['A,B,a', 0, 0, 1, { refused: FOLDED }]],
      "the loader made its own key decision once per call, keying the first rows and refusing the second as the gate words it",
    );
    assert.deepEqual([pcfSdk.general, pcfSdk.private, pcfSdk.wrapped > 0, pcfSdk.seedRecordGraph], [0, 0, true, 'function'], 'the pcf bundle SDK made its transport view');
    assert.deepEqual(
      [applied.general, applied.private, applied.exitCode, applied.payload, applied.sent],
      [1, 0, 1, { ok: false, errors: [FOLDED] }, ['GET https://contoso.crm.dynamics.com/api/data/v9.2/organizations?$select=languagecode&$top=1']],
      'the apply validated generally once and refused the rows, the language read all it sent',
    );
    const reference = results['memory ports, createNodeEngine'][0];
    for (const [label, r] of routes.filter(([label]) => / ports, /.test(label) && !/hosting engine/.test(label))) {
      assert.deepEqual([r.general, r.private, r.calls >= 1, r.envelope], [1, 0, true, label.startsWith('stock-looking') ? results['stock-looking ports, createNodeEngine'][0].envelope : reference.envelope], label);
    }
    for (const [label, r] of routes.filter(([label]) => /hosting engine/.test(label))) assert.deepEqual([r.general, r.calls, JSON.parse(r.envelope).error.code], [0, 0, 'NOT_ENABLED_IN_PROFILE'], label);
    for (const [label, r] of routes.filter(([label]) => label === 'the dispatcher' || label === 'the lint')) assert.equal(r.general, 1, `${label} validated the spec`);
    // The same rows on the stock boundary itself: kept, keyed exactly and folded once each, by index.
    assert.deepEqual([results.stock.stock, results.stock.fast], [1, { reuse: 3, maps: 2, exact: 3, ascii: 3, folds: 0 }], 'the stock boundary takes the indexed pass');
  });

  test('an injected engine granted nothing by its ports validates generally and once, with no indexed work', () => {
    const results = routed();
    const injected = Object.entries(results).filter(([k]) => / ports, /.test(k) && !/hosting engine/.test(k));
    // Each run: one general validation, no indexed work, one receipt whose spec is a fresh copy of the caller's own (not it, nor its app
    // or first row), writable, the caller unchanged by a write to it and the copy restored after it; and the answer of createNodeEngine
    // over the same ports. The exported constructor's engine, made once, runs twice on the one input and spec it was first offered; its
    // second receipt's copy is fresh, so not the first's.
    const control = (name) => results[`${name.split(', ')[0]}, createNodeEngine`][0].envelope;
    const CHECKS = [{ delegateIsCaller: false, appShared: false, rowShared: false, fresh: true, writable: true, callerUnchanged: true, restored: true }];
    const SAME = { engine: true, input: true, spec: true };
    const seen = injected.map(([name, runs]) => [name, runs.map((r) => [r.same, r.stock, r.general, r.private, r.fast, r.calls, r.checks, r.envelope])]);
    assert.deepEqual(
      seen,
      injected.map(([name]) => [name, Array.from({ length: /, the exported constructor$/.test(name) ? 2 : 1 }, () => [SAME, 0, 1, 0, NONE, 1, CHECKS, control(name)])]),
      'injectedGeneralOnceAndFastHitsZero',
    );
    // The command line's own engine, its one-use grant: the stock plan once, kept and keyed by index; that same engine handed that same
    // input again after it settled is answered null by the spent grant, and validates generally with no indexed work; the spent runner
    // token runs nothing and makes nothing.
    const { planSpec } = require(path.join(SORTED_TESTS_DIR, '..', '..', 'engine', 'tests', 'helpers', 'plan-files.js'));
    const replayed = runMain(ARGS, { content: JSON.stringify({ ...planSpec(), schemaVersion: 2, sampleData: { contoso_Task: named('A', 'B', 'C') } }), env: { SAMPLE_KEY_PASS_REPLAY: '1' } });
    const nothing = { stock: 0, general: 0, private: 0, fast: NONE, shells: 0, filledLists: 0, effects: [], engines: 0, ports: 0 };
    assert.deepEqual(
      [replayed.status, replayed.requests, replayed.rec.replay],
      [0, 0, {
        engines: 1, ports: 1, answers: ['string', null],
        runs: [{ ran: true, stock: 1, general: 0, private: 1, fast: { reuse: 3, maps: 2, exact: 3, ascii: 3, folds: 0 }, shells: 0, filledLists: 0, effects: [], engines: 1, ports: 1 }],
        // The general validation copies each of the three rows and lists the filled rows for the primary name's two passes.
        again: { ...nothing, general: 1, shells: 3, filledLists: 2 },
        spent: { ran: false, ...nothing },
      }],
      'injectedGeneralOnceAndFastHitsZero: the one-use grant',
    );
  });

  test("a caller's receipt port that changes a row before validation sees it read as the general validator reads it", () => {
    const results = scenario('receipt');
    const reference = results.createNodeEngine;
    const routes = Object.entries(results).filter(([k]) => !k.startsWith('the hosting engine'));
    const project = (r) => ({ stock: r.stock, general: r.general, private: r.private, fast: r.fast, reads: r.reads, envelope: r.envelope });
    // Every route, the reference among them, validated generally and once: an engine granted the stock plan by its ports shows here.
    const expected = { ...project(reference), stock: 0, general: 1, private: 0, fast: NONE };
    assert.deepEqual(routes.map(([k, r]) => [k, project(r)]), routes.map(([k]) => [k, expected]), 'receiptReadsAndFindingEqual');
  });

  // Each case validated on the stock boundary and by the contract as it decided before; the counts are the stock validation's.
  let guards = null;
  const guarded = () => guards || (guards = scenario('guards'));
  const cases = (group) => Object.entries(guarded()).filter(([k]) => k.startsWith(`${group}: `));

  test('a row the resolver would not only copy, or a list with a hole, is never kept: the same reads and findings', () => {
    const rows = cases('INELIGIBLE');
    assert.equal(rows.length, INELIGIBLE.length);
    const unkept = new Map(INELIGIBLE.map(([label, , never]) => [`INELIGIBLE: ${label}`, never]));
    assert.deepEqual(
      rows.map(([k, r]) => [k, r.kept.filter((i) => unkept.get(k).includes(i)), r.tipReads, r.tip]),
      rows.map(([k, r]) => [k, [], r.refReads, r.ref]),
      'ineligibleReuseZeroAndReadsEqual',
    );
  });

  test('a table with a Choice column or an option index is resolved as ever: none kept, the same resolution and retry', () => {
    const rows = cases('CHOICES');
    assert.equal(rows.length, CHOICES.length);
    assert.deepEqual(rows.map(([k, r]) => [k, r.kept, r.tipReads, r.tip]), rows.map(([k, r]) => [k, [], r.refReads, r.ref]), 'choiceReuseZeroAndResolutionRetryEqual');
    assert.ok(rows.some(([, r]) => r.tipReads.includes('columns: failed')), 'the resolver failed once');
    assert.ok(rows.some(([, r]) => r.tipReads.includes('columns: index')), 'the option index saw the Choice column');
  });

  // A verdict's sample-data findings, each to its first clause, or its throw.
  const clauses = (verdict) => (verdict.startsWith('threw ') ? verdict : JSON.parse(verdict).errors.concat(JSON.parse(verdict).warnings).filter((e) => /^sampleData\[/.test(e)).map((e) => e.split(';')[0]));
  // [the case, every finding of its verdict in order, or its throw], for the cases where two checks compete and the cases added with them.
  const WHOLE = {
    "FILLED: a BigInt in a declared key, one row, named": "threw TypeError: Do not know how to serialize a BigInt (at JSON.stringify)",
    "FILLED: a BigInt in a declared key, one row, not named": "threw TypeError: Do not know how to serialize a BigInt (at JSON.stringify)",
    "FILLED: a BigInt in one named row, no key declared": [],
    "PRIORITY: no key the rows fill, and an exact repeat in a declared key": ["sampleData['contoso_ticket']: duplicate contoso_count value '7' in rows 0 and 1. contoso_count is an alternate key, so Dataverse refuses a second row with the same value. Make contoso_count unique across the sample rows."],
    "PRIORITY: an exact repeat in another key ahead of the chosen key's folded pair": ["sampleData['contoso_ticket']: duplicate contoso_note value 'N' in rows 0 and 2. contoso_note is an alternate key, so Dataverse refuses a second row with the same value. Make contoso_note unique across the sample rows."],
    "PRIORITY: the same text ahead of mixed types in the chosen key": ["sampleData['contoso_ticket'][2]: contoso_code value 'x' and row 0's 'X' are one value to Dataverse (Dataverse's default collation ignores case and accents, and trailing spaces); a re-run finds sample rows by contoso_code, so it would take one row for the other and add the second again. Make the two values differ by more than case, accents or trailing spaces."],
    "PRIORITY: another key's folded pair ahead of mixed types in the chosen key": ["sampleData['contoso_ticket'][1]: contoso_note value 'n' and row 0's 'N' are one value to Dataverse (Dataverse's default collation ignores case and accents, and trailing spaces); contoso_note is an alternate key, so Dataverse refuses the second row. Make the two values differ by more than case, accents or trailing spaces."],
    "PRIORITY: another key's folded pair ahead of a whole-key repeat": ["sampleData['contoso_ticket'][1]: contoso_note value 'n' and row 0's 'N' are one value to Dataverse (Dataverse's default collation ignores case and accents, and trailing spaces); contoso_note is an alternate key, so Dataverse refuses the second row. Make the two values differ by more than case, accents or trailing spaces."],
    "PRIORITY: a whole-key repeat over the name, no other key folded": ["sampleData['contoso_ticket']: rows 0 and 1 have the same value in every column of the alternate key contoso_namecount: contoso_name 'A', contoso_count 1. Dataverse refuses a second row with the same alternate key, so the build would stop partway through its sample data, after earlier rows were written. Change one of the two rows so that the key differs."],
    "PRIORITY: two rows each the parent of the other": ["sampleData['contoso_ticket']: $parent cycle among its own rows (record index 0, 1) \u2014 a row cannot be created before its parent. Break the cycle, or set the lookup after the build."],
  };
  // [the case, what it finds: its findings' first clauses or its throw], as the contract found them before the indexed pass.
  const SEEN = {
    "FILLED: empty, absent and nonfinite values fill no key": [],
    "FILLED: 1 and '1' are not one value exactly": [],
    "FILLED: 0 and -0 are one value": ["sampleData['contoso_ticket']: duplicate contoso_count value '0' in rows 0 and 1. contoso_count is an alternate key, so Dataverse refuses a second row with the same value. Make contoso_count unique across the sample rows."],
    "FILLED: false is a value": ["sampleData['contoso_ticket']: duplicate contoso_count value 'false' in rows 0 and 1. contoso_count is an alternate key, so Dataverse refuses a second row with the same value. Make contoso_count unique across the sample rows."],
    "FILLED: 1 and '1' as names are one text": ["sampleData['contoso_ticket'][1]: contoso_name value '1' and row 0's 1 are one value to Dataverse (Dataverse's default collation ignores case and accents, and trailing spaces)"],
    "FILLED: a BigInt in a declared key, the rows named": "threw TypeError: Do not know how to serialize a BigInt (at JSON.stringify)",
    "FILLED: a BigInt in a declared key, the rows not named": "threw TypeError: Do not know how to serialize a BigInt (at JSON.stringify)",
    "FILLED: a BigInt in a column no key holds": [],
    "PRIORITY: no key: the name written in another case": ["sampleData['contoso_ticket'][0]: this row has no contoso_name value, and contoso_ticket has no single-column text alternate key that every row fills, so a later build cannot match this row: a build adds these rows only while the table is empty. It writes the column as 'contoso_Name': a row's columns are read by their logical name, exactly, so write it contoso_name. Give every row a unique contoso_name, or declare a single-column alternate key on a text column and give every row a unique value in it. Sample rows that are already in the table are not found by it: remove those first, or all of them are added a second time."],
    "PRIORITY: the chosen key repeated exactly, the rows not named": ["sampleData['contoso_ticket']: duplicate contoso_code value 'K' in rows 0 and 1. contoso_code is the single-column alternate key used as matchOn, so Dataverse could resolve or deduplicate the wrong row. Make contoso_code unique across the sample rows."],
    "PRIORITY: an exact repeat behind an earlier folded pair": ["sampleData['contoso_ticket']: duplicate contoso_name value 'B' in rows 2 and 3. contoso_name, the primary name, is used as matchOn (no single-column text alternate key is filled in every row), so Dataverse could resolve or deduplicate the wrong row. Make contoso_name unique across the sample rows."],
    "PRIORITY: an exact repeat in the chosen key, the names a folded pair": ["sampleData['contoso_ticket']: duplicate contoso_code value 'K1' in rows 0 and 2. contoso_code is the single-column alternate key used as matchOn, so Dataverse could resolve or deduplicate the wrong row. Make contoso_code unique across the sample rows."],
    "PRIORITY: the same text ahead of mixed types": ["sampleData['contoso_ticket'][2]: contoso_name value 'a' and row 0's 'A' are one value to Dataverse (Dataverse's default collation ignores case and accents, and trailing spaces)"],
    "PRIORITY: the chosen key's folded pair, the names of mixed types": ["sampleData['contoso_ticket'][1]: contoso_note value 'n' and row 0's 'N' are one value to Dataverse (Dataverse's default collation ignores case and accents, and trailing spaces)"],
    "PRIORITY: the chosen key's folded pair, a key over several columns not filled": ["sampleData['contoso_ticket'][1]: contoso_note value 'n' and row 0's 'N' are one value to Dataverse (Dataverse's default collation ignores case and accents, and trailing spaces)"],
    "PRIORITY: a whole-key repeat": ["sampleData['contoso_ticket']: rows 0 and 1 have the same value in every column of the alternate key contoso_codecount: contoso_code 'X', contoso_count 1. Dataverse refuses a second row with the same alternate key, so the build would stop partway through its sample data, after earlier rows were written. Change one of the two rows so that the key differs."],
    "PRIORITY: a whole key whose values hold its delimiters": [],
    "PRIORITY: several keys, the repeat in the last row": ["sampleData['contoso_ticket']: duplicate contoso_note value 'N1' in rows 0 and 2. contoso_note is an alternate key, so Dataverse refuses a second row with the same value. Make contoso_note unique across the sample rows."],
    "PRIORITY: a key on a lookup the rows bind to one parent": ["sampleData['contoso_ticket']: rows 0 and 1 have the same value in every column of the alternate key contoso_customerkey: contoso_customerid binds sampleData['contoso_customer'][0]. Dataverse refuses a second row with the same alternate key, so the build would stop partway through its sample data, after earlier rows were written. Change one of the two rows so that the key differs."],
    "PRIORITY: a key on the status code the rows' status reason writes": ["sampleData['contoso_ticket']: rows 0 and 1 have the same value in every column of the alternate key contoso_codestatus: contoso_code 'X', statuscode 100000000 (status reason 'A'). Dataverse refuses a second row with the same alternate key, so the build would stop partway through its sample data, after earlier rows were written. Change one of the two rows so that the key differs."],
    "PRIORITY: a key on a lookup to the table itself": ["sampleData['contoso_ticket']: rows 1 and 2 have the same value in every column of the alternate key contoso_parentkey: contoso_parentid binds sampleData['contoso_ticket'][0]. Dataverse refuses a second row with the same alternate key, so the build would stop partway through its sample data, after earlier rows were written. Change one of the two rows so that the key differs."],
    ...Object.fromEntries(Object.entries(WHOLE).map(([k, v]) => [k, typeof v === 'string' ? v : v.map((e) => e.split(';')[0])])),
  };
  // The whole verdict of each of those cases, as the gate returns it.
  const FULL = Object.fromEntries(Object.entries(WHOLE).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify({ ok: v.length === 0, errors: v, warnings: [] })]));
  // [the case, the ticket table's complete key decision as the gate is handed it; null where the decision throws]. Each customer
  // table (two named rows) is decided first, and the same in every case.
  const NAME = 'contoso_name';
  const CODE = 'contoso_code';
  const NOTE = 'contoso_note';
  const COUNT = 'contoso_count';
  const by = (column, source, problem = null) => ({ column, source, problem });
  const pair = (kind, column, source, row, otherRow, value, otherValue) => ({ row, otherRow, value, otherValue, kind, column, ...(source === undefined ? {} : { source }) });
  const repeat = (key, column, row, otherRow, parts) => ({ kind: 'key-repeat', key, column, row, otherRow, parts, laterParts: parts.map((p) => ({ ...p })) });
  const parentPart = (column, table, row) => [{ column, parent: { entity: table, table, row } }];
  const BY_NAME = by(NAME, 'primaryName');
  const DECIDED = {
    "FILLED: empty, absent and nonfinite values fill no key": BY_NAME,
    "FILLED: 1 and '1' are not one value exactly": BY_NAME,
    "FILLED: 0 and -0 are one value": by(NAME, 'primaryName', pair('duplicate', COUNT, 'otherKey', 1, 0, -0, 0)),
    "FILLED: false is a value": by(NAME, 'primaryName', pair('duplicate', COUNT, 'otherKey', 1, 0, false, false)),
    "FILLED: 1 and '1' as names are one text": by(NAME, 'primaryName', pair('same-text', NAME, 'primaryName', 1, 0, '1', 1)),
    "FILLED: a BigInt in a declared key, the rows named": null,
    "FILLED: a BigInt in a declared key, the rows not named": null,
    "FILLED: a BigInt in a column no key holds": BY_NAME,
    "FILLED: a BigInt in a declared key, one row, named": null,
    "FILLED: a BigInt in a declared key, one row, not named": null,
    "FILLED: a BigInt in one named row, no key declared": BY_NAME,
    "PRIORITY: no key: the name written in another case": by(null, null, { kind: 'unkeyed', column: NAME, row: 0, value: undefined, unusableKey: false, undeclaredKeys: [], miscased: { written: 'contoso_Name', column: NAME } }),
    "PRIORITY: the chosen key repeated exactly, the rows not named": by(CODE, 'alternateKey', pair('duplicate', CODE, 'alternateKey', 1, 0, 'K', 'K')),
    "PRIORITY: an exact repeat behind an earlier folded pair": by(NAME, 'primaryName', pair('duplicate', NAME, 'primaryName', 3, 2, 'B', 'B')),
    "PRIORITY: an exact repeat in the chosen key, the names a folded pair": by(CODE, 'alternateKey', pair('duplicate', CODE, 'alternateKey', 2, 0, 'K1', 'K1')),
    "PRIORITY: the same text ahead of mixed types": by(NAME, 'primaryName', pair('same-text', NAME, 'primaryName', 2, 0, 'a', 'A')),
    "PRIORITY: the chosen key's folded pair, the names of mixed types": by(NOTE, 'alternateKey', pair('same-text', NOTE, 'alternateKey', 1, 0, 'n', 'N')),
    "PRIORITY: the chosen key's folded pair, a key over several columns not filled": by(NOTE, 'alternateKey', pair('same-text', NOTE, 'alternateKey', 1, 0, 'n', 'N')),
    "PRIORITY: a whole-key repeat": by(NAME, 'primaryName', repeat('contoso_codecount', CODE, 1, 0, [{ column: CODE, value: 'X' }, { column: COUNT, value: 1 }])),
    "PRIORITY: a whole key whose values hold its delimiters": BY_NAME,
    "PRIORITY: several keys, the repeat in the last row": by(CODE, 'alternateKey', pair('duplicate', NOTE, 'otherKey', 2, 0, 'N1', 'N1')),
    "PRIORITY: a key on a lookup the rows bind to one parent": by(NAME, 'primaryName', repeat('contoso_customerkey', 'contoso_customerid', 1, 0, parentPart('contoso_customerid', 'contoso_customer', 0))),
    "PRIORITY: a key on the status code the rows' status reason writes": by(NAME, 'primaryName', repeat('contoso_codestatus', CODE, 1, 0, [{ column: CODE, value: 'X' }, { column: 'statuscode', value: 100000000, statusReason: 'A' }])),
    "PRIORITY: a key on a lookup to the table itself": by(NAME, 'primaryName', repeat('contoso_parentkey', 'contoso_parentid', 2, 1, parentPart('contoso_parentid', 'contoso_ticket', 0))),
    "PRIORITY: no key the rows fill, and an exact repeat in a declared key": by(null, null, pair('duplicate', COUNT, 'otherKey', 1, 0, 7, 7)),
    "PRIORITY: an exact repeat in another key ahead of the chosen key's folded pair": by(CODE, 'alternateKey', pair('duplicate', NOTE, 'otherKey', 2, 0, 'N', 'N')),
    "PRIORITY: the same text ahead of mixed types in the chosen key": by(CODE, 'alternateKey', pair('same-text', CODE, 'alternateKey', 2, 0, 'x', 'X')),
    "PRIORITY: another key's folded pair ahead of mixed types in the chosen key": by(CODE, 'alternateKey', pair('key-duplicate', NOTE, undefined, 1, 0, 'n', 'N')),
    // The other key's folded pair names no source.
    "PRIORITY: another key's folded pair ahead of a whole-key repeat": by(CODE, 'alternateKey', pair('key-duplicate', NOTE, undefined, 1, 0, 'n', 'N')),
    "PRIORITY: a whole-key repeat over the name, no other key folded": by(CODE, 'alternateKey', repeat('contoso_namecount', NAME, 1, 0, [{ column: NAME, value: 'A' }, { column: COUNT, value: 1 }])),
    "PRIORITY: two rows each the parent of the other": BY_NAME,
  };
  const decisions = (k) => [['contoso_customer', BY_NAME], ...(DECIDED[k] === null ? [] : [['contoso_ticket', DECIDED[k]]])].map(([table, d]) => [table, lossless(d)]);
  // The case's findings, whole verdict and every decision on the stock boundary, against what is written above and what the contract
  // decided before the indexed pass; the decisions of that contract against what is written above.
  const decidedAsWritten = (rows) => [
    rows.map(([k, r]) => [k, clauses(r.tip), r.tipReads, r.tip, r.tipDecided, r.refDecided]),
    rows.map(([k, r]) => [k, SEEN[k], r.refReads, FULL[k] === undefined ? r.ref : FULL[k], decisions(k), decisions(k)]),
  ];

  test('what fills a key and what is one value exactly decide as before, a BigInt key throwing where it threw', () => {
    const rows = cases('FILLED');
    assert.equal(rows.length, FILLED.length);
    assert.deepEqual(...decidedAsWritten(rows), 'firstFindingAndBigIntOutcomeEqual');
    assert.deepEqual(rows.map(([k, r]) => [k, r.tip]), rows.map(([k, r]) => [k, r.ref]), 'the same verdict as before');
  });

  test('the first finding, its column and its rows are the ones the ordinary passes find, in the same order', () => {
    const rows = cases('PRIORITY');
    assert.equal(rows.length, PRIORITY.length);
    assert.deepEqual(...decidedAsWritten(rows), 'orderedFirstFindingAndIndexesEqual');
    assert.deepEqual(rows.map(([k, r]) => [k, r.tip]), rows.map(([k, r]) => [k, r.ref]), 'the same verdict as before');
  });

  test('a second validation of a changed spec decides afresh, and validating reads, launches and times nothing more', () => {
    const { twice } = guarded();
    assert.deepEqual(
      [twice.tip, twice.tip.map(clauses)],
      [twice.ref, [[], ["sampleData['contoso_ticket']: duplicate contoso_state value '100000000' in rows 0 and 1 (the same option as 'Open'). contoso_state is an alternate key, so Dataverse refuses a second row with the same value. Make contoso_state unique across the sample rows."]]],
      'secondVerdictEqual',
    );
    const all = Object.entries(guarded()).filter(([k]) => k !== 'twice');
    assert.deepEqual(all.map(([k, r]) => [k, r.effects]), all.map(([k, r]) => [k, r.generalEffects]), 'orderedEffectsEqual');
  });

  // [the case, the ticket rows kept as they are; the rows kept, first-index Maps, exact keys, ASCII folds and other folds of the stock
  // validation, every table counted; the rows its resolvers copied]. A row is kept only in a table whose resolver would only copy it, and only while each row
  // of its list is a plain record of its own.
  const WORK = {
    "INELIGIBLE: a list with a hole": [[], [2, 2, 2, 2, 0], 2],
    "INELIGIBLE: a row with a getter": [[0, 2], [4, 4, 5, 5, 0], 1],
    "INELIGIBLE: a row whose name is inherited": [[1, 2], [4, 2, 2, 2, 0], 1],
    "INELIGIBLE: a row with an own __proto__, as JSON.parse makes it": [[1], [3, 4, 4, 4, 0], 1],
    "INELIGIBLE: a row whose name is not enumerable": [[1, 2], [4, 2, 2, 2, 0], 1],
    "INELIGIBLE: a row with no prototype": [[1, 2], [4, 4, 5, 5, 0], 1],
    "CHOICES: a Choice column with no options": [[], [2, 4, 5, 5, 0], 3],
    "CHOICES: a MultiChoice column with no options": [[], [2, 4, 5, 5, 0], 3],
    "CHOICES: a Choice column with options, its labels and values": [[], [2, 4, 7, 2, 0], 3],
    "CHOICES: a global choice": [[], [2, 4, 6, 2, 0], 2],
    "CHOICES: localized and ambiguous labels": [[], [2, 4, 6, 2, 0], 2],
    "CHOICES: a MultiChoice comma list, its last row not a label": [[], [2, 4, 5, 5, 0], 3],
    "CHOICES: columns that show a Choice column to the option index alone": [[], [2, 4, 6, 2, 0], 2],
    "CHOICES: a resolver that fails once, then is made": [[], [2, 2, 2, 2, 0], 2],
    "FILLED: empty, absent and nonfinite values fill no key": [[0, 1, 2, 3, 4, 5], [8, 7, 8, 8, 0], 0],
    "FILLED: 1 and '1' are not one value exactly": [[0, 1], [4, 5, 6, 4, 0], 0],
    "FILLED: 0 and -0 are one value": [[0, 1], [4, 4, 6, 2, 0], 0],
    "FILLED: false is a value": [[0, 1], [4, 4, 6, 2, 0], 0],
    "FILLED: 1 and '1' as names are one text": [[0, 1], [4, 4, 4, 3, 1], 0],
    "FILLED: a BigInt in a declared key, the rows named": [[0, 1], [4, 4, 5, 2, 0], 0],
    "FILLED: a BigInt in a declared key, the rows not named": [[0, 1], [4, 3, 3, 2, 0], 0],
    "FILLED: a BigInt in a column no key holds": [[0, 1], [4, 4, 4, 4, 0], 0],
    "PRIORITY: no key: the name written in another case": [[0, 1], [4, 2, 2, 2, 0], 0],
    "PRIORITY: the chosen key repeated exactly, the rows not named": [[0, 1], [4, 3, 4, 2, 0], 0],
    "PRIORITY: an exact repeat behind an earlier folded pair": [[0, 1, 2, 3], [6, 3, 6, 2, 0], 0],
    "PRIORITY: an exact repeat in the chosen key, the names a folded pair": [[0, 1, 2], [5, 3, 5, 2, 0], 0],
    "PRIORITY: the same text ahead of mixed types": [[0, 1, 2], [5, 4, 5, 4, 1], 0],
    "PRIORITY: the chosen key's folded pair, the names of mixed types": [[0, 1], [4, 4, 4, 4, 0], 0],
    "PRIORITY: the chosen key's folded pair, a key over several columns not filled": [[0, 1], [4, 4, 4, 4, 0], 0],
    "PRIORITY: a whole-key repeat": [[0, 1], [4, 4, 4, 4, 0], 0],
    "PRIORITY: a whole key whose values hold its delimiters": [[0, 1, 2, 3], [6, 4, 6, 6, 0], 0],
    "PRIORITY: several keys, the repeat in the last row": [[0, 1, 2], [5, 4, 8, 2, 0], 0],
    "PRIORITY: a key on a lookup the rows bind to one parent": [[0, 1], [4, 4, 4, 4, 0], 0],
    "PRIORITY: a key on the status code the rows' status reason writes": [[0, 1], [4, 4, 4, 4, 0], 0],
    "PRIORITY: a key on a lookup to the table itself": [[0, 1, 2], [5, 4, 5, 5, 0], 0],
    "FILLED: a BigInt in a declared key, one row, named": [[0], [3, 4, 4, 2, 0], 0],
    "FILLED: a BigInt in a declared key, one row, not named": [[0], [3, 3, 3, 2, 0], 0],
    "FILLED: a BigInt in one named row, no key declared": [[0], [3, 4, 3, 3, 0], 0],
    "PRIORITY: no key the rows fill, and an exact repeat in a declared key": [[0, 1], [4, 3, 4, 2, 0], 0],
    "PRIORITY: an exact repeat in another key ahead of the chosen key's folded pair": [[0, 1, 2], [5, 4, 8, 2, 0], 0],
    "PRIORITY: the same text ahead of mixed types in the chosen key": [[0, 1, 2], [5, 4, 5, 4, 1], 0],
    "PRIORITY: another key's folded pair ahead of mixed types in the chosen key": [[0, 1], [4, 6, 6, 5, 1], 0],
    "PRIORITY: another key's folded pair ahead of a whole-key repeat": [[0, 1], [4, 6, 6, 6, 0], 0],
    "PRIORITY: a whole-key repeat over the name, no other key folded": [[0, 1], [4, 6, 6, 6, 0], 0],
    "PRIORITY: two rows each the parent of the other": [[0, 1], [4, 4, 4, 4, 0], 0],
  };

  test('each case does exactly its indexed work on the stock boundary: the rows kept and the passes made by index', () => {
    const rows = Object.entries(guarded()).filter(([k]) => k !== 'twice');
    assert.equal(rows.length, Object.keys(WORK).length);
    assert.deepEqual(
      rows.map(([k, r]) => [k, r.kept, FAST.map((n) => r.fast[n]), r.shells]),
      rows.map(([k]) => [k, ...WORK[k]]),
      'guardCasesIndexedWorkExact',
    );
  });

  test('the ASCII shortcut folds every value as the collation fold does, coercing it the same number of times', () => {
    const { dashboardNameKey } = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'app-spec.js'));
    const Module = require('node:module');
    const dir = path.join(PLUGIN_ROOT, 'engine', 'contract');
    const file = path.join(dir, 'sample-row-key.fold.js');
    const m = new Module(file, module);
    m.filename = file;
    m.paths = Module._nodeModulePaths(dir);
    m._compile(`${fs.readFileSync(path.join(dir, 'sample-row-key.js'), 'utf8')}\nmodule.exports.foldOf = typeof indexedFoldKey === 'function' ? indexedFoldKey : (v, k) => k(String(v));\n`, file);
    const fold = m.exports.foldOf;
    const outcome = (f) => { try { return ['=', f()]; } catch (e) { return ['threw', e && e.constructor && e.constructor.name, e && e.message]; } };
    const wrong = [];
    let compared = 0;
    const check = (v, what) => {
      compared += 1;
      const calls = [[], []];
      const [a, b] = [0, 1].map((i) => outcome(() => {
        const value = typeof v === 'function' ? v(calls[i]) : v;
        return i === 0 ? fold(value, dashboardNameKey) : dashboardNameKey(String(value));
      }));
      if (JSON.stringify([a, calls[0]]) !== JSON.stringify([b, calls[1]])) wrong.push([what, a, b, calls]);
    };
    for (let u = 0; u < 0x10000; u += 1) {
      const ch = String.fromCharCode(u);
      check(ch, `U+${u.toString(16)}`);
      check(`Ab${ch}  `, `Ab U+${u.toString(16)} and two spaces`);
      check(` ${ch}z`, `space U+${u.toString(16)} z`);
      check(`${ch}\u0301`, `U+${u.toString(16)} and an acute accent`);
    }
    for (const s of ['', ' ', '   ', 'ABC   ', ' Abc', 'Abc\t', 'Abc\u00a0', 'Abc \t ', 'a b  c  ', 'Caf\u00e9', 'Cafe\u0301', '\u30ab\u30bf', '\u304b\u3099', '\u0439', '\u0438\u0306', '\u00df', '\ufb01', 'STRASSE', '\ud83d\ude00', '\ud83d', '\ude00', 'A\ud83d ', 'A\u0300 ', '\u212a', '\u0130', 'i\u0307']) check(s, JSON.stringify(s));
    for (const v of [0, -0, 1.5, 1e21, -1e-7, NaN, Infinity, true, false, null, undefined, 10n, Symbol('x')]) check(v, `${typeof v} ${String(v)}`);
    check((calls) => ({ toString() { calls.push('toString'); return 'Abc '; } }), 'an object whose toString is counted');
    check((calls) => ({ toString() { calls.push('toString'); return '\u00c9t\u00e9'; } }), 'an object whose toString answers accents');
    check((calls) => ({ toString() { calls.push('toString'); throw new RangeError('no text'); } }), 'an object whose toString throws');
    check((calls) => ({ [Symbol.toPrimitive](hint) { calls.push(hint); return 'ABC'; } }), 'an object converted by its hint');
    check((calls) => new String(calls.length ? 'x' : 'Abc  '), 'a String object');
    assert.deepEqual(wrong.slice(0, 5), [], `foldCodeUnitsAndCoercionsEqual (${wrong.length} of ${compared} differ)`);
  });
}

// Last, once every constant above is set: the probe in a preloaded child, the tests otherwise.
if (process.env.SAMPLE_KEY_PASS_OUT) module.exports = installProbe();
else defineTests();
