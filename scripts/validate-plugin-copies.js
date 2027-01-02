#!/usr/bin/env node
'use strict';

// Fails the build when a plugin's physical copy of another source drifts.
//
// WHY THIS EXISTS
// Marketplace installs copy one plugin directory, not the whole repository. The pcf plugin therefore
// carries local copies of model-apps helpers, the model-apps vendored SDK bundle, and a shared
// report-issue workflow. The mobile-apps and power-pages test suites share one test helper, which
// each keeps in its own tree. A PR can touch only the source side or only the copy side, and plugin CI is
// path-filtered by design, so a plugin-local drift test is not enough. This root validator is the
// single source of truth for those copy sets; it runs on every PR and is invoked by both plugin test
// suites so whichever side changes must refresh the other in the same PR.

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
// The model-apps TSX lexer, loaded from THIS checkout (never from the repository being checked, whose files a test may replace):
// it blanks every comment, string, template and regex literal while keeping offsets, which is what finding a function's end needs.
const { blankLiterals } = require(path.join(REPO_ROOT, 'plugins', 'model-apps', 'engine', 'features', 'pages', 'source-literals.js'));

const COPY_SETS = [
  {
    name: 'pcf-from-model-apps',
    verbatim: [
      ['scripts/host/process-runner.js', 'scripts/host/process-runner.js'],
      ['scripts/host/sdk-http-client.js', 'scripts/host/sdk-http-client.js'],
      ['scripts/host/dataverse-origin.js', 'scripts/host/dataverse-origin.js'],
      ['engine/contract/dataverse-origin.js', 'engine/contract/dataverse-origin.js'],
      ['scripts/host/output-redaction.js', 'scripts/host/output-redaction.js'],
      ['engine/contract/output-redaction.js', 'engine/contract/output-redaction.js'],
      ['engine/contract/token-shapes.js', 'engine/contract/token-shapes.js'],
      ['engine/contract/token-spellings.js', 'engine/contract/token-spellings.js'],
      ['engine/contract/token-bytes.js', 'engine/contract/token-bytes.js'],
      ['engine/contract/odata.js', 'scripts/lib/odata.js'],
      ['engine/features/pages/source-literals.js', 'scripts/lib/source-literals.js'],
      ['scripts/host/interaction-mode.js', 'scripts/host/interaction-mode.js'],
      ['engine/contract/interaction-mode.js', 'engine/contract/interaction-mode.js'],
      ['engine/contract/nearest-name.js', 'engine/contract/nearest-name.js'],
      ['engine/contract/utf8-stream.js', 'engine/contract/utf8-stream.js'],
      ['scripts/host/cli-failure.js', 'scripts/host/cli-failure.js'],
      ['engine/contract/cli-failure.js', 'engine/contract/cli-failure.js'],
      ['engine/support/token-scrub.js', 'engine/support/token-scrub.js'],
      ['engine/support/url-query.js', 'engine/support/url-query.js'],
      ['engine/support/required-ports.js', 'engine/support/required-ports.js'],
      ['engine/transport/stored-text-scrub.js', 'engine/transport/stored-text-scrub.js'],
      ['scripts/host/contract-host.js', 'scripts/host/contract-host.js'],
      ['engine/transport/http-client.js', 'engine/transport/http-client.js'],
      ['engine/transport/grouped-answer.js', 'engine/transport/grouped-answer.js'],
      ['engine/transport/change-set-answer.js', 'engine/transport/change-set-answer.js'],
      ['engine/transport/answer-evidence.js', 'engine/transport/answer-evidence.js'],
      ['scripts/host/raw-post-send.js', 'scripts/host/raw-post-send.js'],
      ['engine/context/request-scope.js', 'engine/context/request-scope.js'],
      ['engine/context/mark-join.js', 'engine/context/mark-join.js'],
      ['engine/transport/send-hooks.js', 'engine/transport/send-hooks.js'],
      ['engine/ports/url.js', 'engine/ports/url.js'],
      ['engine/ports/shape.js', 'engine/ports/shape.js'],
      ['engine/support/bytes.js', 'engine/support/bytes.js'],
      ['engine/support/utf8.js', 'engine/support/utf8.js'],
      ['engine/support/base64.js', 'engine/support/base64.js'],
      ['engine/support/errors.js', 'engine/support/errors.js'],
      ['engine/support/url-facts.js', 'engine/support/url-facts.js'],
      ['scripts/lib/telemetry/skill-completed.js', 'scripts/lib/telemetry/skill-completed.js'],
      ['scripts/check-auth.js', 'scripts/check-auth.js'],
      ['scripts/resolve-interaction-mode.js', 'scripts/resolve-interaction-mode.js'],
      // The vendored SDK core is a generated artifact kept byte-exact (`-text` in scripts/vendor/.gitattributes; its provenance
      // records the hash of its raw bytes), so its copy is compared byte for byte: a line-ending conversion is drift, not a match.
      ['scripts/vendor/cds-maker-sdk.core.cjs', 'scripts/vendor/cds-maker-sdk.core.cjs', { byteIdentical: true }],
      ['scripts/vendor/cds-maker-sdk.notices.txt', 'scripts/vendor/cds-maker-sdk.notices.txt', { byteIdentical: true }],
      ['scripts/vendor/cds-maker-sdk.provenance.json', 'scripts/vendor/cds-maker-sdk.provenance.json'],
      ['scripts/vendor/.gitattributes', 'scripts/vendor/.gitattributes'],
    ].map(([source, copy, extra]) => ({
      source: path.posix.join('plugins/model-apps', source),
      copy: path.posix.join('plugins/pcf', copy),
      ...extra,
    })).concat([
      // The eight test helpers pcf's suite shares with model-apps' come from model-apps' suite, which lives outside the plugin
      // (evals/model-apps/suite) so that an install of model-apps carries no tests.
      { source: 'evals/model-apps/suite/scripts/tests/helpers/capability-ledger.js', copy: 'plugins/pcf/scripts/tests/helpers/capability-ledger.js' },
      { source: 'evals/model-apps/suite/scripts/tests/helpers/flag-probe-preload.js', copy: 'plugins/pcf/scripts/tests/helpers/flag-probe-preload.js' },
      { source: 'evals/model-apps/suite/scripts/tests/helpers/az-guard.js', copy: 'plugins/pcf/scripts/tests/helpers/az-guard.js' },
      { source: 'evals/model-apps/suite/scripts/tests/helpers/scaling-times.js', copy: 'plugins/pcf/scripts/tests/helpers/scaling-times.js' },
      { source: 'evals/model-apps/suite/scripts/tests/helpers/node-test-suite.js', copy: 'plugins/pcf/scripts/tests/helpers/node-test-suite.js' },
      { source: 'evals/model-apps/suite/scripts/tests/helpers/stall-watch.js', copy: 'plugins/pcf/scripts/tests/helpers/stall-watch.js' },
      { source: 'evals/model-apps/suite/scripts/tests/helpers/node-entry-check.js', copy: 'plugins/pcf/scripts/tests/helpers/node-entry-check.js' },
      { source: 'evals/model-apps/suite/scripts/tests/helpers/node-entry-probe.js', copy: 'plugins/pcf/scripts/tests/helpers/node-entry-probe.js' },
      {
        source: 'plugins/model-apps/scripts/lib/telemetry/ikey.json',
        copy: 'plugins/pcf/scripts/lib/telemetry/ikey.json',
        byteIdentical: true,
      },
      {
        source: 'shared/skills/report-issue/report-issue-workflow.md',
        copy: 'plugins/pcf/skills/report-issue/report-issue-workflow.md',
      },
    ]),
    wrappers: [
      {
        copy: 'plugins/pcf/skills/report-issue/SKILL.md',
        requiredFragments: [
          'with the pcf plugin to the GitHub repository.',
          '**Workflow: [report-issue-workflow.md](${PLUGIN_ROOT}/skills/report-issue/report-issue-workflow.md)**',
        ],
      },
    ],
    subset: {
      source: 'plugins/model-apps/scripts/host/dataverse-auth.js',
      copy: 'plugins/pcf/scripts/host/dataverse-auth.js',
      exceptExport: 'emitResult',
      requiredExports: [
        'dataverseOrigin',
        'requireDataverseOrigin',
        'webApiUrl',
        'getAuthToken',
        'peekAuthToken',
        'getAuthTokenAsync',
        'tokenFailureKind',
        'tokenFailureMessage',
        'azIdentity',
        'preflightAuth',
        'makeRequest',
        'dataverseRequest',
        'ensureOk',
        'parseArgs',
        'validateFlags',
        'readAliasedFlag',
        'readJsonArg',
        'emitResult',
      ],
      // DATAVERSE_HOST is not listed: it lives in engine/contract/dataverse-origin.js, which pcf copies verbatim (above), so it is checked byte for byte there.
      requiredDeclarations: [
        'authTokenMemo',
      ],
    },
  },
  {
    // Test-only: waits for the detached telemetry dispatchers a test starts. Byte-identical:
    // it has no plugin-specific part (each plugin binds its dispatcher in a small wrapper).
    name: 'telemetry-test-dispatchers',
    verbatim: [
      {
        source: 'plugins/mobile-apps/scripts/tests/helpers/telemetry-dispatchers.js',
        copy: 'plugins/power-pages/scripts/tests/telemetry-dispatchers.js',
        byteIdentical: true,
      },
    ],
  },
];

function toNative(repoRoot, relPath) {
  return path.join(repoRoot, ...String(relPath).split('/'));
}

function readText(file) {
  return fs.readFileSync(file, 'utf8');
}

function normalizeText(value) {
  return String(value).replace(/\r\n/g, '\n');
}

function normalizeDeclaration(value) {
  return normalizeText(value).replace(/\s+/g, ' ').trim();
}

function copyFileFix(finding) {
  if (/^plugins\/pcf\/scripts\/vendor\//.test(finding.copy || '')) {
    return 'Re-vendor the SDK in plugins/model-apps first, then copy the resulting vendor file into plugins/pcf.';
  }
  return `Copy ${finding.source} over ${finding.copy}.`;
}

function subsetFix(name) {
  return `Copy the ${name} function or declaration from plugins/model-apps/scripts/host/dataverse-auth.js into plugins/pcf/scripts/host/dataverse-auth.js.`;
}

function finding(set, kind, source, copy, fix) {
  return { set, source, copy, kind, fix };
}

function checkVerbatimPair(repoRoot, setName, pair) {
  const sourcePath = toNative(repoRoot, pair.source);
  const copyPath = toNative(repoRoot, pair.copy);
  if (!fs.existsSync(sourcePath)) {
    return finding(setName, 'missing-source', pair.source, pair.copy, `Restore ${pair.source}, then copy it over ${pair.copy}.`);
  }
  if (!fs.existsSync(copyPath)) {
    return finding(setName, 'missing-copy', pair.source, pair.copy, copyFileFix(pair));
  }
  // Shared tenant configuration must retain the source bytes, including EOLs,
  // so key rotations cannot leave either shipped config different from the other.
  const matches = pair.byteIdentical
    ? fs.readFileSync(sourcePath).equals(fs.readFileSync(copyPath))
    : normalizeText(readText(sourcePath)) === normalizeText(readText(copyPath));
  if (!matches) {
    return finding(setName, 'drift', pair.source, pair.copy, copyFileFix(pair));
  }
  return null;
}

function checkWrapper(repoRoot, setName, wrapper) {
  const copyPath = toNative(repoRoot, wrapper.copy);
  if (!fs.existsSync(copyPath)) {
    return finding(setName, 'missing-copy', '(required wrapper fragments)', wrapper.copy, `Restore ${wrapper.copy} with the pcf report-issue wrapper.`);
  }
  const content = readText(copyPath);
  const missing = wrapper.requiredFragments.filter((fragment) => !content.includes(fragment));
  if (missing.length > 0) {
    return finding(
      setName,
      'drift',
      '(required wrapper fragments)',
      wrapper.copy,
      `Refresh ${wrapper.copy} so it keeps the pcf report-issue description and bundled workflow link.`,
    );
  }
  return null;
}

function requireFresh(modulePath) {
  const resolved = require.resolve(modulePath);
  delete require.cache[resolved];
  return require(resolved);
}

function declarationNames(block) {
  const body = block.replace(/^(?:const|let|var)\s+/, '').replace(/=[\s\S]*$/, '').trim();
  if (body.startsWith('{')) {
    return body
      .replace(/[{}]/g, '')
      .split(',')
      .map((part) => part.trim().split(/\s*:\s*/).pop().trim())
      .filter(Boolean);
  }
  const match = /^([A-Za-z_$][\w$]*)/.exec(body);
  return match ? [match[1]] : [];
}

function identifiersInSource(source) {
  // Strip comments and quotes before scanning so a name that appears only in prose is not treated
  // as a binding. Function source looks like:
  //   function validateFlags() { const near = nearestName(k, knownSet); return near; }
  // Template text is removed too; a substitution-only reference is rare in this subset and would
  // still show up in the surrounding expression.
  const stripped = String(source)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ')
    .replace(/'(?:\\.|[^'\\])*'/g, ' ')
    .replace(/"(?:\\.|[^"\\])*"/g, ' ')
    .replace(/`(?:\\.|[^`\\])*`/g, ' ');
  return stripped.match(/\b[A-Za-z_$][\w$]*\b/g) || [];
}

function referencedDeclarations(sourcePath, sourceModule, copyModule, subset, sourceDeclarations = topLevelDeclarations(sourcePath)) {
  const referenced = new Set(subset.requiredDeclarations || []);
  // The copy's emitResult is its own (a JSON error contract of pcf's), so what the SOURCE's emitResult uses — model-apps'
  // asciiJson, say — is nothing the copy needs.
  const names = new Set((subset.requiredExports || []).filter((name) => name !== subset.exceptExport));
  for (const exportName of Object.keys(copyModule)) {
    if (exportName !== subset.exceptExport) names.add(exportName);
  }
  const pending = [];
  for (const name of names) {
    const fn = sourceModule[name];
    if (typeof fn === 'function') pending.push(Function.prototype.toString.call(fn));
  }
  for (const name of referenced) {
    if (sourceDeclarations.has(name)) pending.push(sourceDeclarations.get(name));
  }
  // Transitively: a required declaration's own text can use another one. getAuthToken calls the helper function readAzToken,
  // which reads authTokenMemo and noteTokenFailure, which reads tokenFailures — each must be in the copy, or the copy throws
  // ReferenceError the first time that path runs (a function body is only resolved when it is called).
  while (pending.length) {
    for (const ident of identifiersInSource(pending.pop())) {
      if (sourceDeclarations.has(ident) && !referenced.has(ident)) {
        referenced.add(ident);
        pending.push(sourceDeclarations.get(ident));
      }
    }
  }
  return referenced;
}

// Top-level function declarations, name -> full text. Like the `const` declarations below they are found at column 0, which is
// how every top-level declaration in these files is written:
//   function readAzToken(resource, opts = {}) {
//   async function preflightAuth(envUrl) {
// The head also reads the generator forms (`function* name(`, `async function* name(`) and uneven spacing; a head it does not
// read is a helper the copy is never asked for, so scripts/tests/validate-plugin-copies.test.js pins every form.
// The search runs over the source with every comment, string, template and regex literal blanked (offsets kept), so `function`
// in a comment is no declaration and a `}` inside a literal does not end a body early. The parameter list is skipped before the
// body is looked for: a default value such as `opts = {}` holds braces of its own.
function topLevelFunctions(source) {
  const blank = blankLiterals(source);
  const functions = new Map();
  const head = /^(?:async[ \t]+)?function[ \t]*\*?[ \t]*([A-Za-z_$][\w$]*)[ \t]*\(/gm;
  for (const match of blank.matchAll(head)) {
    let at = match.index + match[0].length;
    for (let depth = 1; at < blank.length && depth > 0; at++) {
      if (blank[at] === '(') depth++;
      else if (blank[at] === ')') depth--;
    }
    const open = blank.indexOf('{', at);
    if (open < 0) continue;
    for (let at2 = open, depth = 0; at2 < blank.length; at2++) {
      if (blank[at2] === '{') depth++;
      else if (blank[at2] === '}' && --depth === 0) {
        functions.set(match[1], source.slice(match.index, at2 + 1));
        break;
      }
    }
  }
  return functions;
}

function topLevelDeclarations(file) {
  const source = normalizeText(readText(file));
  const declarations = new Map();
  const re = /^(?:const|let|var)\s+[\s\S]*?;/gm;
  for (const match of source.matchAll(re)) {
    for (const name of declarationNames(match[0])) {
      declarations.set(name, normalizeDeclaration(match[0]));
    }
  }
  for (const [name, text] of topLevelFunctions(source)) {
    declarations.set(name, normalizeDeclaration(text));
  }
  return declarations;
}

function checkSubset(repoRoot, setName, subset) {
  const sourcePath = toNative(repoRoot, subset.source);
  const copyPath = toNative(repoRoot, subset.copy);
  if (!fs.existsSync(sourcePath)) {
    return [finding(setName, 'missing-source', subset.source, subset.copy, `Restore ${subset.source}; the subset cannot be checked without it.`)];
  }
  if (!fs.existsSync(copyPath)) {
    return [finding(setName, 'missing-copy', subset.source, subset.copy, `Restore ${subset.copy} from the documented subset of ${subset.source}.`)];
  }

  const findings = [];
  const sourceModule = requireFresh(sourcePath);
  const copyModule = requireFresh(copyPath);
  for (const name of subset.requiredExports || []) {
    if (!(name in copyModule)) {
      findings.push(finding(setName, 'missing-export', name, subset.copy, subsetFix(name)));
    }
  }
  for (const name of Object.keys(copyModule).filter((exportName) => exportName !== subset.exceptExport)) {
    if (normalizeText(String(copyModule[name])) !== normalizeText(String(sourceModule[name]))) {
      findings.push(finding(setName, 'export-drift', name, subset.copy, subsetFix(name)));
    }
  }

  const sourceDeclarations = topLevelDeclarations(sourcePath);
  const copyDeclarations = topLevelDeclarations(copyPath);
  // A retained function can close over a binding that is not itself exported. Removing
  // `const { nearestName } = require('./nearest-name.js')` left validateFlags' body identical, so
  // export comparison passed and the copy then threw ReferenceError at runtime. Require every
  // top-level declaration those function bodies actually reference, not only the two names listed
  // in requiredDeclarations.
  for (const name of referencedDeclarations(sourcePath, sourceModule, copyModule, subset, sourceDeclarations)) {
    if (!copyDeclarations.has(name)) {
      findings.push(finding(setName, 'missing-declaration', name, subset.copy, subsetFix(name)));
    }
  }
  for (const [name, declaration] of copyDeclarations) {
    // emitResult is the copy's own on purpose (its contract is checked below), and an exported function's text was compared
    // above as an export; every other declaration, helper functions included, must be the source's.
    if (name === subset.exceptExport || typeof copyModule[name] === 'function') continue;
    if (sourceDeclarations.get(name) !== declaration) {
      findings.push(finding(setName, 'declaration-drift', name, subset.copy, subsetFix(name)));
    }
  }

  const copyEmit = copyModule[subset.exceptExport];
  const sourceEmit = sourceModule[subset.exceptExport];
  if (
    typeof copyEmit !== 'function'
    || String(copyEmit) === String(sourceEmit)
    || !/\bok\s*:\s*false\s*,\s*error\b/.test(String(copyEmit))
  ) {
    findings.push(finding(
      setName,
      'emitResult-contract',
      subset.exceptExport,
      subset.copy,
      'Keep pcf emitResult intentionally different from model-apps and preserve the { ok: false, error } JSON stdout contract.',
    ));
  }
  return findings;
}

function checkCopySets({ repoRoot = REPO_ROOT, sets = COPY_SETS } = {}) {
  const findings = [];
  let checked = 0;
  for (const set of sets) {
    for (const pair of set.verbatim || []) {
      checked += 1;
      const result = checkVerbatimPair(repoRoot, set.name, pair);
      if (result) findings.push(result);
    }
    for (const wrapper of set.wrappers || []) {
      checked += 1;
      const result = checkWrapper(repoRoot, set.name, wrapper);
      if (result) findings.push(result);
    }
    if (set.subset) {
      checked += 1;
      findings.push(...checkSubset(repoRoot, set.name, set.subset));
    }
  }
  return { ok: findings.length === 0, checked, findings };
}

// Every repository path a copy set names: the sources it reads and the copies it checks. Plugin test workflows are path-filtered,
// so a set is only enforced in the PR that breaks it when the workflow of each plugin it joins lists both sides; the tests of this
// file hold the workflows to this list, so a pair added above cannot be left out of a filter.
function copySetPaths(set) {
  const pairs = [...(set.verbatim || []), ...(set.subset ? [set.subset] : [])];
  return {
    sources: pairs.map((pair) => pair.source),
    copies: [...pairs.map((pair) => pair.copy), ...(set.wrappers || []).map((wrapper) => wrapper.copy)],
  };
}

function formatFinding(item) {
  const source = item.source ? ` source=${item.source}` : '';
  const copy = item.copy ? ` copy=${item.copy}` : '';
  return `[${item.set}] ${item.kind}${source}${copy}\n  Fix: ${item.fix}`;
}

function main() {
  const result = checkCopySets({ repoRoot: REPO_ROOT, sets: COPY_SETS });
  if (!result.ok) {
    console.error('Plugin copy drift detected:\n');
    for (const item of result.findings) {
      console.error(formatFinding(item));
    }
    process.exit(1);
  }
  console.log(`Plugin copies are in sync (${result.checked} files in ${COPY_SETS.length} set(s)).`);
}

if (require.main === module) {
  main();
}

module.exports = {
  COPY_SETS,
  copySetPaths,
  checkCopySets,
  checkVerbatimPair,
  checkSubset,
  topLevelDeclarations,
  topLevelFunctions,
  referencedDeclarations,
  normalizeDeclaration,
  formatFinding,
};
