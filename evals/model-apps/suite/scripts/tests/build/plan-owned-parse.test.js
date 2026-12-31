'use strict'; // @test area=build layer=entry kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The build command line's ordinary offline plan (`--env V --spec V --no-live-plan`, with at most one `--workspace V` and one
// `--non-interactive`, in any order) reads and parses its spec file in scripts/host/engine-node-core.js, and hands the engine that
// parse once, as it is: the engine freezes it in the bounded walk it makes of every input, and the stock plan reads it there. So a
// large spec is held once rather than copied whole for the encoding and again for the plan. Only the build command’s own dry run
// uses stock validation. Other callers receive writable copies and the general validator. The command keeps its output, exit
// status, file reads and refusals.
//
// This file is also its own probe. Preloaded into a child (PLAN_OWNED_PARSE_OUT set), it rewrites the engine's copy walk
// (engine/support/clone.js) and the snapshot (engine/snapshot.js) as they load, to count the values each walk visits and the
// objects it makes, wraps the exports the command line and the engine take from the modules it watches, and writes what it saw as
// JSON when the process exits. Nothing the command does is replaced: each wrapper calls the export it wraps, with what it was handed.
const fs = require('node:fs');
const path = require('node:path');

if (process.env.PLAN_OWNED_PARSE_OUT) module.exports = installProbe();
else defineTests();

// ---- The probe -------------------------------------------------------------------------------------------------------------------
function installProbe() {
  const Module = require('node:module');
  const OUT = process.env.PLAN_OWNED_PARSE_OUT;
  const PLUGIN = path.resolve(process.env.PLAN_OWNED_PARSE_PLUGIN);
  const CLAIMS = process.env.PLAN_OWNED_PARSE_CLAIMS === '1';
  // Watch every step of the plan: what each step was handed and whether the spec was frozen whole when it was, the sources and the
  // earlier apply's snapshot it read, and every attempted write to a frozen object, a swallowed one included.
  const ISOLATION = process.env.PLAN_OWNED_PARSE_ISOLATION === '1';
  // Make the token's engine's first operation lookup fail once, then run the same host wrapper again with the request it was handed.
  const RETRY = process.env.PLAN_OWNED_PARSE_RETRY === '1';
  let failLookup = false;
  const at = (rel) => path.join(PLUGIN, ...rel.split('/'));
  const rec = {
    errors: [], rewritten: 0, minted: 0, parsed: 0, engines: [], snapshots: [], copies: [], plans: [], validate: { stock: 0, general: 0 },
    nodes: 0, adoptNodes: 0, shells: 0, envelopes: [], specIo: [], unfrozen: null, rootContainers: null, claims: null, scenario: null,
    steps: {}, reads: [], hashes: null, writes: [], sloppy: [], builds: 0, runner: [], factory: [], grants: [], extraArg: 0, runnerEntries: [],
  };
  const adopted = new Set();
  let root = null;
  let lastMade = null;
  let admitted = null;
  // The token main() minted, the engine-node-core.js exports as loaded, and the engine the factory made with a grant and the input that
  // grant was first asked with: what the claims below try again once the command's own run has settled.
  let mintedToken = null;
  let coreExports = null;
  let granted = null;
  let forgedExtra = null;
  globalThis.__planOwnedParse = {
    node(adopt) { rec.nodes += 1; if (adopt) rec.adoptNodes += 1; },
    frame(adopt, copy) { if (adopt) adopted.add(copy); else rec.shells += 1; },
    made(set) { lastMade = set; },
    extra() { rec.extraArg += 1; forgedExtra = Object.freeze({ entry: 'forged' }); return forgedExtra; },
    // The host wrapper the private runner composed (engine-node-core.js), run first with its operation lookup failing, then again,
    // the same wrapper, with the same request: what the grant answered on that second run.
    retried(host, request) {
      rec.retry = { failed: null, grants: null };
      failLookup = true;
      let first;
      try { first = host.run(request); } finally { failLookup = false; }
      return first.then((answer) => { rec.retry.failed = false; return answer; }, (error) => {
        rec.retry.failed = String(error && error.message);
        const asked = rec.grants.length;
        const again = host.run(request);
        const seen = () => { rec.retry.grants = rec.grants.slice(asked); };
        return again.then((answer) => { seen(); return answer; }, (e) => { seen(); throw e; });
      });
    },
  };

  // Each rewrite must find its site exactly once: a moved site fails the test reading the record instead of counting nothing.
  const REWRITES = new Map([
    [at('engine/support/clone.js'), [
      [/(const enter = \(item\) => \{\r?\n\s*nodes \+= 1;)/, '$1 globalThis.__planOwnedParse.node(adopt);'],
      [/stack\.push\(frame\);/, '$& globalThis.__planOwnedParse.frame(adopt, frame.copy);'],
    ]],
    [at('engine/snapshot.js'), [[/const made = new WeakSet\(\);/, '$& globalThis.__planOwnedParse.made(made);']]],
  ]);
  if (RETRY) {
    REWRITES.set(at('scripts/host/engine-node-core.js'), [[
      /return (composeNodeEngine\(\{ env: process\.env, files: buildFiles\(\) \}, null, null, plan\))\.run\(request\);/,
      'return globalThis.__planOwnedParse.retried($1, request);',
    ]]);
  }
  const ownSpec = (value) => {
    const d = value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, 'spec') : undefined;
    return d && 'value' in d ? d.value : undefined;
  };
  const handOffs = () => rec.copies.filter((c) => c.same).length;
  const tally = () => ({ stock: rec.validate.stock, general: rec.validate.general, handOffs: handOffs(), snapshots: rec.snapshots.length });
  const since = (t) => ({ stock: rec.validate.stock - t.stock, general: rec.validate.general - t.general, handOffs: handOffs() - t.handOffs, adoptedHandOffs: rec.snapshots.slice(t.snapshots).filter((s) => s.handOff).length });

  // Every object an answer holds, by identity, non-enumerable members and an error's cause included; accessors are not called.
  function walkAnswer(value) {
    const seen = new Set();
    const stack = [value];
    let hits = 0;
    while (stack.length) {
      const item = stack.pop();
      if (item === null || (typeof item !== 'object' && typeof item !== 'function') || seen.has(item)) continue;
      seen.add(item);
      if (adopted.has(item)) hits += 1;
      for (const key of Reflect.ownKeys(item)) {
        const d = Object.getOwnPropertyDescriptor(item, key);
        if (d && 'value' in d) stack.push(d.value);
      }
    }
    return { objects: seen.size, hits };
  }

  // What settled the run, with every object it holds: an answer (its refusal or error, and whether an error's cause is a hidden
  // member), or a rejection.
  function settlement(value, rejected) {
    const own = (v, key) => { const d = v !== null && typeof v === 'object' ? Object.getOwnPropertyDescriptor(v, key) : undefined; return d && 'value' in d ? d.value : undefined; };
    const error = own(value, 'error');
    const cause = error !== null && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'cause') : undefined;
    return {
      ...walkAnswer(value), ...(rejected ? { rejected: true } : {}), ok: own(value, 'ok'), code: own(error, 'code') ?? null,
      resultOk: own(own(value, 'result'), 'ok') ?? null, cause: cause ? (cause.enumerable ? 'enumerable' : 'hidden') : 'none',
    };
  }

  // A run's promise, its settlement recorded; `after` runs once it has settled, before the caller sees it.
  function settle(promise, after) {
    return promise.then(async (envelope) => {
      rec.envelopes.push(ISOLATION ? settlement(envelope, false) : walkAnswer(envelope));
      if (after) await after();
      return envelope;
    }, (error) => {
      rec.envelopes.push(settlement(error, true));
      throw error;
    });
  }
  function tapEngine(engine, kind) {
    rec.engines.push({ kind, withEntry: false });
    return Object.freeze({ ...engine, run: (request, hooks) => settle(engine.run(request, hooks), null) });
  }

  // Objects and lists of the parsed spec not frozen now (none before the command line parsed it).
  const unfrozenNow = () => {
    let n = 0;
    const seen = new Set();
    const stack = [root];
    while (stack.length) {
      const v = stack.pop();
      if (v === null || typeof v !== 'object' || seen.has(v)) continue;
      seen.add(v);
      if (!Object.isFrozen(v)) n += 1;
      for (const k of Object.keys(v)) stack.push(v[k]);
    }
    return n;
  };
  // A step of the plan was called: whether it was handed the parsed spec (itself, or as a `spec` member) and how much of that spec was
  // not frozen at the time, at the worst of its calls.
  function step(name, args) {
    const s = rec.steps[name] || (rec.steps[name] = { calls: 0, handedRoot: false, unfrozen: null });
    s.calls += 1;
    if (root === null || typeof root !== 'object') return;
    if (args.some((a) => a === root || (a !== null && typeof a === 'object' && Object.getOwnPropertyDescriptor(a, 'spec')?.value === root))) s.handedRoot = true;
    s.unfrozen = Math.max(s.unfrozen ?? 0, unfrozenNow());
  }
  const stepped = (name, fn) => function steppedCall(...args) { step(name, args); return fn.apply(this, args); };
  // The plan's steps past its ports, by the module that exports each: the plan body, the writer's dry run and the checks it makes. The steps the
  // whole composition and the command line's offline one make over shared rules are watched where those rules are made (MADE, below).
  const STEPS = new Map([
    ['engine/build/plan-body.js', ['planBody']],
    ['engine/build/writer/call-inputs.js', ['createCallInputs']],
    ['engine/build/writer/plan.js', ['previewItemsForPlan']],
    ['engine/contract/configuration-artifacts.js', ['configurationPlanItems']],
    ['engine/contract/form-order.js', ['exactMainFormsRemovals']],
    ['scripts/host/content-hash.js', ['appSourceFileErrors']],
  ].map(([rel, names]) => [at(rel), names]));
  // The makers of shared steps: what each answers is one step, or an object of them ({ its member: the step's name here }).
  const MADE = new Map([
    ['engine/build/writer/common.js', { planForOver: 'planFor', navigationRulesOver: { checkNavigationInPlan: 'checkNavigationInPlan', checkEmbedsPhaseInPlan: 'checkEmbedsPhaseInPlan' } }],
    ['engine/build/writer/call-inputs.js', {
      buildEntryOver: { body: 'runSdkBuild' }, attemptOver: { startAttempt: 'startAttempt', dryRun: 'dryRun' },
      commandStatesOver: { commandStateModeOf: 'commandStateModeOf', planCommandStatesForDryRun: 'planCommandStatesForDryRun' },
    }],
  ].map(([rel, makers]) => [at(rel), makers]));
  function steppedMakers(filename, x) {
    const out = { ...x };
    for (const [maker, steps] of Object.entries(MADE.get(filename))) {
      if (typeof x[maker] !== 'function') { rec.errors.push(`${path.basename(filename)}: no ${maker}`); continue; }
      out[maker] = (...args) => {
        const made = x[maker](...args);
        if (typeof steps === 'string') return stepped(steps, made);
        const watched = { ...made };
        for (const [member, name] of Object.entries(steps)) {
          if (typeof made[member] === 'function') watched[member] = stepped(name, made[member]);
          else rec.errors.push(`${path.basename(filename)}: ${maker} made no ${member}`);
        }
        return Object.freeze(watched);
      };
    }
    return out;
  }
  // The plan's files port as the command line builds it (host/build-plan-ports.js), each member watched; the earlier apply's snapshot,
  // the sources the diff reads and the hashes it folds in are recorded as they are answered.
  function steppedPorts(ports) {
    const out = {};
    for (const [name, fn] of Object.entries(ports)) out[name] = stepped(`files.${name}`, fn);
    out.lastApplied = (dir) => {
      step('files.lastApplied', [dir]);
      const read = ports.lastApplied(dir);
      return () => { const prior = read(); rec.reads.push(`last-applied:${prior === undefined ? 'none' : 'read'}`); return prior; };
    };
    out.contentReaderFor = (dir) => {
      step('files.contentReaderFor', [dir]);
      const read = ports.contentReaderFor(dir);
      return (rel) => { const bytes = read(rel); rec.reads.push(`${rel}:${bytes === null || bytes === undefined ? 'none' : bytes.length}`); return bytes; };
    };
    out.annotateContentHashes = (spec, reader) => {
      step('files.annotateContentHashes', [spec]);
      const annotated = ports.annotateContentHashes(spec, reader);
      rec.hashes = [...(annotated.pages || []), ...(annotated.webResources || [])].map((p) => /^[0-9a-f]{64}$/.test(String(p.__contentSha)));
      return annotated;
    };
    out.openPlanHost = (env, options) => {
      step('files.openPlanHost', [env]);
      const host = ports.openPlanHost(env, options);
      return Object.freeze({ make: stepped('planHost.make', host.make) });
    };
    return Object.freeze(out);
  }
  if (ISOLATION) {
    // A write to a frozen object throws in strict code, and the throw is seen here even when a catch swallows it: the inspector pauses
    // this thread on every exception, synchronously, and the listener resumes it.
    const session = new (require('node:inspector').Session)();
    session.connect();
    const WRITE = /Cannot assign to read only property|object is not extensible|Cannot add property|Cannot delete property|Cannot redefine property|Cannot define property/;
    session.on('Debugger.paused', ({ params }) => {
      try {
        const text = params.reason === 'exception' && params.data && params.data.description ? params.data.description.split('\n')[0] : '';
        const frame = params.callFrames[0];
        if (WRITE.test(text)) rec.writes.push(`${text} (${frame ? `${path.basename(frame.url)}:${frame.location.lineNumber + 1}` : '?'})`);
      } finally {
        session.post('Debugger.resume');
      }
    });
    session.post('Debugger.enable');
    session.post('Debugger.setPauseOnExceptions', { state: 'all' });
  }

  // The token runs one request: once the command's own run has settled, the token again builds and composes nothing; a second run of
  // the engine the token's run composed, offered the very input its grant was first asked with, is an ordinary one; and an engine the
  // exported constructor makes, handed the token, is an ordinary one.
  async function replays(entry, request) {
    const { planFiles, planSpec } = require(path.join(SORTED_TESTS_DIR, '..', '..', 'engine', 'tests', 'helpers', 'plan-files.js'));
    const input = () => ({ spec: { ...planSpec(), schemaVersion: 2 }, env: 'https://contoso.crm.dynamics.com', workspaceDir: path.join(process.cwd(), 'replay'), options: { livePlan: false, nonInteractive: true } });
    const builds = rec.builds;
    const factories = rec.factory.length;
    // What the call did is recorded, a throw included, so a token that runs again fails the named assertion, not this probe.
    let again = null;
    let threw = null;
    try { again = coreExports.runStockBuildCliPlanInternal(entry, { op: 'app.plan', input: { ...request.input } }); } catch (error) { threw = String(error && error.message); }
    rec.claims.replay = { ran: again !== null, threw, builds: rec.builds - builds, engines: rec.factory.length - factories };
    if (again !== null) again.catch(() => {});
    let t = tally();
    await granted.engine.run({ op: 'app.plan', input: granted.offered });
    rec.claims.secondRun = since(t);
    t = tally();
    await wrappedCore.createStockBuildCliPlanEngineInternal({ env: {}, files: planFiles({ build: () => ({ ok: true }) }) }, entry).run({ op: 'app.plan', input: input() });
    rec.claims.secondEngine = since(t);
  }
  let wrappedCore = null;

  // The command's main module itself. This probe is preloaded, and a preloaded module's `require.main` was fixed before any main
  // module existed (it is undefined), so a claim made with it would be refused for the wrong entry, not by the check it tries.
  const buildMain = () => require.cache[at('scripts/build-model-app.js')];

  function wrapExports(filename, x) {
    if (filename === at('scripts/host/engine-node-core.js')) {
      coreExports = x;
      const out = { ...x };
      wrappedCore = out;
      if (x.ownPlanEntry) {
        out.ownPlanEntry = (...args) => {
          // With the claims, main()'s own claim is first made without its builder, and with one that cannot be called: both refused,
          // and neither spends the one mint.
          if (CLAIMS && rec.claims && rec.claims.noBuilder === undefined) rec.claims.noBuilder = [x.ownPlanEntry(args[0], args[1]) !== null, x.ownPlanEntry(args[0], args[1], {}) !== null];
          const token = x.ownPlanEntry(...args);
          if (token) { rec.minted += 1; mintedToken = token; }
          return token;
        };
      }
      if (x.readOwnedPlanSpec) {
        out.readOwnedPlanSpec = (token) => {
          const read = x.readOwnedPlanSpec(token);
          if (read) { rec.parsed += 1; root = read.value; }
          // Still before main() first awaits: a second mint, and a second read with the same token, are refused.
          if (CLAIMS) rec.claims.second = [x.ownPlanEntry(buildMain(), process.argv.slice(2), () => ({})) !== null, x.readOwnedPlanSpec(token) !== null];
          return read;
        };
      }
      // The private runner: whether it ran, and how many files ports it built (build-plan-ports.js planPortsOver) and engines the
      // factory made, while it was called.
      if (x.runStockBuildCliPlanInternal) {
        out.runStockBuildCliPlanInternal = (entry, request) => {
          const builds = rec.builds;
          const factories = rec.factory.length;
          rec.runnerEntries.push(entry === mintedToken && entry !== null ? 'minted' : entry === forgedExtra && entry !== null ? 'extra' : 'other');
          const ran = x.runStockBuildCliPlanInternal(entry, request);
          rec.runner.push({ ran: ran !== null, builds: rec.builds - builds, engines: rec.factory.length - factories });
          if (ran === null) return ran;
          rec.engines.push({ kind: 'private-runner', withEntry: true });
          return settle(ran, CLAIMS ? () => replays(entry, request) : null);
        };
      }
      out.createStockBuildCliPlanEngineInternal = (...args) => tapEngine(x.createStockBuildCliPlanEngineInternal(...args), 'stock-constructor');
      out.createNodeEngine = (...args) => tapEngine(x.createNodeEngine(...args), 'node');
      if (CLAIMS && rec.claims === null) {
        // While build-model-app.js is still loading (it requires this module near its top): a claim with any module but the main
        // one, which is still evaluating, is refused; main() then mints its own token as ever.
        rec.claims = { early: [x.ownPlanEntry({}, process.argv.slice(2), () => ({})) !== null, x.ownPlanEntry(Object.create(buildMain()), process.argv.slice(2), () => ({})) !== null] };
        setImmediate(() => {
          // Once the main module has loaded: its own claim, and a fresh copy of the module's (its state reset), are refused.
          rec.claims.lateLoaded = buildMain().loaded;
          const late = [x.ownPlanEntry(buildMain(), process.argv.slice(2), () => ({})) !== null];
          const file = at('scripts/host/engine-node-core.js');
          const cached = require.cache[file];
          delete require.cache[file];
          try { late.push(require(file).ownPlanEntry(buildMain(), process.argv.slice(2), () => ({})) !== null); } finally { require.cache[file] = cached; }
          rec.claims.late = late;
        });
      }
      return out;
    }
    if (filename === at('engine/snapshot.js')) {
      return {
        ...x,
        snapshot(value, limits, adopt, handOff) {
          const n0 = rec.adoptNodes;
          const s0 = rec.shells;
          const offered = ownSpec(value);
          // A node limit the test lowers, to reach the walk's own refusal through the real command line: the local profile's limit is
          // more than a spec file this test could write.
          const lowered = process.env.PLAN_OWNED_PARSE_INPUT_NODES;
          const r = x.snapshot(value, lowered ? { ...limits, inputNodes: Number(lowered) } : limits, adopt, handOff);
          const entry = { adopt: adopt === true, handOff: handOff === true, refusal: r.refusal ? r.refusal.code : null, adoptNodes: rec.adoptNodes - n0, shells: rec.shells - s0 };
          if (!r.refusal) {
            const spec = ownSpec(r.value);
            Object.assign(entry, { encodedIsRoot: root !== null && offered === root, admittedIsRoot: root !== null && spec === root, inMade: lastMade ? [lastMade.has(r.value), spec !== null && typeof spec === 'object' && lastMade.has(spec)] : null });
            admitted = spec;
          }
          rec.snapshots.push(entry);
          if (!r.copy) return r;
          const copy = (part) => {
            const s1 = rec.shells;
            const made = r.copy(part);
            if (part !== null && typeof part === 'object' && part === admitted) rec.copies.push({ same: made === part, shells: rec.shells - s1 });
            return made;
          };
          copy.owned = r.copy.owned;
          return { ...r, copy: Object.freeze(copy) };
        },
      };
    }
    if (filename === at('engine/build/plan-run.js')) {
      return {
        ...x,
        runPlanCommand(input, host) {
          const { spec, opts } = input;
          rec.plans.push({ specIsRoot: root !== null && spec === root, specIsAdmitted: spec === admitted, frozen: Object.isFrozen(spec), opts: shapeOf(opts) });
          if (process.env.PLAN_OWNED_PARSE_LEAK !== '1') return x.runPlanCommand(input, host);
          // A plan whose answer holds a piece of the spec it ran on, as an operation reading its spec as it is may: the caller must
          // be handed its own copy of that piece, not the adopted (frozen) one.
          return Promise.resolve(x.runPlanCommand(input, host)).then((answer) => {
            const piece = Object.values(spec).find((v) => v !== null && typeof v === 'object');
            rec.leak = { placed: adopted.has(piece), answerObject: answer !== null && typeof answer === 'object' };
            if (rec.leak.answerObject) answer.leaked = piece;
            return answer;
          });
        },
      };
    }
    if (filename === at('engine/create-with-profile.js')) {
      // Every engine the factory makes, and whether it was handed a plan grant of its own (an own data function); each answer that
      // grant gives is recorded. Under PLAN_OWNED_PARSE_FORGE the grant is asked first with a copy of the input it was bound to (a
      // foreign input), then with its own, then again: the copy is refused and spends it, so the command's own asking is refused too
      // and its run is an ordinary one.
      return {
        ...x,
        createEngineWithProfile(ports, profile, options, internal) {
          const own = internal !== null && typeof internal === 'object' ? Object.getOwnPropertyDescriptor(internal, 'stockBuildCliPlan') : undefined;
          const grant = own && typeof own.value === 'function' ? own.value : null;
          rec.factory.push({ grant: grant !== null });
          if (grant === null) return x.createEngineWithProfile(ports, profile, options, internal);
          const forge = process.env.PLAN_OWNED_PARSE_FORGE === '1';
          const made = { engine: null, offered: undefined };
          const asked = (offered) => {
            if (made.offered === undefined) made.offered = offered;
            if (forge) rec.forged = [grant({ ...offered }), grant(offered), grant(offered)];
            const answer = forge ? rec.forged[1] : grant(offered);
            rec.grants.push(answer);
            return answer;
          };
          made.engine = x.createEngineWithProfile(ports, profile, options, { ...internal, stockBuildCliPlan: asked });
          if (granted === null) granted = made;
          return made.engine;
        },
      };
    }
    if (filename === at('scripts/host/build-plan-ports.js')) {
      // The command line's files ports, counted as they are built. With the claims, the token is tried again from inside its own
      // run's construction of them (re-entry): it builds and composes nothing.
      const counted = (...args) => {
        if (CLAIMS && mintedToken !== null && rec.claims && rec.claims.reentry === undefined && typeof coreExports.runStockBuildCliPlanInternal === 'function') {
          rec.claims.reentry = null;
          const builds = rec.builds;
          const factories = rec.factory.length;
          let ran = null;
          let threw = null;
          try { ran = coreExports.runStockBuildCliPlanInternal(mintedToken, { op: 'app.plan', input: {} }); } catch (error) { threw = String(error && error.message); }
          rec.claims.reentry = { ran: ran !== null, threw, builds: rec.builds - builds, engines: rec.factory.length - factories };
          if (ran !== null) ran.catch(() => {});
        }
        rec.builds += 1;
        const ports = x.planPortsOver(...args);
        return ISOLATION ? steppedPorts(ports) : ports;
      };
      return { ...x, planPortsOver: counted };
    }
    if (filename === at('engine/contract/app-spec.js')) {
      return {
        ...x,
        validateAppSpec(...args) { rec.validate.general += 1; if (ISOLATION) step('validate', args); return x.validateAppSpec(...args); },
        validateStockBuildCliPlanCopyInternal(...args) { rec.validate.stock += 1; if (ISOLATION) step('validate', args); return x.validateStockBuildCliPlanCopyInternal(...args); },
      };
    }
    if (RETRY && filename === at('engine/operations/registry.js')) {
      return {
        ...x,
        findOperation(...args) {
          if (failLookup) { failLookup = false; throw new Error('the operation lookup failed once'); }
          return x.findOperation(...args);
        },
      };
    }
    if (ISOLATION && (STEPS.has(filename) || MADE.has(filename))) {
      const out = MADE.has(filename) ? steppedMakers(filename, x) : { ...x };
      for (const name of STEPS.get(filename) || []) {
        if (typeof x[name] === 'function') out[name] = stepped(name, x[name]);
        else rec.errors.push(`${path.basename(filename)}: no ${name}`);
      }
      return out;
    }
    return x;
  }

  const compile = Module.prototype._compile;
  // Strict code throws on a write to a frozen object, which the inspector then sees; sloppy code ignores the write silently.
  const STRICT = /^(#!.*\r?\n)?(\s|\/\/.*(\r?\n|$)|\/\*[\s\S]*?\*\/)*(['"])use strict\4/;
  Module.prototype._compile = function compileProbed(content, filename) {
    if (ISOLATION && filename.startsWith(PLUGIN + path.sep) && !STRICT.test(content)) rec.sloppy.push(path.relative(PLUGIN, filename).split(path.sep).join('/'));
    let source = content;
    for (const [pattern, to] of REWRITES.get(filename) || []) {
      const found = source.match(new RegExp(pattern.source, 'g'));
      if (!found || found.length !== 1) rec.errors.push(`${path.basename(filename)}: ${pattern} found ${found ? found.length : 0} times`);
      else { source = source.replace(pattern, to); rec.rewritten += 1; }
    }
    if (filename === at('scripts/build-model-app.js')) {
      // The dry run calls its bound runner with one argument more than main() passes: a forged token, which must never reach the runner.
      const call = 'return planThroughEngine(command, opts).then(finishBuild);';
      if (source.split(call).length !== 2) rec.errors.push(`build-model-app.js: the bound runner's call found ${source.split(call).length - 1} times`);
      else source = source.replace(call, () => 'return planThroughEngine(command, opts, globalThis.__planOwnedParse.extra()).then(finishBuild);');
    }
    const result = compile.call(this, source, filename);
    if (this.exports && typeof this.exports === 'object') this.exports = wrapExports(filename, this.exports);
    return result;
  };

  // Every touch of the spec file (app-spec.json unless the test names another): the plan reads its spec once, with no stat or open
  // of its own beside that read.
  const SPEC_NAME = process.env.PLAN_OWNED_PARSE_SPEC_NAME || 'app-spec.json';
  for (const name of ['readFileSync', 'openSync', 'statSync', 'lstatSync', 'existsSync', 'accessSync', 'readdirSync', 'createReadStream']) {
    const real = fs[name];
    fs[name] = function probedIo(file, ...rest) {
      if (typeof file === 'string' && path.basename(file) === SPEC_NAME) rec.specIo.push(name);
      return real.call(this, file, ...rest);
    };
  }

  process.on('exit', () => {
    if (root !== null && typeof root === 'object') {
      let containers = 0;
      let unfrozen = 0;
      const stack = [root];
      while (stack.length) {
        const item = stack.pop();
        if (item === null || typeof item !== 'object') continue;
        containers += 1;
        if (!Object.isFrozen(item)) unfrozen += 1;
        for (const key of Object.keys(item)) stack.push(item[key]);
      }
      Object.assign(rec, { unfrozen, rootContainers: containers });
    }
    fs.writeFileSync(OUT, JSON.stringify(rec));
  });

  return { scenario: (name) => runScenario(name, tally, since, () => ({ builds: rec.builds, engines: rec.factory.length })).then((r) => { rec.scenario = r; }, (e) => { rec.scenario = { error: String(e && e.stack) }; }) };
}

function shapeOf(opts) {
  if (opts === null || typeof opts !== 'object') return typeof opts;
  const shape = {};
  for (const key of Object.keys(opts).sort()) {
    const v = opts[key];
    shape[key] = v === undefined ? 'undefined' : v instanceof Set ? `Set:${[...v].join(',')}` : v instanceof Map ? `Map:${[...v.keys()].join(',')}` : Array.isArray(v) ? `array:${v.length}` : v === null || typeof v !== 'object' ? `${typeof v}:${String(v).split(process.cwd()).join('<dir>')}` : 'object';
  }
  return shape;
}

// ---- Scenarios run in a probed child -------------------------------------------------------------------------------------------
async function runScenario(name, tally, since, made) {
  const PLUGIN = path.resolve(process.env.PLAN_OWNED_PARSE_PLUGIN);
  const DIR = process.env.PLAN_OWNED_PARSE_DIR;
  const ENV = 'https://contoso.crm.dynamics.com';
  const helpers = path.join(SORTED_TESTS_DIR, '..', '..', 'engine', 'tests', 'helpers');
  const core = require(path.join(PLUGIN, 'scripts', 'host', 'engine-node-core.js'));
  const { planFiles, planSpec } = require(path.join(helpers, 'plan-files.js'));
  const { SERVICES } = require(path.join(helpers, 'node-url-facts.js'));
  const publicEngine = (files) => require(path.join(PLUGIN, 'engine', 'index.js')).createEngine({ files }, { profile: 'local', capabilities: ['files'], services: SERVICES, diagnostics: 'full' });
  const { planPortsOver, hostCaptures } = require(path.join(PLUGIN, 'scripts', 'host', 'build-plan-ports.js'));
  // The command line's own port construction (host/build-plan-ports.js), but for the plan host, which is the memory one.
  const stockLooking = () => ({ ...planPortsOver(hostCaptures, () => {}), openPlanHost: planFiles({ build: () => ({ ok: true }) }).openPlanHost, appSourceFileErrors: () => [] });
  const inherit = (value) => (value !== undefined ? Object.defineProperty(Object.prototype, 'stockBuildCliPlan', { value, configurable: true, writable: true }) : delete Object.prototype.stockBuildCliPlan);
  // Plan grants a caller hands in: each counts its askings (an accessor its readings) in `asked`, and answers what it is made with.
  const asked = { n: 0 };
  const callable = (answer) => function plantedGrant() { asked.n += 1; return answer; };
  const factory = require(path.join(PLUGIN, 'engine', 'create-with-profile.js'));
  const profiles = require(path.join(PLUGIN, 'engine', 'profiles', 'index.js'));
  const { openCommandLineReading } = require(path.join(PLUGIN, 'scripts', 'host', 'command-line-redaction.js'));
  // A set the caller says holds the inputs it made: every input a run here is handed is added to it first.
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
    'the exported constructor, given a token-shaped object': (files) => core.createStockBuildCliPlanEngineInternal({ env: {}, files }, Object.freeze(Object.create(null))),
    'the exported constructor, given a token-shaped object, a callable and the set': (files) => core.createStockBuildCliPlanEngineInternal({ env: {}, files }, Object.freeze(Object.create(null)), callable('owned'), OWNED),
    'the public engine': (files) => publicEngine(files),
    'the engine factory, given a stockBuildCliPlan Boolean': direct(() => ({ stockBuildCliPlan: true })),
    'the engine factory, given a callable stockBuildCliPlan alone': direct(() => ({ stockBuildCliPlan: callable('stock') })),
    'the engine factory, given a callable stockBuildCliPlan alone and the set of its inputs': direct(() => ({ stockBuildCliPlan: callable('owned') }), 'local', { ownedInputs: OWNED }),
    "the command line's composition, a grant answering 'unlisted'": direct(trusted(callable('unlisted'))),
    "the command line's composition, a grant answering true": direct(trusted(callable(true))),
    "the command line's composition, a grant answering an object": direct(trusted(callable({ grant: 'owned' }))),
    "the command line's composition, a grant answering null": direct(trusted(callable(null))),
    "the command line's composition, an inherited grant": direct(() => Object.assign(Object.create({ stockBuildCliPlan: callable('owned') }), { redaction: openCommandLineReading })),
    "the command line's composition, an accessor grant": direct(() => Object.defineProperty({ redaction: openCommandLineReading }, 'stockBuildCliPlan', { enumerable: true, get() { asked.n += 1; return callable('owned'); } })),
    'the hosting engine': (files) => require(path.join(PLUGIN, 'engine', 'index.js')).createEngine({ files }, { profile: 'hosting', capabilities: ['files'], services: SERVICES }),
    "the hosting engine, the command line's composition granting 'owned'": direct(trusted(callable('owned')), 'hosting'),
  };
  // How often a planted grant may be asked: only the command line's own composition asks its own data function, under the local profile.
  const ASKED = (engineName) => (/^the command line's composition, a grant answering/.test(engineName) ? 1 : 0);
  const hostingEngine = (engineName) => engineName.startsWith('the hosting engine');
  const inheritedValue = (engineName) => (engineName.includes('inherited callable') ? callable('stock') : engineName.includes('inherited') ? true : undefined);
  const out = {};
  if (name === 'constructor') {
    // An ordinary spec with an ordinary sample row, over the caller's own ports: the plain memory ones and the command line's.
    for (const [ports, base] of [['memory ports', () => planFiles({ build: () => ({ ok: true, dryRun: true }) })], ['stock-looking ports', stockLooking]]) {
      for (const [engineName, make] of Object.entries(ENGINES)) {
        const runs = engineName === 'the exported constructor' ? 2 : 1;
        const files0 = base();
        const seen = { calls: 0, delegateWritable: null, delegateIsCaller: null };
        let caller;
        const files = {
          ...files0,
          assertConfigurationCreatesClear: (dir, facts) => {
            seen.calls += 1;
            seen.delegateIsCaller = facts.spec === caller;
            try { facts.spec.app.name = 'Written by the port'; seen.delegateWritable = facts.spec.app.name === 'Written by the port'; } catch { seen.delegateWritable = false; }
            return files0.assertConfigurationCreatesClear(dir, facts);
          },
        };
        const inherited = inheritedValue(engineName);
        const results = [];
        try {
          if (inherited !== undefined) inherit(inherited);
          const asked0 = asked.n;
          const engine = make(files);
          for (let run = 0; run < runs; run += 1) {
            caller = { ...planSpec(), schemaVersion: 2, sampleData: { contoso_Task: [{ contoso_Name: 'A' }] } };
            const before = JSON.stringify(caller);
            const input = { spec: caller, env: ENV, workspaceDir: path.join(DIR, 'ws'), options: { livePlan: false, nonInteractive: true } };
            OWNED.add(input);
            const t = tally();
            const envelope = await engine.run({ op: 'app.plan', input });
            results.push({ ...since(t), ...seen, asked: asked.n - asked0, callerFrozen: Object.isFrozen(caller) || Object.isFrozen(caller.app), callerUnchanged: JSON.stringify(caller) === before, envelope: JSON.stringify(envelope) });
          }
        } finally {
          if (inherited !== undefined) inherit();
        }
        out[`${ports}, ${engineName}`] = results;
      }
    }
    out.asked = Object.fromEntries(Object.keys(ENGINES).map((k) => [k, ASKED(k)]));
  } else if (name === 'runner') {
    // The private runner handed anything but a token main() was minted: it answers null having read nothing of what it was handed -
    // not the request, not a proxy's traps - and built and composed nothing.
    const traps = { n: 0 };
    const trapAll = Object.fromEntries(['get', 'has', 'ownKeys', 'getOwnPropertyDescriptor', 'getPrototypeOf', 'apply', 'construct'].map((k) => [k, (...a) => { traps.n += 1; return Reflect[k](...a); }]));
    const FORGED = {
      'an object': {}, 'a frozen null-prototype object': Object.freeze(Object.create(null)), 'true': true, 'null': null, 'undefined': undefined,
      'a WeakSet': new WeakSet(), 'a function': () => ({}), 'a proxy': new Proxy({}, trapAll), 'a proxy of a function': new Proxy(() => ({}), trapAll),
    };
    for (const [label, entry] of Object.entries(FORGED)) {
      const reads = { n: 0 };
      const request = { get op() { reads.n += 1; return 'app.plan'; }, get input() { reads.n += 1; return { spec: { ...planSpec(), schemaVersion: 2 }, env: ENV, workspaceDir: path.join(DIR, 'ws'), options: { livePlan: false, nonInteractive: true } }; } };
      const t = tally();
      const made0 = made();
      const traps0 = traps.n;
      const ran = core.runStockBuildCliPlanInternal(entry, request);
      out[label] = { ran: ran !== null, requestReads: reads.n, traps: traps.n - traps0, builds: made().builds - made0.builds, engines: made().engines - made0.engines, ...since(t) };
    }
  } else if (name === 'receipt') {
    // The receipt port, handed the plan's spec before validation, gives row 1 a getter that renames the option 'Open' to 'New' as the
    // row is read: the general validator reads each row against the options as they are then, so only row 0 is reported.
    for (const [engineName, make] of Object.entries(ENGINES)) {
      const reads = [];
      const spec = planSpec();
      spec.schemaVersion = 2;
      spec.entities[0].columns = [{ schemaName: 'contoso_state', displayName: 'State', type: 'Choice', options: ['Open'] }];
      spec.sampleData = { contoso_Task: [null, { contoso_Name: 'A', contoso_state: 'Open' }, { contoso_Name: 'B', contoso_state: 'New' }] };
      const files = {
        ...planFiles({ build: () => ({ ok: true }) }),
        assertConfigurationCreatesClear: (dir, { spec: own }) => {
          Object.defineProperty(own.sampleData.contoso_Task[1], 'contoso_state', {
            enumerable: true, configurable: true, get() { reads.push(own.entities[0].columns[0].options[0]); own.entities[0].columns[0].options[0] = 'New'; return 'Open'; },
          });
        },
      };
      const inherited = inheritedValue(engineName);
      const t = tally();
      let envelope;
      try {
        if (inherited !== undefined) inherit(inherited);
        const input = { spec, env: ENV, workspaceDir: path.join(DIR, 'ws'), options: { livePlan: false, nonInteractive: true } };
        OWNED.add(input);
        envelope = await make(files).run({ op: 'app.plan', input });
      } finally {
        if (inherited !== undefined) inherit();
      }
      out[engineName] = { ...since(t), reads, envelope: JSON.stringify(envelope) };
    }
  }
  return out;
}

// ---- The tests -----------------------------------------------------------------------------------------------------------------
function defineTests() {
  const test = require('node:test');
  const assert = require('node:assert/strict');
  const { spawnSync, spawn } = require('node:child_process');
  const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
  const { makeTempDir } = require('../helpers/temp-dirs.js');
  const { envWithOnlyOnPath } = require('../helpers/fake-pac.js');
  const { generate } = require('../helpers/memory-budget.js');
  const FAKE_PLATFORM = path.join(SORTED_TESTS_DIR, 'helpers', 'fake-power-platform-preload.js');

  const ENV = 'https://contoso.crm.dynamics.com';
  // By its real name: on macOS the temporary folder is reached through a link (/var is /private/var), and the probe names a run's folder by
  // the child's `process.cwd()`, which is the real one.
  const TMP = fs.realpathSync(makeTempDir('plan-owned-parse-'));
  // The plans a scenario's child ran, as the probe recorded them, kept beside the scenario's results.
  const PLANS = Symbol('plans');
  const PROBE = `--require "${__filename.replace(/\\/g, '/')}"`;
  const withProbe = (out, extra = {}) => ({
    NODE_OPTIONS: [process.env.NODE_OPTIONS, PROBE].filter(Boolean).join(' '),
    PLAN_OWNED_PARSE_OUT: out, PLAN_OWNED_PARSE_PLUGIN: PLUGIN_ROOT, ...extra,
  });
  const SPECS = {};
  const specText = (input) => {
    if (!SPECS[input]) {
      const dir = path.join(TMP, `input-${input}`);
      SPECS[input] = fs.readFileSync(generate(input, dir), 'utf8');
    }
    return SPECS[input];
  };
  // Containers in a parsed spec: what one whole copy of it makes.
  const containers = (value) => {
    let n = 0;
    const stack = [value];
    while (stack.length) {
      const v = stack.pop();
      if (v === null || typeof v !== 'object') continue;
      n += 1;
      for (const k of Object.keys(v)) stack.push(v[k]);
    }
    return n;
  };

  // A command line of the build script, run in a fresh folder holding the spec (`content`, or none), against the fake Power Platform
  // (helpers/fake-power-platform-preload.js) with no pac and no Azure CLI on PATH, as helpers/run-with-fakes.js runs one, but with
  // room for the wide spec's 30,000-line plan. In `args`, 'F' is the spec's absolute path, 'R' its name relative to the folder,
  // '@F' / '@R' the same with '@', 'D' the folder itself and 'W' a workspace in it; '--spec=…' / '--env=…' forms are written out.
  // What the run printed has the folder's path replaced by <dir>; `files` lists what the folder holds afterwards.
  let runs = 0;
  function prepareMain(args, { content, probe = true, extra = {}, name = 'app-spec.json', folder = false, setup } = {}) {
    runs += 1;
    const dir = path.join(TMP, `run-${runs}`, 'cwd');
    const side = path.join(TMP, `run-${runs}`, 'side');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(side, 'bin'), { recursive: true });
    // A temporary folder of the run's own: a workspace another run left in a shared one is reported by whichever run finds it.
    fs.mkdirSync(path.join(side, 'tmp'));
    fs.writeFileSync(path.join(side, 'platform.json'), '{}');
    if (content !== undefined) fs.writeFileSync(path.join(dir, name), content);
    // A folder under the spec's own name, for a spec path that names something that is not a file.
    if (folder) fs.mkdirSync(path.join(dir, name));
    // What else the run's folders hold before it starts: sources beside the spec, a workspace an earlier apply left.
    if (setup) setup({ dir, ws: path.join(dir, 'ws'), side });
    const out = path.join(side, 'probe.json');
    const log = path.join(side, 'platform-log.json');
    const swap = (a) => a.replace(/^(--spec=|--env=)?(@?)(F|R|D|W)$/, (m, pre = '', at, k) => `${pre}${at}${{ F: path.join(dir, name), R: name, D: dir, W: path.join(dir, 'ws') }[k]}`);
    const env = envWithOnlyOnPath(process.env, path.join(side, 'bin'), {
      FAKE_PLATFORM: path.join(side, 'platform.json'), FAKE_PLATFORM_LOG: log, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
      TEMP: path.join(side, 'tmp'), TMP: path.join(side, 'tmp'), TMPDIR: path.join(side, 'tmp'),
      ...(probe ? withProbe(out, extra) : {}),
    });
    const argv = ['--require', FAKE_PLATFORM, path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js'), ...args.map(swap)];
    return { dir, side, out, log, probe, argv, options: { env, cwd: dir } };
  }
  function runMain(args, options) {
    const run = prepareMain(args, options);
    const r = spawnSync(process.execPath, run.argv, { ...run.options, encoding: 'utf8', timeout: 300000, maxBuffer: 1 << 28 });
    assert.equal(r.error, undefined, String(r.error));
    return collectMain(run, r);
  }
  // The same command line launched without blocking this process, for a spec this process itself serves while the command reads it.
  // The child is killed if it has not finished within `ms`.
  function runMainAsync(args, options, ms) {
    const run = prepareMain(args, options);
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, run.argv, { ...run.options, stdio: ['ignore', 'pipe', 'pipe'] });
      const chunks = { stdout: [], stderr: [] };
      child.stdout.on('data', (c) => chunks.stdout.push(c));
      child.stderr.on('data', (c) => chunks.stderr.push(c));
      const timer = setTimeout(() => child.kill(), ms);
      child.on('error', (error) => { clearTimeout(timer); reject(error); });
      child.on('close', (status, signal) => {
        clearTimeout(timer);
        if (signal) { reject(new Error(`the command was stopped after ${ms} ms (${signal})`)); return; }
        resolve(collectMain(run, { status, stdout: Buffer.concat(chunks.stdout).toString('utf8'), stderr: Buffer.concat(chunks.stderr).toString('utf8') }));
      });
    });
  }
  function collectMain({ dir, side, out, log, probe }, r) {
    const seen = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : { requests: [], tokenReads: { dataverse: 0, powerApps: 0 } };
    const norm = (text) => [[dir, '<dir>'], [side, '<side>']].reduce((t, [d, as]) => [d, d.replace(/\\/g, '\\\\'), d.replace(/\\/g, '/')].reduce((u, v) => u.split(v).join(as), t), text);
    const rec = probe && fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null;
    if (probe) assert.ok(rec, `the probe wrote its record: ${r.status} ${r.stderr.slice(-400)}`);
    if (rec) assert.deepEqual(rec.errors, [], 'every probe site was found');
    const files = [];
    const list = (at, rel) => {
      for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
        const name = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) list(path.join(at, entry.name), name);
        else files.push(`${name}:${fs.statSync(path.join(at, entry.name)).size}`);
      }
    };
    list(dir, '');
    return { status: r.status, stdout: norm(r.stdout), stderr: norm(r.stderr), requests: seen.requests.length, tokenReads: seen.tokenReads, files: files.sort(), rec };
  }
  const handedOff = (rec) => rec.copies.filter((c) => c.same).length + rec.snapshots.filter((s) => s.handOff).length;

  // What the ordinary offline plan shows: one mint, one parse, one engine made with the token, one adoption that hands the parsed
  // root on, the stock plan run on that very object - frozen, recorded in the run's made-here set - and nothing of it in the answer.
  function assertOwned(rec, what) {
    assert.equal(rec.rewritten, 3, `${what}: every probe site was rewritten`);
    assert.equal(rec.minted, 1, `${what}: main() minted its token`);
    assert.equal(rec.parsed, 1, `${what}: the command line parsed the spec once`);
    assert.deepEqual(rec.engines, [{ kind: 'private-runner', withEntry: true }], `${what}: one engine, composed by the private runner with the token`);
    assert.deepEqual(rec.runner, [{ ran: true, builds: 1, engines: 1 }], `${what}: the runner built main()'s files ports once and composed one engine`);
    assert.deepEqual([rec.builds, rec.factory, rec.grants], [1, [{ grant: true }], ['owned']], `${what}: one grant, asked once, answered 'owned'`);
    assert.deepEqual([rec.extraArg, rec.runnerEntries], [1, ['minted']], `${what}: the bound runner, handed a forged token as one more argument, runs with the token main() minted`);
    assert.equal(rec.snapshots.length, 1, what);
    assert.deepEqual(rec.snapshots[0], { ...rec.snapshots[0], adopt: true, handOff: true, refusal: null, encodedIsRoot: true, admittedIsRoot: true, inMade: [true, true], shells: 0 }, `${what}: parsed root === encoded spec === admitted spec`);
    assert.deepEqual(rec.copies, [{ same: true, shells: 0 }], `${what}: the plan is handed the admitted spec, no copy made`);
    assert.deepEqual(rec.plans.map(({ opts, ...p }) => p), [{ specIsRoot: true, specIsAdmitted: true, frozen: true }], `${what}: the stock plan runs on the parsed root`);
    assert.deepEqual(rec.validate, { stock: 1, general: 0 }, `${what}: the stock validator`);
    assert.deepEqual(rec.envelopes.map((e) => e.hits), [0], `${what}: nothing adopted is in the answer`);
    assert.equal(rec.unfrozen, 0, `${what}: every object and list of the spec is frozen`);
    assert.deepEqual(rec.specIo, ['readFileSync'], `${what}: the spec file is read once, and nothing else is asked of it`);
  }
  // The full path: the command line's own engine all the same (stock validation), over a copy of the spec.
  function assertFull(rec, what, { stock = 1 } = {}) {
    assert.equal(rec.parsed, 0, `${what}: the command line did not parse the spec for the engine`);
    assert.equal(handedOff(rec), 0, `${what}: nothing handed on as it is`);
    if (rec.plans.length) {
      assert.equal(rec.rewritten, 3, `${what}: every probe site was rewritten`);
      assert.deepEqual(rec.plans.map(({ opts, ...p }) => p), [{ specIsRoot: false, specIsAdmitted: false, frozen: false }], `${what}: the plan runs on a copy of its own`);
      assert.equal(rec.validate.stock, stock, `${what}: stock validation`);
    }
  }

  const ELIGIBLE = [
    ['--env', ENV, '--spec', '@F', '--no-live-plan'],
    ['--no-live-plan', '--spec', 'F', '--env', ENV],
    ['--spec', '@R', '--workspace', 'W', '--env', ENV, '--no-live-plan', '--non-interactive'],
    ['--non-interactive', '--workspace', 'W', '--no-live-plan', '--env', ENV, '--spec', 'R'],
  ];
  // The same command line with `--spec=VALUE` uses the copied path and prints the same result.
  const control = (args) => {
    const i = args.indexOf('--spec');
    return [...args.slice(0, i), `--spec=${args[i + 1]}`, ...args.slice(i + 2)];
  };

  test('the ordinary offline plan hands the engine the spec it parsed, in any order, and prints what the full path prints', () => {
    for (const args of ELIGIBLE) {
      const what = args.join(' ');
      const owned = runMain(args, { content: specText('small') });
      const full = runMain(control(args), { content: specText('small') });
      assert.equal(owned.status, 0, `${what}: ${owned.stderr}`);
      assertOwned(owned.rec, what);
      assertFull(full.rec, `${what} (--spec=)`);
      assert.deepEqual([owned.status, owned.stdout, owned.stderr, owned.requests, owned.files], [full.status, full.stdout, full.stderr, 0, full.files], what);
      assert.deepEqual(owned.rec.plans[0].opts, full.rec.plans[0].opts, `${what}: the same options reach the plan`);
      assert.equal(owned.rec.plans[0].opts.apply, 'boolean:false', `${what}: a dry run's options`);
      assert.equal(owned.rec.plans[0].opts.authorizedDestructive, 'Set:', `${what}: the options' Set rebuilt as a Set`);
      assert.deepEqual(owned.rec.specIo, full.rec.specIo, `${what}: the spec file is touched as the full path touches it`);
    }
    const leaking = runMain(ELIGIBLE[0], { content: specText('small'), extra: { PLAN_OWNED_PARSE_LEAK: '1' } });
    assert.equal(leaking.status, 0, leaking.stderr);
    assert.deepEqual(leaking.rec.leak, { placed: true, answerObject: true }, 'the plan answered a piece of the adopted spec');
    assert.deepEqual(leaking.rec.envelopes.map((e) => e.hits), [0], 'a piece of the spec in the plan\'s answer reaches the caller as its own copy');
  });

  test('a large spec is walked once to adopt it and is never copied whole', () => {
    for (const [input, shells, nodes] of [['r220', 220017, 440071], ['wide', 30911, null]]) {
      const parsed = JSON.parse(specText(input));
      assert.equal(containers(parsed), shells, `${input}: the spec's objects and lists`);
      const args = ['--env', ENV, '--spec', '@F', '--workspace', 'W', '--no-live-plan'];
      const owned = runMain(args, { content: specText(input) });
      const full = runMain(control(args), { content: specText(input) });
      assertOwned(owned.rec, input);
      assertFull(full.rec, `${input} (--spec=)`);
      assert.equal(owned.rec.snapshots[0].adoptNodes, full.rec.snapshots[0].adoptNodes, `${input}: one visit per value, as the full path's adoption`);
      if (nodes !== null) assert.equal(owned.rec.snapshots[0].adoptNodes, nodes, `${input}: every value of the input visited once`);
      assert.equal(owned.rec.rootContainers, shells, input);
      assert.deepEqual(full.rec.copies, [{ same: false, shells }], `${input}: the full path copies the spec whole for the plan`);
      assert.equal(full.rec.shells - owned.rec.shells, shells, `${input}: that copy is the only difference in what the walks made`);
      assert.deepEqual([owned.status, owned.stdout, owned.stderr, owned.requests, owned.files], [full.status, full.stdout, full.stderr, 0, full.files], input);
      // Uninstrumented, too.
      const plain = runMain(args, { content: specText(input), probe: false });
      const plainFull = runMain(control(args), { content: specText(input), probe: false });
      assert.deepEqual([plain.status, plain.stdout, plain.stderr, plain.requests, plain.files], [plainFull.status, plainFull.stdout, plainFull.stderr, 0, plainFull.files], `${input} uninstrumented`);
      assert.deepEqual([plain.stdout, plain.stderr], [owned.stdout, owned.stderr], `${input}: the probe changes nothing printed`);
    }
  });

  test('every other command line reads and copies its spec as it did', () => {
    const OUTSIDE = [
      ['--env', ENV, '--env', ENV, '--spec', '@F', '--no-live-plan'],
      ['--env', ENV, '--spec', '@F', '--spec', '@F', '--no-live-plan'],
      ['--env', ENV, '--spec', '@F', '--no-live-plan', '--no-live-plan'],
      ['--env', ENV, '--spec', '@F', '--no-live-plan', '--workspace', 'W', '--workspace', 'W'],
      ['--env', ENV, '--spec', '@F', '--no-live-plan', '--non-interactive', '--non-interactive'],
      ['--env', ENV, '--spec', '@F', '--no-live-plan', 'extra'],
      ['--env', ENV, '--spec', '@F', '--no-live-plan', 'true'],
      [`--env=${ENV}`, '--spec', '@F', '--no-live-plan'],
      ['--env', ENV, '--spec', '@F'],
      ['--env', ENV, '--no-live-plan'],
      ['--spec', '@F', '--no-live-plan'],
      ['--env', ENV, '--spec', '@F', '--no-live-plan', '--bogus'],
      ['--env', ENV, '--spec', '@F', '--no-live-plan', '--changed-only'],
      ['--env', ENV, '--spec', '@F', '--no-live-plan', '--sample-data'],
      ['--env', ENV, '--spec', '@F', '--no-live-plan', '--only', 'data-model'],
      ['--env', ENV, '--spec', '@F', '--preview-push'],
      ['--env', ENV, '--spec', '@F', '--no-live-plan', '--apply'],
    ];
    for (const args of OUTSIDE) {
      const what = args.join(' ');
      const r = runMain(args, { content: specText('small') });
      assertFull(r.rec, what);
      assert.ok(r.rec.minted <= 1, what);
    }
    // The apply mints nothing for a plan.
    assert.equal(runMain(['--env', ENV, '--spec', '@F', '--apply'], { content: specText('small') }).rec.minted, 0);
  });

  test('a spec value or file that is not a plain version-2 spec is read as the full path reads it, with its own error', () => {
    const small = JSON.parse(specText('small'));
    const CASES = [
      ['a missing file', undefined, '@F'],
      ['malformed JSON', '{"schemaVersion": 2,', '@F'],
      ['an empty file', '', 'F'],
      ['a directory', specText('small'), '@D'],
      ['an inline object', specText('small'), '{"schemaVersion":2}'],
      ['an inline object after @', specText('small'), '@{"schemaVersion":2}'],
      ['an inline list', specText('small'), '[1]'],
      ['a list', '[]', '@F'],
      ['null', 'null', '@F'],
      ['a version given as text', JSON.stringify({ ...small, schemaVersion: '2' }), '@F'],
      ['a version-1 spec, which migrateAppSpec replaces', JSON.stringify({ ...small, schemaVersion: 1 }), '@F'],
      ['no version', JSON.stringify({ ...small, schemaVersion: undefined }), '@F'],
      ['a version taken from the prototype', `{"__proto__":{"schemaVersion":2},"solution":${JSON.stringify(small.solution)}}`, '@F'],
      // A value that looks like inline JSON is still a file name to main(), and here names a version-2 spec it plans from.
      ['a file whose name looks like an inline object', specText('small'), '{plan}.json', '{plan}.json'],
      ['a file whose name looks like an inline list, after @', specText('small'), '@[plan].json', '[plan].json'],
    ];
    for (const [what, content, value, name] of CASES) {
      const r = runMain(['--env', ENV, '--spec', value, '--no-live-plan'], { content, name });
      const full = runMain(['--env', ENV, `--spec=${value}`, '--no-live-plan'], { content, name });
      assert.equal(handedOff(r.rec), 0, `${what}: nothing handed on as it is`);
      assert.deepEqual([r.status, r.stdout, r.stderr, r.requests, r.files], [full.status, full.stdout, full.stderr, full.requests, full.files], what);
      assert.deepEqual(r.rec.specIo.length <= 1, true, `${what}: one read at most`);
      if (name !== undefined) assert.equal(r.status, 0, `${what}: planned from the file ${r.stderr.slice(-300)}`);
    }
  });

  test('the spec is read once, as the command has always read it, and only a parse that read succeeded is handed on', { timeout: 600000 }, async (t) => {
    const small = JSON.parse(specText('small'));
    // [what, the spec's content (undefined: none), its file name, whether the command line's own parse is handed on]. A file whose
    // name looks like inline JSON takes the copied path all the same (main() reads it as a file name; the grammar leaves it out).
    const CASES = [
      ['an ordinary spec', specText('small'), 'app-spec.json', true],
      ['a missing file', undefined, 'app-spec.json', false],
      ['malformed JSON', '{"schemaVersion": 2,', 'app-spec.json', false],
      ['an empty file', '', 'app-spec.json', false],
      ['a folder', 'folder', 'app-spec.json', false],
      ['a file whose name looks like an inline object', specText('small'), '{plan}.json', false],
      ['a spec with no version, which migrateAppSpec replaces', JSON.stringify({ ...small, schemaVersion: undefined }), 'app-spec.json', false],
      ['a version given as text', JSON.stringify({ ...small, schemaVersion: '2' }), 'app-spec.json', false],
      ['a version-1 spec, which migrateAppSpec replaces', JSON.stringify({ ...small, schemaVersion: 1 }), 'app-spec.json', false],
    ];
    for (const [what, content, name, handed] of CASES) {
      const options = { ...(content === 'folder' ? { folder: true } : { content }), name, extra: { PLAN_OWNED_PARSE_SPEC_NAME: name } };
      const value = name === 'app-spec.json' ? '@F' : name;
      const r = runMain(['--env', ENV, '--spec', value, '--no-live-plan'], options);
      const full = runMain(['--env', ENV, `--spec=${value}`, '--no-live-plan'], options);
      assert.equal(handedOff(r.rec), handed ? 2 : 0, `${what}: the command line's parse handed on ${handed ? 'once' : 'never'}`);
      assert.deepEqual(r.rec.specIo, ['readFileSync'], `${what}: one read of the spec, and nothing else asked of it`);
      assert.deepEqual(r.rec.specIo, full.rec.specIo, `${what}: the spec is touched as the copied path touches it`);
      assert.deepEqual([r.status, r.stdout, r.stderr, r.requests, r.files], [full.status, full.stdout, full.stderr, full.requests, full.files], what);
      if (handed) assertOwned(r.rec, what);
    }

    // A source that is not a file: a finite named pipe this process serves, one connection per read. Only Windows has one this
    // process can serve without blocking a thread of its own on a reader that may never come.
    if (process.platform !== 'win32') { t.skip('a named pipe this process serves is a Windows source'); return; }
    const net = require('node:net');
    const pipeName = `plan-owned-parse-${process.pid}-${require('node:crypto').randomBytes(4).toString('hex')}`;
    const pipePath = `\\\\.\\pipe\\${pipeName}`;
    const text = specText('small');
    const sockets = new Set();
    let served = 0;
    const server = net.createServer((socket) => {
      served += 1;
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
      socket.end(text);
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(pipePath, resolve); });
    try {
      const options = { extra: { PLAN_OWNED_PARSE_SPEC_NAME: pipeName } };
      const pipeRuns = [];
      for (const value of [pipePath, `@${pipePath}`]) {
        const owned = await runMainAsync(['--env', ENV, '--spec', value, '--workspace', 'W', '--no-live-plan'], options, 240000);
        const full = await runMainAsync(['--env', ENV, `--spec=${value}`, '--workspace', 'W', '--no-live-plan'], options, 240000);
        assert.equal(owned.status, 0, `${value}: ${owned.stderr}`);
        assertOwned(owned.rec, `the pipe ${value}`);
        assertFull(full.rec, `the pipe --spec=${value}`);
        assert.deepEqual(owned.rec.specIo, full.rec.specIo, `${value}: the pipe is touched as the copied path touches it`);
        assert.deepEqual([owned.status, owned.stdout, owned.stderr, owned.requests, owned.files], [full.status, full.stdout, full.stderr, 0, full.files], value);
        pipeRuns.push(owned);
      }
      assert.equal(served, 4, 'each command connected to the pipe once');
      // The same spec from a file prints the same, and leaves the same files beside the spec.
      const file = runMain(['--env', ENV, '--spec', '@F', '--workspace', 'W', '--no-live-plan'], { content: text });
      const besideSpec = file.files.filter((f) => !f.startsWith('app-spec.json:'));
      for (const owned of pipeRuns) assert.deepEqual([owned.status, owned.stdout, owned.stderr, owned.files], [file.status, file.stdout, file.stderr, besideSpec], 'the pipe and the file');
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('every step of the plan sees the spec frozen and writes nothing to it, and no answer, warning, refusal or error holds a piece of it', { timeout: 900000 }, () => {
    // A spec that reaches each step of an offline plan: configuration (an environment variable and a connection reference), a
    // command state, a web resource and a page read from files beside the spec, and a site map that names both.
    const RICH = {
      schemaVersion: 2, minimumPluginVersion: '2.24.0',
      solution: { uniqueName: 'ContosoKitchen', displayName: 'Contoso Kitchen', publisherPrefix: 'contoso', description: 'Kitchen' },
      app: { name: 'Kitchen', uniqueName: 'contoso_Kitchen', description: 'Kitchen app' },
      entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', description: 'A project.', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_notes', displayName: 'Notes', type: 'Text' }] }],
      environmentVariables: [{ schemaName: 'contoso_ApiBase', type: 'string', name: 'API base', defaultValue: 'https://api.contoso.example' }],
      connectionReferences: [{ logicalName: 'contoso_c1', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline' }],
      webResources: [{ name: 'contoso_main.js', displayName: 'Main', type: 'js', contentPath: 'scripts/main.js' }],
      pages: [{ key: 'page0', name: 'Page 0', purpose: 'Review projects', dataSources: ['contoso_project'], source: { kind: 'tsx', codeFile: 'Page0.tsx' } }],
      commandStates: [{ entity: 'contoso_project', location: 'MainTab', scope: 'table', rowId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', hidden: true }],
      appShell: { areas: [{ label: 'Work', groups: [{ label: 'Projects', subAreas: [{ entity: 'contoso_project', title: 'Projects' }, { page: 'page0', title: 'Page 0' }] }] }] },
    };
    const PAGE = "import * as React from 'react';\nexport default function Page0() { return <div>Projects</div>; }\n";
    const SCRIPT = 'var Contoso = {};\n';
    const sources = ({ dir, ws }) => {
      fs.writeFileSync(path.join(dir, 'Page0.tsx'), PAGE);
      fs.mkdirSync(path.join(dir, 'scripts'));
      fs.writeFileSync(path.join(dir, 'scripts', 'main.js'), SCRIPT);
      fs.mkdirSync(ws);
    };
    const host = (rel) => require(path.join(PLUGIN_ROOT, 'scripts', 'host', rel));
    // The receipt is written once and copied into each workspace: its unit id is drawn at random, and the warning prints it.
    let receipt = null;
    const WORKSPACES = {
      // A connection reference whose create an earlier apply began and never settled (host/configuration-create-state.js).
      receipt: ({ ws }, spec) => {
        if (receipt === null) {
          receipt = fs.mkdtempSync(path.join(TMP, 'receipt-'));
          const plan = host('configuration-create-plan.js');
          const state = host('configuration-create-state.js');
          const made = plan.compileConfigurationCreateUnit(spec, { kind: 'connection-reference', key: 'contoso_c1', bindings: host('configuration-artifacts.js').readDeploymentBindings({}, spec), solution: spec.solution.uniqueName });
          assert.equal(made.ok, true, JSON.stringify(made));
          const { solution, ...unit } = made.unit;
          const context = state.createStateContext({ environmentUrl: ENV, solutionUniqueName: spec.solution.uniqueName, appUniqueName: spec.app.uniqueName, authoringLanguageCode: 1033 });
          state.prepareCreateUnit(receipt, { kindTable: plan.CONFIGURATION_CREATE_RECEIPT_KIND_TABLE, context, unit });
        }
        fs.cpSync(receipt, ws, { recursive: true });
      },
      // The copy of an environment variable an earlier plugin version kept in the workspace.
      legacy: ({ ws }) => {
        fs.mkdirSync(path.join(ws, 'environment-variables'));
        fs.writeFileSync(path.join(ws, 'environment-variables', '11111111-1111-4111-8111-111111111111.json'), '{"schemaname":"contoso_ApiBase"}');
      },
      // What an earlier apply of a slightly different spec left.
      prior: ({ ws }, spec) => fs.writeFileSync(path.join(ws, 'last-applied.json'), JSON.stringify({ ...spec, app: { ...spec.app, description: 'Earlier' } })),
      // What an apply of this very spec and these very sources left, hashes included (host/deployed-baseline.js).
      certified: ({ dir, ws }, spec) => host('deployed-baseline.js').writeBaseline(ws, spec, { appDir: dir, environment: ENV, appUniqueName: spec.app.uniqueName }),
      // A page whose source is gone.
      'no source': ({ dir }) => fs.rmSync(path.join(dir, 'Page0.tsx')),
      // A temporary folder that is a file: the plan host cannot make its scratch folder, and the plan operation throws.
      'no scratch folder': ({ side }) => { fs.rmdirSync(path.join(side, 'tmp')); fs.writeFileSync(path.join(side, 'tmp'), ''); },
    };
    const refused = { ...RICH, minimumPluginVersion: '2.21.0', app: { name: 'Kitchen' } };
    // The steps of the stock plan in the order they are first called (engine/build/plan-run.js, then the plan body and the writer's
    // dry run); the spec is handed to every one named in HANDED.
    const PORTS = ['files.openPlanHost', 'files.assertConfigurationCreatesClear', 'files.assertLegacyConfigurationCopiesClean', 'files.lastApplied', 'files.contentReaderFor', 'planHost.make'];
    const BODY = ['validate', 'appSourceFileErrors', 'planBody', 'runSdkBuild', 'commandStateModeOf', 'startAttempt', 'createCallInputs', 'planFor', 'configurationPlanItems', 'dryRun', 'checkNavigationInPlan', 'checkEmbedsPhaseInPlan', 'exactMainFormsRemovals', 'planCommandStatesForDryRun'];
    const HANDED = ['files.assertConfigurationCreatesClear', 'planHost.make', 'files.annotateContentHashes', ...BODY];
    const reads = ['last-applied:read', `Page0.tsx:${Buffer.byteLength(PAGE)}`, `scripts/main.js:${Buffer.byteLength(SCRIPT)}`];
    const settled = { ok: true, code: null, resultOk: true, cause: 'none' };
    const refusedAnswer = { ok: true, code: null, resultOk: false, cause: 'none' };
    // [what, spec, workspace, probe settings, exit status, how it settled, what it says, the steps it reaches, the first it does not,
    // what the diff read and whether it hashed each source].
    const CASES = [
      ['a clean workspace', RICH, null, {}, 0, settled, /\u25a2 dry run \u2014 11 steps/, [...PORTS, ...BODY], null, ['last-applied:none'], null],
      ['an unsettled configuration create', RICH, 'receipt', {}, 0, settled,
        /^\u26a0 configuration-create-pending: [^\n]* An --apply of this App Spec stops here until the receipt is resolved\.\n[\s\S]*"configurationCreate":\{"code":"configuration-create-pending"/, [...PORTS, ...BODY], null, ['last-applied:none'], null],
      ['a legacy configuration copy', RICH, 'legacy', {}, 0, settled,
        /^\u26a0 the workspace holds a copy of the environment variable [^\n]* An --apply of this App Spec stops here until the files are dealt with\.\n/, [...PORTS, ...BODY], null, ['last-applied:none'], null],
      ['an earlier apply of another spec', RICH, 'prior', {}, 0, settled, /\u25b8 Changed since last apply: web-resources, app-shell, pages\./, [...PORTS, 'files.annotateContentHashes', ...BODY], null, reads, [true, true]],
      ['an earlier apply of this spec', RICH, 'certified', {}, 0, settled, /\u25b8 No spec changes since the last apply/, [...PORTS, 'files.annotateContentHashes', ...BODY], null, reads, [true, true]],
      ['a spec validation refuses', refused, null, {}, 1, refusedAnswer, /^Operation completed with 2 error\(s\); see stdout JSON\n[\s\S]*app-unique-name-required[\s\S]*version-floor-required/, [...PORTS, 'validate'], 'appSourceFileErrors', ['last-applied:none'], null],
      ['a page source that is missing', RICH, 'no source', {}, 1, refusedAnswer, /^Operation completed with 1 error\(s\); see stdout JSON\n[\s\S]*page 'page0': codeFile 'Page0\.tsx' does not exist or is not a file/, [...PORTS, 'validate', 'appSourceFileErrors'], 'planBody', ['last-applied:none'], null],
      ['an input larger than the walk allows', RICH, null, { PLAN_OWNED_PARSE_INPUT_NODES: '40' }, 1, { ok: false, code: 'INVALID_INPUT', resultOk: null, cause: 'none' },
        /^INVALID_INPUT: invalid input: the request is not plain data \(too-large at input\/spec\//, [], 'files.openPlanHost', [], null],
      ['a plan that throws', RICH, 'no scratch folder', {}, 1, { ok: false, code: 'OPERATION_FAILED', resultOk: null, cause: 'hidden' },
        // A folder under a path that is a file: Windows answers ENOENT, Linux and macOS ENOTDIR.
        /^(?:ENOENT: no such file or|ENOTDIR: not a) directory, mkdtemp '<side>/, PORTS, 'validate', [], null],
    ];
    // Strict code throws on a write to a frozen object, so the write is seen; these modules are sloppy, where such a write is silently
    // ignored - and the same write to the full path's writable copy would change what the command prints.
    const SLOPPY = ['scripts/build-model-app.js', 'scripts/host/dataverse-auth.js', 'scripts/vendor/cds-maker-sdk.core.cjs', 'scripts/vendor/cds-maker-sdk.node.cjs'];
    for (const [what, spec, workspace, extra, status, outcome, says, reached, notReached, diffReads, hashes] of CASES) {
      const options = {
        content: JSON.stringify(spec), extra: { PLAN_OWNED_PARSE_ISOLATION: '1', ...extra },
        setup: (where) => { sources(where); if (workspace) WORKSPACES[workspace](where, spec); },
      };
      const args = ['--env', ENV, '--spec', '@F', '--workspace', 'W', '--no-live-plan'];
      const owned = runMain(args, options);
      const full = runMain(control(args), options);
      const { rec } = owned;
      // No step tried to write to the spec, not even one that swallowed the throw.
      assert.deepEqual(rec.writes, [], `${what}: no write was attempted on a frozen object`);
      assert.deepEqual(full.rec.writes, [], `${what}: none on the full path either`);
      // Each settlement, whole: what the run answered, its warnings, its refusal or its error with a hidden cause, or its rejection.
      assert.deepEqual(rec.envelopes.map((e) => e.hits), [0], `${what}: nothing adopted is in what the run settled with`);
      assert.deepEqual(rec.envelopes.map(({ objects, hits, rejected, ...kind }) => kind), [outcome], `${what}: how the run settled`);
      assert.deepEqual(rec.envelopes, full.rec.envelopes, `${what}: as the full path settled`);
      assert.deepEqual([rec.minted, rec.parsed, handedOff(rec), handedOff(full.rec)], [1, 1, notReached === 'files.openPlanHost' ? 1 : 2, 0], `${what}: the command line's parse handed on`);
      // The steps the stock plan reached, in the order the full path reached them; each handed the spec saw it frozen whole.
      assert.deepEqual(Object.keys(rec.steps), Object.keys(full.rec.steps), `${what}: the same steps, in the same order`);
      for (const name of reached) assert.ok(rec.steps[name], `${what}: reached ${name}`);
      if (notReached) assert.equal(rec.steps[notReached], undefined, `${what}: stopped before ${notReached}`);
      for (const [name, s] of Object.entries(rec.steps)) {
        assert.equal(s.unfrozen, 0, `${what}: ${name} saw every object and list of the spec frozen`);
        if (HANDED.includes(name)) assert.equal(s.handedRoot, true, `${what}: ${name} was handed the parsed spec itself`);
      }
      assert.deepEqual([rec.reads, rec.hashes], [diffReads, hashes], `${what}: what the diff read and hashed`);
      assert.deepEqual([full.rec.reads, full.rec.hashes], [diffReads, hashes], `${what}: as the full path`);
      assert.deepEqual(rec.sloppy.filter((f) => !SLOPPY.includes(f)), [], `${what}: every other module the command loaded is strict code`);
      if (notReached !== 'files.openPlanHost') assert.equal(rec.unfrozen, 0, `${what}: the spec is frozen whole at the end`);
      assert.equal(owned.status, status, `${what}: ${owned.stderr.slice(-400)}`);
      assert.match(`${owned.stderr}\n${owned.stdout}`, says, what);
      assert.deepEqual([owned.status, owned.stdout, owned.stderr, owned.requests, owned.files], [full.status, full.stdout, full.stderr, 0, full.files], what);
    }
  });

  test("only build-model-app.js's own main() mints the plan token, once, before it first awaits; the token runs one request, once", () => {
    const core = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'engine-node-core.js'));
    const argv = ['--env', ENV, '--spec', '@x.json', '--no-live-plan'];
    const build = () => ({});
    assert.equal(core.ownPlanEntry(module, argv, build), null, 'this test file');
    assert.equal(core.ownPlanEntry(require.main, argv, build), null, 'the main module of this process');
    for (const forged of [{}, true, Object.freeze(Object.create(null)), new WeakSet(), null, undefined]) {
      assert.equal(core.readOwnedPlanSpec(forged), null, 'a forged token reads nothing');
      assert.equal(core.runStockBuildCliPlanInternal(forged, { op: 'app.plan', input: {} }), null, 'a forged token runs nothing');
    }
    // A main module of its own that is not build-model-app.js, still loading, with build-model-app.js required as a library.
    const fake = path.join(TMP, 'fake-main.js');
    fs.writeFileSync(fake, [
      `const core = require(${JSON.stringify(path.join(PLUGIN_ROOT, 'scripts', 'host', 'engine-node-core.js'))});`,
      `const build = ${JSON.stringify(path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js'))}; require(build);`,
      `const argv = ${JSON.stringify(argv)};`,
      'console.log(JSON.stringify([core.ownPlanEntry(module, argv, () => ({})), core.ownPlanEntry(require.cache[build], argv, () => ({}))].map((t) => t !== null)));',
    ].join('\n'));
    const r = spawnSync(process.execPath, [fake], { encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
    assert.deepEqual(JSON.parse(r.stdout), [false, false], r.stderr);
    // The real main(): claims made while it loads, after it minted, and after it loaded (also by a fresh copy of the module); the token
    // tried again from inside its own run's construction of the ports and once that run has settled; a second run of the engine its
    // run composed and an engine the exported constructor makes with the token: all refused or ordinary; its own plan is as ever.
    const real = runMain(['--env', ENV, '--spec', '@F', '--no-live-plan'], { content: specText('small'), extra: { PLAN_OWNED_PARSE_CLAIMS: '1' } });
    assert.equal(real.status, 0, real.stderr);
    const { claims } = real.rec;
    assert.deepEqual(claims.early, [false, false], 'a claim while main is loading, with another module');
    assert.deepEqual(claims.noBuilder, [false, false], "main()'s own claim without a builder of its files ports, and with one that is not a function");
    assert.deepEqual(claims.second, [false, false], 'a second mint and a second read before main() awaits');
    assert.equal(claims.lateLoaded, true, 'the late claims are made once the main module has loaded');
    assert.deepEqual(claims.late, [false, false], 'a claim once main has loaded, and one by a fresh copy of the module');
    assert.deepEqual(claims.reentry, { ran: false, threw: null, builds: 0, engines: 0 }, "the token again, from inside its own run's construction of the ports");
    assert.deepEqual(claims.replay, { ran: false, threw: null, builds: 0, engines: 0 }, 'the token again, once its run has settled');
    assert.deepEqual(claims.secondRun, { stock: 0, general: 1, handOffs: 0, adoptedHandOffs: 0 }, "a second run of the token's engine, with the input its grant was asked with, is an ordinary one");
    assert.deepEqual(claims.secondEngine, { stock: 0, general: 1, handOffs: 0, adoptedHandOffs: 0 }, 'an engine the exported constructor makes with the token is an ordinary one');
    assert.equal(real.rec.minted, 1);
    assert.deepEqual(real.rec.runner, [{ ran: true, builds: 1, engines: 1 }], 'the token ran one request, building its ports once');
    assert.deepEqual(real.rec.snapshots[0].handOff, true, "main()'s own run");
    // The grant main()'s engine hands the engine, asked first with a copy of the input it is bound to: that, the input's own asking
    // and a replay are all refused, and the command plans on a copy of its own with the general validator, printing what it prints.
    const args = ['--env', ENV, '--spec', '@F', '--no-live-plan'];
    const forged = runMain(args, { content: specText('small'), extra: { PLAN_OWNED_PARSE_FORGE: '1' } });
    const control = runMain(args, { content: specText('small') });
    assert.deepEqual(forged.rec.forged, [null, null, null], 'a copy of the input, then the input itself, then a replay');
    assert.equal(handedOff(forged.rec), 0, 'nothing handed on as it is');
    assert.deepEqual(forged.rec.plans.map(({ opts, ...p }) => p), [{ specIsRoot: false, specIsAdmitted: false, frozen: false }], 'the plan runs on a copy of its own');
    assert.deepEqual(forged.rec.validate, { stock: 0, general: 1 }, 'the general validator');
    assert.deepEqual([forged.status, forged.stdout, forged.stderr, forged.requests], [control.status, control.stdout, control.stderr, 0]);
  });

  test('a run whose operation lookup fails spends the token’s grant: the same host wrapper, run again, is an ordinary one', () => {
    const args = ['--env', ENV, '--spec', '@F', '--no-live-plan'];
    const retried = runMain(args, { content: specText('small'), extra: { PLAN_OWNED_PARSE_RETRY: '1' } });
    const control = runMain(args, { content: specText('small') });
    assert.equal(retried.rec.rewritten, 4, 'every probe site was rewritten, the host wrapper included');
    assert.deepEqual(retried.rec.runner, [{ ran: true, builds: 1, engines: 1 }], 'the token ran one request, building its ports once');
    assert.equal(retried.rec.retry.failed, 'the operation lookup failed once', 'the first run failed at its operation lookup');
    assert.deepEqual(retried.rec.retry.grants, [null], 'the same host wrapper, run again with the request it was handed, holds no grant');
    assert.equal(handedOff(retried.rec), 0, 'nothing handed on as it is');
    assert.deepEqual(retried.rec.validate, { stock: 0, general: 1 }, 'the general validator');
    assert.deepEqual([retried.status, retried.stdout, retried.stderr, retried.requests], [control.status, control.stdout, control.stderr, 0]);
  });

  const scenario = (name) => {
    const dir = fs.mkdtempSync(path.join(TMP, `scenario-${name}-`));
    fs.mkdirSync(path.join(dir, 'ws'));
    const out = path.join(dir, 'probe.json');
    const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(__filename)}).scenario(${JSON.stringify(name)})`], {
      encoding: 'utf8', cwd: dir, env: { ...process.env, ...withProbe(out, { PLAN_OWNED_PARSE_DIR: dir }), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    });
    assert.equal(r.status, 0, r.stderr);
    const rec = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.deepEqual([rec.errors, rec.rewritten], [[], 3], 'every probe site was found');
    assert.equal(rec.scenario.error, undefined, rec.scenario.error);
    assert.equal(rec.minted, 0, 'no token outside the command line');
    return Object.assign(rec.scenario, { [PLANS]: rec.plans });
  };

  test('the exported plan constructor gives caller-supplied ports writable copies and uses the general validator', () => {
    const results = scenario('constructor');
    // Every plan run here was sent options with no `apply`: each is handed the engine's own apply: false all the same.
    assert.ok(results[PLANS].length >= 2, 'the plans ran');
    for (const { opts } of results[PLANS]) assert.deepEqual([opts.apply, opts.livePlan, opts.nonInteractive], ['boolean:false', 'boolean:false', 'boolean:true']);
    for (const ports of ['memory ports', 'stock-looking ports']) {
      const [reference] = results[`${ports}, createNodeEngine`];
      assert.equal(JSON.parse(reference.envelope).ok, true, reference.envelope);
      assert.equal(reference.general, 1, `${ports}: the general validator`);
      // The hosting profile keeps app.plan closed: it refuses before any port or validator, and no grant reaches it either.
      for (const [name, [hosted]] of Object.entries(results).filter(([k]) => k.startsWith(`${ports}, the hosting engine`))) {
        assert.deepEqual([hosted.stock, hosted.general, hosted.handOffs, hosted.adoptedHandOffs, hosted.calls, hosted.asked, JSON.parse(hosted.envelope).error.code], [0, 0, 0, 0, 0, 0, 'NOT_ENABLED_IN_PROFILE'], name);
      }
      for (const [name, runs] of Object.entries(results).filter(([k]) => k.startsWith(`${ports}, `) && !k.startsWith(`${ports}, the hosting engine`))) {
        const engineName = name.slice(`${ports}, `.length);
        for (const [i, r] of runs.entries()) {
          const what = `${name}, run ${i + 1}`;
          // A caller that names its input in the set of inputs it made has that input adopted, as it always had: its spec may be frozen.
          const adopts = engineName.endsWith('the set of its inputs');
          assert.deepEqual({ ...r, calls: r.calls >= 1 }, {
            stock: 0, general: reference.general, handOffs: 0, adoptedHandOffs: 0, calls: true, delegateWritable: true, delegateIsCaller: false,
            asked: results.asked[engineName], callerFrozen: adopts ? r.callerFrozen : false, callerUnchanged: true, envelope: reference.envelope,
          }, what);
        }
      }
    }
  });

  test('a caller’s receipt port can change a sample row before the general validator reads it', () => {
    const results = scenario('receipt');
    const reference = results.createNodeEngine;
    assert.deepEqual(JSON.parse(reference.envelope).result.payload.errors, ["sampleData['contoso_Task'][0] must be an object mapping column names to values, got null"]);
    for (const [name, hosted] of Object.entries(results).filter(([k]) => k.startsWith('the hosting engine'))) {
      assert.deepEqual([hosted.stock, hosted.general, hosted.reads, JSON.parse(hosted.envelope).error.code], [0, 0, [], 'NOT_ENABLED_IN_PROFILE'], name);
    }
    for (const [name, r] of Object.entries(results).filter(([k]) => !k.startsWith('the hosting engine'))) {
      assert.deepEqual(r, { ...reference, stock: 0, handOffs: 0, adoptedHandOffs: 0 }, name);
    }
  });

  test('the private plan runner, handed anything but the token main() was minted, reads, builds and runs nothing', () => {
    const results = scenario('runner');
    assert.ok(Object.keys(results).length >= 9);
    for (const [label, r] of Object.entries(results)) {
      assert.deepEqual(r, { ran: false, requestReads: 0, traps: 0, builds: 0, engines: 0, stock: 0, general: 0, handOffs: 0, adoptedHandOffs: 0 }, label);
    }
  });

  test('the dispatcher plans over its own default ports with no token and the general validator', () => {
    const dir = fs.mkdtempSync(path.join(TMP, 'dispatcher-'));
    fs.writeFileSync(path.join(dir, 'app-spec.json'), specText('small'));
    fs.writeFileSync(path.join(dir, 'in.json'), JSON.stringify({ env: ENV, workspaceDir: path.join(dir, 'ws'), options: { livePlan: false } }));
    const out = path.join(dir, 'probe.json');
    const r = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'modelapps.js'), 'app.plan', '--input', 'in.json', '--spec', 'app-spec.json'], {
      encoding: 'utf8', cwd: dir, env: { ...process.env, ...withProbe(out), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    });
    assert.equal(r.status, 0, r.stderr);
    const rec = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.deepEqual([rec.minted, handedOff(rec), rec.validate.stock], [0, 0, 0]);
    assert.ok(rec.validate.general >= 1);
  });

  test('the command line validates as the stock plan on its copied plans too, and adopts only on the ordinary one', () => {
    const rows = Array.from({ length: 3 }, (_, i) => ({ contoso_name: `T${i}`, contoso_state: i === 0 ? 'Nope' : 'Open' }));
    const spec = {
      schemaVersion: 2,
      solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
      app: { name: 'Tickets' },
      entities: [{ schemaName: 'contoso_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_state', displayName: 'State', type: 'Choice', options: ['Open', 'Closed'] }] }],
      relationships: [],
      sampleData: { contoso_ticket: rows },
      appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_ticket', title: 'Tickets' }] }] }] },
    };
    const content = JSON.stringify(spec);
    const owned = runMain(['--env', ENV, '--spec', '@F', '--no-live-plan'], { content });
    const full = runMain(['--env', ENV, '--spec=@F', '--no-live-plan'], { content });
    const copied = runMain(['--env', ENV, '--spec', '@F', '--no-live-plan', '--sample-data'], { content });
    assert.deepEqual(owned.rec.validate, { stock: 1, general: 0 }, 'the ordinary plan');
    assert.deepEqual(copied.rec.validate, { stock: 1, general: 0 }, 'a copied plan (--sample-data)');
    assert.deepEqual([handedOff(owned.rec) > 0, handedOff(copied.rec)], [true, 0]);
    // Both through the private runner, over main()'s own ports: the ordinary plan granted 'owned', the copied one 'stock'.
    for (const [r, grant] of [[owned, 'owned'], [copied, 'stock'], [full, 'stock']]) {
      assert.deepEqual([r.rec.runner, r.rec.factory, r.rec.grants], [[{ ran: true, builds: 1, engines: 1 }], [{ grant: true }], [grant]], grant);
    }
    assert.deepEqual([owned.status, owned.stdout, owned.stderr], [full.status, full.stdout, full.stderr]);
    assert.equal(owned.status, 1);
    assert.match(owned.stdout, /value 'Nope' for choice column 'contoso_state' is not a declared option label/);
    assert.deepEqual([owned.requests, owned.tokenReads], [0, { dataverse: 0, powerApps: 0 }]);
  });

  test("a general engine's caller and its ports keep specs of their own, writable, and its plan is the untouched one's", async () => {
    const core = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'engine-node-core.js'));
    const { planFiles, planSpec } = require(path.join(SORTED_TESTS_DIR, '..', '..', 'engine', 'tests', 'helpers', 'plan-files.js'));
    for (const make of [(files) => core.createNodeEngine({ env: {}, files }), (files) => core.createStockBuildCliPlanEngineInternal({ env: {}, files })]) {
      const plan = async (suspend) => {
        let release;
        let reached;
        const atPort = new Promise((resolve) => { reached = resolve; });
        const gate = new Promise((resolve) => { release = resolve; });
        let delegate = null;
        let delegateWritable = null;
        // The port writes to its own copy in both runs; only the suspended run’s caller also changes its spec after admission.
        const files = {
          ...planFiles({ build: (command) => ({ ok: true, dryRun: true, appName: command.spec.app.name, tables: command.spec.entities.length }) }),
          assertConfigurationCreatesClear: (dir, facts) => {
            delegate = facts.spec;
            delegate.app.name = 'Changed by the port';
            delegateWritable = delegate.app.name === 'Changed by the port';
          },
          assertLegacyConfigurationCopiesClean: () => (suspend ? (reached(), gate) : undefined),
        };
        const caller = { ...planSpec(), schemaVersion: 2 };
        const running = make(files).run({ op: 'app.plan', input: { spec: caller, env: ENV, workspaceDir: path.join(TMP, 'ws'), options: { livePlan: false, nonInteractive: true } } });
        if (suspend) {
          // A run that ends before it reaches the port (a write to a spec it does not own throws there) is the answer, not a wait.
          const stopped = await Promise.race([atPort.then(() => null), running.then((answer) => answer, (error) => String(error))]);
          assert.equal(stopped, null, `the run reached the suspended port: ${JSON.stringify(stopped)}`);
          assert.equal(caller.app.name, planSpec().app.name, "the port's write is not the caller's");
          caller.app.name = 'Changed by the caller';
          caller.entities.push({ schemaName: 'contoso_Other' });
          assert.notEqual(delegate, caller);
          assert.notEqual(delegate.app, caller.app);
          assert.deepEqual([delegateWritable, Object.isFrozen(caller), Object.isFrozen(caller.app), Object.isFrozen(delegate), Object.isFrozen(delegate.app)], [true, false, false, false, false]);
          release();
        }
        return running;
      };
      const suspended = await plan(true);
      assert.equal(suspended.result.ok, true, JSON.stringify(suspended));
      assert.deepEqual(suspended, await plan(false));
    }
  });

  test('handing the spec on changes nothing the bounded walk decides: the same refusals, limits, reads and freeze', () => {
    const { snapshot } = require(path.join(PLUGIN_ROOT, 'engine', 'snapshot.js'));
    const nest = (depth) => { let v = 1; for (let i = 0; i < depth; i += 1) v = [v]; return v; };
    // Each case with what the snapshot answers without a handoff, adopted and copied: `code@path` of its first refusal, or the getter and
    // trap reads of the walk in order, how many objects and lists of the answer are left unfrozen, and whether the input itself is
    // the answer. `{ spec: { a: [1, 2, 3] } }` holds 6 values; `{ spec: nest(4) }` nests 5 deep.
    const ok = (same, reads = '') => ({ reads, unfrozen: 0, same });
    const both = (refusal) => ({ refusal, reads: '' });
    const CASES = [
      ['the node limit exactly', 6, null, () => ({ spec: { a: [1, 2, 3] } }), ok(true), ok(false)],
      ['one node more allowed than needed', 7, null, () => ({ spec: { a: [1, 2, 3] } }), ok(true), ok(false)],
      ['one node fewer allowed than needed', 5, null, () => ({ spec: { a: [1, 2, 3] } }), both('too-large@spec/a/2'), both('too-large@spec/a/2')],
      ['the depth limit exactly', 1000, 5, () => ({ spec: nest(4) }), ok(true), ok(false)],
      ['one level more allowed than needed', 1000, 6, () => ({ spec: nest(4) }), ok(true), ok(false)],
      ['one level fewer allowed than needed', 1000, 4, () => ({ spec: nest(4) }), both('too-deep@spec/0/0/0'), both('too-deep@spec/0/0/0')],
      ['deeply nested lists, depth unbounded', 1e6, null, () => ({ spec: nest(20000) }), ok(true), ok(false)],
      ['an own __proto__', 1000, null, () => JSON.parse('{"spec":{"__proto__":{"x":1}}}'), ok(true), ok(false)],
      ['a hole', 1000, null, () => ({ spec: { a: [1, , 3] } }), both('not-plain-data@spec/a/1'), both('not-plain-data@spec/a')], // eslint-disable-line no-sparse-arrays
      ['an alias', 1000, null, () => { const o = { x: 1 }; return { spec: { a: o, b: o } }; }, ok(true), ok(false)],
      ['a cycle', 1000, null, () => { const o = { x: 1 }; o.self = o; return { spec: o }; }, both('cycle@spec/self'), both('cycle@spec/self')],
      ['a getter', 1000, null, (reads) => ({ spec: Object.defineProperty({}, 'g', { enumerable: true, get() { reads.push('g'); return 1; } }) }), both('not-plain-data@spec/g'), both('not-plain-data@spec/g')],
      ['an inherited member', 1000, null, () => ({ spec: Object.create({ inherited: 1 }) }), both('not-plain-data@spec'), both('not-plain-data@spec')],
      ['a symbol key', 1000, null, () => ({ spec: { a: [1, { b: 1, [Symbol('s')]: 2 }] } }), both('not-plain-data@spec/a/1'), both('not-plain-data@spec/a/1')],
      ['a class instance', 1000, null, () => ({ spec: new (class Spec { constructor() { this.x = 1; } })() }), both('not-plain-data@spec'), both('not-plain-data@spec')],
      ['a proxy', 1000, null, (reads) => ({ spec: new Proxy({ x: 1 }, { ownKeys(t) { reads.push('ownKeys'); return Reflect.ownKeys(t); } }) }), ok(true, 'ownKeys,ownKeys'), ok(false, 'ownKeys')],
      ['plain data', 1000, null, () => ({ spec: { schemaVersion: 2, a: [1, { b: 'c' }] }, env: 'e' }), ok(true), ok(false)],
    ];
    const unfrozen = (value) => {
      let n = 0;
      const seen = new Set();
      const stack = [value];
      while (stack.length) {
        const v = stack.pop();
        if (v === null || typeof v !== 'object' || seen.has(v)) continue;
        seen.add(v);
        if (!Object.isFrozen(v)) n += 1;
        for (const k of Object.keys(v)) stack.push(v[k]);
      }
      return n;
    };
    for (const [what, inputNodes, inputDepth, make, adopted, copied] of CASES) {
      for (const [adopt, handOff] of [[true, false], [true, true], [false, false], [false, true]]) {
        const reads = [];
        const value = make(reads);
        const r = snapshot(value, { inputNodes, inputDepth }, adopt, handOff);
        const seen = r.refusal ? { refusal: `${r.refusal.code}@${r.refusal.path.join('/')}`, reads: reads.join(',') } : { reads: reads.join(','), unfrozen: unfrozen(r.value), same: r.value === value };
        assert.deepEqual(seen, adopt ? adopted : copied, `${what}, adopt ${adopt}, handOff ${handOff}: as the snapshot answers without a handoff`);
      }
      const outcomes = [];
      for (const [adopt, handOff] of [[true, false], [true, true], [false, false], [false, true]]) {
        const reads = [];
        const value = make(reads);
        const r = snapshot(value, { inputNodes, inputDepth }, adopt, handOff);
        if (r.refusal) { outcomes.push({ adopt, handOff, refusal: r.refusal, reads }); continue; }
        const walked = reads.slice();
        const spec = r.value.spec;
        const first = r.copy(spec);
        const again = r.copy(spec);
        outcomes.push({ adopt, handOff, reads: walked, frozen: Object.isFrozen(r.value), same: r.value === value, handedOn: spec !== null && typeof spec === 'object' && first === spec, again: again === spec });
      }
      // With and without handing on, the walk answers alike; only an adopted spec, asked for the first time, is handed on as it is.
      const [adoptPlain, adoptHanded, copyPlain, copyHanded] = outcomes;
      assert.deepEqual({ ...adoptHanded, handOff: false, handedOn: false }, { ...adoptPlain, handedOn: false }, `${what}: adopted`);
      assert.deepEqual({ ...copyHanded, handOff: false }, copyPlain, `${what}: copied`);
      if (!adoptPlain.refusal) {
        assert.equal(adoptPlain.handedOn, false, what);
        assert.equal(adoptHanded.handedOn, true, `${what}: an adopted spec is handed on`);
        assert.equal(adoptHanded.again, false, `${what}: once`);
        assert.equal(copyHanded.handedOn, false, `${what}: a copied input is never handed on`);
      }
    }
  });

  test('no other plugin reaches the plan token or the stock plan constructor', () => {
    const PLUGINS = path.join(PLUGIN_ROOT, '..');
    const offenders = [];
    for (const plugin of fs.readdirSync(PLUGINS).filter((p) => p !== 'model-apps')) {
      const stack = [path.join(PLUGINS, plugin)];
      while (stack.length) {
        const dir = stack.pop();
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const file = path.join(dir, entry.name);
          if (entry.isDirectory() && entry.name !== 'node_modules') stack.push(file);
          else if (entry.isFile() && /\.(c|m)?js$/.test(entry.name) && /ownPlanEntry|readOwnedPlanSpec|runStockBuildCliPlanInternal|createStockBuildCliPlanEngineInternal/.test(fs.readFileSync(file, 'utf8'))) offenders.push(file);
        }
      }
    }
    assert.deepEqual(offenders, []);
  });

  // The plan grant reaches the engine only through trusted internal composition: the engine factory's fourth argument, which neither
  // the public entry nor the Node host lets a caller supply. That holds while the factory's callers, and the callers of the private
  // runner, are exactly the ones below, so they are read call by call from the plugin's production sources (comments and strings are
  // not calls), with every argument the factory is handed spelled out.
  test('only the command line host hands the engine factory a plan grant, from its own lexical function, and only main() runs it', () => {
    const { tokenize } = require('../helpers/architecture.js');
    const sources = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (!['vendor', 'node_modules', 'tests'].includes(entry.name)) walk(full); } else if (/\.(c|m)?js$/.test(entry.name) && !/\.test\.(c|m)?js$/.test(entry.name)) sources.push(full);
      }
    };
    walk(PLUGIN_ROOT);
    const closer = (tokens, open) => {
      for (let k = open + 1; k < tokens.length; k += 1) if (tokens[k].type === 'punct' && tokens[k].depth === tokens[open].depth && ')]}'.includes(tokens[k].value)) return k;
      return tokens.length;
    };
    // Tokens written back as code: a space only between two words, so `typeof x`, but `a.b`, `f(x)` and `{a:b}`.
    const spell = (tokens, from, to) => tokens.slice(from, to).reduce((s, t, i) => {
      const word = t.type === 'name' || t.type === 'number';
      const value = t.type === 'string' ? `${t.quote}${t.value}${t.quote}` : t.type === 'template' || t.type === 'template-head' ? '`…`' : t.value;
      return s + (i > 0 && word && /[\w$]$/.test(s) ? ' ' : '') + value;
    }, '');
    // A call's arguments: the call's '(' is at tokens[open]; split at its own commas.
    const argsOf = (tokens, open) => {
      const end = closer(tokens, open);
      const out = [];
      let from = open + 1;
      for (let k = open + 1; k <= end; k += 1) {
        if (k === end || (tokens[k].depth === tokens[open].depth + 1 && tokens[k].type === 'punct' && tokens[k].value === ',')) {
          if (k > from) out.push(spell(tokens, from, k));
          from = k + 1;
        }
      }
      return out;
    };
    const WATCHED = ['createEngineWithProfile', 'stockBuildCliPlan', 'planGrant', 'composeNodeEngine', 'runStockBuildCliPlanInternal', 'ownPlanEntry', 'readOwnedPlanSpec', 'createStockBuildCliPlanEngineInternal', 'planRunnerOf', 'planThroughEngine'];
    const seen = [];
    for (const file of sources) {
      const source = fs.readFileSync(file, 'utf8');
      if (!WATCHED.some((name) => source.includes(name))) continue;
      const rel = path.relative(PLUGIN_ROOT, file).split(path.sep).join('/');
      const tokens = tokenize(source);
      // The top-level function each token is in, by its declaration's body.
      const bodies = [];
      tokens.forEach((t, k) => {
        if (t.depth !== 0 || t.type !== 'name' || t.value !== 'function' || !tokens[k + 1] || tokens[k + 1].type !== 'name') return;
        const params = k + 2;
        const body = closer(tokens, params) + 1;
        bodies.push({ name: tokens[k + 1].value, from: body, to: closer(tokens, body) });
      });
      const within = (k) => (bodies.find((b) => k > b.from && k < b.to) || { name: null }).name;
      tokens.forEach((t, k) => {
        if (!((t.type === 'name' || t.type === 'string') && WATCHED.includes(t.value))) return;
        const prev = tokens[k - 1];
        const next = tokens[k + 1];
        const kind = t.type === 'string' ? 'string' : prev && prev.type === 'name' && prev.value === 'function' ? 'definition' : next && next.type === 'punct' && next.value === '(' ? 'call' : 'reference';
        seen.push({ file: rel, name: t.value, kind, in: within(k), line: t.line, args: kind === 'call' ? argsOf(tokens, k + 1) : null });
      });
    }
    const where = (name, kinds) => seen.filter((s) => s.name === name && (!kinds || kinds.includes(s.kind)));
    const files = (list) => [...new Set(list.map((s) => s.file))].sort();
    const calls = (name) => where(name, ['call']).map((s) => `${s.file} ${s.in}(): ${s.args.join(' | ')}`).sort();

    // The factory: named in its own module, the public entry and the Node host only, and called from those two alone: the public
    // entry twice, with its fixed EMBEDDING, and the host once, with the command line's reading and the grant of its own lexical
    // planGrant, nothing a caller handed it spread in.
    assert.deepEqual(files(where('createEngineWithProfile')), ['engine/create-with-profile.js', 'engine/index.js', 'scripts/host/engine-node-core.js'], 'the modules naming the factory');
    assert.deepEqual(calls('createEngineWithProfile'), [
      'engine/index.js createEngine(): host | profile | rest | EMBEDDING',
      'engine/index.js createEngine(): taken.ports | taken.profile | taken.options | EMBEDDING',
      "scripts/host/engine-node-core.js composeNodeEngine(): taken.ports | taken.profile | taken.options | {redaction:require('./command-line-redaction.js').openCommandLineReading,...(planGrant!==null?{stockBuildCliPlan:planGrant}:{}),}",
    ], "the factory's callers, and every argument each hands it");
    assert.match(fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', 'index.js'), 'utf8'), /\nconst EMBEDDING = Object\.freeze\(\{ sdkHost: \(views\) => require\('\.\/transport\/sdk-host\.js'\)\.sdkHostFunctions\(views\), earlyCheck: \(\) => require\('\.\/contract\/unsupported-items\.js'\), hosted: \(\) => require\('\.\/hosted-operations\.js'\), planReads: \(\) => require\('\.\/transport\/data-plan-reads\.js'\), findings: \(\) => require\('\.\/contract\/finding-rules\.js'\) \}\);\r?\n/, "the public entry's fourth argument is its own fixed, frozen embedding");
    // The grant's name: read by the factory, handed on by the engine's bindings to app.plan, which reads it; supplied by the Node host
    // in that one call alone, and never by the public entry.
    assert.deepEqual(files(where('stockBuildCliPlan')), ['engine/bindings.js', 'engine/create-with-profile.js', 'engine/operations/app-plan.js', 'scripts/host/engine-node-core.js'], 'the modules naming the grant');
    assert.deepEqual(where('stockBuildCliPlan').filter((s) => s.file === 'scripts/host/engine-node-core.js').map((s) => `${s.in}:${s.kind}`), ['composeNodeEngine:reference'], 'the host names the grant in its factory call only');
    // The grant itself: one function made inside composeNodeEngine, from the private entry record it was composed with; it is handed
    // to that one call and exported nowhere. composeNodeEngine is handed a record by the private runner alone.
    assert.deepEqual(where('planGrant').filter((s) => s.file !== 'engine/create-with-profile.js').map((s) => `${s.file} ${s.in}:${s.kind}`), [
      'scripts/host/engine-node-core.js composeNodeEngine:reference', 'scripts/host/engine-node-core.js composeNodeEngine:reference', 'scripts/host/engine-node-core.js composeNodeEngine:reference',
    ], 'planGrant is declared and used inside composeNodeEngine only');
    // The factory reads the grant from its fourth argument's own data property alone, and only off the embedding, local profile.
    assert.match(fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', 'create-with-profile.js'), 'utf8'), /\n {2}const planGrant = !embedding && profile\.name === 'local' \? Object\.getOwnPropertyDescriptor\(internal, 'stockBuildCliPlan'\)\?\.value : undefined; const stockBuildCliPlan = typeof planGrant === 'function';\r?\n/, "the factory takes the grant from its internal argument's own property");
    const core = fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'host', 'engine-node-core.js'), 'utf8');
    assert.match(core, /\n {2}const planGrant = plan === null \? null : \(offered\) => \{\r?\n/, 'the grant is a lexical function of the record composeNodeEngine was handed');
    assert.deepEqual(where('composeNodeEngine', ['call']).filter((s) => s.args.length > 3).map((s) => `${s.in}(): ${s.args.join(' | ')}`), ['runStockBuildCliPlanInternal(): {env:process.env,files:buildFiles()} | null | null | plan'], 'only the private runner composes with a record');
    assert.deepEqual(where('composeNodeEngine').filter((s) => s.kind === 'reference').map((s) => s.in), [], 'composeNodeEngine is handed on or exported nowhere');
    // The private runner, the mint and the parse: called by build-model-app.js alone, once each, and named by no other module.
    for (const [name, caller] of [['runStockBuildCliPlanInternal', 'planThroughEngine'], ['ownPlanEntry', 'main'], ['readOwnedPlanSpec', 'main']]) {
      assert.deepEqual(where(name, ['call']).map((s) => `${s.file} ${s.in}()`), [`scripts/build-model-app.js ${caller}()`], `${name} is called by build-model-app.js alone, once`);
      assert.deepEqual(files(where(name)), ['scripts/build-model-app.js', 'scripts/host/engine-node-core.js'], `the modules naming ${name}`);
    }
    // main() hands its token to the dry run by binding it: planRunnerOf binds it as the first argument of the top-level planThroughEngine,
    // and main() calls the bound runner, a block-local of its own, with the command and options alone. Neither function leaves the module.
    assert.deepEqual(where('planRunnerOf').concat(where('planThroughEngine')).map((s) => `${s.file} ${s.in}:${s.name}:${s.kind}${s.args ? `(${s.args.join(' | ')})` : ''}`), [
      'scripts/build-model-app.js main:planRunnerOf:call(planEntry)', 'scripts/build-model-app.js null:planRunnerOf:reference',
      'scripts/build-model-app.js main:planThroughEngine:reference', 'scripts/build-model-app.js main:planThroughEngine:call(command | opts)',
      'scripts/build-model-app.js null:planThroughEngine:reference', 'scripts/build-model-app.js null:planThroughEngine:definition',
    ], 'the dry run binds its token in build-model-app.js, and names the runner nowhere else');
    assert.match(fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js'), 'utf8'), /\nconst planRunnerOf = \(entry\) => planThroughEngine\.bind\(undefined, entry\);\r?\nfunction planThroughEngine\(entry, \{/, 'the token is bound as the first argument');
    const exported = require(path.join(PLUGIN_ROOT, 'scripts', 'build-model-app.js'));
    assert.deepEqual(['planRunnerOf', 'planThroughEngine'].filter((name) => name in exported), [], 'neither the binder nor the runner is exported');
  });

  test('this file describes what it checks in its own words', () => {
    // Comments and test titles only: a reader of this public file must not need a one-letter shorthand for another revision, a
    // work-unit label or the vocabulary of the process that produced it to follow them.
    const opaque = /\bP\b/;
    const words = new RegExp(['\\bU\\d+\\b', 'sample-key-pass', 'shape-prefilter',
      `\\b(${['review(er|ed|s)?', 'ruling', 'findings?', 'switch-offs?', 'mutants?', 'appendix', 'sheet', 'carry', 'round', 'parent'].join('|')})\\b`].join('|'), 'i');
    const offenders = [];
    for (const [i, line] of fs.readFileSync(__filename, 'utf8').split(/\r?\n/).entries()) {
      const texts = [];
      const comment = line.match(/(?:^|\s)\/\/\s(.*)$/);
      if (comment) texts.push(comment[1]);
      const title = line.match(/^\s*test\((['"`])(.*?)\1,/);
      if (title) texts.push(title[2]);
      for (const text of texts) if (opaque.test(text) || words.test(text)) offenders.push(`${i + 1}: ${text}`);
    }
    assert.deepEqual(offenders, []);
  });
}
