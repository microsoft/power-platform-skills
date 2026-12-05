'use strict';
// The files kept at a path that a RELEASED version of the plugin told makers and agents to run or read, after the module itself moved.
// A session that read a released skill, agent or reference — or an automation written from a released README — still uses those paths
// once the plugin updates under it, so each stays where it was, as a file with no logic of its own over the one implementation. They are
// neither library modules nor bindings: the structure map (architecture-map.js) shows them in a row of their own, and released-paths.test.js
// fails when a listed file is missing, requires anything but its module, or grows any code beyond re-exporting it.
//
// This is the one list. Each entry says where the released plugin names the path and whether it is run or read. Remove an entry only when no
// supported release names its path any more.

const fs = require('node:fs');
const path = require('node:path');

const KEPT_FOR_RELEASED = Object.freeze([
  Object.freeze({
    path: 'scripts/lib/feature-flags.js',
    module: 'scripts/host/feature-flags.js',
    use: 'run',
    // `node scripts/lib/feature-flags.js --list` (README), `node "${PLUGIN_ROOT}/scripts/lib/feature-flags.js" <flag>` (skills/genpage
    // SKILL.md and edit-flow.md, agents/genpage-customapi-builder.md). The module runs its command line when Node started this file.
    where: 'README.md, skills/genpage/SKILL.md, skills/genpage/edit-flow.md, agents/genpage-customapi-builder.md',
  }),
  Object.freeze({
    path: 'scripts/lib/supported-dependencies.js',
    module: 'engine/features/pages/supported-dependencies.js',
    use: 'read',
    // "Source of truth: scripts/lib/supported-dependencies.js" for the dependency versions of generated pages.
    where: 'skills/genpage/SKILL.md, agents/genpage-page-builder.md, references/rules.md, references/supported-dependencies.md',
  }),
  Object.freeze({
    path: 'scripts/lib/spec-lint.js',
    module: 'engine/contract/spec-lint.js',
    use: 'read',
    // The App Spec linter a spec is checked with before a build.
    where: 'references/app-spec-schema.md',
  }),
  Object.freeze({
    path: 'scripts/lib/dataverse-operations.js',
    module: 'engine/contract/dataverse-operations.js',
    use: 'read',
    // The reviewed catalogue of built-in Dataverse operations a page may bind.
    where: 'references/dataverse-operations.md',
  }),
]);

const KEPT_PATHS = new Set(KEPT_FOR_RELEASED.map((k) => k.path));

// A kept file's whole code, once comments, a `#!` line and white space are taken out, is exactly
//   'usestrict';const{a,b,}=require('<its module>');module.exports={a,b,};
// with the same names on both sides. Anything else — a second require, a computed export, a spread, a function — is logic.
// Comments are stripped by a plain scan that skips strings, because a kept file's strings are only its 'use strict' and its require.
function stripComments(text) {
  let out = '';
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i += 1; continue; }
    if (c === '/' && text[i + 1] === '*') { const end = text.indexOf('*/', i + 2); i = end === -1 ? text.length : end + 2; continue; }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

// White space is removed before matching, so the directive reads 'usestrict' here.
const THIN = /^(?:'usestrict';)?const\{([A-Za-z_$][\w$]*(?:,[A-Za-z_$][\w$]*)*),?\}=require\('([^']+)'\);module\.exports=\{([A-Za-z_$][\w$]*(?:,[A-Za-z_$][\w$]*)*),?\};$/;

/** What is wrong with the kept files under `pluginRoot`: one line per problem, [] when every listed file is there and thin. */
function keptFindings(pluginRoot, list = KEPT_FOR_RELEASED) {
  const findings = [];
  for (const k of list) {
    const abs = path.join(pluginRoot, ...k.path.split('/'));
    const target = path.join(pluginRoot, ...k.module.split('/'));
    if (!fs.existsSync(abs)) { findings.push(`${k.path}: missing (released versions ${k.use} it: ${k.where})`); continue; }
    if (!fs.existsSync(target)) { findings.push(`${k.path}: its module ${k.module} is missing`); continue; }
    const code = stripComments(fs.readFileSync(abs, 'utf8').replace(/^#![^\n]*/, '')).replace(/\s+/g, '');
    const m = THIN.exec(code);
    if (!m) { findings.push(`${k.path}: holds code beyond re-exporting ${k.module}`); continue; }
    if (path.resolve(path.dirname(abs), m[2]) !== target) findings.push(`${k.path}: requires ${m[2]}, not ${k.module}`);
    if (m[1] !== m[3]) findings.push(`${k.path}: exports other names than it takes from ${k.module}`);
  }
  return findings;
}

module.exports = { KEPT_FOR_RELEASED, KEPT_PATHS, keptFindings };
