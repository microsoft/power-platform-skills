'use strict';
// Which entry scripts, commands, options, exit codes and hooks a version has: read from that version itself, so
// something REMOVED shows as well as something added. The options come from the function every script checks them with (flag-spec-preload.js);
// the few scripts that read their own arguments are read from their source.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { CHILDREN, TMP, pool } = require('./setup.js');
const { MODEL_APPS, PCF } = require('./surface-bases.js');

// Never started: it would run a plugin's whole test suite.
const NOT_AN_ENTRY = new Set(['run-tests.js']);
// Options found by reading the source of a script that parses its own arguments: `'--name'` in code. A comment is not read, and an option
// of a program the script starts (npm --silent) is named here so it is not taken for the script's own.
const OTHERS = { 'regenerate-verified-icons': ['no-save', 'silent'], 'launch-playwright-mcp': [], 'smoke-eval': ['spec', 'apply', 'allow-destructive', 'workspace'] };
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([;,{})\]])\s*\/\/.*$/gm, '$1');

function probe(plugin, script, command, n) {
  const dir = fs.mkdtempSync(path.join(TMP, 'probe-'));
  const out = path.join(dir, 'spec.json');
  const env = {};
  for (const key of ['SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'PATHEXT']) if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, { PATH: dir, TEMP: dir, TMP: dir, TMPDIR: dir, HOME: dir, USERPROFILE: dir, FLAG_SPEC_OUT: out, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1' });
  const flags = ['--require', path.join(CHILDREN, 'egress-guard.js'), '--require', path.join(CHILDREN, 'flag-spec-preload.js')];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...flags, path.join(plugin, 'scripts', script), ...(command ? [command] : [])], { cwd: dir, env, stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
    child.on('error', reject);
    child.on('close', () => {
      clearTimeout(timer);
      const spec = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null;
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      resolve(spec);
    });
  });
}

// The commands a script has: those surface-bases.js knows, those the version's own ledger lists, and those its source names in a table.
function commandsOf(plugin, which, name, source) {
  const bases = Object.keys(((which === 'pcf' ? PCF : MODEL_APPS)[name]) || { '': 1 }).filter(Boolean);
  const ledgers = [path.join(plugin, 'docs', 'architecture', 'capability-ledger.json'), path.join(plugin, 'docs', 'capability-ledger.json')].filter((f) => fs.existsSync(f));
  const listed = ledgers.flatMap((f) => Object.keys((((JSON.parse(fs.readFileSync(f, 'utf8')).scripts || {})[`${name}.js`]) || {}).commands || {}));
  // `plan: { known: [...]` and `'spec.lint': { known: [...]`: one row of a script's own table of commands.
  const table = [...source.matchAll(/^\s+'?([a-z][\w.-]*)'?:\s*\{\s*(?:\r?\n\s*(?:usage|summary)[^\n]*\r?\n\s*)?known:/gm)].map((m) => m[1]);
  return [...new Set([...bases, ...listed, ...table])].sort();
}

/** { scripts: { name: { command: { known, needValue, hints } } }, exits: { name: [codes] }, hooks: [...] } of one plugin of one version. */
async function inventory(plugin, which, { jobs = 6 } = {}) {
  const dir = path.join(plugin, 'scripts');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && !NOT_AN_ENTRY.has(f)).sort();
  const scripts = {};
  const exits = {};
  await pool(files.map((file) => async () => {
    const name = file.replace(/\.js$/, '');
    const source = stripComments(fs.readFileSync(path.join(dir, file), 'utf8'));
    exits[name] = [...new Set([...source.matchAll(/(?:exit\(|exitCode\s*=\s*|exit:\s*)(\d)\b/g)].map((m) => Number(m[1])))].sort();
    const commands = commandsOf(plugin, which, name, source);
    const found = {};
    if (/\bvalidateFlags\b/.test(source)) {
      const bare = await probe(plugin, file, '');
      for (const command of commands) {
        const spec = await probe(plugin, file, command);
        if (spec && JSON.stringify(spec) !== JSON.stringify(bare)) found[command] = spec;
      }
      // A script that says its options before it asks for a command takes none; one whose commands answer alike keeps those it lists.
      if (bare && !Object.keys(found).length && !commands.length) found[''] = bare;
      else if (bare) for (const command of commands) if (!found[command]) found[command] = bare;
    }
    if (!Object.keys(found).length) {
      const own = [...new Set([...source.matchAll(/['"`]--([a-z][a-z-]+)['"`]/g)].map((m) => m[1]))].filter((f) => !(OTHERS[name] || []).includes(f)).sort();
      const spec = { known: own, needValue: own.filter((f) => new RegExp(`--${f}['"\`][^\\n]*(?:\\+\\+|\\+= 1|\\+ 1|need|value|after)`, 'i').test(source)), hints: {} };
      for (const command of commands.length ? commands : ['']) found[command] = spec;
    }
    scripts[name] = Object.fromEntries(Object.entries(found).sort(([a], [b]) => (a < b ? -1 : 1)));
  }), jobs);
  const hooksFile = path.join(plugin, 'hooks', 'hooks.json');
  // When the host starts each hook, as "PreToolUse Skill|skill, 30 s": { "hooks": { "PreToolUse": [{ "matcher": "Skill|skill", "hooks": [{ "command": "node … hooks/x.js …", "timeout": 30 }] }] } }
  const when = {};
  for (const [event, groups] of Object.entries(fs.existsSync(hooksFile) ? JSON.parse(fs.readFileSync(hooksFile, 'utf8')).hooks : {})) {
    for (const { matcher = '', hooks: list } of groups) for (const { command, timeout } of list) for (const [, file] of command.matchAll(/hooks\/([\w.-]+\.js)/g)) (when[file] = when[file] || []).push(`${event} ${matcher}, ${timeout} s`);
  }
  const hooks = Object.keys(when).sort();
  const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { scripts: sorted(scripts), exits: sorted(exits), hooks, when };
}

/** Every row of an inventory as one line, so two versions can be compared and each row joined to what was run. */
function rowsOf(which, inv) {
  const rows = new Map();
  for (const [script, commands] of Object.entries(inv.scripts)) {
    for (const [command, spec] of Object.entries(commands)) {
      const at = `${which} ${script}${command ? ` ${command}` : ''}`;
      rows.set(at, 'command');
      for (const flag of spec.known) rows.set(`${at} --${flag}`, `${spec.needValue.includes(flag) ? 'takes a value' : 'switch'}${spec.hints[flag] ? `; ${spec.hints[flag]}` : ''}`);
    }
  }
  for (const [script, codes] of Object.entries(inv.exits)) rows.set(`${which} ${script} exits`, codes.join(' '));
  for (const hook of inv.hooks) rows.set(`${which} hooks/${hook}`, inv.when[hook].sort().join('; '));
  return rows;
}

// The union of two versions, for scenarios: an option only one of them has is still run on both.
function union(a, b) {
  const out = {};
  for (const inv of [a, b]) {
    for (const [script, commands] of Object.entries(inv.scripts)) {
      for (const [command, spec] of Object.entries(commands)) {
        const at = ((out[script] = out[script] || {})[command] = out[script][command] || { known: [], needValue: [] });
        for (const key of ['known', 'needValue']) for (const flag of spec[key]) if (!at[key].includes(flag)) at[key].push(flag);
      }
    }
  }
  return out;
}

/** The differences of two inventories, in the shape of the recorder's differences, so one reviewed list serves both. */
function inventoryDifferences(which, base, head) {
  const [a, b] = [rowsOf(which, base), rowsOf(which, head)];
  const out = [];
  for (const [row, was] of a) {
    if (!b.has(row)) out.push({ scenario: `${which}-inventory`, part: 'scenario', change: 'removed', subject: row, before: was, after: null });
    else if (b.get(row) !== was) out.push({ scenario: `${which}-inventory`, part: 'scenario', change: 'changed', subject: row, before: was, after: b.get(row) });
  }
  for (const [row, is] of b) if (!a.has(row)) out.push({ scenario: `${which}-inventory`, part: 'scenario', change: 'added', subject: row, before: null, after: is });
  return out;
}

module.exports = { inventory, rowsOf, union, inventoryDifferences };
