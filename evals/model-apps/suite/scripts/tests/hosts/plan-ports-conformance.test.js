'use strict'; // @test area=hosts layer=unit kind=behaviour
// The Node `files` port of a plan (scripts/host/build-plan-ports.js planPortsOver over the dispatcher's own bindings, hostCaptures) held to the
// engine's contract for it (engine/tests/port-conformance/plan-files.js), over a fresh empty workspace folder. Composed as an engine
// host composes it: the host's stock appSourceFileErrors (host/engine-node-core.js NODE_CAPABILITIES) beside the plan's own methods.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { registerPlanFilesConformance } = require('../../../engine/tests/port-conformance/plan-files.js');
const { planPortsOver, hostCaptures } = require('../../../../../../plugins/model-apps/scripts/host/build-plan-ports.js');
const { NODE_CAPABILITIES } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-core.js');

const made = [];
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

registerPlanFilesConformance('node plan files', async () => {
  const text = [];
  return {
    files: { ...planPortsOver(hostCaptures, (s) => text.push(s)), appSourceFileErrors: NODE_CAPABILITIES.files.appSourceFileErrors },
    workspace: () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-files-')); made.push(dir); return dir; },
    reported: () => text.join(''),
  };
});
