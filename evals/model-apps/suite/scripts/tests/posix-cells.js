'use strict';
// The tests that skip on Windows and run on Linux or macOS, and a runner that proves they ran there.
//
// node:test reports a skipped test as passed, so a test that only a POSIX cell can run (a real signal, a permission bit, /proc)
// would stay green on every cell if it skipped there too, for whatever reason, and nobody would see it. CELLS below lists every
// such test in scripts/tests and engine/tests, with the platforms it must run on; posix-cells.test.js scans the sources and fails
// when a test that skips on Windows is not listed (or a listed one no longer does). ACCOUNT_CELLS adds, by hand, the tests whose skip
// the account decides rather than the platform. Run on a Linux or macOS cell, this file runs
// the listed files and fails when a listed test meant for that platform is skipped, todo, failed or not found:
//
//   node scripts/tests/posix-cells.js        (from evals/model-apps/suite; the ubuntu and macos cells of test-model-apps-scripts run it)
//
// A test "skips on Windows" when its skip is decided by the platform where the test is declared: a `skip` option (written in place,
// shorthand for a file-level `const skip = …` or a loop's row, or a file-level options object such as `onlyPosix`), or an `if (…)`
// in the test's own body that returns the test's `t.skip(…)` or a file-level helper that calls `.skip(`. A test declared in a loop
// over an array written in place is read once per row, with the row's values, and listed by the name that row gives it. A condition
// is read as the platform's when it names process.platform, process.getuid/geteuid or os.platform(), or a file-level constant or a
// row value made from them (WINDOWS, POSIX). It is evaluated as each of win32, linux and darwin would answer it, as an unprivileged
// user (getuid 1000; Windows has none) with no environment; any other name in it is tried both true and false. A skip decided
// inside some other helper is out of reach here; the scan reports what it cannot read rather than guess.
const { TESTS_ROOT } = require('./helpers/plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { blankLiterals } = require('../../../../../plugins/model-apps/engine/features/pages/source-literals.js');

const FOLDERS = [path.join('scripts', 'tests'), path.join('engine', 'tests')];
const POSIX_PLATFORMS = ['linux', 'darwin'];
const PLATFORMS = ['win32', ...POSIX_PLATFORMS];

// `name` is the test's name; a `${…}` the scan could not make (a loop over values it does not see) stands for whatever it makes.
const CELLS = [
  { file: "scripts/tests/build/token-helper-lifetime.test.js", name: "connector.js: a real SIGINT while its preflight reads the tokens stops both Azure CLI trees, pac is never asked, and the process still ends by the signal (POSIX)", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/cli/solution-settings-snapshot.test.js", name: "POSIX: the settings copy is 0600 in a folder that is 0700 and the current user's, whatever the umask, with the work folder made ${} — read while pac runs, and gone afterwards", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/cli/solution-settings-snapshot.test.js", name: "the settings copy is removed when the process is sent SIGINT while pac runs — and the process then ends as SIGINT ends it, not by exiting", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/cli/solution-settings-snapshot.test.js", name: "the settings copy is removed when the process is sent SIGTERM while pac runs — and the process then ends as SIGTERM ends it, not by exiting", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/cli/solution-settings-snapshot.test.js", name: "the settings copy is removed when the process is sent SIGHUP while pac runs — and the process then ends as SIGHUP ends it, not by exiting", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/genpage/generate-page-manifest.test.js", name: "a leaf whose probe fails with anything but ENOENT is refused as unsafe (POSIX)", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/genpage/generate-page-manifest.test.js", name: "--force keeps the replaced file's permission bits (POSIX)", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/build-write-parts-compat.test.js", name: "engine route: a real SIGINT to the process while the credential is read stops the Azure CLI, and the process still ends by the signal (POSIX)", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/exit-cleanup.test.js", name: "real process: SIGINT runs the cleanup, and the process then ends BY SIGINT — the status a process that had no handler would have had", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/exit-cleanup.test.js", name: "real process: SIGTERM runs the cleanup, and the process then ends BY SIGTERM — the status a process that had no handler would have had", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/exit-cleanup.test.js", name: "real process: SIGHUP runs the cleanup, and the process then ends BY SIGHUP — the status a process that had no handler would have had", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/exit-cleanup.test.js", name: "real process: a program that has its own SIGTERM handler keeps it — the cleanup runs and the handler decides how the process ends", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/exit-cleanup.test.js", name: "real process: a program whose own one-shot SIGTERM handler, registered before the cleanup, begins an asynchronous shutdown keeps the decision when the signal is delivered from outside", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/exit-cleanup.test.js", name: "real process: a program whose own one-shot SIGTERM handler, registered after the cleanup, begins an asynchronous shutdown keeps the decision when the signal is delivered from outside", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/exit-cleanup.test.js", name: "real process: and so does a one-shot SIGTERM handler that the program PREPENDS after the cleanup, when the signal is delivered from outside", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/host-node-sources.test.js", name: "node sources (Linux): folders and files are opened through their parent's descriptor — declared as descriptors, not as hosting", runsOn: ["linux"] },
  { file: "scripts/tests/hosts/host-node-sources.test.js", name: "node sources (POSIX): a named pipe is not-a-file and never blocks the read", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/killed-run-workspaces.test.js", name: "REAL KILL: a workspace lent to a program that outlives the run that made it (an ordinary child, as pac is started) is kept while the program runs — the program finishes its work in it — and is taken only when it is old", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/killed-run-workspaces.test.js", name: "POSIX: a run that is signalled while pac runs takes the workspace it lent to pac and the plugin's folder with it, and ends BY the signal", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/private-folder-lockdown.test.js", name: "POSIX, the real file system: under a umask of 022 a temporary folder made by the lock-down is 0700 the moment it exists — before anything is set on it", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/private-folder-lockdown.test.js", name: "POSIX, the real file system: a link in the folder's place is refused and what it points at keeps its permissions; a folder with special bits ends 0700", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/private-folder-lockdown.test.js", name: "POSIX, the real file system, a stated limit: a folder put at the name after the lock-down is the folder the file is made in — the file is 0600, the folder is not the one that was set", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/private-folder-lockdown.test.js", name: "POSIX, the real file system: of two folders named `plan` and `plan\\`, the one that is named is the one made private and written in; the other is untouched", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/private-folder.test.js", name: "POSIX: with the real file system — a folder made 0777, a file made under a hostile umask — the folder is 0700 and the file 0600, owned by the current user, and holds exactly the bytes", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/process-owner.test.js", name: "REAL PROCESSES (Linux): a record whose start differs from the live process's is a pid handed out again — gone; the same start is alive", runsOn: ["linux"] },
  { file: "scripts/tests/hosts/process-runner.test.js", name: "killProcessTree ends a real POSIX child and the grandchild it started, through the real ps", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/process-runner.test.js", name: "startTree: with the process that made it ended in any way, the call takes its whole tree with it", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/temp-workspace.test.js", name: "POSIX: a plugin's folder that is a link, that others can write to, or that another user owns is not used", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/temp-workspace.test.js", name: "POSIX: a link in the plugin's folder — to a folder that holds a record of a dead run — is not followed, and a file is not a workspace", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/temp-workspace.test.js", name: "POSIX: a record that is a link is no record: it could point at a file that names any pid", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/temp-workspace.test.js", name: "POSIX: SIGTERM ends a run that holds a workspace BY the signal, as it ends a process with no listener — no JavaScript runs, so the workspace is left for the next run's sweep", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/temp-workspace.test.js", name: "POSIX: a plugin's folder this user owns but cannot add to (mode 0500) is not a reason to fail: the workspace is made in the temp folder", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/temp-workspace.test.js", name: "POSIX: nothing is held — the folder is judged by one lstat, before anything could change — and the folder holds only the workspace", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/temp-workspace.test.js", name: "POSIX: no access list is set on a folder this process makes — the mode is — and the Windows maker is never asked", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/temp-workspace.test.js", name: "POSIX: a record beside a folder that is really a link, or that is a file, or a record that is itself a link or a folder, is left alone — nothing is followed", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/temp-workspace.test.js", name: "POSIX: a cursor that is a link is no cursor — it is not followed, and what it points at is not written to — and a sweep that has no use for a cursor does not remove a link either", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/support/telemetry-native-exec.test.js", name: "a non-executable pac earlier on PATH does not hide a runnable one (macOS/Linux)", runsOn: ["linux", "darwin"] },
];

// The tests that skip when the ACCOUNT reads or removes past a denial, not by the platform, so the scan cannot see them: a hosted
// Windows runner's administrator holds the backup and restore privileges and goes past a denying entry (Node opens and removes with
// backup semantics), so there they skip, with their reason. The Linux and macOS runners' accounts are not root, so those cells are
// where a denial is shown to hold, and a skip there must fail the cell. Listed by hand; posix-cells.test.js checks each is declared.
const ACCOUNT_CELLS = [
  { file: "scripts/tests/hosts/host-node-sources.test.js", name: "node sources: a file the account cannot read is denied, and a folder it cannot list fails the prefix that covers it", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/hosts/host-node-storage.test.js", name: "a release whose folder will not go keeps it recorded and registered — a leftover the next open removes — and does not forget it", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/teardown/teardown-plan-command-records.test.js", name: "DECLARED DIFFERENCE — a receipt this account may not read: the route as declared", runsOn: ["linux", "darwin"] },
  { file: "scripts/tests/teardown/teardown-plan-command-records.test.js", name: "DECLARED DIFFERENCE — a workspace folder this account may not list: the route as declared", runsOn: ["linux", "darwin"] },
];

const PLATFORM_WORD = /\bprocess\s*\.\s*(?:platform|getuid|geteuid)\b|\bos\s*\.\s*platform\s*\(/;

// The index of the bracket that closes the one at `open`, in source whose strings, templates, comments and regular expressions
// are blanked (blankLiterals keeps every offset), so a bracket in text is not counted.
function closing(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if ('([{'.includes(code[i])) depth++;
    else if (')]}'.includes(code[i]) && --depth === 0) return i;
  }
  return -1;
}

// The [start, end) of each top-level comma-separated part between the brackets at `open` and `close`.
function partsOf(code, open, close) {
  const parts = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i < close; i++) {
    if ('([{'.includes(code[i])) depth++;
    else if (')]}'.includes(code[i])) depth--;
    else if (code[i] === ',' && depth === 0) { parts.push([start, i]); start = i + 1; }
  }
  if (code.slice(start, close).trim()) parts.push([start, close]);
  return parts;
}

// Where the expression that starts at `from` ends: the first `;`, or the `,` or closing bracket of what holds it, at its own depth.
function expressionEnd(code, from) {
  let depth = 0;
  for (let i = from; i < code.length; i++) {
    if ('([{'.includes(code[i])) depth++;
    else if (')]}'.includes(code[i])) { if (depth === 0) return i; depth--; } else if ((code[i] === ',' || code[i] === ';') && depth === 0) return i;
  }
  return code.length;
}

// A test's name as written: a string, or a template, made with the loop's row when it is declared in a loop over an array written in
// place (`context`); a template part it cannot make is kept as `${}`. Anything else is not read (null).
//   'a real SIGINT …'       "…"       `real process: ${signal} runs the cleanup …`
function nameOf(raw, context = {}) {
  const text = raw.trim();
  if (/^(['"])[\s\S]*\1$/.test(text)) return vm.runInNewContext(text);
  if (!/^`[\s\S]*`$/.test(text)) return null;
  try { return vm.runInNewContext(text, { ...context }); } catch { /* a part names what the scan does not know: kept as a pattern */ }
  let body = '';
  for (let i = 1; i < text.length - 1; i++) {
    if (text[i] === '\\') { body += text[i] + text[i + 1]; i++; } else if (text[i] === '$' && text[i + 1] === '{') {
      let depth = 0;
      let j = i + 1;
      for (; j < text.length; j++) if (text[j] === '{') depth++; else if (text[j] === '}' && --depth === 0) break;
      body += '\u0000';
      i = j;
    } else body += text[i];
  }
  return vm.runInNewContext(`\`${body}\``).split('\u0000').join('${}');
}

const lineAt = (text, at) => text.slice(0, at).split('\n').length;

function scanSource(text, file) {
  // A file that never names the platform has no skip of the platform's (and most do not: lexing all of them takes seconds).
  if (!PLATFORM_WORD.test(text)) return { cells: [], issues: [] };
  const code = blankLiterals(text);
  const raw = (start, end) => text.slice(start, end).trim();
  const issues = [];

  // `const NAME = …;` anywhere in the file, by name (the first one), for options objects, `skip` and platform constants.
  const declared = new Map();
  for (const m of code.matchAll(/(?<![\w$.])(?:const|let|var)\s+([\w$]+)\s*=/g)) {
    const from = m.index + m[0].length;
    if (!declared.has(m[1])) declared.set(m[1], { from, end: expressionEnd(code, from) });
  }
  // The platform's constants: declared from the platform's words or from another of them.
  const platformNames = new Set();
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, { from, end }] of declared) {
      if (platformNames.has(name)) continue;
      const expr = code.slice(from, end);
      if (PLATFORM_WORD.test(expr) || [...platformNames].some((n) => new RegExp(`(?<![\\w$.])${n.replace(/\$/g, '\\$')}(?![\\w$])`).test(expr))) { platformNames.add(name); grew = true; }
    }
  }
  const isPlatform = (expr) => PLATFORM_WORD.test(expr) || [...platformNames].some((n) => new RegExp(`(?<![\\w$.])${n.replace(/\$/g, '\\$')}(?![\\w$])`).test(expr));

  // File-level helpers that skip a test: a function (or an arrow assigned to a name) whose body calls `.skip(`.
  const skipHelpers = new Set();
  for (const m of code.matchAll(/\bfunction\s+([\w$]+)\s*\(/g)) {
    const open = code.indexOf('{', closing(code, m.index + m[0].length - 1));
    if (open > 0 && /\.skip\s*\(/.test(code.slice(open, closing(code, open)))) skipHelpers.add(m[1]);
  }
  for (const [name, { from, end }] of declared) if (/^\s*(?:async\s+)?(?:\([^)]*\)|[\w$]+)\s*=>/.test(code.slice(from, end)) && /\.skip\s*\(/.test(code.slice(from, end))) skipHelpers.add(name);

  // Loops a test may be declared in, over an array written in place: each row binds the loop's names (`const [how, detached, skip]`
  // or `const signal`) to the row's expressions, so a test made per row is read per row. `rows` is null for any other loop.
  const loops = [];
  for (const m of code.matchAll(/\bfor\s*\(\s*(?:const|let|var)\s+/g)) {
    const open = code.indexOf('(', m.index);
    const headerClose = closing(code, open);
    const of = /\s+of\s+/.exec(code.slice(m.index + m[0].length, headerClose));
    if (headerClose < 0 || !of) continue;
    const pattern = code.slice(m.index + m[0].length, m.index + m[0].length + of.index).trim();
    const names = /^[\w$]+$/.test(pattern) ? [pattern] : /^\[[\w$\s,]*\]$/.test(pattern) ? pattern.slice(1, -1).split(',').map((n) => n.trim()) : null;
    const it = m.index + m[0].length + of.index + of[0].length;
    let rows = null;
    if (names && code[it] === '[' && !code.slice(closing(code, it) + 1, headerClose).trim()) {
      rows = [];
      for (const [s, e] of partsOf(code, it, closing(code, it))) {
        if (pattern.startsWith('[')) {
          const at = s + code.slice(s, e).indexOf('[');
          if (!code.slice(s, e).trim().startsWith('[')) { rows = null; break; }
          const items = partsOf(code, at, closing(code, at));
          rows.push(Object.fromEntries(names.map((n, i) => [n, items[i] ? raw(items[i][0], items[i][1]) : 'undefined']).filter(([n]) => n)));
        } else rows.push({ [names[0]]: raw(s, e) });
      }
    }
    const after = headerClose + 1 + (code.slice(headerClose + 1).length - code.slice(headerClose + 1).trimStart().length);
    loops.push({ start: after, end: code[after] === '{' ? closing(code, after) : expressionEnd(code, after), rows });
  }
  // Every combination of the rows of the literal loops around `at`, outermost first ([{}] when there are none).
  const bindingsAt = (at) => loops.filter((l) => l.rows && l.start <= at && at < l.end).sort((a, b) => a.start - b.start)
    .reduce((combos, l) => combos.flatMap((c) => l.rows.map((row) => ({ ...c, ...row }))), [{}]);
  const bindsAt = (name, at) => loops.some((l) => l.rows && l.start <= at && at < l.end && l.rows.some((row) => name in row));

  // The `skip` conditions an options argument gives: in place, shorthand, spread from or named as a file-level object.

  const optionConditions = (start, end, seen = new Set()) => {
    const text0 = code.slice(start, end).trim();
    const at = start + code.slice(start, end).indexOf(text0);
    if (/^[\w$]+$/.test(text0)) {
      const d = declared.get(text0);
      return d && !seen.has(text0) ? optionConditions(d.from, d.end, new Set([...seen, text0])) : [];
    }
    if (!text0.startsWith('{')) return [];
    const out = [];
    for (const [s, e] of partsOf(code, at, closing(code, at))) {
      const prop = code.slice(s, e);
      const colon = /^\s*skip\s*:/.exec(prop);
      if (colon) out.push({ expr: raw(s + colon[0].length, e), at: s });
      else if (/^\s*skip\s*$/.test(prop)) {
        // A loop's row that binds `skip` shadows a file-level `const skip`.
        const d = !bindsAt('skip', s) && declared.get('skip');
        out.push({ expr: d ? raw(d.from, d.end) : 'skip', at: s });
      } else {
        const spread = /^\s*\.\.\.\s*([\w$]+)\s*$/.exec(prop);
        if (spread && declared.has(spread[1]) && !seen.has(spread[1])) out.push(...optionConditions(declared.get(spread[1]).from, declared.get(spread[1]).end, new Set([...seen, spread[1]])));
      }
    }
    return out;
  };

  const calls = [];
  for (const m of code.matchAll(/(?<![\w$.])(?:[\w$]+\.)?(?:test|it)\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = closing(code, open);
    if (close < 0) continue;
    const parts = partsOf(code, open, close);
    if (parts.length < 2) continue;
    const [cbStart, cbEnd] = parts[parts.length - 1];
    const head = /^\s*(?:async\s+)?(?:function\s*[\w$]*\s*\(\s*([\w$]*)|\(\s*([\w$]*)|([\w$]+)\s*=>)/.exec(code.slice(cbStart, cbEnd));
    if (!head) continue;
    calls.push({ at: m.index, open, close, parts, cbStart, cbEnd, context: head[1] || head[2] || head[3] || '' });
  }

  const conditionsOf = new Map(calls.map((call) => [call, []]));
  for (const call of calls) {
    for (const [s, e] of call.parts.slice(1, -1)) conditionsOf.get(call).push(...optionConditions(s, e));
  }
  // `if (…) return t.skip(…)`, `if (…) { cannot(t, …); return; }`: the test is the innermost one whose body holds the `if`.
  for (const m of code.matchAll(/\bif\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = closing(code, open);
    const owner = calls.filter((c) => c.cbStart < m.index && m.index < c.cbEnd).sort((a, b) => b.cbStart - a.cbStart)[0];
    if (!owner || close < 0) continue;
    const then = /^\s*(?:\{\s*)?(?:return\s+)?(?:([\w$]+)\.skip|([\w$]+))\s*\(/.exec(code.slice(close + 1, close + 400));
    if (!then || !((then[1] && then[1] === owner.context) || (then[2] && skipHelpers.has(then[2])))) continue;
    conditionsOf.get(owner).push({ expr: raw(open + 1, close), at: m.index });
  }

  const cells = [];
  const seenCells = new Set();
  for (const call of calls) {
    const line = lineAt(text, call.at);
    const where = `${file}:${line}`;
    for (const bound of bindingsAt(call.at)) {
      const boundPlatform = Object.keys(bound).filter((n) => isPlatform(blankLiterals(bound[n])));
      const conditions = conditionsOf.get(call).filter((c) => isPlatform(blankLiterals(c.expr))
        || boundPlatform.some((n) => new RegExp(`(?<![\\w$.])${n.replace(/\$/g, '\\$')}(?![\\w$])`).test(blankLiterals(c.expr))));
      if (!conditions.length) continue;
      const values = {};
      for (const [n, expr] of Object.entries(bound)) { try { values[n] = vm.runInNewContext(`(${expr})`); } catch { /* left out of the name */ } }
      const name = nameOf(text.slice(call.parts[0][0], call.parts[0][1]), values);
      if (name === null) { issues.push(`${where}: a test whose skip is the platform's has a name that is not a string or template`); continue; }
      const skips = {};
      for (const platform of PLATFORMS) {
        skips[platform] = false;
        for (const { expr } of conditions) {
          const answer = evaluate(expr, platform, { declared, text, platformNames, bound });
          if (answer.error) { issues.push(`${where}: the skip condition \`${expr}\` cannot be read as ${platform} would answer it (${answer.error})`); skips[platform] = null; break; }
          if (answer.always) skips[platform] = true;
        }
      }
      if (Object.values(skips).includes(null) || !skips.win32) continue;
      const runsOn = POSIX_PLATFORMS.filter((p) => !skips[p]);
      if (!runsOn.length) { issues.push(`${where}: "${name}" skips on every platform`); continue; }
      const cell = { file: file.split(path.sep).join('/'), name, runsOn };
      if (!seenCells.has(JSON.stringify(cell))) { seenCells.add(JSON.stringify(cell)); cells.push(cell); }
    }
  }
  return { cells, issues };
}

// Whether `expr` is truthy as `platform` would answer it, for every value of the names it uses that are not the platform's
// (`always`), tried true and false. The platform's constants, and the names a loop's row binds (`bound`), are made as that platform
// would make them.
function evaluate(expr, platform, { declared, text, platformNames, bound = {} }) {
  const processStub = { platform, env: {}, ...(platform === 'win32' ? {} : { getuid: () => 1000, geteuid: () => 1000 }) };
  const base = { process: processStub, os: { platform: () => platform } };
  for (const [name, { from, end }] of declared) {
    if (!platformNames.has(name)) continue;
    try { base[name] = vm.runInNewContext(`(${text.slice(from, end)})`, { ...base }); } catch { /* left to be tried as unknown below */ }
  }
  for (const [name, value] of Object.entries(bound)) {
    try { base[name] = vm.runInNewContext(`(${value})`, { ...base }); } catch { /* left to be tried as unknown below */ }
  }
  const unknown = [];
  for (let tries = 0; tries < 8; tries++) {
    try {
      const answers = [];
      for (let bits = 0; bits < 2 ** unknown.length; bits++) {
        const given = Object.fromEntries(unknown.map((name, i) => [name, Boolean(bits & (1 << i))]));
        answers.push(Boolean(vm.runInNewContext(`(${expr})`, { ...base, ...given })));
      }
      return { always: answers.every(Boolean) };
    } catch (error) {
      const missing = /^([\w$]+) is not defined$/.exec(error && error.message);
      if (!(error instanceof Error) && !missing) return { error: String(error) };
      if (!missing || error.name !== 'ReferenceError') return { error: error.message };
      unknown.push(missing[1]);
    }
  }
  return { error: 'too many names it does not know' };
}

function testFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.test.js')) out.push(path.relative(root, full));
    }
  };
  for (const folder of FOLDERS) if (fs.existsSync(path.join(root, folder))) walk(path.join(root, folder));
  return out.sort();
}

// Every test in the plugin's test folders that skips on Windows and runs on Linux or macOS. `read` is a seam for posix-cells.test.js.
function scan({ root = TESTS_ROOT, read = (file) => fs.readFileSync(path.join(root, file), 'utf8') } = {}) {
  const cells = [];
  const issues = [];
  for (const file of testFiles(root)) {
    const found = scanSource(read(file), file);
    cells.push(...found.cells);
    issues.push(...found.issues);
  }
  return { cells, issues };
}

const nameMatcher = (name) => new RegExp(`^${name.split('${}').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]*?')}$`);

// What a run's tests say of the cells meant for `platform`: each found at least once, and every test it names ran and passed.
function verdictOf(cells, tests, platform, root = TESTS_ROOT) {
  const problems = [];
  let required = 0;
  // node:test names a file as the module loader found it, through every link: on macOS a file under the temp folder
  // /var/folders/… is reported as /private/var/folders/…, as is a checkout reached through a linked folder. A path that cannot be
  // resolved (gone, or never there) is compared as it is.
  const seen = new Map();
  const real = (file) => {
    const abs = path.resolve(root, file);
    if (!seen.has(abs)) { try { seen.set(abs, fs.realpathSync(abs)); } catch { seen.set(abs, abs); } }
    return seen.get(abs);
  };
  for (const cell of cells) {
    if (!cell.runsOn.includes(platform)) continue;
    required++;
    const matches = nameMatcher(cell.name);
    const found = tests.filter((t) => t.file && real(t.file) === real(cell.file) && matches.test(t.name));
    const where = `${cell.file}: "${cell.name}"`;
    if (!found.length) problems.push(`${where} was not run`);
    for (const t of found) {
      if (t.skip !== false && t.skip !== undefined) problems.push(`${where} was skipped${typeof t.skip === 'string' ? `: ${t.skip}` : ''}`);
      else if (t.todo !== false && t.todo !== undefined) problems.push(`${where} is todo`);
      else if (!t.passed) problems.push(`${where} failed`);
    }
  }
  return { required, problems };
}

// `platform`, `cells`, `run`, `root` and `write` are seams for posix-cells.test.js.
function main({ platform = process.platform, cells = [...CELLS, ...ACCOUNT_CELLS], root = TESTS_ROOT, run, write = (text) => process.stdout.write(text) } = {}) {
  if (!POSIX_PLATFORMS.includes(platform)) {
    write(`\n=== POSIX cells ===\n  FAIL  the listed tests run on ${POSIX_PLATFORMS.join(' and ')}; this is ${platform}\n`);
    return 1;
  }
  const { runPluginSuite, reportStrayFolders, summarize } = require('../run-tests.js');
  const { reportAzCalls } = require('./helpers/az-guard.js');
  const { runWithResults } = require('./helpers/test-results.js');
  const runSuite = run || ((files, options) => runWithResults(files, { ...options, run: runPluginSuite }));
  const files = [...new Set(cells.filter((c) => c.runsOn.includes(platform)).map((c) => c.file))];
  const started = Date.now();
  const result = files.length ? runSuite(files, { cwd: root }) : { status: 0, left: [], made: [], kept: [], azCalls: [], tests: [] };
  const { required, problems } = verdictOf(cells, result.tests || [], platform, root);
  write(`${reportStrayFolders(result)}${reportAzCalls(result.azCalls)}${problems.map((p) => `  ${p}\n`).join('')}`);
  const { lines, exitCode } = summarize([
    { name: `the ${files.length} file(s) that hold the POSIX tests`, ok: result.status === 0 },
    { name: `every one of the ${required} listed test(s) meant for ${platform} ran (${problems.length} did not)`, ok: problems.length === 0 },
    { name: 'nothing left in the temporary folder', ok: result.left.length === 0 },
    { name: 'nothing made in the suite or plugin folder', ok: result.made.length === 0 },
    { name: 'no call to the stand-in az (by name, through a shell or the process runner)', ok: result.azCalls.length === 0 },
  ]);
  write(`\n=== POSIX cells, ${platform} (${Math.round((Date.now() - started) / 1000)} s) ===\n${lines.join('\n')}\n`);
  return exitCode;
}

if (require.main === module) process.exit(main());

module.exports = { CELLS, ACCOUNT_CELLS, scan, scanSource, verdictOf, main };
