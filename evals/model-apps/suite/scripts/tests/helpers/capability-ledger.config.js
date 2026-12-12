'use strict';
// What the capability ledger (./capability-ledger.js) reads in model-apps. The ledger helper is shared with the pcf plugin as a
// verbatim copy; this file is the model-apps half, and the only place that knows about the App Spec, the engine's operations and
// profiles, and the rollout flags.
const { PLUGIN_ROOT, TESTS_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const readText = (relPath) => fs.readFileSync(path.join(PLUGIN, ...relPath.split('/')), 'utf8');

// The App Spec top-level keys the validators know, found in their source rather than listed by hand: `spec.<key>` (not
// `x.spec.<key>`), `hasOwnProperty.call(spec, '<key>')`, and the collections engine/contract/spec-shape.js normalises. The scan starts at the two
// entry points — the validator (app-spec.js) and the linter (spec-lint.js) — and follows every `require('./<file>.js')` they make, and
// those files make, through engine/contract, because the validator delegates whole sections (schema-feature-contract.js checks
// `fieldSecurityProfiles`, configuration-artifacts.js the protected configuration): a section only a delegate reads is still a
// section the validator accepts. Every validator lives in engine/contract (scripts/host/app-spec.js and engine/contract/spec-lint.js only
// re-export them), so the walk need not leave it. Comments are stripped first, so a key named only in prose does not count.
// `read(file)` answers a file of engine/contract; a test passes its own to show a key added to the validator, or to a file it
// delegates to, is noticed. `validatorSources(read)` is the list of files the walk read.
const VALIDATOR_ENTRIES = Object.freeze(['app-spec.js', 'spec-lint.js']);
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
function validatorSources(read = (file) => readText(`engine/contract/${file}`)) {
  const sources = new Map();
  const queue = [...VALIDATOR_ENTRIES];
  while (queue.length) {
    const file = queue.shift();
    if (sources.has(file)) continue;
    const source = stripComments(read(file));
    sources.set(file, source);
    for (const m of source.matchAll(/require\('\.\/([\w.-]+\.js)'\)/g)) queue.push(m[1]);
  }
  return sources;
}
function validatorTopLevelKeys(read) {
  const keys = new Set(Object.keys(require('../../../../../../plugins/model-apps/engine/contract/spec-shape.js').COLLECTIONS));
  for (const source of validatorSources(read).values()) {
    for (const m of source.matchAll(/(?<![\w.$-])spec\.([A-Za-z_]\w*)/g)) keys.add(m[1]);
    for (const m of source.matchAll(/hasOwnProperty\.call\(spec,\s*'(\w+)'\)/g)) keys.add(m[1]);
  }
  return [...keys].sort();
}

const catalogueKeys = () => require('../../../../../../plugins/model-apps/engine/contract/spec-features.js').SPEC_FEATURES.map((f) => f.key);

// Every App Spec section that exists today: the keys the validator reads, and the engine's catalogue (which adds the declared facets).
function specKeys(readContract) {
  return [...new Set([...validatorTopLevelKeys(readContract), ...catalogueKeys()])].sort();
}

module.exports = {
  ledgerFile: 'docs/architecture/capability-ledger.json',
  about: 'Every capability the local CLI has today. See docs/architecture/guardrails.md, "The capability ledger".',
  capabilitiesDoc: 'docs/app-builder-capabilities.md',
  journeyFiles: ['skills/app-builder/SKILL.md', 'skills/genpage/SKILL.md', 'skills/genpage/edit-flow.md', 'skills/genpage/verify-flow.md'],
  testDirs: ['scripts/tests', 'engine/tests'],
  probeEnv: { POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  // The facade recordings golden/facade-<variant>.json, whose script helpers/cli-characterization.js VARIANTS names.
  recordings() {
    const { VARIANTS } = require('./cli-characterization.js');
    const golden = path.join(TESTS_ROOT, 'scripts', 'tests', 'golden');
    return fs.readdirSync(golden).sort().map((file) => /^facade-(.+)\.json$/.exec(file)).filter((m) => m && VARIANTS[m[1]])
      .map((m) => ({ script: VARIANTS[m[1]].script, file: m[0] }));
  },
  specKeys,
  catalogueKeys,
  specScript: 'build-model-app.js',
  featureFlags: () => require('../../../../../../plugins/model-apps/scripts/host/feature-flags.js').KNOWN_FLAGS,
  operations: () => require('../../../../../../plugins/model-apps/engine/operations/registry.js').allOperations(),
  localProfile: () => require('../../../../../../plugins/model-apps/engine/profiles/local.json'),
  text: {
    specKey: '(read by the validator or listed in engine/contract/spec-features.js)',
    specNotCatalogued: '; also add it to engine/contract/spec-features.js and classify it in every engine/profiles/*.json',
    featureFlag: '(scripts/host/feature-flags.js)',
    operations: 'engine/operations/registry.js',
    catalogue: 'the engine classifies (engine/operations/registry.js, engine/contract/spec-features.js)',
    localProfile: 'engine/profiles/local.json',
  },
  validatorTopLevelKeys,
  validatorSources,
};
