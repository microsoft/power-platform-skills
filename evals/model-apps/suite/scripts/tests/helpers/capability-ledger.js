'use strict';
// The capability ledger: every capability the plugin's local CLI has today, each mapped to what serves it, the profile entry that
// classifies it (where the plugin has profiles) and a test that exercises it. capability-ledger.test.js holds the ledger to the code,
// so a restructure cannot drop a capability without someone deciding to, in a diff a reviewer sees.
//
// This file is shared: model-apps owns it and pcf carries a verbatim copy (scripts/validate-plugin-copies.js), so each plugin stays
// self-contained after a marketplace install. Everything that differs between the two — where the ledger lives, which documents and
// skills to read, the App Spec and the engine profiles that only model-apps has — is in ./capability-ledger.config.js, which each
// plugin writes for itself.
//
// The sources that say what exists today, each read here rather than copied:
//   documented   the "###" sections of the plugin's capabilities document, with the evidence mark each ends in;
//   specFeatures the App Spec sections the validator reads and the engine catalogues (model-apps only: config.specKeys);
//   featureFlags the plugin's rollout flags (model-apps only: config.featureFlags);
//   scripts      every scripts/*.js entry script, with the flags it accepts: read from the script itself by a probe (below), and
//                for the few that parse their own argv, written by hand and checked against the script's source;
//   hooks        every hook hooks/hooks.json runs;
//   journeys     the "##"/"###" headings of the skills' journey documents, each either a journey or guidance.
//
// A flag is not covered because a test file names the script: its row's "passedBy" names the test that runs the script WITH that
// flag (a recording under scripts/tests/golden whose argv holds it, or a test block that holds it as a quoted argument, e.g.
// '--workspace' or `--env=${url}`). The flags no test passes are listed in "untestedFlags", so the list can only shrink unnoticed.
//
// What is generated and what is written by hand: `--write` adds a row for anything new, fills what can be derived (a script's flags,
// the operations it calls, its tests, which test passes each flag, a section's evidence mark) and leaves "TODO" where a person must
// decide (what serves a documented section, whether a heading is a journey). It never removes anything: an item that disappeared
// stays in the ledger and fails the check until its row says `retired` with the reason.
//
// Usage:  node scripts/tests/helpers/capability-ledger.js --write     (from the folder that holds scripts/tests: TESTS_ROOT)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const config = require('./capability-ledger.config.js');

// The product (PLUGIN) and the suite (TESTS_ROOT) can be different folders (helpers/plugin-root.js); a plugin-relative name such as
// 'scripts/tests/x.test.js' is found with resolveNamed.
const { PLUGIN_ROOT: PLUGIN, TESTS_ROOT, resolveNamed } = require('./plugin-root.js');
const SCRIPTS = path.join(PLUGIN, 'scripts');
const GOLDEN = path.join(TESTS_ROOT, 'scripts', 'tests', 'golden');
const PRELOAD = path.join(__dirname, 'flag-probe-preload.js');
const LEDGER_REL = config.ledgerFile;
const LEDGER_FILE = path.join(PLUGIN, ...LEDGER_REL.split('/'));
const REGENERATE = 'node scripts/tests/helpers/capability-ledger.js --write';
const HAS_SPEC = typeof config.specKeys === 'function';
const HAS_FLAGS = typeof config.featureFlags === 'function';
// A plugin without engine profiles (pcf) has no "profile" on its rows, and no local profile to hold to them.
const HAS_PROFILES = typeof config.localProfile === 'function';
const SECTIONS = ['documented', ...(HAS_SPEC ? ['specFeatures'] : []), ...(HAS_FLAGS ? ['featureFlags'] : []), 'scripts', 'hooks', 'journeys'];
const AGENT_SERVED = ['journeys', 'featureFlags']; // "agent": the skill's own instructions serve it, with no script of ours in the step
const TEXT = {
  specKey: '(read by the validator)',
  specNotCatalogued: '',
  featureFlag: '',
  operations: 'the operation registry',
  catalogue: 'the engine classifies',
  localProfile: 'the local profile',
  ...(config.text || {}),
};

const readText = (relPath) => fs.readFileSync(path.join(PLUGIN, ...relPath.split('/')), 'utf8');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const isTodo = (v) => JSON.stringify(v).includes('"TODO"');
const withProfile = (profile) => (HAS_PROFILES ? { profile } : {});

// --- the sources --------------------------------------------------------------------------------------------------------------------

// "### Business rules — ⚠️ environment-gated": the title, then the evidence mark after the LAST " — ", because a title can hold one
// itself ("Generative-page management — three-authority, id-based — 🧪 tested"). A section with no mark ("### Known limitations")
// has the status "".
function docSections(text = readText(config.capabilitiesDoc)) {
  return [...text.matchAll(/^### (.+?)\s*$/gm)].map((m) => {
    const at = m[1].lastIndexOf(' — ');
    return at === -1 ? { title: m[1], status: '' } : { title: m[1].slice(0, at), status: m[1].slice(at + 3) };
  });
}

const entryScripts = () => fs.readdirSync(SCRIPTS).filter((f) => f.endsWith('.js')).sort();

// Every argv a recording ran each script with: golden/cli-<script>.json, and any other recording the config names
// (config.recordings()). Each file is { [caseId]: { argv: [...], ... } }. Answers { [script]: [{ argv, file }] }.
function recordedArgv() {
  const out = {};
  const add = (script, file) => {
    for (const record of Object.values(JSON.parse(fs.readFileSync(path.join(GOLDEN, file), 'utf8')))) {
      if (record && Array.isArray(record.argv)) (out[script] = out[script] || []).push({ argv: record.argv, file: `scripts/tests/golden/${file}` });
    }
  };
  const files = fs.existsSync(GOLDEN) ? fs.readdirSync(GOLDEN).sort() : [];
  for (const file of files) {
    const m = /^cli-(.+)\.json$/.exec(file);
    if (m) add(`${m[1]}.js`, file);
  }
  for (const { script, file } of config.recordings ? config.recordings() : []) add(script, file);
  return out;
}

// A flag the ledger tracks is a token: `--env` for a script without subcommands, `create` and `create --env` for one with them.
const flagName = (arg) => arg.slice(2).split('=')[0];
function tokensOf(records, withCommands) {
  const tokens = new Set();
  for (const { argv } of records || []) {
    const cmd = withCommands && argv[0] && !argv[0].startsWith('-') ? argv[0] : null;
    if (cmd) tokens.add(cmd);
    for (const a of argv) if (typeof a === 'string' && a.startsWith('--')) tokens.add(cmd ? `${cmd} --${flagName(a)}` : `--${flagName(a)}`);
  }
  return tokens;
}

function rowTokens(row) {
  // A script with subcommands can still take a flag of its own before any of them (modelapps.js --describe): its "sourceFlags".
  if (row.commands) return [...Object.entries(row.commands).flatMap(([cmd, flags]) => [cmd, ...flags.map((f) => `${cmd} --${f}`)]), ...(row.sourceFlags || []).map((f) => `--${f}`)];
  return [...(row.flags || []), ...(row.sourceFlags || [])].map((f) => `--${f}`);
}

// The environment a probe runs in: PATH holds only an empty folder, so a script that reached for az or pac before its flag check
// would fail rather than sign in. Windows spells the key "Path", and a second, differently-cased copy would win over ours, so every
// casing of it goes first.
function pathOnlyEnv(onlyDir, extra) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  return { ...env, PATH: onlyDir, ...(config.probeEnv || {}), ...extra };
}

// Runs one script under the probe preload with `args`, and answers the flags it handed validateFlags, or null when it never did.
function probeOnce(scriptFile, args, workDir, index) {
  const out = path.join(workDir, `probe-${index}.json`);
  const bin = path.join(workDir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const env = pathOnlyEnv(bin, { FLAG_PROBE_OUT: out });
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--require', PRELOAD, scriptFile, ...args], { cwd: workDir, env, stdio: 'ignore' });
    const timer = setTimeout(() => child.kill(), 30000);
    child.on('error', reject);
    child.on('close', () => {
      clearTimeout(timer);
      resolve(fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')).known : null);
    });
  });
}

/**
 * The flags each script accepts, read by running it under the probe: once with no arguments and once per candidate subcommand.
 * A script whose every answer is the same takes no subcommand ({ flags }); otherwise each candidate that reached validateFlags is
 * a subcommand ({ commands }). Answers { [script]: { flags } | { commands } | null }.
 * @param {{ name: string, file?: string, candidates: string[] }[]} jobs
 */
async function probeScripts(jobs, workDir, { concurrency = 2 } = {}) {
  const runs = jobs.flatMap((job) => ['', ...new Set(job.candidates)].map((arg) => ({ job, arg })));
  const answers = new Array(runs.length);
  let next = 0;
  const worker = async () => {
    while (next < runs.length) {
      const i = next++;
      const { job, arg } = runs[i];
      answers[i] = await probeOnce(job.file || path.join(SCRIPTS, job.name), arg ? [arg] : [], workDir, i);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  const out = {};
  for (const job of jobs) {
    const mine = runs.map((r, i) => (r.job === job ? { arg: r.arg, known: answers[i] } : null)).filter(Boolean);
    const base = mine.find((r) => r.arg === '').known;
    const others = mine.filter((r) => r.arg !== '' && r.known);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (base && others.every((r) => same(r.known, base))) out[job.name] = { flags: base };
    else if (!base && !others.length) out[job.name] = null;
    else {
      const commands = {};
      for (const r of others) if (!base || !same(r.known, base)) commands[r.arg] = r.known;
      out[job.name] = { commands: sorted(commands) };
    }
  }
  return out;
}

// The "##" and "###" headings of the journey documents, each with the entry scripts its own text names (up to the next heading of
// level three or above; a heading inside a code fence is not one).
function skillHeadings(scriptNames = entryScripts()) {
  const out = [];
  for (const file of config.journeyFiles) {
    const lines = readText(file).split(/\r?\n/);
    let fence = false;
    let current = null;
    const seen = new Map();
    const close = () => { if (current) out.push(current); current = null; };
    for (const line of lines) {
      if (/^\s*```/.test(line)) fence = !fence;
      const h = fence ? null : /^(#{1,3}) (.+?)\s*$/.exec(line);
      if (h) {
        close();
        if (h[1].length === 1) continue;
        const base = `${file.replace(/^skills\//, '')} › ${h[2]}`;
        const n = (seen.get(base) || 0) + 1;
        seen.set(base, n);
        current = { id: n === 1 ? base : `${base} (${n})`, file, text: '' };
        continue;
      }
      if (current) current.text += `${line}\n`;
    }
    close();
  }
  return out.map(({ id, file, text }) => ({
    id, file, scripts: scriptNames.filter((s) => new RegExp(`(?<![\\w-])${escapeRe(s)}`).test(text)),
  }));
}

// The hooks hooks/hooks.json runs. Each command is a `node -e '<loader>' node:path hooks/<file>.js ...` line (see the file), so the
// hook's own file is the one `hooks/<name>.js` in it. The id is "<event> <matcher> › hooks/<file>", e.g.
// "PreToolUse Write|Edit|MultiEdit › hooks/validate-write-safety.js"; an event without a matcher (UserPromptSubmit) has none.
function hookEntries(text = fs.existsSync(path.join(PLUGIN, 'hooks', 'hooks.json')) ? readText('hooks/hooks.json') : '{}') {
  const out = [];
  for (const [event, groups] of Object.entries(JSON.parse(text).hooks || {})) {
    for (const group of groups) {
      for (const hook of group.hooks || []) {
        const m = /hooks\/([\w.-]+\.js)/.exec(hook.command || '');
        if (m) out.push({ id: `${event}${group.matcher ? ` ${group.matcher}` : ''} › hooks/${m[1]}`, file: `hooks/${m[1]}` });
      }
    }
  }
  return out;
}

// Every *.test.js under the configured test folders, at any depth.
function testTexts() {
  const out = new Map();
  const walk = (rel) => {
    const abs = resolveNamed(rel);
    if (!fs.existsSync(abs)) return;
    for (const e of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isDirectory() && e.name !== 'node_modules') walk(`${rel}/${e.name}`);
      else if (e.isFile() && e.name.endsWith('.test.js')) out.set(`${rel}/${e.name}`, fs.readFileSync(path.join(abs, e.name), 'utf8'));
    }
  };
  for (const dir of config.testDirs) walk(dir);
  return out;
}

/**
 * Reads what exists today. `workDir` is a folder the caller owns (the probes write into it). The options replace one source, so a
 * test can show the check notices a change without editing the repository:
 *   readContract(file)   passed to config.specKeys (model-apps: the engine/contract source the validator keys are read from)
 *   scriptFiles          { [script]: path } run instead of scripts/<script>
 *   localProfile         instead of config.localProfile()
 */
async function discover(workDir, { readContract, scriptFiles = {}, localProfile, ledger = readLedger() } = {}) {
  const operations = config.operations ? config.operations() : [];
  const scripts = entryScripts();
  const argv = recordedArgv();
  const sources = Object.fromEntries(scripts.map((s) => [s, fs.readFileSync(scriptFiles[s] || path.join(SCRIPTS, s), 'utf8')]));
  // Only a script that hands its flags to validateFlags is probed: the others parse argv themselves (and one of them, run-tests.js,
  // would start the whole suite).
  const jobs = scripts.filter((s) => /\bvalidateFlags\(/.test(sources[s])).map((name) => ({
    name,
    file: scriptFiles[name],
    candidates: [
      ...(argv[name] || []).map((r) => r.argv[0]).filter((a) => typeof a === 'string' && /^[a-z][a-z0-9.-]*$/.test(a)),
      ...Object.keys(((ledger.scripts || {})[name] || {}).commands || {}),
    ],
  }));
  const probed = await probeScripts(jobs, workDir);
  const tests = testTexts();
  return {
    docSections: docSections(),
    specKeys: HAS_SPEC ? config.specKeys(readContract) : [],
    catalogueKeys: config.catalogueKeys ? config.catalogueKeys() : [],
    featureFlags: HAS_FLAGS ? [...config.featureFlags()] : [],
    scripts: Object.fromEntries(scripts.map((s) => [s, { source: sources[s], probed: probed[s] === undefined ? undefined : probed[s] }])),
    recorded: argv,
    headings: skillHeadings(scripts),
    hooks: hookEntries(),
    operations: operations.map((op) => op.id),
    specOperations: operations.filter((op) => op.features === 'spec').map((op) => op.id),
    localProfile: HAS_PROFILES ? localProfile || config.localProfile() : null,
    tests,
    testIndex: indexTests(tests, scripts),
    exists: (relPath) => fs.existsSync(resolveNamed(relPath)),
  };
}

// --- what a test must mention to count as exercising a row ---------------------------------------------------------------------------

const word = (w) => new RegExp(`(?<![\\w$.-])${escapeRe(w)}(?![\\w$-])`);
// A spec key as a key: quoted, followed by a colon, or read off a spec. "ai" or "app" as a bare word would match nearly every file.
const specKeyPattern = (key) => new RegExp(`(["'\`])${escapeRe(key)}\\1|(?<![\\w$.-])${escapeRe(key)}\\s*:|spec\\.${escapeRe(key)}(?![\\w$])`, 'g');
// A script is named with its extension, or required without it (`require('../launch-playwright-mcp')`). The bare base name alone is
// not enough: "apps" or "solutions" as a word is in nearly every file.
const scriptMention = (name) => new RegExp(`(?<![\\w-])${escapeRe(name)}|[/'"]${escapeRe(name.replace(/\.js$/, ''))}['"]`);

function anchorsOf(section, id) {
  if (section === 'scripts') return [scriptMention(id)];
  if (section === 'hooks') return [scriptMention(id.slice(id.lastIndexOf('/') + 1))];
  if (section === 'featureFlags') return [word(id)];
  if (section === 'specFeatures') {
    const [base, facet] = id.split('.');
    return facet ? [new RegExp(specKeyPattern(base).source), word(facet)] : [new RegExp(specKeyPattern(base).source)];
  }
  return null; // documented and journeys: any one anchor of `anyAnchorOf`
}

function anyAnchorOf(section, id, row) {
  const out = [];
  for (const s of row.servedBy || []) {
    if (s.startsWith('script:')) out.push(scriptMention(s.slice(7)));
    if (s.startsWith('hook:')) out.push(scriptMention(s.slice(s.lastIndexOf('/') + 1)));
    if (s.startsWith('op:')) out.push(word(s.slice(3)));
  }
  for (const p of row.profile || []) if (p.startsWith('features.')) out.push(new RegExp(specKeyPattern(p.slice(9).split('.')[0]).source));
  if (section === 'journeys') {
    const [skill, file] = id.split(' › ')[0].split('/');
    out.push(new RegExp(`${escapeRe(skill)}[\\\\/'", ]+${escapeRe(file)}`));
  }
  return out;
}

function exercises(text, section, id, row) {
  const all = anchorsOf(section, id);
  if (all) return all.every((re) => re.test(text));
  return anyAnchorOf(section, id, row).some((re) => re.test(text));
}

// --- which test passes a flag ----------------------------------------------------------------------------------------------------------

// A test block starts at a `test(` or `it(` call at the start of a line (indented or not) and runs to the next one; the file's
// prelude is everything before the first block or `describe(`, where a file usually names the script it drives:
//   const scriptPath = path.join(__dirname, '..', 'pcf-inventory.js');
//   test('pcf-inventory excludes managed controls by default', async () => { await run(['--env', url, '--workspace', dir]); ... });
const TEST_START = /^[ \t]*(?:test|it)(?:\.\w+)?\(/gm;
// A script counts as named by a block when the block names its file, or (for a hyphenated name, which prose does not hit by chance)
// its base name: a test title such as "pcf-inventory excludes ..." names the script the prelude loads.
const mentionsScript = (text, name) => scriptMention(name).test(text) || (name.includes('-') && word(name.replace(/\.js$/, '')).test(text));
// A flag a test passes is a quoted argument: '--workspace', "--env=https://...", `--spec=${file}`. A `--flag` in prose, a regex
// or an expected message (`/--workspace needs a value/`) is not one.
const passedLiteral = (flag) => new RegExp(`['"\`]${escapeRe(flag)}(?:['"\`]|=)`);
const passedCommand = (cmd) => new RegExp(`['"\`]${escapeRe(cmd)}['"\`]`);

// For each test file, the scripts each of its blocks drives: the ones the block names, or — when it names none — the ones the
// prelude names. Built once per discover(): a file is split only for the scripts it names at all.
function indexTests(tests, scripts) {
  const index = new Map();
  for (const [file, text] of tests) {
    // The ledger's own test quotes flags in planted rows (`retiredFlags = { '--workspace': ... }`) but never runs a script.
    if (file.endsWith('/capability-ledger.test.js')) continue;
    const named = scripts.filter((s) => mentionsScript(text, s));
    if (!named.length) continue;
    const starts = [...text.matchAll(TEST_START)].map((m) => m.index);
    const describe = /^[ \t]*describe(?:\.\w+)?\(/m.exec(text);
    const preludeEnd = Math.min(starts.length ? starts[0] : text.length, describe ? describe.index : text.length);
    const prelude = named.filter((s) => mentionsScript(text.slice(0, preludeEnd), s));
    const blocks = starts.map((s, i) => {
      const body = text.slice(s, i + 1 < starts.length ? starts[i + 1] : text.length);
      const own = named.filter((n) => mentionsScript(body, n));
      return { body, drives: new Set(own.length ? own : prelude) };
    });
    index.set(file, blocks);
  }
  return index;
}

// { token -> Set(file) }: the recordings and test files that run scripts/<name> with each of the row's tokens.
function passingFiles(name, row, facts) {
  const found = new Map();
  const add = (token, file) => (found.get(token) || found.set(token, new Set()).get(token)).add(file);
  for (const rec of facts.recorded[name] || []) for (const t of tokensOf([rec], Boolean(row.commands))) add(t, rec.file);
  const tokens = rowTokens(row);
  for (const [file, blocks] of facts.testIndex) {
    for (const { body, drives } of blocks) {
      if (!drives.has(name)) continue;
      for (const token of tokens) {
        const at = token.indexOf('--');
        const cmd = at === -1 ? token : at > 0 ? token.slice(0, at - 1) : null;
        const flag = at === -1 ? null : token.slice(at);
        if ((!cmd || passedCommand(cmd).test(body)) && (!flag || passedLiteral(flag).test(body))) add(token, file);
      }
    }
  }
  return found;
}

// The test the ledger names for a token: the one it named before while that still passes it, else the script's own test, else a
// recording, else the first.
function pickPasser(name, files, old) {
  if (old && files.has(old)) return old;
  const all = [...files].sort();
  const own = `scripts/tests/${name.replace(/\.js$/, '')}.test.js`;
  return all.find((f) => f === own || (f.startsWith('scripts/tests/') && f.endsWith(`/${own.slice('scripts/tests/'.length)}`))) || all.find((f) => f.startsWith('scripts/tests/golden/')) || all[0];
}

// --- the check -----------------------------------------------------------------------------------------------------------------------

/**
 * Every way the ledger and today's code disagree, as messages that say what to do. Empty when they agree.
 * @param {object} ledger the parsed ledger
 * @param {object} facts what discover() answered
 */
function check(ledger, facts) {
  const problems = [];
  const say = (msg) => problems.push(msg);
  const at = (section, id) => `${LEDGER_REL} ${section}[${JSON.stringify(id)}]`;
  for (const section of SECTIONS) if (!ledger[section] || typeof ledger[section] !== 'object') say(`${LEDGER_REL} has no "${section}" object: run \`${REGENERATE}\``);
  if (problems.length) return problems;

  const scriptLive = (name) => Object.prototype.hasOwnProperty.call(facts.scripts, name);

  // 1. Everything that exists today has a row.
  const todo = HAS_PROFILES ? 'what serves it, the profile entry that classifies it, a test that exercises it' : 'what serves it, a test that exercises it';
  const missing = (section, id, what, extra = '') => say(`${what} has no row in ${LEDGER_REL} ${section}: run \`${REGENERATE}\` to add it, then fill in every "TODO" it leaves (${todo})${extra}`);
  for (const { title, status } of facts.docSections) {
    const row = ledger.documented[title];
    if (!row) missing('documented', title, `the capabilities doc section "${title}" (${config.capabilitiesDoc})`, status ? '' : '; a section that lists no capability (limits, what is not covered) is "kind": "guidance"');
    else if (!row.retired && row.status !== status) say(`${at('documented', title)} records the evidence mark "${row.status}", but ${config.capabilitiesDoc} now says "${status}": run \`${REGENERATE}\` to take the new mark, and if the capability lost evidence say why in the commit`);
  }
  for (const key of facts.specKeys) {
    if (!ledger.specFeatures[key]) missing('specFeatures', key, `the App Spec section "${key}" ${TEXT.specKey}`, facts.catalogueKeys.includes(key) ? '' : TEXT.specNotCatalogued);
  }
  for (const flag of facts.featureFlags) if (!ledger.featureFlags[flag]) missing('featureFlags', flag, `the rollout flag "${flag}" ${TEXT.featureFlag}`);
  for (const name of Object.keys(facts.scripts)) if (!ledger.scripts[name]) missing('scripts', name, `the entry script scripts/${name}`);
  for (const h of facts.hooks) {
    if (!facts.exists(h.file)) say(`hooks/hooks.json runs ${h.file}, which does not exist: restore the hook, or remove it from hooks/hooks.json and mark its row in ${LEDGER_REL} hooks "retired" with the reason`);
    if (!ledger.hooks[h.id]) missing('hooks', h.id, `the hook "${h.id}" (hooks/hooks.json)`);
  }
  for (const h of facts.headings) if (!ledger.journeys[h.id]) missing('journeys', h.id, `the skill heading "${h.id}"`, '; set "kind" to "journey" or "guidance"');

  // 2. Every row points at something that exists — or says, with a reason, that it is retired.
  const live = {
    documented: new Set(facts.docSections.map((s) => s.title)),
    specFeatures: new Set(facts.specKeys),
    featureFlags: new Set(facts.featureFlags),
    scripts: new Set(Object.keys(facts.scripts)),
    hooks: new Set(facts.hooks.map((h) => h.id)),
    journeys: new Set(facts.headings.map((h) => h.id)),
  };
  const profileUses = new Map();
  for (const section of SECTIONS) {
    for (const [id, row] of Object.entries(ledger[section])) {
      if (row.retired !== undefined) {
        if (typeof row.retired !== 'string' || !row.retired.trim()) say(`${at(section, id)}: "retired" must be the reason, in words`);
        if (live[section].has(id)) say(`${at(section, id)} is marked retired, but it still exists: remove "retired" from the row`);
        continue;
      }
      if (!live[section].has(id)) {
        say(`${at(section, id)} names something that no longer exists: if it was removed on purpose, set "retired": "<why, and what replaces it>" on the row; if it was renamed, rename the row`);
        continue;
      }
      if (isTodo(row)) { say(`${at(section, id)} still has a "TODO": fill it in`); continue; }
      if (section === 'journeys' && row.kind !== 'journey' && row.kind !== 'guidance') say(`${at(section, id)}: "kind" must be "journey" or "guidance"`);
      if (section === 'documented' && row.kind !== undefined && row.kind !== 'guidance') say(`${at(section, id)}: "kind" is only ever "guidance" (a section that lists no capability); leave it out otherwise`);
      if ((section === 'journeys' || section === 'documented') && row.kind === 'guidance') continue;

      const served = row.servedBy || [];
      if (!served.length) say(`${at(section, id)} has no "servedBy": name the ${facts.operations.length ? 'engine operation ("op:<id>"), ' : ''}entry script ("script:<name>") or hook ("hook:hooks/<file>") that serves it`);
      for (const s of served) {
        if (s.startsWith('op:')) { if (!facts.operations.includes(s.slice(3))) say(`${at(section, id)} is served by ${s}, which ${TEXT.operations} does not register: fix the row, or register the operation`); }
        else if (s.startsWith('script:')) {
          const name = s.slice(7);
          if (!scriptLive(name) || (ledger.scripts[name] && ledger.scripts[name].retired)) say(`${at(section, id)} is served by scripts/${name}, which does not exist (or is retired): point the row at what serves it now`);
        } else if (s.startsWith('hook:')) {
          if (!facts.hooks.some((h) => h.file === s.slice(5))) say(`${at(section, id)} is served by ${s.slice(5)}, which hooks/hooks.json no longer runs: point the row at what serves it now`);
        } else if (!(s === 'agent' && AGENT_SERVED.includes(section))) say(`${at(section, id)}: servedBy "${s}" is neither "op:<id>", "script:<name>" nor "hook:hooks/<file>"${AGENT_SERVED.includes(section) ? ' nor "agent"' : ''}`);
      }
      if (HAS_PROFILES) {
        const ops = served.filter((s) => s.startsWith('op:')).map((s) => `operations.${s.slice(3)}`);
        for (const op of ops) if (!(row.profile || []).includes(op)) say(`${at(section, id)} is served by ${op.replace('operations.', 'op:')} but its "profile" does not list ${op}: add it, so the profile switch that governs it is known`);
        for (const ref of row.profile || []) (profileUses.get(ref) || profileUses.set(ref, []).get(ref)).push(`${section}[${JSON.stringify(id)}]`);
      } else if (row.profile !== undefined) say(`${at(section, id)} has a "profile", but this plugin has no engine profiles: remove it`);

      const tests = row.tests || [];
      if (!tests.some((t) => t.endsWith('.test.js'))) say(`${at(section, id)} names no test file: add at least one *.test.js that exercises it to "tests" (or write one)`);
      for (const t of tests) {
        if (!facts.exists(t)) { say(`${at(section, id)} names the test ${t}, which does not exist: point it at a test that exercises the capability`); continue; }
        if (t.endsWith('.test.js') && facts.tests.has(t) && !exercises(facts.tests.get(t), section, id, row)) {
          say(`${at(section, id)} names the test ${t}, which never mentions it (${section === 'scripts' ? `the script name ${id}` : section === 'hooks' ? `the hook file ${id.slice(id.lastIndexOf('/') + 1)}` : section === 'specFeatures' ? `the key "${id}"` : section === 'featureFlags' ? `the flag "${id}"` : 'any script, hook, operation or feature the row is served by'}): name a test that exercises it`);
        }
      }
      if (section === 'scripts') checkScript(id, row, facts, at, say);
    }
  }

  // 3. The local profile keeps on everything that exists today.
  for (const [ref, users] of profileUses) {
    const m = /^(operations|features)\.(.+)$/.exec(ref);
    if (!m) { say(`${LEDGER_REL} ${users[0]}: profile entry "${ref}" is neither "operations.<id>" nor "features.<key>"`); continue; }
    const [, kind, key] = m;
    const known = kind === 'operations' ? facts.operations.includes(key) : facts.catalogueKeys.includes(key);
    if (!known) { say(`${LEDGER_REL} ${users.join(', ')}: profile entry "${ref}" is not one ${TEXT.catalogue}: fix the row`); continue; }
    const value = (facts.localProfile[kind] || {})[key];
    if (value !== 'on') {
      say(`${TEXT.localProfile} ${value === undefined ? 'no longer classifies' : `sets to "${value}"`} ${ref}, but ${LEDGER_REL} says it exists in the local CLI today (${users.join(', ')}): the local profile must keep on everything the CLI does — set "${key}": "on" under "${kind}" in ${TEXT.localProfile}; to retire the capability instead, mark those rows "retired" with the reason`);
    }
  }

  // 4. Every engine operation is reachable from some row.
  const servedOps = new Set(SECTIONS.flatMap((s) => Object.values(ledger[s]).flatMap((r) => (r.servedBy || []).filter((x) => x.startsWith('op:')).map((x) => x.slice(3)))));
  for (const op of facts.operations) if (!servedOps.has(op)) say(`the engine operation ${op} is served to no ledger row: add "op:${op}" to the servedBy of the capabilities it serves in ${LEDGER_REL}`);
  return problems;
}

function checkScript(name, row, facts, at, say) {
  const fact = facts.scripts[name];
  const where = at('scripts', name);
  const retiredFlags = row.retiredFlags || {};
  for (const [token, why] of Object.entries(retiredFlags)) if (typeof why !== 'string' || !why.trim()) say(`${where}.retiredFlags["${token}"] must be the reason, in words`);
  if (fact.probed !== undefined) {
    // Flags read from the script itself.
    if (fact.probed === null) { say(`scripts/${name} no longer reached validateFlags under the probe (helpers/flag-probe-preload.js): if it parses its own argv now, list its flags under "sourceFlags" instead of "flags"/"commands"`); return; }
    const liveTokens = new Set(rowTokens(fact.probed));
    if (Boolean(row.commands) !== Boolean(fact.probed.commands)) say(`${where} records ${row.commands ? 'subcommands' : 'no subcommands'}, but scripts/${name} now takes ${fact.probed.commands ? 'subcommands' : 'none'}: run \`${REGENERATE}\` and mark what went away retired`);
    const ledgerTokens = new Set(rowTokens({ commands: row.commands, flags: row.flags }));
    for (const token of liveTokens) if (!ledgerTokens.has(token)) say(`scripts/${name} accepts ${token}, which ${where} does not list: run \`${REGENERATE}\` to add it`);
    for (const token of ledgerTokens) {
      if (liveTokens.has(token) || retiredFlags[token]) continue;
      say(`scripts/${name} no longer accepts ${token}, which ${where} says exists today: restore it, or — if it was dropped on purpose — add "${token}": "<why, and what replaces it>" to the row's "retiredFlags"`);
    }
    for (const token of Object.keys(retiredFlags)) if (liveTokens.has(token)) say(`${where}.retiredFlags lists ${token}, but scripts/${name} accepts it again: remove it from "retiredFlags"`);
  } else if (row.flags || row.commands) {
    say(`${where} lists flags read by the probe, but scripts/${name} no longer calls validateFlags: move its flags to "sourceFlags" (checked against the source)`);
  }
  // Flags a script parses itself: named in its source (or in the files its "flagSource" names), as `--<flag>`.
  const sourceText = [fact.source, ...(row.flagSource || []).map((f) => (facts.exists(f) ? fs.readFileSync(resolveNamed(f), 'utf8') : ''))].join('\n');
  for (const flag of row.sourceFlags || []) {
    if (retiredFlags[`--${flag}`]) continue;
    if (!sourceText.includes(`--${flag}`)) say(`scripts/${name} no longer names --${flag}, which ${where}.sourceFlags says it accepts today: restore it, or add "--${flag}": "<why>" to the row's "retiredFlags"`);
  }
  if (fact.probed === undefined) {
    const known = new Set([...(row.sourceFlags || []), ...(row.notFlags || [])].map((f) => `--${f}`));
    for (const token of tokensOf(facts.recorded[name], false)) {
      if (!known.has(token)) say(`a recording (scripts/tests/golden) runs scripts/${name} with ${token}, which ${where} does not classify: add "${token.slice(2)}" to "sourceFlags" if the script accepts it, or to "notFlags" if the recording passes it to show it is refused`);
    }
  }
  // Each flag names the test that passes it ("passedBy"), or is listed as passed by none ("untestedFlags").
  const passing = passingFiles(name, row, facts);
  const tokens = rowTokens(row).filter((t) => !retiredFlags[t]);
  const passedBy = row.passedBy || {};
  const untested = new Set(row.untestedFlags || []);
  for (const t of tokens) {
    const files = passing.get(t);
    const named = passedBy[t];
    if (named) {
      if (untested.has(t)) say(`${where} lists ${t} under both "passedBy" and "untestedFlags": run \`${REGENERATE}\``);
      if (!files || !files.has(named)) {
        say(`${where}.passedBy says ${named} runs scripts/${name} with ${t}, but it no longer does: ${files ? `run \`${REGENERATE}\` to name one that does (${[...files].sort()[0]})` : `add a test that runs the script with ${t} and asserts what it changes, or — only if that is not possible yet — run \`${REGENERATE}\` to list it under "untestedFlags"`}`);
      }
    } else if (!untested.has(t)) {
      say(files ? `${where} does not name the test that runs scripts/${name} with ${t}: run \`${REGENERATE}\` to record it under "passedBy"`
        : `no test passes ${t} to scripts/${name}: add a test (or a recording case) that runs the script with ${t}, or — only if that is not possible yet — run \`${REGENERATE}\` to list it under "untestedFlags"`);
    } else if (files) say(`${where}.untestedFlags lists ${t}, which ${[...files].sort()[0]} now passes: run \`${REGENERATE}\` to move it to "passedBy"`);
  }
  for (const t of Object.keys(passedBy)) if (!tokens.includes(t)) say(`${where}.passedBy names ${t}, which the row no longer lists: run \`${REGENERATE}\` to drop it`);
  for (const t of untested) if (!tokens.includes(t)) say(`${where}.untestedFlags lists ${t}, which the row no longer lists: run \`${REGENERATE}\` to drop it`);
}

// --- generation ------------------------------------------------------------------------------------------------------------------------

// Tests ranked by how often they name the anchor; a file named after it first.
function rankTests(facts, pattern, prefer) {
  return [...facts.tests.entries()]
    .map(([file, text]) => ({ file, n: (text.match(pattern) || []).length, named: prefer && file.includes(prefer) }))
    .filter((r) => r.n > 0)
    .sort((a, b) => (b.named - a.named) || (b.n - a.n) || (a.file < b.file ? -1 : 1))
    .map((r) => r.file);
}

const kebab = (s) => s.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();

function scriptRow(name, facts, old = {}) {
  const fact = facts.scripts[name];
  const ops = facts.operations.filter((id) => fact.source.includes(`'${id}'`));
  const row = { servedBy: [...ops.map((o) => `op:${o}`), `script:${name}`], ...withProfile(ops.map((o) => `operations.${o}`)) };
  if (fact.probed && fact.probed.commands) {
    row.commands = { ...fact.probed.commands };
    for (const [cmd, flags] of Object.entries(old.commands || {})) row.commands[cmd] = [...new Set([...(row.commands[cmd] || []), ...flags])];
    row.commands = sorted(row.commands);
  } else if (fact.probed) row.flags = [...new Set([...fact.probed.flags, ...(old.flags || [])])];
  if (old.sourceFlags || fact.probed === undefined) row.sourceFlags = old.sourceFlags || [...tokensOf(facts.recorded[name], false)].map((t) => t.slice(2));
  if (old.flagSource) row.flagSource = old.flagSource;
  if (old.notFlags || fact.probed === undefined) row.notFlags = old.notFlags || [];
  if (old.retiredFlags) row.retiredFlags = old.retiredFlags;
  const base = name.replace(/\.js$/, '');
  const own = [...facts.tests.keys()].find((f) => f.startsWith('scripts/tests/') && f.endsWith(`/${base}.test.js`));
  const tests = facts.tests.has(own) ? [own] : rankTests(facts, new RegExp(scriptMention(name).source, 'g')).slice(0, 1);
  if (fs.existsSync(path.join(GOLDEN, `cli-${base}.json`))) tests.push(`scripts/tests/golden/cli-${base}.json`);
  row.tests = old.tests || (tests.length ? tests : ['TODO']);
  const passing = passingFiles(name, row, facts);
  const tokens = rowTokens(row).filter((t) => !(row.retiredFlags || {})[t]);
  row.passedBy = {};
  for (const t of tokens) if (passing.has(t)) row.passedBy[t] = pickPasser(name, passing.get(t), (old.passedBy || {})[t]);
  row.untestedFlags = tokens.filter((t) => !passing.has(t)).sort();
  return row;
}

/** A copy of `ledger` with a row for everything new and the derived fields refreshed. Nothing is removed. */
function generate(ledger, facts) {
  const next = Object.fromEntries(SECTIONS.map((s) => [s, { ...((ledger || {})[s] || {}) }]));
  next.about = (ledger && ledger.about) || config.about;
  for (const { title, status } of facts.docSections) {
    next.documented[title] = next.documented[title] ? { ...next.documented[title], status } : { status, servedBy: ['TODO'], ...withProfile([]), tests: ['TODO'] };
  }
  for (const key of facts.specKeys) {
    if (next.specFeatures[key]) continue;
    const [base] = key.split('.');
    const tests = rankTests(facts, specKeyPattern(base), kebab(base)).slice(0, 2);
    next.specFeatures[key] = {
      servedBy: [...facts.specOperations.map((o) => `op:${o}`), `script:${config.specScript}`],
      ...withProfile([`features.${key}`, ...facts.specOperations.map((o) => `operations.${o}`)]),
      tests: tests.length ? tests : ['TODO'],
    };
  }
  for (const flag of facts.featureFlags) if (!next.featureFlags[flag]) next.featureFlags[flag] = { servedBy: ['TODO'], ...withProfile([]), tests: rankTests(facts, new RegExp(word(flag).source, 'g')).slice(0, 2) };
  for (const name of Object.keys(facts.scripts)) {
    const old = next.scripts[name];
    if (old && old.retired) continue;
    next.scripts[name] = { ...scriptRow(name, facts, old || {}), ...(old && old.note ? { note: old.note } : {}) };
  }
  for (const h of facts.hooks) {
    if (next.hooks[h.id]) continue;
    const base = path.basename(h.file, '.js');
    const tests = rankTests(facts, new RegExp(scriptMention(`${base}.js`).source, 'g'), base).slice(0, 2);
    next.hooks[h.id] = { servedBy: [`hook:${h.file}`], ...withProfile([]), tests: tests.length ? tests : ['TODO'] };
  }
  for (const h of facts.headings) {
    if (next.journeys[h.id]) continue;
    const ops = [...new Set(h.scripts.flatMap((s) => (next.scripts[s] ? next.scripts[s].profile || [] : [])))];
    const tests = h.scripts.map((s) => (next.scripts[s] ? next.scripts[s].tests.find((t) => t.endsWith('.test.js')) : null)).filter(Boolean);
    next.journeys[h.id] = { kind: 'TODO', servedBy: h.scripts.length ? h.scripts.map((s) => `script:${s}`) : ['agent'], ...withProfile(ops), tests: [...new Set(tests)].slice(0, 3) };
  }
  return { about: next.about, ...Object.fromEntries(SECTIONS.map((s) => [s, s === 'documented' || s === 'journeys' ? next[s] : sorted(next[s])])) };
}

function readLedger(file = LEDGER_FILE) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
}

// Short arrays on one line, so the ledger stays readable and a diff shows the one flag that changed.
function formatLedger(ledger) {
  return `${JSON.stringify(ledger, null, 2).replace(/\[\s+([^[\]{}]*?)\s+\]/g, (all, inner) => {
    const one = `[${inner.split(/,\s*\n\s*/).join(', ')}]`;
    return one.length <= 160 ? one : all;
  })}\n`;
}

/** Counts for a report: rows per section, scripts, flags, which a test passes, and what nothing exercises. */
function summarize(ledger) {
  const live = (s) => Object.entries(ledger[s] || {}).filter(([, r]) => !r.retired);
  const scripts = live('scripts');
  const kinds = (s, k) => live(s).filter(([, r]) => r.kind === k).length;
  return {
    documented: live('documented').length - kinds('documented', 'guidance'),
    ...(HAS_SPEC ? { specFeatures: live('specFeatures').length } : {}),
    ...(HAS_FLAGS ? { featureFlags: live('featureFlags').length } : {}),
    hooks: live('hooks').length,
    journeys: kinds('journeys', 'journey'),
    guidance: kinds('journeys', 'guidance') + kinds('documented', 'guidance'),
    scripts: scripts.length,
    flags: scripts.reduce((n, [, r]) => n + rowTokens(r).filter((t) => !(r.retiredFlags || {})[t]).length, 0),
    passedFlags: scripts.reduce((n, [, r]) => n + Object.keys(r.passedBy || {}).length, 0),
    untestedFlags: scripts.flatMap(([n, r]) => (r.untestedFlags || []).map((t) => `${n} ${t}`)),
    ...(HAS_PROFILES ? { unclassified: SECTIONS.flatMap((s) => live(s).filter(([, r]) => r.kind !== 'guidance' && !(r.profile || []).length).map(([id]) => `${s}:${id}`)) } : {}),
  };
}

module.exports = {
  config, LEDGER_REL, LEDGER_FILE, REGENERATE, SECTIONS, docSections, skillHeadings, hookEntries, recordedArgv, probeScripts,
  discover, check, generate, readLedger, formatLedger, summarize, rowTokens, passingFiles, indexTests,
};

if (require.main === module) {
  (async () => {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'capability-ledger-'));
    try {
      const ledger = readLedger();
      const facts = await discover(workDir, { ledger });
      const next = generate(ledger, facts);
      if (process.argv.includes('--write')) fs.writeFileSync(LEDGER_FILE, formatLedger(next));
      const problems = check(next, facts);
      process.stdout.write(`${JSON.stringify(summarize(next), null, 2)}\n`);
      for (const p of problems) process.stdout.write(`- ${p}\n`);
      process.exitCode = problems.length ? 1 : 0;
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  })().catch((err) => { process.stderr.write(`${err.stack || err}\n`); process.exitCode = 2; });
}
