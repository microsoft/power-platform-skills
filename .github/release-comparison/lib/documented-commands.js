'use strict';
// The command lines the plugin's own instructions give (skills, agents, references), held to the scripts: a document that names a script or
// an option that is not there sends an agent into an error a unit test of the script never sees. For example
//   node "${PLUGIN_ROOT}/scripts/apps.js" list --env <url>
// A script reads an option either by a declared list or from its own arguments, so an option counts as taken when the script, or a file it
// requires (three levels down, the vendored bundles aside), spells it whole: '--env', or 'env' in a list of names.
const fs = require('node:fs');
const path = require('node:path');

// telemetry-config.js is named by an instruction text several plugins share, for the one plugin that has it; run-tests.js is the suite's.
const NOT_OURS = new Set(['telemetry-config', 'run-tests']);
const DEPTH = 3;

const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.md') ? [path.join(dir, e.name)] : [])) : []);

/** The texts of a script and of the files it requires by a relative path. */
function sourcesOf(file, depth = DEPTH, seen = new Set()) {
  if (seen.has(file) || /[\\/]vendor[\\/]/.test(file) || !fs.existsSync(file)) return [];
  seen.add(file);
  const text = fs.readFileSync(file, 'utf8');
  const required = depth ? [...text.matchAll(/require\('(\.[^']+)'\)/g)].map((m) => path.resolve(path.dirname(file), m[1])) : [];
  return [text, ...required.flatMap((p) => sourcesOf(p.endsWith('.js') ? p : `${p}.js`, depth - 1, seen))];
}

/** Every documented command line a script of `plugin` does not take, as `<document>:<line>: <what>`. */
function documentedProblems(plugin) {
  const out = new Set();
  const spelled = new Map();
  const takes = (script, flag) => {
    if (!spelled.has(script)) spelled.set(script, sourcesOf(path.join(plugin, 'scripts', `${script}.js`)).join('\n'));
    return new RegExp(`['"\`](?:--)?${flag}['"\`=]`).test(spelled.get(script));
  };
  for (const file of ['skills', 'agents', 'references'].flatMap((d) => walk(path.join(plugin, d)))) {
    // A command continued with a trailing backslash or back-tick is one line.
    const text = fs.readFileSync(file, 'utf8').replace(/\r/g, '').replace(/[\\`]\n\s*/g, ' ');
    text.split('\n').forEach((line, i) => {
      for (const [, script, rest] of line.matchAll(/\bnode\s+["']?[^\s"'`]*scripts\/([\w-]+)\.js["']?([^`|\n]*)/g)) {
        if (NOT_OURS.has(script)) continue;
        const at = `${path.relative(plugin, file).replace(/\\/g, '/')}:${i + 1}`;
        if (!fs.existsSync(path.join(plugin, 'scripts', `${script}.js`))) { out.add(`${at}: names ${script}.js, which is not there`); continue; }
        for (const [, flag] of rest.replace(/\s(?:&&|;)\s.*$/, '').matchAll(/(?<![\w-])--([a-zA-Z][\w-]*)/g)) if (!takes(script, flag)) out.add(`${at}: gives ${script}.js --${flag}, which it does not take`);
      }
    });
  }
  return [...out];
}

module.exports = { documentedProblems };