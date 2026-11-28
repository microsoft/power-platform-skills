'use strict';
// What the capability ledger (./capability-ledger.js) reads in pcf. The ledger helper and its probe (./flag-probe-preload.js) are
// verbatim copies of model-apps' (scripts/validate-plugin-copies.js keeps them identical); this file is the pcf half. pcf has no
// App Spec, engine operations, engine profiles or rollout flags, so its ledger has no specFeatures or featureFlags section and its
// rows carry no "profile".
module.exports = {
  ledgerFile: 'docs/capability-ledger.json',
  about: 'Every capability the PCF plugin\'s local CLI has today. See AGENTS.md, "Capability ledger".',
  capabilitiesDoc: 'docs/pcf-capabilities.md',
  journeyFiles: [
    'skills/pcf/SKILL.md',
    'skills/pcf/create-flow.md',
    'skills/pcf/bind-flow.md',
    'skills/pcf/deploy-flow.md',
    'skills/pcf/pages-flow.md',
    'skills/pcf/upgrade-flow.md',
    'skills/telemetry/SKILL.md',
    'skills/telemetry/telemetry-workflow.md',
  ],
  // skills/report-issue is not listed: it is the cross-plugin report-issue skill, a copy of shared/skills/report-issue that
  // scripts/validate-plugin-copies.js already holds byte-for-byte to its source (and fails if the copy goes missing).
  testDirs: ['scripts/tests'],
  probeEnv: { POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1', PCF_DISABLE_HOOKS: '1' },
};
